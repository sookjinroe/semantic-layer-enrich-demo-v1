// ============================================================
// verify/baseline_check.js — 렌더 산출물 L0 기계 검산 (스냅샷 무관).
//
//   node verify/baseline_check.js <스냅샷경로> [--json 출력경로]
//   node verify/baseline_check.js data/render-snapshot-data-v3-fineract.js
//   node verify/baseline_check.js "C:/.../render-snapshot-v3 (24).json"
//
// 목적: 팩 전환 전후·모델 간 산출물을 '같은 자'로 재기 위한 고정 기준선.
//   verify/audit/render-audit-v1.json(2026-07-28, claude-haiku 584컬럼)의 L0 검산을
//   재구현했다. 원본 산출물(render-audit-machine-findings.json)은 있으나 그것을
//   만든 코드가 리포에 없어, 메시지 형식에서 규칙을 역설계하고 근거 축을 보강했다.
//
// 원 감사와 달라진 점 — V1(유령값)을 근거 유무로 3분한다:
//   프롬프트 §codedict는 "권위에 도달했으면 정의 전체를 담는다 — 데이터에 아직
//   나타나지 않은 값도 포함한다"고 요구한다. 따라서 '실데이터에 없는 값'이 곧
//   오류가 아니다. reftable 그룹 정의로 뒷받침되면 정당한 저작이다.
//   원 감사의 V1 89건은 이 구분 없이 세어져 있어 과다 계상 소지가 있다.
//     ungrounded : 실데이터에도 reftable에도 없음      → 근거 없는 값 (major)
//     reftable   : 실데이터엔 없으나 그룹 정의에 있음   → 정당 (권위 도달)
//     observed   : 실데이터에 있음                     → 정당
//
// 판정은 '규율 위반'이지 '정답 여부'가 아니다. 라벨의 옳고 그름은 여기서 재지
// 않는다 — 한국어 번역이 허용되어 문자열 대조가 성립하지 않기 때문이다.
// ============================================================
const fs = require("fs"), path = require("path");

const ROOT = path.join(__dirname, "..");
function loadSnapshot(p) {
  const abs = path.isAbsolute(p) ? p : path.join(ROOT, p);
  const txt = fs.readFileSync(abs, "utf8");
  if (/\.json$/i.test(abs)) return JSON.parse(txt);
  // window.RenderSnapshotV3 = {...};  형태의 js 번들
  const g = { window: {} };
  new Function("window", txt)(g.window);
  const k = Object.keys(g.window).find((x) => g.window[x] && g.window[x].results);
  if (!k) throw new Error("스냅샷 전역을 못 찾음: " + abs);
  return g.window[k];
}
function loadStore() {
  const g = { window: {} };
  new Function("window", fs.readFileSync(path.join(ROOT, "data/signal-store-fineract.js"), "utf8"))(g.window);
  return g.window.SIGNAL_STORE;
}

// 컬럼→reftable 그룹 링크는 **번들이 계산해 담아준다** (cbse의 build_render_bundle.py:
// build_reftable_link). 여기서 다시 계산하지 않는다 — Python/JS 두 곳에 같은 규칙을
// 복제하면 갈라지고, 규칙을 고칠 때 번들 재생성 한 번으로 양쪽이 동기화되지 않는다.
//   reftable: {present, link: "exact_name"|"value_only"|null, group, candidates, note}
// 부수 효과 — "팩이 준 후보를 에이전트가 실제로 채택했는가"를 여기서 직접 잴 수 있다.
function linkOf(col) {
  const r = (col && col.reftable) || {};
  return r.link ? r : null;
}

// 슬롯을 비우는 것이 정당한 컬럼 부류 — 프롬프트가 명시적으로 비우라고 한 것들이다.
// 이 구분이 없으면 "안 채움"만 세게 되어, 규율을 지킬수록 점수가 나빠진다.
const AUDIT_NAME = /^(created_by|last_modified_by|created_on_utc|last_modified_on_utc|.*_userid)$/;
const LOOKUP_NAME = /(^|_)(name|firstname|lastname|middlename|fullname|display_name|email|email_address|description|remark|note|comment|image_id|external_id|account_no|account_number|mobile_no|phone)$/;
function isFkOrAudit(col) {
  const o = (col && col.orm) || {}, n = ((col && col.schema) || {}).name || "";
  if (AUDIT_NAME.test(n)) return true;
  return !!(o.join_column || (o.annotations || []).some((a) => /ManyToOne|OneToOne/.test(a)));
}
function isLookupAttr(col) {
  return LOOKUP_NAME.test(((col && col.schema) || {}).name || "");
}

const SLOT_KEYS = ["description", "capability", "codedict", "format", "aggregation",
                   "confidence", "review_note", "needs_review", "thinking", "parsed_via"];
// 프롬프트 v2 §저작이 금한 부류를 대표 낱말로 잡는다. 정확히 이 목록이 금지어인 건 아니고,
// "독자가 본 적 없는 개발자 어휘"의 표본이다 — 늘리기보다 대표성이 있는 것만 둔다.
const DEV_TERM = /\bORM\b|\bJPA\b|@Column|@Enumerated|@ManyToOne|BigDecimal|LocalDate|Instant\b|VARCHAR|SMALLINT|TINYINT|엔티티|필드명|자바|카디널리티|cardinality|null_rate|코드사전 대상|프로파일|코퍼스|reftable|codedict|closure/;

function check(snap, store) {
  const dump = store.reftable_dump, cols = store.columns;
  const F = {};                                  // 규칙 → [[cid, 설명]]
  const add = (r, cid, msg) => (F[r] = F[r] || []).push([cid, msg]);
  const linked = {};
  let n = 0, withCd = 0;
  // 전량 NULL 컬럼(146)은 ②값프로파일·④reftable이 원리적으로 무력하다.
  // 팩 전환 효과를 재려면 분리해야 개선폭이 희석되지 않는다.
  const bucket = { null_only: 0, valued: 0 };

  for (const [cid, res] of Object.entries(snap.results || {})) {
    const a = res.answer; if (!a) continue;
    n++;
    const col = cols[cid] || {};
    const prof = col.profile || {};
    const orm = col.orm || {};
    const distinct = new Set((prof.distinct_sample || []).map(String));
    // 프로파일이 비어 있으면 실데이터 대조 자체가 불가 — 오류가 아니라 '미확인'이다.
    // (원 감사의 W1_codedict_미확인값이 이 경우다. 재현 15/15 일치)
    const unverifiable = distinct.size === 0;
    const nullOnly = prof.null_rate === 1;
    bucket[nullOnly ? "null_only" : "valued"]++;
    if (nullOnly) add("Z_전량NULL", cid, `null_rate=1 — 값 신호 없음(②④ 무력)`);
    const cd = a.codedict || [];
    const cap = (a.capability || {}).primary || null;
    const alts = (a.capability || {}).alternatives || [];
    const agg = (a.aggregation || {}).additive || null;

    // ── codedict ──
    if (cd.length) {
      withCd++;
      const lk = linkOf(col);
      // exact_name이면 그 그룹, value_only면 후보 중 에이전트 codedict를 전부 담는 그룹.
      // 후자가 있으면 '후보를 채택했다'로 본다 — ④의 효과 측정 축이다.
      // codevalue_ids 는 코드값 번호로 그룹이 확정된 것이라 exact_name 과 같은 자격이다
      // — 오히려 더 강하다(번호가 그룹을 가로질러 유일하므로 값이 겹쳐 걸릴 수 없다).
      // 이걸 빼놨더니 그룹 정의에 실제로 있는 값을 유령값으로 셌다: document_type_id 의
      // 4('기타') · charge_off_reason_cv_id 의 39('사기') 둘 다 그룹에 있는 값이다.
      let g = null;
      if (lk && (lk.link === "exact_name" || lk.link === "codevalue_ids")) g = lk.group;
      else if (lk && lk.link === "value_only") {
        const vals = cd.map((e) => String(e.value));
        g = (lk.candidates || []).find((c) => vals.every((v) => (dump[c] || {})[v] !== undefined)) || null;
        if (g) add("I_후보채택", cid, `value_only 후보 ${lk.candidates.length}개 중 '${g}' 채택`);
        else add("W10_후보_미채택", cid, `후보 ${(lk.candidates || []).length}개 중 어느 정의와도 불일치`);
      }
      if (g) linked[cid] = g;
      const rows = g ? dump[g] : null;
      // ⑤-a: 코퍼스 enum 정의도 근거로 인정한다. reftable과 마찬가지로
      // "실데이터에 없다"만으로 유령값이라 부를 수 없다 — 정의에 있으면 정당한 저작이다.
      const edef = ((col.enum || {}).definition) || {};
      const enumCodes = edef.found ? new Set((edef.values || []).map((v) => String(v.code))) : null;
      const ghost = [], byRef = [], byEnum = [];
      for (const e of cd) {
        const v = String(e.value);
        if (distinct.has(v)) continue;
        if (rows && rows[v] !== undefined) { byRef.push(v); continue; }
        if (enumCodes && enumCodes.has(v)) { byEnum.push(v); continue; }
        ghost.push(v);
      }
      if (byEnum.length) add("I_enum정의_보강", cid, `[${byEnum.join(", ")}] 은 ${edef.type} 정의로 뒷받침 (정당)`);
      if (unverifiable)
        add("W1_codedict_미확인값", cid, `[${cd.map((e) => String(e.value)).join(", ")}] (프로파일 비어 대조 불가)`);
      else if (ghost.length)
        add("V1_codedict_근거없는값", cid, `codedict [${ghost.join(", ")}] 은 실데이터에도 reftable에도 없음`);
      if (byRef.length) add("I_codedict_정의보강", cid, `[${byRef.join(", ")}] 은 그룹 '${g}' 정의로 뒷받침 (정당)`);
      // 그룹이 확정됐는데 정의에 없는 값을 담았으면 남의 코드표 의심.
      // 단 enum 선언은 1차 권위다 — reftable(r_enum_value 데이터)이 그 부분집합인 경우가
      // 흔하다. 2026-08-06 실측: V6 7건이 전부 이 경우였고, 이탈값이 정확히 enum에만 있는
      // 값이었다(loan_status_id reftable 10값 ⊂ LoanStatus enum 12값의 303·304 등).
      // 에이전트는 프롬프트의 "권위에 도달했으면 정의 전체를 담는다"를 지킨 것이다.
      if (rows) {
        const outside = cd.map((e) => String(e.value))
          .filter((v) => rows[v] === undefined && !(enumCodes && enumCodes.has(v)));
        if (outside.length) add("V6_그룹정의_이탈", cid, `그룹 '${g}' 정의 밖 값 [${outside.join(", ")}]`);
        const byEnumOnly = cd.map((e) => String(e.value))
          .filter((v) => rows[v] === undefined && enumCodes && enumCodes.has(v));
        if (byEnumOnly.length)
          add("I_enum이_reftable보다_넓음", cid, `[${byEnumOnly.join(", ")}] 은 ${edef.type} 정의에만 있음 (1차 권위 채택)`);
      }
      const labeled = new Set(cd.map((e) => String(e.value)));
      const miss = [...distinct].filter((v) => !labeled.has(v));
      if (miss.length) add("W2_codedict_누락값", cid, `distinct [${miss.join(", ")}] 라벨 없음`);
    } else if (cap === "dimension_categorical" && distinct.size && distinct.size <= 12) {
      // 비어 있다고 다 잘못이 아니다. 프롬프트 §codedict는 "권위에 닿지 못했으면 빈 배열이
      // 정답"이라 하고, ④는 FK를 코드사전 대상에서 뺀다. 근거 없이 비운 것과 근거가 없어
      // 비운 것을 가르지 않으면, 규율을 지킬수록 지표가 나빠진다(2026-08-06 C 실측에서 관측).
      if (isFkOrAudit(col) || a.needs_review === true)
        add("I_정당한_codedict_비움", cid,
            isFkOrAudit(col) ? "FK·감사 컬럼 — ④가 코드사전 대상에서 제외" : "근거 부재를 needs_review로 보고");
      else
        add("W8_범주인데_codedict없음", cid, `distinct ${distinct.size}종인데 codedict 비어 있고 needs_review도 없음`);
    }
    // codedict를 비우면서 description에 그 라벨을 적으면 비운 것이 무의미해진다.
    // NL은 슬롯을 읽지만 사람 검수자와 다른 소비자는 description을 읽는다.
    // (2026-08-06 팩 E2E에서 관측: gender_cv_id가 codedict [] 인데 "15(남성)와 16(여성)")
    if (!cd.length) {
      const d = String(a.description || "");
      const m = d.match(/\d+\s*\(\s*[가-힣]{1,10}\s*\)|'\d+'\s*(?:은|는|이|가)\s*[가-힣]/);
      if (m) add("W11_비운라벨_서술노출", cid, `codedict 비었는데 description에 라벨: "${m[0]}"`);
    }

    // ── capability / aggregation ──
    // null 은 실패가 아니라 정확한 보고일 수 있다 — 프롬프트 §capability가 조회용 속성
    // (이메일·이름·메모)에 null 을 지시하고, FK·감사 컬럼도 SQL 의 어느 자리에도
    // 자연스럽지 않다. 실측(C): 비운 48건 중 17건이 이 부류였다.
    if (!cap) {
      if (isFkOrAudit(col) || isLookupAttr(col))
        add("I_정당한_capability_null", cid,
            isFkOrAudit(col) ? "FK·감사 컬럼" : "조회용 속성(이름·이메일·번호·메모)");
      else add("V5_capability_미채움", cid, "primary=None");
    }
    // additive="no"(합산 무의미)는 비-measure에 붙어도 해롭지 않다 — 합산을 부추기는
    // semi/yes만 위반으로 센다. 원 감사와 W4 10/10 · V4 2/2 일치.
    const sums = agg === "semi" || agg === "yes";
    if (sums && cap !== "measure") add("W4_additive_비measure", cid, `additive=${agg}, capability=${cap}`);
    if (sums && /Date|Time|Instant/.test(String(orm.java_type || "")))
      add("V4_additive_타입모순", cid, `additive=${agg}, java_type=${orm.java_type}`);

    // ── 프롬프트 v2 가 새로 금한 것들 ────────────────────────────────
    // v1 산출 573건을 읽고 찾은 결함이다. 기존 규칙은 손대지 않았으므로 C(v1)도
    // 같은 자로 다시 잴 수 있다 — v2 에서 줄어야 할 것이 실제로 줄었는지 보려는 것이다.
    //
    // ① primary 가 비었는데 후보는 차 있는 모양. 소비자는 primary 부터 읽으므로
    //    후보가 있어도 못 쓴다. v1 에서 20건.
    if (!cap && alts.length)
      add("V8_primary없는데_alternatives", cid, `alternatives=${JSON.stringify(alts)}`);
    // ② 코드값 번호로 그룹이 확정됐는데 라벨을 안 담은 경우. codevalue_ids 는 값이 겹쳐
    //    걸린 게 아니라 그 그룹이라서 걸린 것이므로, 비우면 있는 재료를 버리는 것이다.
    {
      const lk = linkOf(col);
      if (lk && lk.link === "codevalue_ids" && !cd.length)
        add("V9_코드값그룹_확정인데_codedict비움", cid, `group=${lk.group}`);
    }
    // ③ 집계 함수 표기. 소비자가 문자열을 그대로 SQL 에 넣으므로 소문자는 못 쓴다.
    for (const s of (a.aggregation || {}).suggested || [])
      if (s !== String(s).toUpperCase())
        add("W12_suggested_소문자", cid, `suggested=${JSON.stringify((a.aggregation || {}).suggested)}`);
    // ④ 슬롯 키가 어긋난 채로 남은 경우. 파서가 정규화하므로 여기 걸리면 정규화 실패다.
    for (const k of Object.keys(a))
      if (!SLOT_KEYS.includes(k)) add("W13_슬롯키_오염", cid, `키="${k}"`);
    // ⑤ 산출 문장의 한자 혼입. 한글은 별개 블록이고 코드 식별자는 라틴 문자이므로 예외가 없다.
    {
      const txt = [a.description, a.review_note, a.thinking].map((x) => String(x || "")).join(" ");
      const m = txt.match(/[一-鿿]+/);
      if (m) add("W14_한자_혼입", cid, `"${m[0]}"`);
    }
    // ⑥ 개발 어휘. v2 §저작이 원칙으로 금했다 — 타입·클래스·매핑 계층·재료 슬롯 이름.
    if (DEV_TERM.test(String(a.description || "")))
      add("W15_개발어휘_노출", cid,
          `"${(String(a.description).match(DEV_TERM) || [""])[0]}"`);

    // ── confidence 규율 (프롬프트 §confidence) ──
    if (alts.length && a.confidence === "HIGH")
      add("V7_alternatives있는데_HIGH", cid, `alternatives=${JSON.stringify(alts)}`);
    if (a.confidence === "LOW" && a.needs_review === false)
      add("W7_LOW인데_review아님", cid, "");
    // needs_review는 프롬프트에서 "검수자에게는 확인 요청"으로 정의된다. 그러니 모순은
    // **사람에게 물어야 한다고 써놓고 게이트를 안 켠 경우**다.
    //
    // 초판은 /미확인|확인 필요|찾지 못|없음|불가/ 로 잡아 51건이 걸렸는데 전수 확인하니
    // 대부분 오탐이었다(2026-08-06):
    //   "불가" 20건 — "실데이터 기반 검증 불가" 류. 프롬프트가 "주변적 미확인(실물 대조
    //                 불가, 사용 이력 없음)은 review_note에만 남기고 false로 둔다"고
    //                 명시한 바로 그 경우다.
    //   "없음" 13건 — "코드사전 대상이 아님", "라벨 매핑이 필요 없음" 류. 부재가 아니라
    //                 해당 없음이다.
    //   "확인 필요" 17건 — 여기서만 갈린다. "담당자에게 문의"는 위반이고,
    //                 "근거를 유추했습니다"는 근거 강도 서술이라 위반이 아니다.
    const ASK_HUMAN = /(담당자|개발자|운영|기획|현업|업무 ?담당)[^.]{0,20}(문의|확인)|(문의|확인)\s*(이|가)?\s*필요합?니?다?[^.]{0,10}$/;
    if (a.needs_review === false && ASK_HUMAN.test(String(a.review_note || "")))
      add("W9_사람확인요청인데_게이트_없음", cid, String(a.review_note).replace(/\s+/g, " ").slice(0, 80));
  }
  return { F, n, withCd, linked, bucket };
}

// ── 실행 ──
const args = process.argv.slice(2);
const src = args[0];
if (!src) { console.error("사용법: node verify/baseline_check.js <스냅샷경로> [--json 출력경로]"); process.exit(1); }
const snap = loadSnapshot(src), store = loadStore();
const { F, n, withCd, linked, bucket } = check(snap, store);

const MAJOR = Object.keys(F).filter((k) => k.startsWith("V"));
const MINOR = Object.keys(F).filter((k) => k.startsWith("W"));
const ZZ = Object.keys(F).filter((k) => k.startsWith("Z"));
const INFO = Object.keys(F).filter((k) => k.startsWith("I"));
const sum = (ks) => ks.reduce((s, k) => s + F[k].length, 0);

console.log(`\n스냅샷 : ${src}`);
console.log(`모델   : ${snap.model || "?"} · prompt ${snap.prompt_id || "?"} · ${snap.created || ""}`);
console.log(`컬럼   : ${n} · codedict 보유 ${withCd} · reftable 그룹 확정 ${Object.keys(linked).length}`);
console.log(`         값 신호 보유 ${bucket.valued} · 전량 NULL ${bucket.null_only} (②④ 무력 — 효과 측정 시 분리)`);
{ const t = {}; for (const c of Object.values(store.columns)) {
    const r = c.reftable || {}; const k = r.link || (r.note ? "FK·감사 제외" : "값없음/미매칭");
    t[k] = (t[k] || 0) + 1; }
  console.log(`         번들 링크 등급: ` + Object.entries(t).map(([k, v]) => `${k} ${v}`).join(" · ")); }
console.log(`\n── major (소비 시 오답 유발) ── 합계 ${sum(MAJOR)}`);
for (const k of MAJOR.sort()) console.log(`  ${k.padEnd(28)} ${String(F[k].length).padStart(4)}`);
console.log(`\n── minor ── 합계 ${sum(MINOR)}`);
for (const k of MINOR.sort()) console.log(`  ${k.padEnd(28)} ${String(F[k].length).padStart(4)}`);
for (const k of ZZ.sort()) console.log(`
── 분리 집계 ──
  ${k.padEnd(28)} ${String(F[k].length).padStart(4)}`);
if (INFO.length) {
  console.log(`\n── 참고 ──`);
  for (const k of INFO.sort()) console.log(`  ${k.padEnd(28)} ${String(F[k].length).padStart(4)}`);
}
const ji = args.indexOf("--json");
if (ji >= 0 && args[ji + 1]) {
  const out = { kind: "render-baseline", version: 1, snapshot: src,
    model: snap.model, prompt_id: snap.prompt_id, created: snap.created,
    columns: n, with_codedict: withCd, linked_groups: linked, bucket,
    totals: { major: sum(MAJOR), minor: sum(MINOR) }, findings: F };
  fs.writeFileSync(args[ji + 1], JSON.stringify(out, null, 1));
  console.log(`\n저장: ${args[ji + 1]}`);
}
