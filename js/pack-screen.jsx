// ============================================================
// pack-screen.jsx — 팩 기반 단일 호출 화면. window.PackScreen 으로 노출.
//
// RenderScreen(에이전틱)은 그대로 두고 탭을 하나 더 둔다 — 두 경로를 같은 앱에서
// 나란히 돌려 보기 위해서다. 산출 형태가 같아 스냅샷도 서로 읽힌다.
//
// 팩(data/packs-fineract.js, 16.5MB)은 fineract 데이터셋에서만 로드된다.
// ============================================================
(function () {
  const { useState: pUseState, useRef: pUseRef } = React;
  const mono = { fontFamily: "var(--mono)" };
  const CONF_COLOR = { HIGH: "var(--accent)", MEDIUM: "var(--med, #e8b341)", LOW: "var(--low, #e06b5e)" };

  function PackScreen() {
    const PACKS = window.RENDER_PACKS || null;
    const [results, setResults] = pUseState({});
    const [active, setActive] = pUseState(null);
    const [note, setNote] = pUseState(null);
    const [busy, setBusy] = pUseState(false);
    const [q, setQ] = pUseState("");
    const abortRef = pUseRef(false);

    if (!PACKS) return (
      <div style={{ padding: 40, color: "var(--dim)", ...mono, fontSize: 14 }}>
        팩이 로드되지 않았습니다. Fineract 데이터셋에서만 사용할 수 있습니다
        (좌측 상단 데이터셋 셀렉터에서 Fineract 선택).
      </div>);

    const allCols = Object.keys(PACKS);
    const cols = q.trim() ? allCols.filter((c) => c.toLowerCase().includes(q.trim().toLowerCase())) : allCols;
    const byTable = {};
    for (const c of cols) (byTable[c.split(".")[0]] = byTable[c.split(".")[0]] || []).push(c);
    const done = allCols.filter((c) => results[c] && results[c].answer);

    const setRes = (cid, patch) => setResults((p) => ({ ...p, [cid]: { ...(p[cid] || {}), ...patch } }));

    async function runOne(cid) {
      if (!window.RenderAPI.hasKey()) {
        setNote("API 키가 필요합니다 — Render 탭에서 입력하거나 '스냅샷 불러오기'로 재생하세요.");
        setTimeout(() => setNote(null), 5000); return;
      }
      setRes(cid, { status: "running", answer: null, trace: null, error: null });
      setActive(cid);
      const t0 = performance.now();
      try {
        const out = await window.RenderAgentPack.run(cid, {
          packs: PACKS, system: window.RenderPromptPackV1.PACK,
          callModel: (args) => window.RenderAPI.callModel(args, { onRetry: (a) => setNote(`재시도 ${a}회…`) }),
          onStep: () => {},
        });
        setRes(cid, { status: "done", answer: out.answer, trace: out.trace,
                      error: out.error || null, elapsed_ms: Math.round(performance.now() - t0) });
      } catch (e) {
        setRes(cid, { status: "done", answer: null, error: String(e.message || e) });
      }
      setNote(null);
    }

    async function runAll() {
      setBusy(true); abortRef.current = false;
      for (const cid of cols) {
        if (abortRef.current) break;
        if (results[cid] && results[cid].answer) continue;
        await runOne(cid);
      }
      setBusy(false);
    }

    function saveSnapshot() {
      const snap = { version: 1, kind: "render", mode: "v3", model: window.RenderAPI.getModel(),
        prompt_id: "pack_v1", created: new Date().toISOString(),
        results: Object.fromEntries(Object.entries(results).filter(([, r]) => r && r.trace)
          .map(([c, r]) => [c, { trace: r.trace, answer: r.answer }])) };
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify(snap)], { type: "application/json" }));
      a.download = "pack-snapshot-v1.json"; a.click();
    }
    function loadFile(ev) {
      const f = ev.target.files[0]; if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        try {
          const s = JSON.parse(rd.result);
          const res = s && s.results ? s.results : s;
          const loaded = {};
          for (const [c, r] of Object.entries(res)) loaded[c] = { status: "done", answer: r.answer, trace: r.trace };
          setResults(loaded);
          setNote(`스냅샷 로드 — ${Object.keys(loaded).length}컬럼 · ${s.model || ""}`);
          setTimeout(() => setNote(null), 4000);
        } catch (e) { setNote("스냅샷 파일 오류: " + e.message); setTimeout(() => setNote(null), 4000); }
      };
      rd.readAsText(f); ev.target.value = "";
    }

    const cur = active ? results[active] : null;
    const pack = active ? PACKS[active] : null;

    return (
      <div style={{ display: "flex", height: "calc(100vh - 52px)", ...mono }}>
        {/* 좌: 컬럼 목록 */}
        <div style={{ width: 340, borderRight: "1px solid var(--rule)", overflowY: "auto", padding: "10px 8px" }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="컬럼 검색"
            style={{ ...mono, width: "100%", fontSize: 13, padding: "5px 8px", marginBottom: 8,
                     background: "rgba(0,0,0,0.3)", border: "1px solid var(--rule)", borderRadius: 4, color: "var(--text)" }} />
          <div style={{ fontSize: 12, color: "var(--dim)", marginBottom: 6 }}>
            {cols.length}컬럼 · 완료 {done.length}
          </div>
          {Object.entries(byTable).map(([t, cs]) => (
            <div key={t} style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 12, color: "var(--accent)", padding: "3px 4px" }}>{t} ({cs.length})</div>
              {cs.map((c) => {
                const r = results[c];
                const dot = !r ? "var(--dim)" : r.status === "running" ? "var(--med, #e8b341)"
                          : r.answer ? (CONF_COLOR[r.answer.confidence] || "var(--dim)") : "var(--low, #e06b5e)";
                return (
                  <div key={c} onClick={() => setActive(c)}
                    style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, padding: "3px 6px",
                             cursor: "pointer", borderRadius: 3,
                             background: active === c ? "rgba(255,255,255,0.07)" : "transparent",
                             color: active === c ? "var(--text)" : "var(--muted, var(--dim))" }}>
                    <span style={{ width: 6, height: 6, borderRadius: 3, background: dot, flexShrink: 0 }} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {c.split(".").slice(1).join(".")}
                    </span>
                  </div>);
              })}
            </div>))}
        </div>

        {/* 우: 실행·결과 */}
        <div style={{ flex: 1, overflowY: "auto", padding: "12px 18px" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
            <Btn on={!!active && !busy} color="var(--accent)" onClick={() => runOne(active)}>실행</Btn>
            <Btn on={!busy} color="var(--sig, var(--accent))" onClick={runAll}>전체 실행 ({cols.length})</Btn>
            {busy && <Btn on={true} color="var(--low, #e06b5e)" onClick={() => { abortRef.current = true; }}>중단</Btn>}
            <span style={{ flex: 1 }} />
            <Btn on={done.length > 0} color="var(--dim)" onClick={saveSnapshot}>스냅샷 저장</Btn>
            <label style={{ fontSize: 12.5, background: "rgba(255,255,255,0.06)", border: "1px solid var(--rule)",
                            borderRadius: 4, padding: "5px 10px", cursor: "pointer" }}>
              스냅샷 불러오기
              <input type="file" accept=".json" style={{ display: "none" }} onChange={loadFile} />
            </label>
          </div>
          {note && <div style={{ fontSize: 13, color: "var(--med, #e8b341)", marginBottom: 8 }}>{note}</div>}

          {!active && <div style={{ color: "var(--dim)", fontSize: 13.5, marginTop: 20 }}>
            좌측에서 컬럼을 고르세요. 팩 하나당 모델 호출 1회로 슬롯을 채웁니다.
          </div>}

          {pack && <PackSummary pack={pack} />}
          {cur && cur.status === "running" && <div style={{ color: "var(--med, #e8b341)", fontSize: 13.5, animation: "pulse 1s infinite" }}>실행 중…</div>}
          {cur && cur.error && <div style={{ color: "var(--low, #e06b5e)", fontSize: 13.5 }}>실패: {cur.error}</div>}
          {cur && cur.answer && <AnswerCard a={cur.answer} ms={cur.elapsed_ms} />}
        </div>
      </div>);
  }

  function PackSummary({ pack }) {
    const cl = pack.closure || {};
    const rt = pack.reftable || {};
    const en = (pack.enum || {}).definition || {};
    const chip = (label, val, tone) => (
      <span style={{ fontSize: 12, border: `1px solid ${tone || "var(--rule)"}`, borderRadius: 4,
                     padding: "2px 7px", color: tone || "var(--muted, var(--dim))" }}>
        {label} <b style={{ color: "var(--text)" }}>{val}</b>
      </span>);
    return (
      <div style={{ border: "1px solid var(--rule)", borderRadius: 6, padding: "10px 12px", marginBottom: 12 }}>
        <div style={{ fontSize: 14, color: "var(--text)", marginBottom: 8 }}>{pack.column}</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {chip("타입", (pack.schema || {}).type)}
          {chip("java", (pack.orm || {}).java_type || "—")}
          {chip("값", ((pack.profile || {}).distinct_sample || []).length || `min/max`)}
          {chip("null률", (pack.profile || {}).null_rate)}
          {chip("reftable", rt.link || (rt.note ? "제외" : "—"),
                rt.link === "exact_name" ? "var(--accent)" : undefined)}
          {chip("enum", en.found ? en.type : "미도달", en.found ? "var(--accent)" : undefined)}
          {cl.skipped ? chip("폐포", "생략")
            : chip("폐포", `정의 ${(cl.definitions || []).length} · 사용처 ${Object.keys(cl.usages || {}).length}`)}
        </div>
      </div>);
  }

  function AnswerCard({ a, ms }) {
    const tone = CONF_COLOR[a.confidence] || "var(--dim)";
    const Row = ({ k, children }) => (
      <div style={{ display: "flex", gap: 14, padding: "7px 0", borderTop: "1px solid var(--rule)" }}>
        <span style={{ fontSize: 12, color: "var(--dim)", width: 96, flexShrink: 0 }}>{k}</span>
        <span style={{ fontSize: 13.5, color: "var(--text)", lineHeight: 1.55, flex: 1 }}>{children}</span>
      </div>);
    return (
      <div style={{ border: `1px solid ${tone}55`, borderLeft: `2px solid ${tone}`, borderRadius: 6, padding: "10px 14px" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginBottom: 4 }}>
          <span style={{ fontSize: 13, color: tone, letterSpacing: "0.05em" }}>{a.confidence}</span>
          {a.needs_review && <span style={{ fontSize: 12, color: "var(--low, #e06b5e)" }}>needs_review</span>}
          <span style={{ flex: 1 }} />
          {ms != null && <span style={{ fontSize: 12, color: "var(--dim)" }}>{(ms / 1000).toFixed(1)}s · 호출 1회</span>}
        </div>
        <div style={{ fontSize: 14, color: "var(--text)", lineHeight: 1.6, marginBottom: 6 }}>{a.description}</div>
        <Row k="capability">
          {(a.capability || {}).primary || <i style={{ color: "var(--dim)" }}>null</i>}
          {((a.capability || {}).alternatives || []).length > 0 &&
            <span style={{ color: "var(--med, #e8b341)" }}> · 후보 {JSON.stringify(a.capability.alternatives)}</span>}
        </Row>
        <Row k="codedict">
          {(a.codedict || []).length
            ? <span style={{ ...mono, fontSize: 12.5 }}>{a.codedict.map((e) => `${e.value}=${e.label}`).join(" · ")}</span>
            : <i style={{ color: "var(--dim)" }}>비어 있음</i>}
        </Row>
        <Row k="format">{a.format || <i style={{ color: "var(--dim)" }}>null</i>}</Row>
        <Row k="aggregation">
          {(a.aggregation || {}).additive
            ? `${a.aggregation.additive}${(a.aggregation.suggested || []).length ? " · " + a.aggregation.suggested.join(", ") : ""}`
            : <i style={{ color: "var(--dim)" }}>null</i>}
        </Row>
        {a.review_note ? <Row k="review_note">{a.review_note}</Row> : null}
        {a.thinking ? <Row k="thinking"><span style={{ color: "var(--muted, var(--dim))", fontStyle: "italic" }}>{a.thinking}</span></Row> : null}
      </div>);
  }

  function Btn({ on, color, onClick, children }) {
    return (
      <button disabled={!on} onClick={onClick}
        style={{ fontSize: 12.5, padding: "5px 12px", borderRadius: 4, cursor: on ? "pointer" : "default",
                 background: on ? color + "22" : "transparent", color: on ? color : "var(--dim)",
                 border: `1px solid ${on ? color : "var(--rule)"}` }}>{children}</button>);
  }

  window.PackScreen = PackScreen;
})();
