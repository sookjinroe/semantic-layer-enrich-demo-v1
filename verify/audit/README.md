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

### 기준선 수치 (2026-08-06 갱신 — 링크 등급 도입 후)

| | Claude haiku 4.5 | Qwen3.5-122B_no_think |
|---|---|---|
| **major 합계** | 46 | 67 |
| **minor 합계** | 223 | 183 |
| codedict 보유 컬럼 | 137 | 102 |
| reftable 링크 확정 | 95 | 75 |
| V1 근거없는 값 | 26 | **15** |
| V5 capability 미채움 | 7 | **26** |
| V6 그룹 정의 이탈 | 11 | 8 |
| V7 alternatives+HIGH | 0 | **18** |
| W8 범주인데 codedict 없음 | 57 | **85** |
| W9 미확인인데 review 아님 | 127 | **83** |
| I 정의 보강(정당) | 79 | 60 |
| I 후보 채택 | 82 | 63 |

두 모델은 실패 방향이 다르다 — Claude는 codedict를 더 많이 채우면서 그룹 정의를 더
자주 벗어나고(V6 11), Qwen은 슬롯을 더 자주 비우면서 confidence 규율을 더 어긴다
(V5 26 · V7 18). **어느 쪽도 "좋다"고 말할 수 없다. 개선 여부를 판정할 원점일 뿐이다.**

#### ⚠ 첫 기준선(2026-08-05)은 오류를 과대 계상했다

초판은 검산기가 링크를 **스스로** 계산했고 커버리지가 5~7컬럼뿐이었다. 그래서
reftable 정의로 뒷받침되는 값을 "근거 없음"으로 오판했다.

```
              V1 근거없는값      링크 확정
초판(자체계산)  94 / 67          7 / 5
갱신(번들제공)  26 / 15         95 / 75
```

**V1의 3분의 2가 오판이었다.** 에이전트가 나아진 것이 아니라 검산기가 근거를 볼 수
있게 된 것이다. 반대로 V6(그룹 정의 이탈)은 1 → 11/8로 늘었다 — 커버리지가 늘어
진짜 이탈이 드러났다.

교훈: **검산기의 커버리지가 낮으면 오류를 과대 계상한다.** 기준선을 세울 때는
"몇 건 잡았나"보다 "얼마나 볼 수 있나"를 먼저 확인해야 한다.

### 링크 등급은 번들이 계산한다 (2026-08-06)

컬럼→reftable 그룹 링크는 `core-banking-semantic-eval`의
`build_render_bundle.py: build_reftable_link()`가 계산해 번들의 `columns[cid].reftable`에
담는다. 검산기는 읽기만 한다 — Python/JS 두 곳에 규칙을 복제하면 갈라지고, 규칙을
고칠 때 번들 재생성 한 번으로 양쪽이 동기화되지 않기 때문이다.

```
reftable: {present, link: "exact_name"|"value_only"|null, group, candidates, note}

584 분포:  exact_name 13 · value_only 170 · FK·감사 제외 135 · 값없음/미매칭 266
```

규칙 근거(584 전수 실측):
- 값집합 매칭만으로는 변별력이 없다 — 218컬럼이 FK·감사 컬럼의 정수값이 enum 코드
  범위와 우연히 겹쳐 3개 이상 그룹에 걸린다. **오탐을 막는 것은 이름이지 값 개수가 아니다.**
- 초기안의 "값 3종 이상" 가드는 폐기했다. 오탐을 못 막으면서 정탐을 19→7로 깎았다
  (이름이 완전히 같은 `interest_method_enum` 등이 값 1종이라 탈락했다).
- 이름 매칭은 정확 일치다. 부분문자열이면 `sub_status`가 `status`에 걸린다.
- FK·감사 컬럼은 제외한다. FK 값은 데이터가 늘면 바뀌므로 사전화 대상이 아니다.

남는 한계 — 이름이 같아도 테이블 맥락이 다르면 다른 코드 체계일 수 있다
(`m_client_identifier.status` vs 전역 `status_enum`). 기계로 가를 수 없어 등급만 준다.

부수 효과로 **"팩이 준 후보를 에이전트가 채택했는가"**를 잴 수 있다(`I_후보채택` /
`W10_후보_미채택`). 팩 없이 실행한 지금 값이 ④의 before 측정이다.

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

### ⑤-a 코퍼스 enum 정의 조회 (2026-08-06)

`build_render_bundle.py: build_enum_slot()` — 컬럼별 `enum: {definition, candidates}`.

**"부재 증명"이 아니다.** `found:false`는 "코드 정의가 어디에도 없다"가 아니라
"java_type/field 이름과 일치하는 선언이 없다 = 싼 경로가 닫혔다"만 뜻한다.
넓은 부재는 폐포 크롤(⑤-b)이 들어와야 주장할 수 있다.

```
코드값 보유 enum 타입      87
정의 확정                  20  (java_type 12 + field 8)
후보 보유                  25  (상한 3 · 유사도 >0.5)
```

상한을 3으로 정한 근거 — exact 경로가 통하는 20컬럼을 정답으로 두고 loose 랭킹의
정답 포함률을 쟀더니 **top-3 50% · top-5 50% · top-10 50%로 포화**한다. 늘려도
오르지 않으므로 노이즈만 는다. 부피는 제약이 아니다(후보 평균 256자 · 정의 전문 576자).

`matched_by`·`strength`로 근거를 넘겨 LLM이 배제하게 한다. 실제로
`m_loan_amortization_allocation_mapping.amortization_type`이 기계로는 확정 불가지만
`AmortizationMethod` 후보로 살아난다.

**남는 한계 — 라벨은 어떤 재료로도 대조할 수 없다.**
```
코퍼스 2,063파일 중 한글이 등장하는 파일   0건
reftable_dump 라벨 235개 중 한글           2개 (Gender만)
리소스 번들(.properties)                   코퍼스에 없음
enum values[].key 는 i18n 메시지 키        (loanStatus.approved 형태)
```
에이전트가 내는 한국어 codedict 라벨은 전부 영어 원문의 번역이고 대조 불가다.
팩 전환 후에도 남는다. `label_note`로 팩에 명시한다.

i18n 키를 라벨로 쓴 사례는 qwen 1건(`m_loan.loan_status_id`) · claude 0건으로
계열이 아니라 단발이다. 검산기는 라벨을 채점하지 않으므로 이 때문에 오판하지 않는다.

### ⚠ 두 번째 정정 — 검산기 커버리지가 또 올랐다

⑤-a의 enum 정의를 근거로 인정하자 V1이 다시 떨어졌다.

```
              V1 근거없는값 (claude / qwen)     비고
초판             94 / 67        링크 확정 7 / 5
링크 도입        26 / 15        링크 확정 95 / 75
enum 도입        15 /  6        + I_enum정의_보강 11 / 9
```

**또 검산기가 나아진 것이지 에이전트가 나아진 것이 아니다.** ⑤-a가 산출물에 미치는
효과는 팩으로 재실행해야 나타난다. 지금 값은 그 전후를 가를 원점이다.

W9(미확인인데 review 아님)는 83으로 불변이다 — 검산기 변경은 에이전트 출력을
바꾸지 않는다. 1단계의 순증이 작으므로 재실행 후에도 W9가 크게 줄 이유는 없다.

### 갱신 기준선 (2026-08-06 최종)

| | Claude haiku 4.5 | Qwen3.5-122B_no_think |
|---|---|---|
| **major 합계** | 35 | 58 |
| **minor 합계** | 223 | 183 |
| V1 근거없는 값 | 15 | **6** |
| V5 capability 미채움 | 7 | **26** |
| V6 그룹 정의 이탈 | **11** | 8 |
| V7 alternatives+HIGH | 0 | **18** |
| I reftable 정의보강 | 79 | 60 |
| I enum 정의보강 | 11 | 9 |
| I 후보 채택 | 82 | 63 |

### 이 기준선으로 판정할 수 없는 것
- 라벨의 의미적 정확성 (사람 검수 또는 L1 실측 필요)
- reftable로 연결되지 않는 컬럼의 codedict 정확성 — 그룹 확정은 584 중 5~7컬럼뿐이다
- 팩 전환이 **커버리지**를 넓혔는지 (별도 표본 비교 필요)
