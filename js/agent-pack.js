// ============================================================
// agent-pack.js — 팩 기반 단일 호출 러너.
//
//   run(cid, { packs, callModel, system, onStep }) → { cid, answer, trace, ops }
//
// agent.js(에이전틱 루프)와 **반환 형태가 같다.** 화면·스냅샷 저장·검산기가
// 그대로 동작하게 하려는 것이다 — 소비처를 건드리지 않고 실행 경로만 교체한다.
// agent.js는 지우지 않는다: A(구 재료+에이전틱)·B(신 재료+에이전틱)가 그것으로 돈다.
//
// 차이:
//   ops = 0        도구 호출이 없다. 낭비 op·unknown(action에 op명 기입)이 원천 소멸한다.
//   trace 1턴      kind:"pack"(무엇을 줬는가) + kind:"answer"(무엇을 냈는가).
//                  "무엇을 봤는가"가 팩으로 명시되어 감사 가능해진다.
//
// parse_error는 소멸하지 않는다 — 최종 JSON은 여전히 파싱 대상이고, A 궤적의
// parse_error 13건 중 8건이 answer 턴이었다. 그래서 복구 파서를 여기에 둔다.
// ============================================================
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.RenderAgentPack = factory();
})(typeof self !== "undefined" ? self : this, function () {

  function stripFences(t) {
    return String(t || "")
      .replace(/<think>[\s\S]*?<\/think>/gi, "")
      .replace(/^\s*```(?:json)?\s*/i, "")
      .replace(/\s*```\s*$/, "")
      .trim();
  }
  // 문자열 리터럴 안의 생 개행을 이스케이프 — description·review_note가 길어지면
  // 줄바꿈을 그대로 넣는 모델이 있다(A 궤적 answer 턴 parse_error 8건).
  function repairRawNewlines(t) {
    let out = "", inStr = false, esc = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (esc) { out += ch; esc = false; continue; }
      if (ch === "\\") { out += ch; esc = true; continue; }
      if (ch === '"') { inStr = !inStr; out += ch; continue; }
      if (inStr && (ch === "\n" || ch === "\r")) { out += ch === "\n" ? "\\n" : ""; continue; }
      out += ch;
    }
    return out;
  }
  function balanced(t) {
    const s = t.indexOf("{"); if (s < 0) return null;
    let d = 0, inStr = false, esc = false;
    for (let i = s; i < t.length; i++) {
      const c = t[i];
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === "{") d++;
      else if (c === "}") { d--; if (!d) { try { return JSON.parse(t.slice(s, i + 1)); } catch (e) { return null; } } }
    }
    return null;
  }
  function parseAnswer(raw) {
    let t = stripFences(raw);
    try { return { ok: true, value: JSON.parse(t), via: "raw" }; } catch (e) {}
    const t2 = repairRawNewlines(t);
    try { return { ok: true, value: JSON.parse(t2), via: "newline_repair" }; } catch (e) {}
    const b = balanced(t2);
    if (b) return { ok: true, value: b, via: "balanced" };
    return { ok: false, raw: t };
  }

  // 팩 → 사용자 메시지. 슬롯 이름을 그대로 노출한다 — 프롬프트가 그 이름으로 읽는 법을
  // 지시하므로 재가공하면 지시와 어긋난다.
  function renderPack(pack) {
    const j = (v) => JSON.stringify(v, null, 1);
    const parts = [`[대상 컬럼] ${pack.column}`, "", "[schema]", j(pack.schema)];
    parts.push("", "[orm]", j(pack.orm));
    parts.push("", "[profile]", j(pack.profile));
    parts.push("", "[reftable]", j(pack.reftable));
    parts.push("", "[enum]", j(pack.enum));
    const cl = pack.closure || {};
    if (cl.skipped) {
      parts.push("", "[closure] 생략 — " + (cl.reason || "FK·감사 컬럼"));
    } else {
      parts.push("", `[closure] 정의 ${(cl.definitions || []).length} · 사용처 파일 ${Object.keys(cl.usages || {}).length}`);
      if ((cl.absent_terms || []).length)
        parts.push(`검색했으나 코퍼스에 없던 식별자: ${cl.absent_terms.join(", ")}`);
      for (const d of cl.definitions || [])
        parts.push("", `--- 정의: ${d.symbol} @ ${d.file}${d.via ? " (" + d.via + ")" : ""}`, d.text);
      for (const [f, segs] of Object.entries(cl.usages || {}))
        parts.push("", `--- 사용처: ${f}`, segs.join("\n…\n"));
    }
    parts.push("", "JSON 하나로 답하라.");
    return parts.join("\n");
  }

  async function run(cid, { packs, callModel, system, onStep }) {
    if (!system) throw new Error("system 프롬프트 미주입");
    const pack = packs && packs[cid];
    if (!pack) throw new Error("팩 없음: " + cid);
    const emit = onStep || (() => {});
    const cl = pack.closure || {};
    const summary = {
      kind: "pack", cid,
      closure_skipped: !!cl.skipped,
      definitions: (cl.definitions || []).length,
      usage_files: Object.keys(cl.usages || {}).length,
      absent_terms: cl.absent_terms || [],
      reftable_link: (pack.reftable || {}).link || null,
      enum_found: !!((pack.enum || {}).definition || {}).found,
    };
    emit(summary);

    const user = renderPack(pack);
    const raw = await callModel({ system, user });
    const p = parseAnswer(raw);
    if (!p.ok) {
      const err = { kind: "parse_error", raw: String(raw).slice(0, 4000) };
      emit(err);
      return { cid, answer: null, trace: [summary, err], ops: 0, error: "parse_error" };
    }
    const answer = p.value;
    const step = { kind: "answer", action: "answer", ...answer, parsed_via: p.via };
    emit(step);
    return { cid, answer, trace: [summary, step], ops: 0 };
  }

  return { run, renderPack, parseAnswer };
});
