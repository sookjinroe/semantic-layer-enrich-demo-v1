// ============================================================
// verify/run_agentic.js — 에이전틱 경로 584컬럼 헤드리스 실행 → 스냅샷 저장.
//
//   node verify/run_agentic.js --out verify/audit/<파일>.json [--limit N] [--conc 6]
//   node verify/run_agentic.js --model deepseek-ai/DeepSeek-V4-Flash_no_think
//
// A/B/C 비교의 B(신 재료 + 에이전틱)를 만드는 도구다. verify/record_snapshot.js는
// mock 데이터셋 전용이라 fineract 584를 돌릴 수 없어 따로 둔다.
// 산출은 render 스냅샷 형식이므로 verify/baseline_check.js로 바로 잴 수 있다.
//
// 프롬프트는 prompt-v3(BALANCED)를 쓴다 — A와 같은 프롬프트여야 "재료 차이"만 남는다.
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
for (const f of ["data/signal-store-fineract.js", "data/corpus-index-fineract.js"])
  new Function("window", fs.readFileSync(path.join(ROOT, f), "utf8"))(global.window);
const store = global.window.SIGNAL_STORE, corpus = global.window.CORPUS;
const Agent = require(path.join(ROOT, "js/agent.js"));
const SYSTEM = require(path.join(ROOT, "js/prompt-v3.js")).BALANCED;

let calls = 0, inTok = 0, outTok = 0, trunc = 0;
function flat(u) {
  if (typeof u === "string") return u;
  if (Array.isArray(u)) return u.map((b) => (typeof b === "string" ? b : (b && b.text) || "")).join("\n");
  return String(u == null ? "" : u);
}
async function callModel({ system, user }) {
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch(BASE + "/chat/completions", { method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + KEY },
        body: JSON.stringify({ model: MODEL, max_tokens: 3000,
          messages: [{ role: "system", content: system }, { role: "user", content: flat(user) }] }) });
      if (r.status === 429 || r.status >= 500) { await new Promise((s) => setTimeout(s, 1200 * (a + 1))); continue; }
      const body = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status} ${body.slice(0, 160)}`);
      const d = JSON.parse(body), u = d.usage || {}, c = d.choices[0];
      calls++; inTok += u.prompt_tokens || 0; outTok += u.completion_tokens || 0;
      if (c.finish_reason === "length") trunc++;
      let t = (c.message || {}).content;
      if (Array.isArray(t)) t = t.map((p) => p.text || p).join("");
      return String(t || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    } catch (e) { if (a === 2) throw e; await new Promise((s) => setTimeout(s, 1000)); }
  }
}

(async () => {
  let cids = Object.keys(store.columns);
  if (LIMIT) cids = cids.slice(0, LIMIT);
  console.log(`model ${MODEL} · 컬럼 ${cids.length} · 동시 ${CONC}`);
  const results = {};
  let done = 0, failed = 0;
  const t0 = Date.now();
  const queue = cids.slice();
  async function worker() {
    while (queue.length) {
      const cid = queue.shift();
      try {
        const out = await Agent.run(cid, { store, corpus, system: SYSTEM, callModel, onStep: () => {} });
        results[cid] = { trace: out.trace, answer: out.answer };
      } catch (e) {
        failed++;
        results[cid] = { trace: [{ kind: "error", message: String(e.message).slice(0, 300) }], answer: null };
      }
      if (++done % 25 === 0)
        console.log(`  ${done}/${cids.length} · ${((Date.now() - t0) / 1000 / 60).toFixed(1)}분 · 호출 ${calls} · 실패 ${failed}`);
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));

  const snap = { version: 1, kind: "render", mode: "v3", model: MODEL,
    prompt_id: "balanced_v3", created: new Date().toISOString(), results };
  if (OUT) {
    fs.writeFileSync(path.join(ROOT, OUT), JSON.stringify(snap));
    console.log(`\n저장: ${OUT} (${(fs.statSync(path.join(ROOT, OUT)).size / 1048576).toFixed(1)}MB)`);
  }
  const answered = Object.values(results).filter((r) => r.answer).length;
  console.log(`\n완료 ${done} · 답변 ${answered} · 실패 ${failed} · ${((Date.now() - t0) / 1000 / 60).toFixed(1)}분`);
  console.log(`모델 호출 ${calls} · in ${inTok.toLocaleString()} / out ${outTok.toLocaleString()} tok · 잘림 ${trunc}`);
})().catch((e) => { console.error("FATAL:", e.message); process.exitCode = 1; });
