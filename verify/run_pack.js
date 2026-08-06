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
new Function("window", fs.readFileSync(path.join(ROOT, "data/packs-fineract.js"), "utf8"))(global.window);
const PACKS = global.window.RENDER_PACKS;
const Agent = require(path.join(ROOT, "js/agent-pack.js"));
const SYSTEM = require(path.join(ROOT, "js/prompt-pack-v1.js")).PACK;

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
  if (LIMIT) cids = cids.slice(0, LIMIT);
  console.log(`model ${MODEL} · 컬럼 ${cids.length} · 동시 ${CONC}`);
  const results = {};
  let done = 0, failed = 0, perr = 0;
  const t0 = Date.now();
  const queue = cids.slice();
  async function worker() {
    while (queue.length) {
      const cid = queue.shift();
      try {
        const out = await Agent.run(cid, { packs: PACKS, callModel, system: SYSTEM, onStep: () => {} });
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
    prompt_id: "pack_v1", created: new Date().toISOString(), results };
  if (OUT) {
    fs.writeFileSync(path.join(ROOT, OUT), JSON.stringify(snap));
    console.log(`\n저장: ${OUT} (${(fs.statSync(path.join(ROOT, OUT)).size / 1048576).toFixed(1)}MB)`);
  }
  const answered = Object.values(results).filter((r) => r.answer).length;
  console.log(`\n완료 ${done} · 답변 ${answered} · 실패 ${failed} · parse_error ${perr} · ${((Date.now() - t0) / 1000 / 60).toFixed(1)}분`);
  console.log(`모델 호출 ${calls} (컬럼당 ${(calls / done).toFixed(2)}) · in ${inTok.toLocaleString()} / out ${outTok.toLocaleString()} tok · 잘림 ${trunc}`);
})().catch((e) => { console.error("FATAL:", e.message); process.exitCode = 1; });
