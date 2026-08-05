// ============================================================
// live-api.js — 모델 호출 래퍼 (NL2SQL-Agent 인터페이스 정렬).
//   callModel({system,user}, {onRetry}) → 모델 원문 텍스트 (agent.js 가 파싱).
//   window.RenderAPI 로 노출.
//
// 2026-08-05 사내 LLM 게이트웨이(OpenAI 호환)로 이관.
//   엔드포인트: {BASE}/chat/completions · 인증: Authorization: Bearer
//   system은 messages[0](role:"system"), 응답 본문은 choices[0].message.content.
//
//   user는 여전히 문자열 또는 content 블록 배열을 받는다 — agent.js·mapper-agent.js의
//   userBlocks()를 건드리지 않기 위해서다. 블록 배열이 오면 여기서 텍스트로 합친다.
//   Anthropic의 cache_control(명시적 프롬프트 캐싱)은 OpenAI 포맷에 없어 소실되지만,
//   userBlocks의 "블록1 접두 불변(과거 로그 1200자 고정 절단, append-only)" 설계는
//   백엔드의 자동 프리픽스 캐싱에 그대로 먹힌다. 2026-08-04 실측: DeepSeek 백엔드는
//   프리픽스 캐싱 작동(567→184ms), Qwen 백엔드는 미작동.
//
//   ※ 게이트웨이가 http라 https 페이지(GitHub Pages)에서는 mixed content로 차단된다.
//     에이전트 실행은 로컬(http) 또는 사내 호스팅에서만 동작.
//
// 설정 (local-config.js 또는 .env — 둘 다 gitignore):
//   window.LLM_BASE_URL          기본 http://172.21.135.113:4000/v1
//   window.LLM_API_KEY           키 (localStorage보다 우선)
//   window.LLM_MODELS            [{id,label}] 또는 ["id"] — 주면 /models 조회를 건너뜀
//   window.LLM_DEFAULT_MODEL     초기 선택 모델
//   window.LLM_MAX_TOKENS        기본 4000
//   window.LLM_MAX_TOKENS_FIELD  "max_completion_tokens" (추론형 모델이 요구하면)
//   window.LLM_EXTRA_BODY        요청 본문에 병합할 추가 필드
//
// 키는 리포에 절대 커밋 금지.
// ============================================================
window.RenderAPI = (function () {
  const DEFAULT_BASE = "http://172.21.135.113:4000/v1";
  const LS_KEY = "llm_api_key";
  const LS_MODEL = "llm_model";

  function baseUrl() {
    return String(window.LLM_BASE_URL || DEFAULT_BASE).replace(/\/+$/, "");
  }

  const ENV_READY = (async () => {
    try {
      if (/github\.io$/.test(location.hostname)) return;  // Pages엔 .env가 없음 - 404 노이즈 방지
      const r = await fetch(".env", { cache: "no-store" });
      if (!r.ok) return;
      const t = await r.text();
      // 키 접두사를 강제하지 않는다 — 사내 게이트웨이 키는 sk-ant- 형식이 아니다.
      const k = t.match(/^\s*(?:LLM_API_KEY|ANTHROPIC_API_KEY)\s*=\s*["']?([^\s"'#]+)/m);
      if (k && !window.LLM_API_KEY) window.LLM_API_KEY = k[1];
      const b = t.match(/^\s*LLM_BASE_URL\s*=\s*["']?([^\s"'#]+)/m);
      if (b && !window.LLM_BASE_URL) window.LLM_BASE_URL = b[1];
    } catch (e) {}
  })();

  function getKey() {
    return (window.LLM_API_KEY || window.ANTHROPIC_KEY /* 구 설정 호환 */ ||
            localStorage.getItem(LS_KEY) || null);
  }
  function setKey(k) { localStorage.setItem(LS_KEY, String(k || "").trim()); }
  function hasKey() { return !!getKey(); }

  // ── 모델 목록 ──
  // MODELS는 참조가 유지돼야 한다(app.jsx가 배열을 직접 잡고 있음) → 제자리 갱신.
  const MODELS = [];
  let modelsError = null;
  const modelListeners = [];

  function setModels(list) {
    const next = (list || []).map((m) => (typeof m === "string" ? { id: m, label: m }
                                                                : { id: m.id, label: m.label || m.id }))
                             .filter((m) => m.id);
    MODELS.length = 0;
    for (const m of next) MODELS.push(m);
    for (const cb of modelListeners) { try { cb(MODELS, modelsError); } catch (e) {} }
  }
  function onModels(cb) { modelListeners.push(cb); return () => {
    const i = modelListeners.indexOf(cb); if (i >= 0) modelListeners.splice(i, 1);
  }; }

  // 목록에는 채팅 불가 모델이 섞여 있다 (임베딩·리랭커·LiteLLM 메타 그룹).
  // 필터하지 않으면 이름순 첫 항목이 임베딩 모델이라 기본 선택이 곧바로 404가 된다.
  const NON_CHAT_MODES = new Set(["embedding", "rerank", "moderation", "image_generation",
                                  "audio_transcription", "audio_speech"]);
  const NON_CHAT_NAME = /(^|\/)(bge|e5|gte)[-_]|embed|rerank|^all-proxy-models$/i;
  function isChatModel(id, mode) {
    if (mode && NON_CHAT_MODES.has(String(mode).toLowerCase())) return false;
    return !NON_CHAT_NAME.test(id);
  }
  // 기본 모델 선호 순위 — mock 10컬럼 전수 품질 비교 실측 (2026-08-05).
  //
  // 처음엔 DeepSeek을 기본으로 뒀다. 근거는 "이 앱의 userBlocks가 접두 불변 설계라
  // 프리픽스 캐싱 이득이 큰데, 실측상 DeepSeek 백엔드만 캐싱이 작동한다"였다.
  // 품질을 재고 나서 뒤집었다 — 캐싱으로 아끼는 것보다 잃는 게 크다.
  //
  // DeepSeek이 이 코퍼스가 설계한 함정 두 곳에서 라벨을 지어냈다:
  //  · LOAN_STAT_CD — 정본(LoanApplicationService)은 01~04뿐이고 데이터엔 05가 있다.
  //    Qwen은 codedict 4개 + MEDIUM + needs_review로 충돌을 드러냈다.
  //    DeepSeek은 05를 "취소"로, 04를 "반려"(정본은 "거절")로 발명하고 HIGH·
  //    needs_review=false로 검수 게이트까지 닫았다.
  //  · CHNL_CD — 권위가 어디에도 없는 컬럼. 둘 다 codedict는 비웠으나 DeepSeek은
  //    description에 "01(전화)·02(방문)…"을 발명했다(프롬프트 §슬롯 명시적 위반).
  // 조사도 덜 판다(총 ops 27 vs 34): BILL_YM의 format을 실데이터 대조 없이 채우고,
  // ISSUE_STAT_CD는 read_file로 권위를 열어보지 않은 채 codedict를 확정했다.
  // 속도도 2.2배 느리다(누적 333s vs 150s).
  //
  // 이 앱의 목적이 "라벨-권위를 검증 가능하게 근거 짓는 것"이므로 권위 없는 자리에서
  // 지어내는 모델은 쓸 수 없다. NL2SQL-Agent의 기본값과도 이로써 같은 실체가 된다.
  // (Qwen3.5-122B-A10B-FP8_no_think는 같은 백엔드의 다른 이름이다 — local-config.example.js 참고)
  const PREFERRED = ["Qwen/Qwen3.6-27B_no_think",
                     "Qwen/Qwen3.5-122B-A10B-FP8_no_think",
                     "deepseek-ai/DeepSeek-V4-Flash_no_think"];

  async function fetchModels() {
    const key = getKey();
    const headers = {};
    if (key) headers["Authorization"] = "Bearer " + key;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    const get = async (path) => {
      const r = await fetch(baseUrl() + path, { headers, signal: ctl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
      return r.json();
    };
    try {
      // /model/info가 mode를 주므로 우선 사용. 없는 게이트웨이면 /models로 폴백.
      let entries = null;
      try {
        const info = await get("/model/info");
        entries = (info.data || []).map((m) => ({ id: m.model_name, mode: (m.model_info || {}).mode }))
                                   .filter((m) => m.id);
      } catch (e) { entries = null; }
      if (!entries || !entries.length) {
        const data = await get("/models");
        entries = (data.data || data.models || []).map((m) => ({ id: m.id || m.name })).filter((m) => m.id);
      }
      const ids = entries.filter((m) => isChatModel(m.id, m.mode)).map((m) => m.id);
      ids.sort();
      return ids;
    } finally { clearTimeout(timer); }
  }

  const MODELS_READY = (async () => {
    await ENV_READY;
    if (Array.isArray(window.LLM_MODELS) && window.LLM_MODELS.length) { setModels(window.LLM_MODELS); return MODELS; }
    try {
      setModels(await fetchModels());
      if (!MODELS.length) modelsError = "게이트웨이가 빈 모델 목록을 반환했습니다.";
    } catch (e) {
      modelsError = String((e && e.message) || e);
      setModels([]);
    }
    return MODELS;
  })();

  function getModels() { return MODELS; }
  function getModelsError() { return modelsError; }

  function getModel() {
    const has = (id) => MODELS.some((x) => x.id === id);
    const stored = localStorage.getItem(LS_MODEL);
    if (stored && (!MODELS.length || has(stored))) return stored;
    const dflt = window.LLM_DEFAULT_MODEL;
    if (dflt && (!MODELS.length || has(dflt))) return dflt;
    return PREFERRED.find(has) || (MODELS[0] && MODELS[0].id) || dflt || "";
  }
  function setModel(id) { localStorage.setItem(LS_MODEL, id); }

  // agent.js·mapper-agent.js는 user를 content 블록 배열로 준다(캐시 블록 설계).
  // OpenAI 포맷은 단일 문자열이므로 여기서 합친다 — userPrompt()와 같은 결과.
  function flattenUser(user) {
    if (typeof user === "string") return user;
    if (Array.isArray(user)) {
      return user.map((b) => (typeof b === "string" ? b : (b && b.text) || "")).join("\n");
    }
    return String(user == null ? "" : user);
  }

  // 재시도해도 결과가 같은 상태코드는 즉시 실패시킨다. 이관 초기 오류 대부분이
  // 모델명·파라미터 문제라 3회 재시도는 진단만 늦춘다.
  const NON_RETRYABLE = new Set([400, 401, 403, 404, 413, 422]);

  function extractText(data) {
    const choice = (data.choices || [])[0] || {};
    const msg = choice.message || {};
    let text = msg.content;
    if (Array.isArray(text)) text = text.map((p) => (typeof p === "string" ? p : (p && p.text) || "")).join("");
    text = String(text == null ? "" : text);
    if (!text.trim() && msg.reasoning_content) text = String(msg.reasoning_content);
    // 추론형 모델이 사고 과정을 인라인으로 흘리면 JSON 계약이 깨진다 (agent.js가 파싱).
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/<\/?think>/gi, "");
    return { text: text.trim(), finish: choice.finish_reason || null };
  }

  async function callModel({ system, user }, opts) {
    await ENV_READY;
    const { onRetry } = opts || {};
    const headers = { "Content-Type": "application/json" };
    const key = getKey();
    if (key) headers["Authorization"] = "Bearer " + key;

    const model = getModel();
    if (!model) throw new Error("모델이 선택되지 않았습니다 — 게이트웨이 모델 목록을 확인하세요." +
                                (modelsError ? " (" + modelsError + ")" : ""));

    // 기본 4000 — 구 1024는 Anthropic 기준이었고, 사내 모델은 더 장황해 잘린다.
    // (NL2SQL 실측: 1000에서 잘려 응답이 통째로 버려짐. 게이트웨이 상한은 50000)
    const maxTokens = (opts && opts.maxTokens) || window.LLM_MAX_TOKENS || 4000;
    const body = {
      model,
      messages: [{ role: "system", content: system },
                 { role: "user", content: flattenUser(user) }],
    };
    body[window.LLM_MAX_TOKENS_FIELD || "max_tokens"] = maxTokens;
    if (window.LLM_EXTRA_BODY) Object.assign(body, window.LLM_EXTRA_BODY);

    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const resp = await fetch(baseUrl() + "/chat/completions", {
          method: "POST", headers, body: JSON.stringify(body),
        });
        if (!resp.ok) {
          // 본문 보존 — "HTTP 400"만으로는 원인(모델명/파라미터)을 알 수 없다.
          const detail = await resp.text().catch(() => "");
          const err = new Error(`HTTP ${resp.status} ${detail.slice(0, 300)}`);
          err.status = resp.status;
          throw err;
        }
        const data = await resp.json();
        const { text, finish } = extractText(data);
        if (finish === "length") {
          console.warn(`[live-api] 응답이 max_tokens(${maxTokens})에서 잘렸습니다 — 상향 검토`);
        }
        if (!text) throw new Error(`빈 응답 (finish_reason=${finish})`);
        return text;   // 원문 텍스트 반환 — 파싱은 agent.js
      } catch (e) {
        lastErr = e;
        if (e && NON_RETRYABLE.has(e.status)) break;
        if (attempt === 3) break;
        const delay = 800 * Math.pow(2, attempt - 1);
        if (onRetry) onRetry(attempt, delay, e);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    throw lastErr;
  }

  // 키 저장 직후 UI에서 연결을 확인하는 용도.
  async function testConnection() {
    try {
      const ids = await fetchModels();
      setModels(ids);
      return { ok: true, models: ids };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  return { callModel, MODELS, getModels, getModelsError, onModels, modelsReady: MODELS_READY,
           getModel, setModel, getKey, setKey, hasKey, baseUrl, testConnection,
           ready: MODELS_READY };
})();
