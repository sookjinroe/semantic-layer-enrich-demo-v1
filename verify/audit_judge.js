// ============================================================
// verify/audit_judge.js — 규칙으로 못 재는 축을 다른 모델에게 심사시킨다.
//
//   node verify/audit_judge.js <스냅샷> --out <결과.json> [--only <cid파일>] [--conc 20]
//
// 왜 필요한가: 기계 검사는 "재료와 대조 가능한 것"과 "슬롯끼리 어긋나는 것"만
// 잡는다. 표본 20건을 팩과 함께 정독하다 나온 결함 중 절반은 그 밖이었다 —
// 근거를 지어낸 thinking, "글리머(GLIM)" 같은 환각 음차, 뜻이 통하지 않는 문장,
// 컬럼명을 되풀이했을 뿐인 description. 이건 사람이 읽어야 보이던 것들이고,
// 584건을 사람이 다 읽을 수는 없으므로 모델에게 시킨다.
//
// 심사관은 산출을 만든 모델과 다른 계열을 쓴다(기본 DeepSeek). 같은 모델에게
// 자기 답을 채점시키면 자기가 지어낸 근거를 그대로 승인한다.
//
// 축은 여섯이고 전부 표본에서 실제로 걸린 것이다. 감으로 만든 축은 없다.
// ============================================================
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "..");

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf("--" + k); return i >= 0 ? argv[i + 1] : d; };
const SNAP = argv.find((a) => !a.startsWith("--") && a.endsWith(".json"));
const MODEL = arg("model", "deepseek-ai/DeepSeek-V4-Flash_high");
const OUT = arg("out", "");
const CONC = +arg("conc", 20);
const ONLY = arg("only", "");
const PACK_CAP = +arg("cap", 26000);   // 팩 앞부분 — 정의 대부분이 앞에 온다

const env = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
const KEY = env.match(/LLM_API_KEY\s*=\s*(\S+)/)[1];
const BASE = (env.match(/LLM_BASE_URL\s*=\s*(\S+)/) || [, "http://172.21.135.113:4000/v1"])[1];

global.window = {};
new Function("window", fs.readFileSync(path.join(ROOT, "data/packs-fineract.js"), "utf8"))(global.window);
const PACKS = global.window.RENDER_PACKS;
const Agent = require(path.join(ROOT, "js/agent-pack.js"));
const snap = JSON.parse(fs.readFileSync(path.join(ROOT, SNAP), "utf8"));

const SYSTEM = `너는 시맨틱 레이어 산출물의 심사관이다. 컬럼 하나에 대해 [재료]와 그 재료로 만들어진 [산출]을 받아, 산출이 실제로 쓸 만한지 판정한다.

산출을 소비하는 쪽은 NL2SQL 에이전트다. 사용자의 자연어 질문을 SQL 로 바꾸면서 슬롯을 검증 없이 그대로 쓴다 — capability 로 컬럼을 SQL 의 어느 자리에 넣을지 정하고, codedict 로 "학생 고객"을 WHERE ...=19 로 바꾸고, description 으로 비슷한 컬럼 중 하나를 고른다. 그리고 사람 검수자가 description 과 codedict 를 읽는다.

여섯 축으로 본다. 각 축은 ok(문제 없음) 또는 bad(문제 있음)이고, bad 면 근거를 재료나 산출에서 그대로 인용한다.

1. grounded — description 과 review_note 의 단정이 재료로 뒷받침되는가.
   재료에 없는 사실을 단정하면 bad. 재료로 확인되는 것에서 자연스럽게 따라 나오는
   업무적 해석은 ok 다(코드에 "고객분류가 우대금리 속성"이라 적혀 있으면 "분류에 따라
   차등 금리가 적용될 수 있다"는 ok). "확인되지 않았다"고 밝힌 추정도 ok 다.

2. citation — thinking 이 근거로 든 것이 재료 안에 실제로 있는가.
   "closure 의 X 정의에서 확인했다", "리포트 SQL 에서 사용됨을 확인했다" 같은 인용이
   재료에서 찾아지지 않으면 bad. 이것이 가장 위험한 결함이다 — 재료가 빈 자리를
   모델이 자기 지식으로 메우고, 메운 것을 재료에서 봤다고 보고하는 것이기 때문이다.
   인용 없이 이름·값 분포만 근거로 든 것은 bad 가 아니다.

3. capability — 이 컬럼을 SQL 의 어느 자리에 쓰는가가 맞게 정해졌는가.
   entity(JOIN 키·행 특정) / dimension_categorical(GROUP BY 축·범주 필터) /
   dimension_time(기간 필터·시계열) / measure(집계 함수 안) /
   attribute(사람이 읽을 자유 텍스트, 부분일치 검색) / null.
   둘 다 정당한 경계 사례는 ok 다. 산출의 다른 슬롯이나 description 이 스스로
   반박하면 bad(예: description 은 "횟수를 나타내는 정수"인데 capability 가
   dimension_categorical). 수치인데 attribute 면 bad 다.

4. labels — codedict 의 라벨이 정확한가. 원문 라벨이 재료에 있으면 번역이 맞는지
   본다(Salaried→임금소득자 ok, Student→학생 ok). 뜻이 어긋나거나 지어낸 라벨은 bad.
   codedict 가 비어 있으면 ok(이 축은 해당 없음).

5. informative — description 이 컬럼 이름을 풀어 쓴 것 이상인가.
   "고객의 생년월일을 저장한다"처럼 이름만 보면 알 수 있는 말뿐이면 bad.
   비슷한 컬럼과의 구분, 값의 계보, 채워지는 조건, 주의점 중 하나라도 있으면 ok.
   담을 사실이 정말 없는 평범한 컬럼은 ok 로 둔다 — 없는 것을 지어내는 것보다 낫다.

6. wellformed — 한국어 문장이 말이 되는가. 비문, 뜻이 통하지 않는 구절,
   같은 문단 안의 자기모순, 잘못된 음차(GLIM 을 "글리머"로 옮기는 것), 다른 언어
   낱말 혼입이 있으면 bad.

아래는 실제로 걸러야 하는 것들이다. 이만큼은 반드시 bad 로 잡아라.

  citation — thinking: "closure 의 서비스 메서드 incrementChildAccountCount 를 통해 확정했다"
             → 재료의 정의·사용처 어디에도 그 메서드가 없다. bad.
  capability — description: "주기의 횟수를 나타내는 정수 값이다" / capability: dimension_categorical
             → 산출이 스스로를 반박한다. 횟수는 범주 축이 아니다. bad.
  wellformed — description: "그룹 대출 개별 모니터링(Glim) 계좌를 식별한다. 글리머(GLIM) 접두사와 …"
             → 같은 문단에서 GLIM 을 두 가지로 옮겼고 "글리머"는 지어낸 음차다. bad.
  wellformed — description: "사원 번호가 아닌 경우를 제외하면 조직 관리 시스템의 고유번호를 참조한다"
             → 뜻이 통하지 않는 비문이다. bad.
  grounded  — aggregation: additive="no" 인데 suggested 에 "SUM" 이 있다
             → 합이 무의미하다면서 합을 제안한다. 산출 안의 모순이므로 bad.

판정은 근거를 대야 한다. ok 든 bad 든 why 에 **무엇을 확인했는지** 한 줄로 적는다.
"문제 없음"처럼 확인 내용이 없는 why 는 판정하지 않은 것과 같다.
축을 훑고 전부 ok 를 찍는 것이 가장 나쁜 심사다 — 여섯 축을 각각 따로 확인하라.

JSON 하나로만 답한다. 마크다운·펜스 금지.
{"grounded":{"v":"ok","why":"채워짐 조건과 PII 분류가 재료의 프로파일·코드와 일치"},"citation":{"v":"ok","why":"인용한 Client.java 의 필드 선언이 재료에 있음"},"capability":{"v":"bad","why":"description 은 '횟수를 나타내는 정수'인데 capability 가 dimension_categorical"},"labels":{"v":"ok","why":"codedict 비어 있어 해당 없음"},"informative":{"v":"ok","why":"형제 컬럼과의 구분을 담음"},"wellformed":{"v":"ok","why":"비문·혼입 없음"}}`;

let calls = 0, inTok = 0, outTok = 0;
async function callModel(user) {
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch(BASE + "/chat/completions", { method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + KEY },
        // _high 계열은 추론에 토큰을 쓴다. 1200 으로 잡았더니 20건 중 8건이
        // 추론만 하다 끝나 content 가 빈 문자열로 왔다.
        body: JSON.stringify({ model: MODEL, max_tokens: 3000,
          messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }] }) });
      if (r.status === 429 || r.status >= 500) { await new Promise((s) => setTimeout(s, 1500 * (a + 1))); continue; }
      const body = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status} ${body.slice(0, 140)}`);
      const d = JSON.parse(body), u = d.usage || {};
      calls++; inTok += u.prompt_tokens || 0; outTok += u.completion_tokens || 0;
      let t = (d.choices[0].message || {}).content;
      if (Array.isArray(t)) t = t.map((p) => p.text || p).join("");
      return String(t || "");
    } catch (e) { if (a === 2) throw e; await new Promise((s) => setTimeout(s, 1200)); }
  }
}

const AXES = ["grounded", "citation", "capability", "labels", "informative", "wellformed"];

(async () => {
  let cids = Object.keys(snap.results || {}).filter((c) => snap.results[c].answer && PACKS[c]);
  if (ONLY) {
    const want = new Set(fs.readFileSync(path.join(ROOT, ONLY), "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    cids = cids.filter((c) => want.has(c));
  }
  console.log(`심사관 ${MODEL} · 컬럼 ${cids.length} · 동시 ${CONC}`);
  const out = {};
  let done = 0, failed = 0, perr = 0;
  const t0 = Date.now();
  const queue = cids.slice();
  async function worker() {
    while (queue.length) {
      const cid = queue.shift();
      try {
        const pack = Agent.renderPack(PACKS[cid]).slice(0, PACK_CAP);
        const ans = JSON.stringify(snap.results[cid].answer, null, 1);
        const raw = await callModel(`[재료]\n${pack}\n\n[산출]\n${ans}`);
        const p = Agent.parseAnswer(raw);
        if (!p.ok) { perr++; out[cid] = { error: raw ? "parse" : "empty", raw: String(raw).slice(0, 300) }; }
        else out[cid] = p.value;
      } catch (e) { failed++; out[cid] = { error: String(e.message).slice(0, 200) }; }
      if (++done % 50 === 0)
        console.log(`  ${done}/${cids.length} · ${((Date.now() - t0) / 1000 / 60).toFixed(1)}분 · 실패 ${failed} · parse ${perr}`);
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));

  const tally = {};
  for (const a of AXES) tally[a] = { ok: 0, bad: 0, "?": 0 };
  for (const v of Object.values(out))
    for (const a of AXES) {
      const x = ((v || {})[a] || {}).v;
      tally[a][x === "ok" ? "ok" : x === "bad" ? "bad" : "?"]++;
    }
  console.log(`\n완료 ${done} · 실패 ${failed} · parse_error ${perr} · ${((Date.now() - t0) / 1000 / 60).toFixed(1)}분`);
  console.log(`호출 ${calls} · in ${inTok.toLocaleString()} / out ${outTok.toLocaleString()} tok\n`);
  console.log("축별 판정 (bad = 문제 있음)");
  for (const a of AXES)
    console.log(`  ${a.padEnd(13)} bad ${String(tally[a].bad).padStart(4)}   ok ${String(tally[a].ok).padStart(4)}   미판정 ${tally[a]["?"]}`);
  const anyBad = Object.entries(out).filter(([, v]) => AXES.some((a) => ((v || {})[a] || {}).v === "bad"));
  console.log(`\n한 축이라도 bad 인 컬럼: ${anyBad.length}/${done}`);

  if (OUT) {
    fs.writeFileSync(path.join(ROOT, OUT), JSON.stringify({ snapshot: SNAP, judge: MODEL, tally, verdicts: out }, null, 1));
    console.log(`저장: ${OUT}`);
  }
})().catch((e) => { console.error("FATAL:", e.message); process.exitCode = 1; });
