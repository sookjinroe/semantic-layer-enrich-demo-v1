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

---

## 팩 전환 기준선 (2026-08-05)

에이전틱 플로우 → 팩 기반 단일 호출 전환에 앞서, **전후를 같은 자로 재기 위한** 고정
기준선을 세웠다. 전환 뒤에는 도구 궤적이 사라지므로 지금 재두지 않으면 비교가 불가능하다.

### 봉인된 원자료
- `render-snapshot-agentic-584__qwen3.5-122b-no-think__20260805.json` (4.6MB)
  — 에이전틱 플로우의 584컬럼 전수 궤적. op 2,204회 · trace 625턴.
  전환 후 **다시 만들 수 없는 자산**이므로 원본 그대로 보존한다.

### 검산기
- `../baseline_check.js` — 어느 스냅샷에나 돌릴 수 있는 L0 기계 검산.
  `node verify/baseline_check.js <스냅샷> [--json 출력]`

  `render-audit-machine-findings.json`을 만든 코드가 리포에 없어 메시지 형식에서
  규칙을 역설계했다. 재현 대조: **W1 15/15 · W4 10/10 · V4 2/2 정확 일치**,
  V1 94(원 89) · W2 5(원 7)는 원본이 "3차 캘리브레이션 이력 반영 전"이라 근소차.

  원 감사와 의도적으로 다른 점 — **V1(유령값)을 근거 유무로 3분**한다.
  프롬프트 §codedict가 "권위에 도달했으면 정의 전체를 담는다 — 데이터에 아직
  나타나지 않은 값도 포함"을 요구하므로, 실데이터에 없다는 이유만으로 오류가 아니다.
  reftable 그룹 정의로 뒷받침되면 정당한 저작(`I_codedict_정의보강`)으로 분리한다.

  판정은 **규율 위반**이지 정답 여부가 아니다. 라벨의 옳고 그름은 재지 않는다 —
  한국어 번역이 허용되어 문자열 대조가 성립하지 않기 때문이다.

### 기준선 수치
- `baseline__claude-haiku-4-5__20260708.json` — major 104 · minor 216 · codedict 137컬럼
- `baseline__qwen3.5-122b-no-think__20260805.json` — major 112 · minor 182 · codedict 102컬럼

| | Claude haiku 4.5 | Qwen3.5-122B_no_think |
|---|---|---|
| V1 근거없는 값 | 94 | **67** |
| V5 capability 미채움 | 7 | **26** |
| V7 alternatives+HIGH | 0 | **18** |
| W8 범주인데 codedict 없음 | 57 | **85** |
| W9 미확인인데 review 아님 | 127 | **83** |

두 모델은 실패 방향이 다르다 — Claude는 근거 없는 코드값을 더 많이 만들고,
Qwen은 슬롯을 더 자주 비우면서 confidence 규율을 더 자주 어긴다.
**어느 쪽도 "좋다"고 말할 수 없다. 이 표는 개선 여부를 판정할 원점일 뿐이다.**

### 1단계 — 신호 계층 복구 (2026-08-06)

584 중 265컬럼의 값 신호가 비어 있었다. 재분류 결과:

```
전량 NULL (null_rate=1)        146   ← ②값프로파일·④reftable이 원리적으로 무력
   ├ _derived                   38     파생 집계 미채움 (세계 파이프라인 확인 대상)
   └ 그 외                     108     생애주기·선택기능 컬럼 등 정상 상태
값은 있으나 sample 없음         119   ← 복구 대상
```

**119건은 신호가 없어서가 아니라 번들 빌더가 옮기지 않아서였다.**
`core-banking-semantic-eval/scripts/build_peek_profile.py:41`은 `distinct_count > 20`인
컬럼에 대해 `distinct_values` 대신 `min`/`max`/`avg`/`top_values`를 계산한다.
그런데 `build_render_bundle.py`의 `build_profile_slot()`이 `min`/`max`/`avg`를 스키마에
넣지 않았고 `inferred_format`은 `None` 하드코딩이었다.

수정 후 재생성 결과 — **min/max 생긴 컬럼 119 · inferred_format 생긴 컬럼 76 ·
그 외 변경 0**(프로파일 3필드 외 무변경을 기계 확인). 값 신호 보유 컬럼 319 → 438.

부수 효과: 감사 컬럼(`created_on_utc`)의 max로 **세계 기준일 2026-07-14**가 레이어에
기록된다. NL2SQL-Agent에 하드코딩된 상수와 일치한다.
주의 — 전 날짜 컬럼의 max는 2036-05-21(상환 예정일)이므로 기준일이 아니다.

**기준선 수치는 이 변경으로 흔들리지 않았다** (major 112 / minor 182 동일).
`distinct_sample`을 건드리지 않아 기존 판정이 보존된다.

봉인된 궤적은 구 번들 기준이므로 **에이전틱 실행을 재실행하지 않는다.**

### 이 기준선으로 판정할 수 없는 것
- 라벨의 의미적 정확성 (사람 검수 또는 L1 실측 필요)
- reftable로 연결되지 않는 컬럼의 codedict 정확성 — 그룹 확정은 584 중 5~7컬럼뿐이다
- 팩 전환이 **커버리지**를 넓혔는지 (별도 표본 비교 필요)
