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
  const cd = a.codedict || [];
  const desc = String(a.description || "");
  const note = String(a.review_note || "");
  const think = String(a.thinking || "");

  // M1(X1·X2) 은 뺐다 — suggested 슬롯 자체를 폐기했다(2026-08-10).
  //   suggested 는 additive 에서 100% 유도되는 파생 필드였다. 프롬프트가 유도 규칙을
  //   그대로 적고 있었고(yes→SUM 포함, no→SUM 제외, null→비움), 그래서 LLM 이 채울
  //   일이 아니었다. 산출 실측도 같은 말을 했다 — 구 세대는 값이 오염됐고("SEMI",
  //   "SUM(최대 동일 기준일 범위 내에서만)", 소문자 18건), 팩 세대는 163건 중 90건이
  //   [AVG,MAX,MIN,SUM] 한 조합이라 변별력이 없었다. 필드가 없으니 두 규칙도 없다.

  // M2 — codedict 의 value 가 DB 저장 표현과 다르다.
  //   NL 은 이 값을 그대로 WHERE 에 넣는다. INTEGER 컬럼에 true/false 를 담으면
  //   그 조건은 아무 행도 고르지 못한다. m_loan_reschedule_request.recalculate_interest
  //   는 스스로 review_note 에 "0/1 이면 고쳐야 한다"고 적고도 고치지 않았다.
  const boolLit = cd.filter((e) => e.value === true || e.value === false ||
                                   e.value === "true" || e.value === "false");
  if (boolLit.length && /INT|NUMERIC|REAL/i.test(String(sch.type || "")))
    add("X3_codedict가_boolean리터럴", cid, `type=${sch.type}, value=${JSON.stringify(boolLit.map((e) => e.value))}`);

  // M3(X4) 는 뺐다 — 라벨 되풀이 금지 규약을 폐기했다(2026-08-10).
  //   근거였던 "NL 은 슬롯을 읽지 문장을 파싱하지 않는다"가 실제 소비 코드와 달랐다.
  //   layer-ops-v2.js 의 search 는 컬럼을 id + description 앞 80자로 색인하고 codedict 는
  //   색인 대상이 아니다. 사전 보유 137컬럼 중 Term 자산으로 등재된 것은 40개뿐이라,
  //   나머지 97개는 description 이 유일한 도달 경로다.
  //   그리고 이 규칙은 형식만 벌했다 — 나열형([일반, VIP, 법인])은 잡고 서술형("개인 또는
  //   법인 여부를 구분한다")은 통과시킨다. C5 는 실제로 후자로 우회했고, 라벨이 앞 80자
  //   안에 든 컬럼은 76→87 로 오히려 늘었다. 규칙이 가르친 것은 "문장으로 풀어 써라"였다.
  //   "라벨을 빼면 남는 게 없는" 진짜 결함은 judge 의 informative 축이 본다(C3 16건 bad).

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

  // M8(X9) 도 뺐다 — suggested 값을 검사하던 규칙이라 슬롯과 함께 사라진다.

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

// "같은 additive 인데 제안 집합이 갈린다"는 참고 분포도 뺐다 — suggested 폐기와 함께.

// ── 보고 ─────────────────────────────────────────────────────
const sum = (ks) => ks.reduce((s, k) => s + (F[k] || []).length, 0);
const keys = Object.keys(F).sort();
console.log(`\n스냅샷 : ${SNAP}`);
console.log(`컬럼   : ${ids.length}`);
console.log(`\n── 산출물 내부 정합·일관 ── 합계 ${sum(keys)}`);
for (const k of keys) console.log(`  ${k.padEnd(34)}${String((F[k] || []).length).padStart(4)}`);

const li = argv.indexOf("--list");
if (li >= 0 && argv[li + 1]) {
  const k = keys.find((x) => x.startsWith(argv[li + 1]));
  console.log(`\n── ${k} 전체 ──`);
  for (const [cid, msg] of F[k] || []) console.log(`  ${cid.padEnd(52)}${msg}`);
}
const ji = argv.indexOf("--json");
if (ji >= 0 && argv[ji + 1]) {
  fs.writeFileSync(path.join(ROOT, argv[ji + 1]),
    JSON.stringify({ snapshot: SNAP, columns: ids.length, total: sum(keys), findings: F }, null, 1));
  console.log(`\n저장: ${argv[ji + 1]}`);
}
