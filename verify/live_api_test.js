// verify/live_api_test.js — 사내 게이트웨이 어댑터 회귀. 네트워크 불필요(fetch 스텁).
//   node verify/live_api_test.js
// 지키는 계약: /chat/completions · Bearer · system=messages[0] · 원문 텍스트 반환 ·
//   content 블록 배열 평탄화(agent.js의 userBlocks 무접촉) · 채팅 모델 판별 ·
//   <think> 제거 · 400 비재시도 · 에러 본문 보존.
const fs = require("fs"), vm = require("vm"), path = require("path");
let pass = 0, fail = 0;
const ok = (n, c, d) => { c ? (pass++, console.log("  ok  " + n)) : (fail++, console.log("  FAIL " + n + (d ? " — " + d : ""))); };
const SRC = fs.readFileSync(path.join(__dirname, "..", "js", "live-api.js"), "utf8");

function load(opts = {}) {
  const store = {}, calls = [];
  const ctx = {
    console, setTimeout, clearTimeout, AbortController,
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => (store[k] = String(v)) },
    location: { hostname: "localhost" },
    fetch: async (url, init) => {
      if (url === ".env") return { ok: false, status: 404, text: async () => "" };
      calls.push({ url, init: init || { headers: {} } });
      return opts.handler(url, init);
    },
  };
  ctx.window = ctx; ctx.self = ctx;
  Object.assign(ctx, opts.config || {});
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { api: ctx.RenderAPI, calls, store };
}
const json = (o) => ({ ok: true, status: 200, text: async () => JSON.stringify(o), json: async () => o });
// 실제 게이트웨이 응답 형태 (2026-08-04 실측): 임베딩·리랭커가 섞이고 mode는 일부만 표기.
const INFO = json({ data: [
  { model_name: "zeta-chat", model_info: {} },
  { model_name: "BAAI/bge-m3", model_info: { mode: "embedding" } },
  { model_name: "BAAI/bge-reranker-v2-m3", model_info: {} },
  { model_name: "alpha-chat", model_info: {} },
  { model_name: "deepseek-ai/DeepSeek-V4-Flash_no_think", model_info: {} },
] });
const MODELS_EP = json({ data: [{ id: "zeta-chat" }, { id: "alpha-chat" }, { id: "all-proxy-models" }] });
const chat = (content, extra = {}) => ({ ok: true, status: 200, text: async () => "",
  json: async () => ({ choices: [{ message: { content }, finish_reason: extra.finish || "stop" }], usage: {} }) });
const isList = (u) => /\/(model\/info|models)$/.test(u);
const route = (c) => async (u) => (u.endsWith("/model/info") ? INFO : u.endsWith("/models") ? MODELS_EP : c);

(async () => {
console.log("\n[1] 모델 목록 — 채팅 모델만 · 선호 기본값");
{ const { api, calls } = load({ handler: route(chat("{}")) });
  await api.modelsReady;
  ok("/model/info 먼저 호출", calls[0].url.endsWith("/v1/model/info"), calls[0].url);
  const ids = api.getModels().map((m) => m.id);
  ok("임베딩 제외", !ids.includes("BAAI/bge-m3"), ids.join(","));
  ok("리랭커 제외(이름 기준)", !ids.includes("BAAI/bge-reranker-v2-m3"));
  ok("선호 모델을 기본으로", api.getModel() === "deepseek-ai/DeepSeek-V4-Flash_no_think", api.getModel());
  api.setModel("zeta-chat"); ok("선택 유지", api.getModel() === "zeta-chat");
}
{ const { api } = load({ handler: async (u) => u.endsWith("/model/info") ? { ok: false, status: 404, text: async () => "x" }
                                             : u.endsWith("/models") ? MODELS_EP : chat("{}") });
  await api.modelsReady;
  const ids = api.getModels().map((m) => m.id);
  ok("/models 폴백", ids.includes("alpha-chat") && ids.includes("zeta-chat"), ids.join(","));
  ok("메타 그룹 제외", !ids.includes("all-proxy-models"));
}

console.log("\n[2] 요청 형태 — OpenAI 호환 계약");
{ const { api, calls } = load({ config: { LLM_API_KEY: "testkey" }, handler: route(chat('{"op":"x"}')) });
  await api.modelsReady;
  const out = await api.callModel({ system: "SYS", user: "USR" });
  const c = calls[calls.length - 1], b = JSON.parse(c.init.body);
  ok("엔드포인트 /chat/completions", c.url.endsWith("/v1/chat/completions"), c.url);
  ok("Authorization: Bearer", c.init.headers.Authorization === "Bearer testkey");
  ok("anthropic 헤더 제거", !Object.keys(c.init.headers).some((h) => /anthropic/i.test(h)));
  ok("system이 messages[0]", b.messages[0].role === "system" && b.messages[0].content === "SYS");
  ok("user가 messages[1]", b.messages[1].role === "user" && b.messages[1].content === "USR");
  ok("max_tokens 기본 4000", b.max_tokens === 4000, String(b.max_tokens));
  ok("원문 텍스트 반환(파싱은 agent.js)", out === '{"op":"x"}', JSON.stringify(out));
}

console.log("\n[3] content 블록 배열 평탄화 — agent.js userBlocks 무접촉");
{ const { api, calls } = load({ config: { LLM_API_KEY: "k" }, handler: route(chat("ok")) });
  await api.modelsReady;
  // agent.js·mapper-agent.js가 실제로 주는 형태
  const blocks = [{ type: "text", text: "머리", cache_control: { type: "ephemeral" } },
                  { type: "text", text: "꼬리" }];
  await api.callModel({ system: "S", user: blocks });
  const b = JSON.parse(calls[calls.length - 1].init.body);
  ok("블록 배열이 문자열로 합쳐짐", b.messages[1].content === "머리\n꼬리", JSON.stringify(b.messages[1].content));
  ok("cache_control이 본문에 새지 않음", !JSON.stringify(b).includes("cache_control"));
}

console.log("\n[4] 설정 오버라이드");
{ const { api, calls } = load({ config: { LLM_API_KEY: "k", LLM_MAX_TOKENS: 8000,
    LLM_MAX_TOKENS_FIELD: "max_completion_tokens", LLM_EXTRA_BODY: { temperature: 0 } },
    handler: route(chat("ok")) });
  await api.modelsReady; await api.callModel({ system: "S", user: "U" });
  const b = JSON.parse(calls[calls.length - 1].init.body);
  ok("max_completion_tokens=8000", b.max_completion_tokens === 8000 && b.max_tokens === undefined);
  ok("extra body 병합", b.temperature === 0);
}

console.log("\n[5] 응답 정리");
{ const { api } = load({ config: { LLM_API_KEY: "k" }, handler: route(chat('<think>고민</think>{"op":"x"}')) });
  await api.modelsReady;
  ok("<think> 제거", (await api.callModel({ system: "S", user: "U" })) === '{"op":"x"}');
}
{ const { api } = load({ config: { LLM_API_KEY: "k" }, handler: route(chat([{ type: "text", text: "조각1" }, { type: "text", text: "조각2" }])) });
  await api.modelsReady;
  ok("응답 content 배열 형태", (await api.callModel({ system: "S", user: "U" })) === "조각1조각2");
}
{ const { api } = load({ config: { LLM_API_KEY: "k" }, handler: route(chat("")) });
  await api.modelsReady;
  let msg = ""; try { await api.callModel({ system: "S", user: "U" }); } catch (e) { msg = e.message; }
  ok("빈 응답은 오류", /빈 응답/.test(msg), msg);
}

console.log("\n[6] 오류 처리");
{ let n = 0;
  const { api } = load({ config: { LLM_API_KEY: "k" },
    handler: async (u) => isList(u) ? (u.endsWith("/model/info") ? INFO : MODELS_EP)
                        : (n++, { ok: false, status: 400, text: async () => '{"error":"model not found"}' }) });
  await api.modelsReady;
  let msg = ""; try { await api.callModel({ system: "S", user: "U" }); } catch (e) { msg = e.message; }
  ok("400은 재시도 안 함", n === 1, "호출 " + n + "회");
  ok("에러 본문 보존", /model not found/.test(msg), msg);
}
{ let n = 0;
  const { api } = load({ config: { LLM_API_KEY: "k" },
    handler: async (u) => isList(u) ? (u.endsWith("/model/info") ? INFO : MODELS_EP)
                        : (n++, { ok: false, status: 500, text: async () => "boom" }) });
  await api.modelsReady;
  try { await api.callModel({ system: "S", user: "U" }); } catch (e) {}
  ok("500은 3회 재시도", n === 3, "호출 " + n + "회");
}
{ const { api } = load({ config: { LLM_API_KEY: "k" },
    handler: async (u) => isList(u) ? { ok: false, status: 401, text: async () => "no key" } : chat("ok") });
  await api.modelsReady;
  ok("모델 목록 실패 노출", /401/.test(api.getModelsError() || ""), api.getModelsError());
  let msg = ""; try { await api.callModel({ system: "S", user: "U" }); } catch (e) { msg = e.message; }
  ok("모델 없으면 명확히 실패", /모델이 선택되지 않았/.test(msg), msg);
}

console.log("\n[7] 키 경로");
{ const { api, store } = load({ handler: route(chat("ok")) });
  await api.modelsReady;
  api.setKey("from-ui");
  ok("localStorage 저장", store.llm_api_key === "from-ui");
  ok("getKey", api.getKey() === "from-ui");
}

console.log(`\n${fail ? "✗" : "✓"} pass ${pass} · fail ${fail}`);
process.exitCode = fail ? 1 : 0;
})();
