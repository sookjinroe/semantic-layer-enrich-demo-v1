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
  // 584 실측(2026-08-06)에서 나온 파싱 실패 10건은 세 가지 기계적 결함이었다.
  // 프롬프트로는 못 막는다 — 이미 "JSON 하나로 답한다"고 명시돼 있다.
  //
  //  (1) 키의 여는 따옴표 누락 — 7건. 항상 codedict 키였고 항상 "alternatives":[] 직후다.
  //        },\n codedict": [],     또는     },\ncodedict: [],
  //  (2) 값 뒤 구분자가 쉼표가 아니라 마침표 — 1건.
  //        "...(0: 아님, 1: 예)".\n"capability": {
  //  (3) 문자열 안의 미이스케이프 따옴표 — 1건.
  //        모든 값이 빈 문자열("")이라   ← 여기서 문자열이 닫혀버린다
  function repairJsonShape(t) {
    let s = t;
    // (1) 줄 첫머리의 키에서 여는 따옴표가 빠진 경우. 값 자리의 문자열은 건드리지
    //     않도록 "직전이 , 또는 { 또는 } 로 끝나는 줄" 뒤에서만 고친다.
    s = s.replace(/([,{}])(\s*\n\s*)([A-Za-z_][A-Za-z0-9_]*)"\s*:/g, '$1$2"$3":');
    s = s.replace(/([,{}])(\s*\n\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, (m, a, b, k) =>
      /^(true|false|null)$/.test(k) ? m : `${a}${b}"${k}":`);
    // (2) 문자열 값 끝의 마침표를 쉼표로. 다음 줄이 키로 시작할 때만.
    s = s.replace(/"\s*\.\s*(\n\s*")/g, '",$1');
    // (3) 문자열 안의 빈 따옴표쌍("")을 이스케이프. 한글 문맥에서만 나타났으므로
    //     앞뒤가 공백·문장부호가 아닌 경우로 한정해 값 구분자와 헷갈리지 않게 한다.
    s = s.replace(/([가-힣])\(""\)/g, '$1(\\"\\")');
    // (4) 문장 안에서 슬롯 값을 따옴표로 인용한 경우 — additive="semi" 처럼.
    //     = 뒤의 여는 따옴표가 문자열을 조기에 닫는다. JSON 의 키:값 구분자는 : 이므로
    //     = 앞의 따옴표쌍은 값 구조일 수 없다 — 문장 속 인용으로 보고 이스케이프한다.
    s = s.replace(/=(\s*)"([A-Za-z0-9_.\-]{1,20})"/g, '=$1\\"$2\\"');
    return s;
  }

  // 584 실측(2026-08-06)에서, JSON 은 멀쩡히 파싱됐는데 **키 이름이 어긋난** 12건이
  // 나왔다: "Codedict" 11건(첫 글자 대문자) · "gregation" 1건(ag 가 잘림).
  // 소비 코드는 answer.codedict 를 읽으므로 이 11건은 값을 채우고도 빈 것으로 보인다.
  // 파싱 실패가 아니라 조용한 유실이라 더 위험하다 — 마지막에 키를 제자리로 돌린다.
  const SLOTS = ["description", "capability", "codedict", "format", "aggregation",
                 "confidence", "review_note", "needs_review", "thinking"];
  function normalizeKeys(obj) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return obj;
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (SLOTS.includes(k)) { out[k] = v; continue; }
      const lower = k.toLowerCase().replace(/[^a-z_]/g, "");
      // 대소문자만 다른 경우 → 그대로 이동. 잘린 경우 → 접미사가 유일하게 맞는 슬롯으로.
      let hit = SLOTS.find((s) => s === lower);
      if (!hit && lower.length >= 4) {
        const tail = SLOTS.filter((s) => s.endsWith(lower));
        if (tail.length === 1) hit = tail[0];
      }
      if (hit && !(hit in out)) out[hit] = v;
      else out[k] = v;                      // 못 가르면 원래 이름으로 남긴다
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
  // 순서가 중요하다. repairRawNewlines는 따옴표 짝을 세어 문자열 내부를 판정하므로,
  // 여는 따옴표가 빠진 입력에 먼저 걸면 짝이 어긋나 줄 구조를 뭉개고 shape 복구가
  // 기대는 개행이 사라진다. 모양을 먼저 바로잡고 개행을 손본다.
  function parseAnswer(raw) {
    const t = stripFences(raw);
    const shape = repairJsonShape(t);
    const cands = [
      ["raw", t],
      ["shape_repair", shape],
      ["newline_repair", repairRawNewlines(t)],
      ["shape+newline", repairRawNewlines(shape)],
    ];
    for (const [via, s] of cands) {
      try { return { ok: true, value: normalizeKeys(JSON.parse(s)), via }; } catch (e) {}
    }
    for (const [, s] of cands.slice(1)) {
      const b = balanced(s);
      if (b) return { ok: true, value: normalizeKeys(b), via: "balanced" };
    }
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
