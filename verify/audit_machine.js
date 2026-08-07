// ============================================================
// verify/audit_machine.js — 표본 정독에서 뽑은 기계 검사 기준으로 전수 평가.
//
//   node verify/audit_machine.js <스냅샷> [--json 출력경로] [--list 규칙명]
//
// baseline_check.js 와 나누는 기준은 "무엇을 재는가"다.
//   baseline_check : 재료와의 대조 — 담은 값에 근거가 있는가.
//   audit_machine  : 산출물 내부의 정합과 일관 — 슬롯끼리 어긋나지 않는가,
//                    같은 성격 컬럼에 같은 답을 냈는가, 문장이 규약을 지켰는가.
// 둘을 합치지 않는 이유는 baseline_check 가 A/B/C 회귀 비교의 자로 쓰이고 있어
// 규칙을 늘리면 과거 수치와 어긋나기 때문이다.
//
// 규칙은 전부 C3 산출 20건을 팩(입력)과 함께 정독하다 실제로 발견한 것이다.
// 감으로 만든 규칙은 넣지 않았다 — 표본에서 한 번도 안 걸린 축은 뺐다.
// ============================================================
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "..");

const argv = process.argv.slice(2);
const SNAP = argv.find((a) => !a.startsWith("--"));
if (!SNAP) { console.error("사용법: node verify/audit_machine.js <스냅샷> [--json 경로]"); process.exit(1); }

global.window = {};
new Function("window", fs.readFileSync(path.join(ROOT, "data/signal-store-fineract.js"), "utf8"))(global.window);
const cols = global.window.SIGNAL_STORE.columns;
const snap = JSON.parse(fs.readFileSync(path.join(ROOT, SNAP), "utf8"));

const F = {};
const add = (r, cid, msg) => (F[r] = F[r] || []).push([cid, msg]);

const AGG_FUNCS = ["SUM", "AVG", "MIN", "MAX", "COUNT"];
// 해라체 종결. 명사형(…음/…됨)과 합쇼체(…합니다)를 둘 다 잡는다.
const HAERA = /(다|가)\.?$/;
const HAPSYO = /(습니다|입니다|합니다|됩니다|십시오)\.?$/;

const answers = {};
for (const [cid, res] of Object.entries(snap.results || {})) if (res.answer) answers[cid] = res.answer;
const ids = Object.keys(answers);

// ── 컬럼별 규칙 ──────────────────────────────────────────────
for (const cid of ids) {
  const a = answers[cid];
  const col = cols[cid] || {};
  const sch = col.schema || {}, prof = col.profile || {}, rt = col.reftable || {};
  const cap = (a.capability || {}).primary || null;
  const agg = a.aggregation || {};
  const sug = agg.suggested || [];
  const cd = a.codedict || [];
  const desc = String(a.description || "");
  const note = String(a.review_note || "");
  const think = String(a.thinking || "");

  // M1 — additive 와 suggested 가 서로를 부정한다.
  //   gsim_accounts.child_accounts_count: additive="no" 인데 suggested 에 SUM.
  //   같은 산출 안에서 "합은 무의미하다"와 "합을 써라"가 같이 있다.
  if (agg.additive === "no" && sug.includes("SUM"))
    add("X1_additive_no인데_SUM제안", cid, `suggested=${JSON.stringify(sug)}`);
  if (agg.additive == null && sug.length)
    add("X2_additive없는데_suggested있음", cid, `suggested=${JSON.stringify(sug)}`);

  // M2 — codedict 의 value 가 DB 저장 표현과 다르다.
  //   NL 은 이 값을 그대로 WHERE 에 넣는다. INTEGER 컬럼에 true/false 를 담으면
  //   그 조건은 아무 행도 고르지 못한다. m_loan_reschedule_request.recalculate_interest
  //   는 스스로 review_note 에 "0/1 이면 고쳐야 한다"고 적고도 고치지 않았다.
  const boolLit = cd.filter((e) => e.value === true || e.value === false ||
                                   e.value === "true" || e.value === "false");
  if (boolLit.length && /INT|NUMERIC|REAL/i.test(String(sch.type || "")))
    add("X3_codedict가_boolean리터럴", cid, `type=${sch.type}, value=${JSON.stringify(boolLit.map((e) => e.value))}`);

  // M3 — codedict 의 라벨을 description 이 되풀이한다.
  //   프롬프트 §description 이 금한 것이다. NL 은 슬롯을 읽지 문장을 파싱하지 않으므로
  //   중복은 정보를 늘리지 않고 검수자가 두 곳을 대조하게 만든다.
  if (cd.length >= 3) {
    const echoed = cd.map((e) => String(e.label || "")).filter((l) => l.length >= 2 && desc.includes(l));
    if (echoed.length >= 2)
      add("X4_라벨을_description이_되풀이", cid, `[${echoed.slice(0, 4).join(", ")}]`);
  }

  // M4 — thinking 은 프롬프트가 요구한 슬롯인데 비었다.
  if (think.trim().length < 10) add("X5_thinking_비었음", cid, `길이=${think.trim().length}`);

  // M5 — review_note 는 "한 단락"이다. 표본에서 700자짜리가 나왔고, 검수자가
  //   읽어야 할 분량이 늘면 검수 자체가 미뤄진다.
  if (note.length > 400) add("X6_review_note_과다", cid, `${note.length}자`);

  // M6 은 컬럼 하나로는 판정할 수 없어 아래 "부류 안의 갈림"으로 옮겼다.
  //   초판은 kind=entity_fk 이면 capability=entity 여야 한다고 봤는데 과잉이었다.
  //   created_on_utc 는 이름 규칙상 감사 컬럼으로 분류되지만 실제로는 시각이라
  //   dimension_time 이 맞고, office_id 는 "지점별 고객수"의 GROUP BY 축이라
  //   dimension_categorical 이 정당하다. 정답이 하나가 아닌 축이다.

  // M6b — 수치 컬럼에 attribute. attribute 는 프롬프트 v2 에서 "사람이 읽을
  //   자유 텍스트"로 정의했는데 정수·실수 컬럼이 새고 있다. 심사관이 정성 축에서
  //   반복해 지적한 패턴이라(수치 식별자·횟수·순번) 규칙으로 내린다.
  //   NL 이 attribute 를 부분일치 검색 자리로 읽으므로 LIKE '%3%' 같은 SQL 이 된다.
  if (cap === "attribute" && /^(INT|NUMERIC|REAL|DECIMAL|BIGINT|SMALLINT)/i.test(String(sch.type || "")))
    add("X15_수치인데_attribute", cid, `type=${sch.type}`);

  // M7 — format 은 dimension_time 의 슬롯이다.
  if (a.format && cap !== "dimension_time")
    add("X8_format인데_시간차원아님", cid, `capability=${cap}, format=${a.format}`);

  // M8 — 집계 함수 표기. 대문자는 baseline_check 가 잡으므로 여기서는 미지의
  //   함수명만 본다(소비자가 그대로 SQL 에 넣기 때문이다).
  for (const s of sug)
    if (!AGG_FUNCS.includes(String(s).toUpperCase()))
      add("X9_알수없는_집계함수", cid, `"${s}"`);

  // M9 — 어체. 카탈로그 한 권 안에서 문체가 갈리면 사람이 읽을 때 걸린다.
  //   프롬프트 v2 가 해라체로 고정했다.
  const last = desc.trim().split(/(?<=[.。])\s*/).filter(Boolean).pop() || desc.trim();
  if (last && !HAERA.test(last.trim())) {
    add(HAPSYO.test(last.trim()) ? "X10_어체_합쇼체" : "X11_어체_명사형", cid, `"…${last.trim().slice(-18)}"`);
  }

  // M10(전량 NULL 인데 값을 인용한다)은 뺐다. 초판 정규식이 "비어 있다"의 "있"에
  // 걸려 68건을 잡았는데 전부 정상 서술이었다. 표본 정독에서도 이 결함은 한 번도
  // 나오지 않았다 — 있지도 않은 결함을 재는 규칙이었다.
}

// ── 컬럼 사이의 일관성 ───────────────────────────────────────
// 같은 컬럼명이 여러 테이블에 있으면 대개 같은 것이다(created_by, amount,
// child_accounts_count …). 팩은 컬럼마다 독립 호출이라 이 축이 조용히 갈린다.
// 표본에서 glim/gsim 의 child_accounts_count 가 additive yes/no 로 갈렸다.
const byName = {};
for (const cid of ids) {
  const nm = cid.split(".")[1];
  (byName[nm] = byName[nm] || []).push(cid);
}
for (const [nm, group] of Object.entries(byName)) {
  if (group.length < 2) continue;
  const capOf = (c) => (answers[c].capability || {}).primary || "(null)";
  const caps = new Set(group.map(capOf));
  if (caps.size > 1)
    add("X13_동명컬럼_capability_불일치", group[0],
        `"${nm}" ${group.length}개 → ${[...caps].join(" / ")}`);
  const addOf = (c) => String((answers[c].aggregation || {}).additive);
  const adds = new Set(group.filter((c) => capOf(c) === "measure").map(addOf));
  if (adds.size > 1)
    add("X14_동명컬럼_additive_불일치", group[0], `"${nm}" → ${[...adds].join(" / ")}`);
}

// 부류 안의 갈림 — 감사 사용자 컬럼(누가 했는가)은 이름이 달라도 한 부류다.
// 정답이 하나로 정해지진 않지만, 한 카탈로그 안에서 갈리면 안 된다. NL 은
// capability 로 라우팅하므로 "누가 승인했나"가 컬럼마다 JOIN·GROUP BY·텍스트검색으로
// 흩어진다. 다수결에서 벗어난 것을 소수로 표시한다 — 다수가 옳다는 뜻이 아니라
// 갈렸다는 사실을 한 줄로 보이려는 것이다.
const AUDIT_USER = /\.(created_by|last_modified_by|createdby_id|lastmodifiedby_id|.*_userid)$/;
{
  const fam = ids.filter((c) => AUDIT_USER.test(c));
  const tally = {};
  for (const c of fam) {
    const k = (answers[c].capability || {}).primary || "(null)";
    (tally[k] = tally[k] || []).push(c);
  }
  const ranked = Object.entries(tally).sort((a, b) => b[1].length - a[1].length);
  if (ranked.length > 1) {
    const [maj] = ranked[0];
    for (const [k, list] of ranked.slice(1))
      for (const c of list)
        add("X7_감사사용자_부류_갈림", c, `capability=${k} (부류 ${fam.length}건 중 다수는 ${maj})`);
  }
}

// 같은 additive 인데 제안 집합이 갈린다. 순서 차이는 집합으로 흡수한다 —
// 소비자가 순서까지 비교하지는 않을 것이므로 내용만 본다.
const byAdd = {};
for (const cid of ids) {
  const a = answers[cid];
  if (((a.capability || {}).primary) !== "measure") continue;
  const ad = (a.aggregation || {}).additive;
  if (!ad) continue;
  const key = [...new Set((a.aggregation.suggested || []).map((s) => String(s).toUpperCase()))].sort().join(",");
  (byAdd[ad] = byAdd[ad] || {})[key] = ((byAdd[ad] || {})[key] || 0) + 1;
}

// ── 보고 ─────────────────────────────────────────────────────
const sum = (ks) => ks.reduce((s, k) => s + (F[k] || []).length, 0);
const keys = Object.keys(F).sort();
console.log(`\n스냅샷 : ${SNAP}`);
console.log(`컬럼   : ${ids.length}`);
console.log(`\n── 산출물 내부 정합·일관 ── 합계 ${sum(keys)}`);
for (const k of keys) console.log(`  ${k.padEnd(34)}${String((F[k] || []).length).padStart(4)}`);

console.log(`\n── measure 의 suggested 집합 분포(일관성 참고) ──`);
for (const [ad, m] of Object.entries(byAdd)) {
  const tot = Object.values(m).reduce((s, v) => s + v, 0);
  console.log(`  additive="${ad}" (${tot}건) → 서로 다른 조합 ${Object.keys(m).length}가지`);
  for (const [k, v] of Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 4))
    console.log(`      ${String(v).padStart(3)}회  [${k}]`);
}

const li = argv.indexOf("--list");
if (li >= 0 && argv[li + 1]) {
  const k = keys.find((x) => x.startsWith(argv[li + 1]));
  console.log(`\n── ${k} 전체 ──`);
  for (const [cid, msg] of F[k] || []) console.log(`  ${cid.padEnd(52)}${msg}`);
}
const ji = argv.indexOf("--json");
if (ji >= 0 && argv[ji + 1]) {
  fs.writeFileSync(path.join(ROOT, argv[ji + 1]),
    JSON.stringify({ snapshot: SNAP, columns: ids.length, total: sum(keys), findings: F, suggested_shapes: byAdd }, null, 1));
  console.log(`\n저장: ${argv[ji + 1]}`);
}
