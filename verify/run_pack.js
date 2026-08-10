// ============================================================
// verify/run_pack.js — 팩 단일 호출 584컬럼 헤드리스 실행 → 스냅샷 저장.
//
//   node verify/run_pack.js --out verify/audit/<파일>.json [--limit N] [--conc 6]
//
// A/B/C 비교의 C(신 재료 + 단일 호출)를 만든다. run_agentic.js와 산출 형식이 같아
// verify/baseline_check.js로 같은 자로 잴 수 있다.
// 프롬프트는 prompt-pack-v1을 쓴다 — 도구가 없는 경로이므로 v3는 맞지 않는다.
// ============================================================
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "..");

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf("--" + k); return i >= 0 ? argv[i + 1] : d; };
const MODEL = arg("model", "Qwen/Qwen3.5-122B-A10B-FP8_no_think");
const OUT = arg("out", "");
const LIMIT = +arg("limit", 0);
const CONC = +arg("conc", 6);

const env = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
const KEY = env.match(/LLM_API_KEY\s*=\s*(\S+)/)[1];
const BASE = (env.match(/LLM_BASE_URL\s*=\s*(\S+)/) || [, "http://172.21.135.113:4000/v1"])[1];

global.window = {};
new Function("window", fs.readFileSync(path.join(ROOT, arg("packs", "data/packs-fineract.js")), "utf8"))(global.window);
const PACKS = global.window.RENDER_PACKS;
const Agent = require(path.join(ROOT, "js/agent-pack.js"));
const PROMPT = arg("prompt", "v2");           // v1 은 C 실행 재현용으로 남겨둔다
const SYSTEM = require(path.join(ROOT, `js/prompt-pack-${PROMPT}.js`)).PACK;

// Qwen 산출에 한자가 섞인다 — 584 실측에서 25건이었다("연名义 금리", "미放款 상태",
// "금액(金钱)"). 프롬프트에 "한국어로 쓴다"가 이미 있는데도 새므로 규약으로는 못 막는다.
// 한글은 U+AC00~D7AF 로 별개 블록이고 코드 식별자는 라틴 문자이므로, 한중일 통합한자가
// 산출 문장에 있으면 예외 없이 오염이다. 값싸게 한 번 더 부른다.
const CJK = /[一-鿿㐀-䶿]/;
function hasCJK(a) {
  return !!a && [a.description, a.review_note, a.thinking].some((s) => CJK.test(String(s || "")));
}
const RETRY_NUDGE = "\n\n[재확인] 직전 답에 한국어가 아닌 한자가 섞였다. " +
  "description·review_note·thinking 을 순 한국어로만 다시 쓴다. 한자·중국어 낱말을 쓰지 않는다.";

let calls = 0, inTok = 0, outTok = 0, trunc = 0;
async function callModel({ system, user }) {
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch(BASE + "/chat/completions", { method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + KEY },
        body: JSON.stringify({ model: MODEL, max_tokens: 3000,
          messages: [{ role: "system", content: system }, { role: "user", content: user }] }) });
      if (r.status === 429 || r.status >= 500) { await new Promise((s) => setTimeout(s, 1200 * (a + 1))); continue; }
      const body = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status} ${body.slice(0, 160)}`);
      const d = JSON.parse(body), u = d.usage || {}, c = d.choices[0];
      calls++; inTok += u.prompt_tokens || 0; outTok += u.completion_tokens || 0;
      if (c.finish_reason === "length") trunc++;
      let t = (c.message || {}).content;
      if (Array.isArray(t)) t = t.map((p) => p.text || p).join("");
      return String(t || "");
    } catch (e) { if (a === 2) throw e; await new Promise((s) => setTimeout(s, 1000)); }
  }
}

(async () => {
  let cids = Object.keys(PACKS);
  // --tables 로 테이블을 좁힌다. 슬라이스를 넓혔을 때 신규 컬럼만 돌리기 위한 것이다 —
  // 동결된 기존 산출을 다시 만들 이유가 없고, 재실행하면 그 자체가 기준선 변경이 된다
  // (2026-08-10 차원 테이블 편입: m_office·m_product_loan·m_staff 95컬럼).
  const ONLY_TABLES = arg("tables", "");
  if (ONLY_TABLES) {
    const want = new Set(ONLY_TABLES.split(",").map((s) => s.trim()).filter(Boolean));
    cids = cids.filter((c) => want.has(c.split(".")[0]));
  }
  if (LIMIT) cids = cids.slice(0, LIMIT);
  console.log(`model ${MODEL} · prompt ${PROMPT} · 컬럼 ${cids.length} · 동시 ${CONC}`);
  const results = {};
  let done = 0, failed = 0, perr = 0, cjkRetry = 0, cjkLeft = 0;
  const t0 = Date.now();
  const queue = cids.slice();
  async function worker() {
    while (queue.length) {
      const cid = queue.shift();
      try {
        let out = await Agent.run(cid, { packs: PACKS, callModel, system: SYSTEM, onStep: () => {} });
        if (hasCJK(out.answer)) {
          cjkRetry++;
          const retry = await Agent.run(cid, { packs: PACKS, callModel,
            system: SYSTEM + RETRY_NUDGE, onStep: () => {} });
          if (retry.answer && !hasCJK(retry.answer)) out = retry;
          else cjkLeft++;
        }
        if (out.error) perr++;
        results[cid] = { trace: out.trace, answer: out.answer };
      } catch (e) {
        failed++;
        results[cid] = { trace: [{ kind: "error", message: String(e.message).slice(0, 300) }], answer: null };
      }
      if (++done % 25 === 0)
        console.log(`  ${done}/${cids.length} · ${((Date.now() - t0) / 1000 / 60).toFixed(1)}분 · 실패 ${failed} · parse_error ${perr}`);
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));

  const snap = { version: 1, kind: "render", mode: "v3", model: MODEL,
    prompt_id: "pack_" + PROMPT, created: new Date().toISOString(), results };
  if (OUT) {
    fs.writeFileSync(path.join(ROOT, OUT), JSON.stringify(snap));
    console.log(`\n저장: ${OUT} (${(fs.statSync(path.join(ROOT, OUT)).size / 1048576).toFixed(1)}MB)`);
  }
  const answered = Object.values(results).filter((r) => r.answer).length;
  console.log(`\n완료 ${done} · 답변 ${answered} · 실패 ${failed} · parse_error ${perr} · ${((Date.now() - t0) / 1000 / 60).toFixed(1)}분`);
  console.log(`한자 혼입 재호출 ${cjkRetry} (재호출 후에도 남음 ${cjkLeft})`);
  console.log(`모델 호출 ${calls} (컬럼당 ${(calls / done).toFixed(2)}) · in ${inTok.toLocaleString()} / out ${outTok.toLocaleString()} tok · 잘림 ${trunc}`);
})().catch((e) => { console.error("FATAL:", e.message); process.exitCode = 1; });
