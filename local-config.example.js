// 복사: cp local-config.example.js local-config.js  (gitignore 됨)
// .env 하나로 충분하면 이 파일은 필요 없다. 게이트웨이 특성에 맞춰 조정할 때만.

// window.LLM_BASE_URL = "http://172.21.135.113:4000/v1";
// window.LLM_API_KEY  = "...";   // .env 대신 여기에 둬도 된다 (우선순위 높음)

// ── 모델 ──────────────────────────────────────────────────────────
// 목록은 /model/info(없으면 /models)에서 자동으로 받고 임베딩·리랭커는 걸러진다.
// 아래를 주면 조회를 건너뛴다.
// window.LLM_MODELS = ["Qwen/Qwen3.6-27B_no_think"];
// window.LLM_DEFAULT_MODEL = "Qwen/Qwen3.6-27B_no_think";
//
// 주의 (2026-08-04 실측): 게이트웨이의 모델 이름이 실제 백엔드와 다르다.
//   20개 이름이 실제로는 백엔드 4개 —
//   Qwen3.6-27B       ← "Qwen3.5-122B-A10B-FP8"(+_no_think), "Qwen3.6-27B"(+_no_think)
//   MiniMax-M2.5      ← "MiniMax-M2.1/M2.5", "S-Core/Qwen3-235B-A22B"(+_no_think), "Kimi-K2.5"
//   DeepSeek-V4-Flash ← "DeepSeek-V4-Flash_high/_max/_no_think", "openai/gpt-oss-120b"(+_high/_low)
//   Qwen3-Coder-30B   ← "Qwen3-Coder-30B-A3B-Instruct", "S-Core/Qwen2.5-Coder-32B-Instruct"
//   "google/gemma-4-31B-it*"는 목록에 있으나 백엔드 없음(404).
// 확인: curl -H "Authorization: Bearer $KEY" $BASE/model/info
//
// 기본값이 Qwen인 이유 (2026-08-05 mock 10컬럼 전수 비교):
//   DeepSeek은 권위가 없는 자리에서 라벨을 지어낸다. LOAN_STAT_CD에서 정본에 없는
//   '05'를 "취소"로 발명하고 HIGH·needs_review=false로 닫았고, CHNL_CD에서는
//   codedict를 비우면서 description에 "01(전화)·02(방문)…"을 적었다.
//   Qwen은 두 경우 모두 충돌·미확인을 드러냈다. 조사량도 많고(ops 34 vs 27)
//   2.2배 빠르다(누적 150s vs 333s).
//
// 캐싱은 DeepSeek 쪽이 유리하다 — 이 앱의 userBlocks가 "블록1 접두 불변" 설계라
// 자동 프리픽스 캐싱 이득이 큰데, 실측상 DeepSeek 백엔드만 작동한다
// (같은 프롬프트 반복 시 567ms → 184ms. Qwen 백엔드는 418 vs 426ms로 효과 없음).
// 그래도 품질을 우선했다 — 이 앱의 목적이 라벨-권위의 검증이기 때문이다.

// ── 계약 조정 ─────────────────────────────────────────────────────
// 응답이 잘리면 상향 (게이트웨이 상한 50000)
// window.LLM_MAX_TOKENS = 8000;

// 추론형 모델이 max_tokens를 거부하면
// window.LLM_MAX_TOKENS_FIELD = "max_completion_tokens";

// 요청 본문에 추가로 실을 필드
// window.LLM_EXTRA_BODY = { temperature: 0 };
