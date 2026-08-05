// verify/gateway_test.js — 사내 LLM 게이트웨이 연결 스모크. 브라우저 없이 먼저 확인한다.
//   node verify/gateway_test.js                 (.env에서 키를 읽고 기본 모델로)
//   node verify/gateway_test.js <모델ID> [...]  (모델 지정 · 여러 개면 비교)
//   node verify/gateway_test.js --all           (채팅 모델 전수 비교)
//
// 확인 항목: /models 인증 · 채팅 모델 판별 · 왕복 · 이 앱의 JSON 계약 준수 여부.
// 판별 규칙은 js/live-api.js와 같게 유지할 것.
const fs = require("fs"), path = require("path");

const NON_CHAT_MODES = new Set(["embedding", "rerank", "moderation", "image_generation",
                                "audio_transcription", "audio_speech"]);
const NON_CHAT_NAME = /(^|\/)(bge|e5|gte)[-_]|embed|rerank|^all-proxy-models$/i;
const PREFERRED = ["deepseek-ai/DeepSeek-V4-Flash_no_think",
                   "Qwen/Qwen3.6-27B_no_think",
                   "Qwen/Qwen3.5-122B-A10B-FP8_no_think"];

function fromEnvFile() {
  try {
    const t = fs.readFileSync(path.join(__dirname, "..", ".env"), "utf8");
    const g = (re) => { const m = t.match(re); return m && m[1]; };
    return { key: g(/^\s*(?:LLM_API_KEY|ANTHROPIC_API_KEY)\s*=\s*["']?([^\s"'#]+)/m),
             base: g(/^\s*LLM_BASE_URL\s*=\s*["']?([^\s"'#]+)/m) };
  } catch (e) { return {}; }
}

// 이 앱의 실제 계약과 같은 모양 — 에이전트는 매 턴 JSON 하나만 낸다(agent.js가 파싱).
const SYS = `너는 컬럼의 의미를 조사하는 에이전트다. 매 턴 JSON 하나만 출력한다. 마크다운·산문 금지.
형식: {"op":"peek_orm","args":{"column":"..."}} 또는 {"done":true,"meaning":"...","confidence":"high"}`;
const USR = `[대상 컬럼] LOAN_STAT_CD\n[남은 횟수] 5\n\nJSON 하나로 답하라.`;

(async () => {
  const env = fromEnvFile();
  const BASE = (process.env.LLM_BASE_URL || env.base || "http://172.21.135.113:4000/v1").replace(/\/+$/, "");
  const KEY = process.env.LLM_API_KEY || env.key;
  if (!KEY) { console.error("✗ 키 없음 — .env에 LLM_API_KEY를 넣거나 환경변수로 전달하세요."); process.exitCode = 1; return; }
  const H = { "Content-Type": "application/json", Authorization: "Bearer " + KEY };
  console.log("base:", BASE);

  let chat = [], skipped = [];
  try {
    let entries = null;
    try {
      const r = await fetch(BASE + "/model/info", { headers: H });
      if (r.ok) entries = ((await r.json()).data || [])
        .map((m) => ({ id: m.model_name, mode: (m.model_info || {}).mode })).filter((m) => m.id);
    } catch (e) {}
    if (!entries || !entries.length) {
      const r = await fetch(BASE + "/models", { headers: H });
      const body = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status} ${body.slice(0, 300)}`);
      entries = (JSON.parse(body).data || []).map((m) => ({ id: m.id })).filter((m) => m.id);
    }
    for (const m of entries) {
      const bad = (m.mode && NON_CHAT_MODES.has(String(m.mode).toLowerCase())) || NON_CHAT_NAME.test(m.id);
      (bad ? skipped : chat).push(m.id);
    }
    chat.sort(); skipped.sort();
    console.log(`✓ 모델 ${chat.length + skipped.length}개 — 채팅 ${chat.length} · 제외 ${skipped.length}`);
    if (skipped.length) console.log("  제외: " + skipped.join(", "));
  } catch (e) { console.error("✗ 모델 목록 실패:", e.message); process.exitCode = 1; return; }

  const args = process.argv.slice(2);
  const targets = args[0] === "--all" ? chat
                : args.length ? args
                : [PREFERRED.find((p) => chat.includes(p)) || chat[0]];
  if (!targets[0]) { console.error("✗ 사용할 채팅 모델이 없습니다."); process.exitCode = 1; return; }

  console.log("");
  const pad = (s, n) => String(s).padEnd(n);
  console.log(pad("model", 40) + pad("ms", 7) + pad("raw", 5) + pad("복구", 6) + pad("think", 7) + "응답");
  let anyFail = false;
  const rows = await Promise.all(targets.map(async (model) => {
    const t0 = Date.now();
    try {
      const r = await fetch(BASE + "/chat/completions", {
        method: "POST", headers: H,
        body: JSON.stringify({ model, max_tokens: 1000,
          messages: [{ role: "system", content: SYS }, { role: "user", content: USR }] }),
      });
      const body = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status} ${body.replace(/\s+/g, " ").slice(0, 120)}`);
      const data = JSON.parse(body);
      const choice = (data.choices || [])[0] || {};
      let text = (choice.message || {}).content;
      if (Array.isArray(text)) text = text.map((p) => (typeof p === "string" ? p : p.text || "")).join("");
      text = String(text || "");
      const think = /<think>/i.test(text);
      // js/live-api.js의 정리 순서와 동일
      const clean = text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/<\/?think>/gi, "")
                        .replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
      const okj = (s) => { try { JSON.parse(s); return true; } catch (e) { return false; } };
      const raw = okj(text.trim()), rec = okj(clean);
      if (!rec) anyFail = true;
      return { model, ms: Date.now() - t0, raw, rec, think, fin: choice.finish_reason,
               note: clean.replace(/\s+/g, " ").slice(0, 55) };
    } catch (e) { anyFail = true; return { model, ms: Date.now() - t0, err: e.message }; }
  }));
  for (const r of rows) {
    if (r.err) { console.log(pad(r.model, 40) + pad(r.ms, 7) + "✗ " + r.err); continue; }
    console.log(pad(r.model, 40) + pad(r.ms, 7) + pad(r.raw ? "✓" : "✗", 5) +
                pad(r.rec ? "✓" : "✗", 6) + pad(r.think ? "YES" : "-", 7) + r.note);
    if (r.fin === "length") console.log("  △ finish_reason=length — max_tokens 상향 필요");
  }
  console.log("\nraw=응답이 그대로 JSON · 복구=live-api.js 정리 후 JSON (agent.js가 파싱 가능)");
  if (anyFail) { console.log("✗ 실패한 모델이 있습니다."); process.exitCode = 1; }
  else console.log("✓ 전부 통과");
})();
