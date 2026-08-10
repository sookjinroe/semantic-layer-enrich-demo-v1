// ============================================================
// pack-screen.jsx — 팩 기반 단일 호출 화면. window.PackScreen 으로 노출.
//
// RenderScreen(에이전틱)은 그대로 두고 탭을 하나 더 둔다 — 두 경로를 같은 앱에서
// 나란히 돌려 보기 위해서다.
//
// UI는 render-screen.jsx의 전역 컴포넌트를 **그대로 재사용**한다
// (ColumnRow · Thread · REvent · AnswerCard · Summary · KeyBox · Btn · Center ·
//  ColumnDetail). 복제하면 두 화면이 서서히 갈라지므로 참조만 한다.
//
// 트레이스는 REvent가 읽는 events 형태로 맞춘다:
//   {k:"op", op:"pack", status:"done", result:{…팩 요약…}}  ← 무엇을 줬는가
//   {k:"answer", answer}                                      ← 무엇을 냈는가
// 팩은 도구를 호출하지 않으므로 op은 이 한 줄뿐이고, 그것이 "무엇을 봤는가"의 전부다.
//
// 팩(data/packs-fineract.js, 16.5MB)은 fineract 데이터셋에서만 로드된다.
// ============================================================
(function () {
  const { useState: kUseState, useRef: kUseRef } = React;
  const kmono = { fontFamily: "var(--mono)" };

  // 팩 → REvent가 읽는 op 이벤트. 원문을 다 펼치면 화면이 안 읽히므로 요약 + 정의 목록만.
  // 팩 프롬프트 — index.html 이 실은 것 중 가장 높은 판을 고른다. 화면이 v2 까지만
// 알고 있어서 v3(2026-08-07 재설계)가 헤드리스 run_pack.js 에서만 돌던 상태였다.
// 어느 판으로 돌렸는지는 스냅샷에 그대로 적는다 — 이전에는 "pack_v1" 로 고정돼 있어
// v2 로 돌린 산출도 v1 로 기록됐다.
function packPrompt() {
  const cands = [["pack_v3", window.RenderPromptPackV3],
                 ["pack_v2", window.RenderPromptPackV2],
                 ["pack_v1", window.RenderPromptPackV1]];
  const hit = cands.find(([, m]) => m && m.PACK);
  return hit ? { id: hit[0], system: hit[1].PACK } : { id: null, system: "" };
}

function packEvent(pack) {
    const cl = pack.closure || {}, rt = pack.reftable || {}, en = (pack.enum || {}).definition || {};
    const result = {
      schema: pack.schema,
      orm: { field: (pack.orm || {}).field, java_type: (pack.orm || {}).java_type,
             annotations: (pack.orm || {}).annotations, join_column: (pack.orm || {}).join_column },
      profile: pack.profile,
      reftable: { link: rt.link || null, group: rt.group, candidates: rt.candidates, note: rt.note },
      enum: en.found ? { found: true, type: en.type, source: en.source, values: en.values }
                     : { found: false, searched: en.searched },
      closure: cl.skipped
        ? { skipped: true, reason: cl.reason }
        : { definitions: (cl.definitions || []).map((d) => `${d.symbol} @ ${d.file}`),
            usage_files: Object.keys(cl.usages || {}),
            absent_terms: cl.absent_terms || [], chars: cl.chars },
    };
    return { k: "op", op: "pack", args: { column: pack.column }, status: "done", result };
  }

  function PackScreen() {
    const PACKS = window.RENDER_PACKS || null;
    const [results, setResults] = kUseState({});
    const [active, setActive] = kUseState(null);
    const [note, setNote] = kUseState(null);
    const [busy, setBusy] = kUseState(false);
    const [colFilter, setColFilter] = kUseState("all");
    const abortRef = kUseRef(false);
    const runningRef = kUseRef(null);
    const followRef = kUseRef(true);
    const fileRef = kUseRef(null);

    if (!PACKS) return (
      <div style={{ ...kmono, padding: 40, color: "var(--dim)", fontSize: 14, lineHeight: 1.7 }}>
        팩이 로드되지 않았습니다. Fineract 데이터셋에서만 사용할 수 있습니다.<br />
        좌측 상단 데이터셋 셀렉터에서 <b style={{ color: "var(--text)" }}>Fineract</b>를 선택하세요.
      </div>);

    const groupsAll = window.RenderMeta.groupByTable().map((g) => ({ ...g, cols: g.cols.filter((c) => PACKS[c]) }))
      .filter((g) => g.cols.length > 0);
    const allCols = groupsAll.flatMap((g) => g.cols);
    // 팩 화면의 필터 축 — 검증셋/재실행셋 대신 팩 재료의 성질로 가른다.
    const hasAuthority = (c) => {
      const p = PACKS[c] || {};
      return !!(((p.enum || {}).definition || {}).found) || ((p.reftable || {}).link === "exact_name");
    };
    const skipped = (c) => !!((PACKS[c] || {}).closure || {}).skipped;
    const filterFn = colFilter === "authority" ? hasAuthority
                   : colFilter === "skipped" ? skipped : null;
    const groups = filterFn
      ? groupsAll.map((g) => ({ ...g, cols: g.cols.filter(filterFn) })).filter((g) => g.cols.length > 0)
      : groupsAll;
    const authorityCount = allCols.filter(hasAuthority).length;
    const skippedCount = allCols.filter(skipped).length;

    const setRes = (cid, patch) => setResults((p) => ({ ...p, [cid]: { ...(p[cid] || {}), ...patch } }));

    async function runOne(cid, live) {
      if (!window.RenderAPI.hasKey()) {
        setNote("API 키가 필요합니다 — 아래에 입력하거나 '파일 열기'로 기록을 재생하세요.");
        return;
      }
      runningRef.current = cid;
      if (live || followRef.current) setActive(cid);
      const pack = PACKS[cid];
      const events = [packEvent(pack)];
      setRes(cid, { status: "running", events, answer: null, trace: null });
      const t0 = performance.now();
      try {
        const out = await window.RenderAgentPack.run(cid, {
          packs: PACKS, system: packPrompt().system,
          callModel: (args) => window.RenderAPI.callModel(args, { onRetry: (a) => setNote(`재시도 ${a}회…`) }),
          onStep: () => {},
        });
        if (out.answer) events.push({ k: "answer", answer: out.answer });
        setRes(cid, { status: "done", events: [...events], answer: out.answer, trace: out.trace,
                      error: out.error || null, elapsed_ms: Math.round(performance.now() - t0) });
      } catch (e) {
        setRes(cid, { status: "done", events: [...events], answer: null, error: String(e.message || e) });
      }
      setNote(null);
      runningRef.current = null;
    }

    async function runAll() {
      setBusy(true); abortRef.current = false; followRef.current = true;
      for (const cid of allCols) {
        if (abortRef.current) break;
        const ex = results[cid];
        if (ex && ex.status === "done" && ex.answer) continue;
        await runOne(cid, false);
      }
      followRef.current = true; setBusy(false);
    }

    function saveSnapshot() {
      const pp = packPrompt();
      const snap = { version: 1, kind: "render", mode: "v3", model: window.RenderAPI.getModel(),
        prompt_id: pp.id, created: new Date().toISOString(),
        results: Object.fromEntries(Object.entries(results).filter(([, r]) => r && r.trace)
          .map(([c, r]) => [c, { trace: r.trace, answer: r.answer }])) };
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify(snap)], { type: "application/json" }));
      a.download = `pack-snapshot-${pp.id}.json`; a.click();
    }
    function applySnapshot(snap) {
      const res = snap && snap.results ? snap.results : snap;
      if (!res || typeof res !== "object") throw new Error("형식 불일치");
      const loaded = {};
      for (const [cid, r] of Object.entries(res)) {
        if (!PACKS[cid]) continue;
        const events = [packEvent(PACKS[cid])];
        if (r.answer) events.push({ k: "answer", answer: r.answer });
        loaded[cid] = { status: "done", events, answer: r.answer, trace: r.trace };
      }
      setResults(loaded);
      const n = Object.keys(loaded).length;
      setNote(`스냅샷 로드 — ${n}컬럼 · ${(snap && snap.model) || "기록"}`);
      setTimeout(() => setNote(null), 4000);
    }
    function loadFile(ev) {
      const f = ev.target.files[0]; if (!f) return;
      const rd = new FileReader();
      rd.onload = () => { try { applySnapshot(JSON.parse(rd.result)); }
        catch (e) { setNote("스냅샷 파일 오류: " + (e.message || e)); setTimeout(() => setNote(null), 4000); } };
      rd.readAsText(f); ev.target.value = "";
    }

    const answered = allCols.map((c) => results[c]).filter((r) => r && r.answer && r.status === "done");
    const dist = { HIGH: 0, MEDIUM: 0, LOW: 0 };
    let humanTotal = 0;
    answered.forEach((r) => { dist[r.answer.confidence] = (dist[r.answer.confidence] || 0) + 1;
      if (r.answer.needs_review) humanTotal++; });

    return (
      <div style={{ display: "grid", gridTemplateColumns: "390px 1fr", gap: 0, height: "calc(100vh - 50px)", overflow: "hidden" }}>
        <div style={{ borderRight: "1px solid var(--rule)", display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <div style={{ padding: "18px 16px 8px", flexShrink: 0 }}>
            <div style={{ ...kmono, fontSize: 18, fontWeight: 600, marginBottom: 4 }}>Render · 팩 (단일 호출)</div>
            <div style={{ fontSize: 14, color: "var(--dim)", marginBottom: 14, lineHeight: 1.5 }}>
              조립된 재료를 한 번에 주고 슬롯을 채운다 — 컬럼당 모델 호출 1회. 탐색 대신 판단.
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
              <Btn on={!busy} color="var(--accent)" onClick={runAll}>전체 실행</Btn>
              <Btn on={busy} color="var(--low)" onClick={() => (abortRef.current = true)}>중단</Btn>
              <Btn on={answered.length > 0} color="var(--sig)" onClick={saveSnapshot}>스냅샷 저장</Btn>
              <Btn on={true} color="var(--dim)" onClick={() => fileRef.current.click()}>파일 열기</Btn>
              <input ref={fileRef} type="file" accept="application/json,.json" onChange={loadFile} style={{ display: "none" }} />
            </div>
            {note && <div style={{ ...kmono, fontSize: 13.5, color: "var(--med)", marginBottom: 8 }}>{note}</div>}
            {!window.RenderAPI.hasKey() && <KeyBox />}
            {answered.length > 0 && <Summary dist={dist} total={answered.length} dig={0} human={humanTotal} />}
          </div>

          <div style={{ flex: 1, overflowY: "auto", padding: "0 16px 18px", borderTop: "1px solid var(--rule)" }}>
            <div style={{ display: "flex", gap: 6, marginTop: 12 }}>
              {[["all", `전체 (${allCols.length})`], ["authority", `권위 도달 (${authorityCount})`],
                ["skipped", `폐포 생략 (${skippedCount})`]].map(([k, label]) => (
                <div key={k} onClick={() => setColFilter(k)}
                  style={{ ...kmono, fontSize: 12, padding: "3px 12px", cursor: "pointer", borderRadius: 4,
                    color: colFilter === k ? "#0c0e11" : "var(--dim)",
                    background: colFilter === k ? "var(--accent)" : "rgba(0,0,0,0.25)",
                    border: `1px solid ${colFilter === k ? "var(--accent)" : "var(--rule)"}` }}>
                  {label}
                </div>))}
            </div>
            {groups.map((g) => (
              <div key={g.table} style={{ marginTop: 14 }}>
                <div style={{ ...kmono, fontSize: 12.5, letterSpacing: "0.06em", color: "var(--dim)", marginBottom: 5 }}>
                  {g.label} · <span style={{ opacity: 0.6 }}>{g.table}</span>
                </div>
                {g.cols.map((cid) => (
                  <ColumnRow key={cid} cid={cid} r={results[cid]} active={active === cid} busy={busy}
                    onView={() => { if (cid !== runningRef.current) followRef.current = false; setActive(cid); }}
                    onRun={() => { if (!busy) runOne(cid, true); }} />))}
              </div>))}
          </div>
        </div>

        <div style={{ display: "flex", overflow: "hidden" }}>
          <div style={{ flex: "0 0 60%", padding: "20px 24px", overflowY: "auto", borderRight: "1px solid var(--rule)" }}>
            {!active && <Center>컬럼을 클릭하면 단건 실행(라이브). 전체 실행은 좌측 버튼. 키 없이 보려면 '파일 열기'로 스냅샷을 여세요.</Center>}
            {busy && !followRef.current && (
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12, padding: "7px 12px",
                background: "rgba(106,169,224,0.09)", border: "1px solid var(--sig)44", borderRadius: 5 }}>
                <span style={{ ...kmono, fontSize: 13, color: "var(--sig)" }}>진행 추적 멈춤 — 완료 컬럼 보는 중</span>
                <span onClick={() => { followRef.current = true; if (runningRef.current) setActive(runningRef.current); }}
                  style={{ ...kmono, fontSize: 13, color: "var(--accent)", border: "1px solid var(--accent)66", borderRadius: 4, padding: "2px 9px", cursor: "pointer" }}>최신으로 따라가기</span>
              </div>)}
            {active && results[active] && results[active].error &&
              <div style={{ ...kmono, fontSize: 13.5, color: "var(--low)", marginBottom: 10 }}>실패: {results[active].error}</div>}
            {active && <Thread cid={active} r={results[active]} />}
          </div>
          <div style={{ flex: "0 0 40%", padding: "20px 22px", overflowY: "auto", background: "rgba(0,0,0,0.14)" }}>
            {!active && <Center style={{ fontSize: 15 }}>컬럼을 선택하면 신호·검증 포인트가 표시됩니다.</Center>}
            {active && <ColumnDetail cid={active} />}
          </div>
        </div>
      </div>);
  }

  window.PackScreen = PackScreen;
})();
