# Render 산출물 전수 감사 (v1)

`render-audit-v1.json` — 584컬럼 전수 판정. 스키마:
- `verdict`: correct | error_inference | error_label | error_attribution | unverifiable
- `sub`: 오류 세부 유형(복수는 `+` 연결) — off_by_one, foreign_codedict(남의 코드표),
  fabricated_codedict(증거 없는 코드값), evidence_suppression(어긋남 봉합),
  collection_miss(코퍼스에 실재하는 권위 미수집), misinterpretation(도메인 오역),
  right_for_wrong_reason(결론 근사·근거 오귀속), conf_overclaim(확신도 과대) 등
- `severity`: major(소비 시 오답 유발) | minor(어색한 번역·수치 오기 등)
- `basis`: 판정 근거 — 코퍼스 원문·world DB 실측·trace 증거 인용

동반 파일:
- `render-audit-machine-findings.json` — L0 기계 검산 원자료(슬롯-스키마 정합, 검산 규칙 3차 캘리브레이션 이력 반영 전 원본)
- `world-defects.jsonl` — 감사 중 발견된 세계/신호 파이프라인 결함 (Render 귀책 아님)

주의: 판정은 저작자 스팟체크 이전 상태이며, major 21건은 확인 대기.
