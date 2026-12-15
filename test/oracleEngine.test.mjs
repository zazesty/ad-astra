/**
 * Unit tests for ask_oracle's routing logic — buildSlots / capEffort /
 * buildRoutePlan. Pure, no network. Run after `npm run build`.
 */
import {
  buildSlots,
  capEffort,
  buildRoutePlan,
  assemble,
  synthesizeJudgeSlug,
  FUSION_MODEL_SLUG,
  DEFAULT_FUSION_PRESET,
} from "../build/oracleEngine.js";

let passed = 0,
  failed = 0;
function ok(cond, label) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.log(`  ✗ ${label}`);
  }
}

// minimal Classification factory
const C = (over = {}) => ({
  difficulty: "moderate",
  domains: ["x"],
  needs_x: false,
  needs_grounding: false,
  suggested_lens: "default",
  suggested_panel_n: 1,
  reasoning_effort: "high",
  rationale: "r",
  ...over,
});

console.log("Unit: capEffort");
ok(capEffort("high", "low") === "low", "caps high→low");
ok(capEffort("low", "high") === "low", "never raises low→high");
ok(capEffort("medium") === "medium", "no cap passthrough");

console.log("\nUnit: buildSlots — base / capabilities");
{
  const s = buildSlots(C(), {});
  ok(s.length === 2, "auto-fill always draws at least 2 perspectives even when classifier says 1");
  ok(/opus/i.test(s[0].model_slug) && s[1].model_slug === "meta/muse-wonder", "default 2-seat head: opus then muse-wonder");
  const sOne = buildSlots(C(), { n: 1 });
  ok(sOne.length === 1 && sOne[0].id === "auto", "internal n=1 still yields single auto seat");
  ok(sOne[0].provider === "openrouter", "auto seat is openrouter");
}
{
  const s = buildSlots(C({ needs_x: true }), {});
  ok(
    s.some((x) => x.id === "gemini-grounded" && x.provider === "openrouter" && x.grounded === true) &&
      !s.some((x) => x.id === "grok-x"),
    "needs_x → soft-deprecated, routes to grounded Gemini seat",
  );
}
{
  const s = buildSlots(C({ needs_grounding: true }), {});
  const g = s.find((x) => x.id === "gemini-grounded");
  ok(!!g && g.provider === "openrouter" && g.grounded === true, "needs_grounding → OR-native grounded gemini seat");
}
{
  // deprecated needs_x + needs_grounding deduplicate onto one gemini-grounded seat, plus 1 reasoning seat to meet the 2-perspective floor
  const s = buildSlots(C({ needs_x: true, needs_grounding: true, suggested_panel_n: 1 }), {});
  ok(s.length === 2 && s[0].id === "gemini-grounded" && !s.slice(1).some((x) => x.grounded), "needs_x + needs_grounding collapse onto single grounded seat + 1 reasoning seat");
}

console.log("\nUnit: buildSlots — panel sizing & overrides");
{
  // Grok-primary default (Proposal A): opus → muse → neon → sol, NO grok opinion seat
  const s = buildSlots(C({ suggested_panel_n: 3 }), {});
  ok(s.length === 3, "panel_n=3 → 3 seats");
  ok(!s.some((x) => x.provider === "grok-direct" && !x.grok_grounding), "default panel has NO grok-direct reasoning seat (Grok-primary)");
  ok(s.some((x) => x.provider === "openrouter" && /gemini/i.test(x.model_slug)), "default panel includes a gemini seat");
  ok(s.some((x) => x.model_slug === "meta/muse-wonder"), "default panel includes muse-wonder");
}
{
  // Proposal A 4-seat Grok caller: opus → muse → neon → sol
  const s = buildSlots(C({ suggested_panel_n: 4 }), {});
  ok(s.length === 4, "panel_n=4 → 4 seats");
  ok(/opus/i.test(s[0].model_slug) && s[1].model_slug === "meta/muse-wonder", "default 4-seat head: opus then muse-wonder");
  ok(/gemini/i.test(s[2].model_slug), "neon is 3rd");
  ok(/gpt/i.test(s[3].model_slug), "sol is 4th");
  ok(!s.some((x) => x.provider === "grok-direct" && !x.grok_grounding), "default 4-seat: still no grok-direct reasoning");
}
{
  // Seats 5+ repeat Opus, Muse Wonder, Neon, Sol.
  const s = buildSlots(C(), { n: 8 });
  ok(s.length === 8, "n=8 → 8 seats");
  ok(/opus/i.test(s[4].model_slug), "5th seat repeats opus");
  ok(s[5].model_slug === "meta/muse-wonder", "6th seat repeats muse-wonder");
  ok(/gemini/i.test(s[6].model_slug), "7th seat repeats gemini");
  ok(/gpt/i.test(s[7].model_slug), "8th seat repeats sol");
  ok(new Set(s.map((x) => x.id)).size === 8, "repeating cycle keeps seat ids unique");
  ok(!s.some((x) => x.provider === "grok-direct"), "repeated cycle still has no grok opinion seat");
  const nine = buildSlots(C(), { n: 9 });
  ok(/opus/i.test(nine[8].model_slug) && nine[8].id !== nine[0].id, "9th seat is opus again, with its own id");
}
{
  // A grounded Gemini is seat 1. The fill starts at Opus, Muse Wonder, Sol, then Gemini returns on the next cycle.
  const s = buildSlots(C({ needs_grounding: true }), { n: 8 });
  ok(s[0].id === "gemini-grounded" && s[0].grounded === true, "grounded gemini leads");
  ok(/opus/i.test(s[1].model_slug), "after grounded gemini the next seat is opus");
  ok(s[2].model_slug === "meta/muse-wonder", "then muse-wonder");
  ok(/gpt/i.test(s[3].model_slug), "then sol");
  ok(/gemini/i.test(s[4].model_slug) && !s[4].grounded, "gemini returns on the next cycle as a reasoning seat");
  ok(/gpt/i.test(s[7].model_slug), "8th seat is repeated sol");
}

{
  // default 2-seat: opus + muse-wonder
  const s = buildSlots(C({ suggested_panel_n: 2 }), {});
  ok(s.length === 2, "panel_n=2 → 2 seats");
  ok(/opus/i.test(s[0].model_slug) && s[1].model_slug === "meta/muse-wonder", "default 2-seat: opus + muse-wonder");
  ok(!s.some((x) => x.provider === "grok-direct"), "default 2-seat: no grok-direct");
}
{
  // 3-seat Grok-primary: opus → muse-wonder → neon. sol waits for 4th.
  const s = buildSlots(C({ suggested_panel_n: 3 }), {});
  ok(s.length === 3, "panel_n=3 → 3 seats");
  ok(/opus/i.test(s[0].model_slug), "default 3-seat: opus leads");
  ok(s[1].model_slug === "meta/muse-wonder", "default 3-seat: muse-wonder second");
  ok(/gemini/i.test(s[2].model_slug), "default 3-seat: neon is the third");
  ok(!s.some((x) => /gpt/i.test(x.model_slug)), "default 3-seat: sol waits for 4th");
}
{
  // opt-in full cross-family for non-Grok callers (exclude_family none/off)
  const s = buildSlots(C({ suggested_panel_n: 3 }), { exclude_family: "none" });
  ok(/gemini/i.test(s[0].model_slug), "none: gemini leads");
  ok(s[1].provider === "openrouter" && s[1].model_slug === "x-ai/grok-4.7", "none: grok contrarian second via OR");
  ok(/gpt/i.test(s[2].model_slug), "none: gpt third");
}
{
  // deprecated needs_x adds gemini-grounded → filler adds sonnet, sol (no duplicate gemini)
  const s = buildSlots(C({ needs_x: true, suggested_panel_n: 2 }), {});
  ok(s[0].id === "gemini-grounded", "deprecated needs_x seats gemini-grounded first");
  ok(/sonnet|claude/i.test(s[1].model_slug), "missing sonnet family is seeded next");
}
{
  // exclude_family:"grok" is legacy synonym for default Grok-primary pool
  const s1 = buildSlots(C({ suggested_panel_n: 1 }), { exclude_family: "grok" });
  ok(s1.length === 2 && /opus/i.test(s1[0].model_slug) && s1[1].model_slug === "meta/muse-wonder", "grok-caller panel_n=1 floors to 2 seats (opus + muse-wonder)");
  const sExact1 = buildSlots(C({ suggested_panel_n: 1 }), { exclude_family: "grok", n: 1 });
  ok(sExact1.length === 1 && /opus/i.test(sExact1[0].model_slug), "grok-caller internal n=1 → single opus seat");

  const s2 = buildSlots(C({ suggested_panel_n: 2 }), { exclude_family: "grok" });
  ok(s2.length === 2, "grok-caller n=2 → 2 seats");
  ok(s2.every((x) => x.provider !== "grok-direct" || !!x.grok_grounding), "grok-caller reasoning seats have NO grok-direct voice");
  ok(/opus/i.test(s2[0].model_slug) && s2[1].model_slug === "meta/muse-wonder", "grok-caller n=2 → opus then muse-wonder");

  const s3 = buildSlots(C({ suggested_panel_n: 3 }), { exclude_family: "grok" });
  ok(s3.length === 3, "grok-caller n=3 → 3 seats");
  ok(/gemini/i.test(s3[2].model_slug), "grok-caller n=3 → neon is the 3rd voice");
  ok(!s3.some((x) => x.provider === "grok-direct" && !x.grok_grounding), "no grok-direct REASONING seat anywhere on a grok-caller panel");
}
{
  // deprecated needs_x routes to gemini-grounded; reasoning fills opus -> muse-wonder on grok-caller panel
  const s = buildSlots(C({ needs_x: true, suggested_panel_n: 3 }), { exclude_family: "grok" });
  ok(s[0].id === "gemini-grounded" && s[0].provider === "openrouter", "deprecated needs_x → gemini-grounded");
  ok(!s.slice(1).some((x) => x.provider === "grok-direct" || /grok/i.test(x.model_slug)), "no grok reasoning seat on grok-caller panel");
  ok(/opus/i.test(s[1].model_slug) && s[2].model_slug === "meta/muse-wonder", "reasoning voices fill opus → muse-wonder after gemini-grounded");
}
{
  const s = buildSlots(C({ needs_x: true, suggested_panel_n: 3 }), {});
  ok(s.length === 3 && s[0].id === "gemini-grounded", "capability seat counts toward panel size, listed first");
}
{
  const s = buildSlots(C(), { n: 2 });
  ok(s.length === 2, "ov.n forces seat count");
}
{
  const raised = buildSlots(C({ suggested_panel_n: 1 }), { min_perspectives: 3 });
  ok(raised.length === 3, "min_perspectives floors a 1-seat classifier to 3");
  ok(/opus/i.test(raised[0].model_slug) && raised[1].model_slug === "meta/muse-wonder" && /gemini/i.test(raised[2].model_slug), "floor of 3 is opus, muse-wonder, neon");
  const kept = buildSlots(C({ suggested_panel_n: 4 }), { min_perspectives: 2 });
  ok(kept.length === 4, "min_perspectives does not shrink a larger classifier pick");
  const more = buildSlots(C({ suggested_panel_n: 1 }), { min_perspectives: 8 });
  ok(more.length === 8, "min_perspectives 8 is the opt-in second cycle");
  ok(/gpt/i.test(more[3].model_slug) && /gpt/i.test(more[7].model_slug), "past four, the same four repeat");
}
{
  const s = buildSlots(C({ needs_x: true, needs_grounding: true }), { n: 1 });
  ok(s.length === 1 && s[0].id === "gemini-grounded", "ov.n=1 kept when deprecated needs_x collapses into gemini-grounded");
}
{
  const s = buildSlots(C({ reasoning_effort: "high" }), { max_effort: "low" });
  ok(s.every((x) => x.reasoning_effort === "low"), "max_effort caps effort");
}
{
  // explicit reasoning_effort is the caller's intent — it WINS over max_effort
  const s = buildSlots(C(), { reasoning_effort: "high", max_effort: "low" });
  ok(s.every((x) => x.reasoning_effort === "high"), "explicit reasoning_effort beats max_effort");
}
{
  const s = buildSlots(C({ reasoning_effort: "high" }), { reasoning_effort: "low" });
  ok(s.every((x) => x.reasoning_effort === "low"), "explicit reasoning_effort overrides default");
}
{
  // Classifier high effort does NOT touch seat effort — Neon/Grok/Opus/Muse stay low, Sol medium
  const s = buildSlots(C({ reasoning_effort: "high", suggested_panel_n: 4 }), {});
  ok(s.every((x) => x.reasoning_effort === (/neon|argon|grok|muse|opus/i.test(x.model_slug) ? "low" : "medium")), "classifier high does not alter standing defaults (neon/grok/opus/muse low, sol medium)");
  const sWithGrok = buildSlots(C({ reasoning_effort: "high", suggested_panel_n: 3 }), { caller_family: "claude" });
  const grok = sWithGrok.find((x) => x.model_slug === "x-ai/grok-4.7");
  ok(grok && grok.reasoning_effort === "low", "grok stays at default low under classifier high");
  const neon = sWithGrok.find((x) => /neon/i.test(x.model_slug));
  ok(neon && neon.reasoning_effort === "low", "neon stays at default low under classifier high");
  const sExplicit = buildSlots(C({ suggested_panel_n: 3 }), { caller_family: "claude", reasoning_effort: "high" });
  const grokExplicit = sExplicit.find((x) => x.model_slug === "x-ai/grok-4.7");
  ok(grokExplicit && grokExplicit.reasoning_effort === "high", "explicit reasoning_effort sets Grok to high");
}
{
  // Classifier low effort does NOT touch seat effort — Neon/Grok/Opus/Muse stay low, Sol medium
  const s = buildSlots(C({ reasoning_effort: "low", suggested_panel_n: 4 }), {});
  ok(s.every((x) => x.reasoning_effort === (/neon|argon|grok|muse|opus/i.test(x.model_slug) ? "low" : "medium")), "classifier low does not alter standing defaults (neon/grok/opus/muse low, sol medium)");
}
{
  const s = buildSlots(C(), { force_x: true, force_grounding: true });
  ok(s.some((x) => x.id === "gemini-grounded") && !s.some((x) => x.id === "grok-x"), "deprecated force_x + force_grounding route to gemini-grounded");
}
{
  const s = buildSlots(C(), { lens: "austrian" });
  ok(s.every((x) => x.lens === "austrian"), "ov.lens overrides lens on every seat");
}


{
  // Caller awareness (Proposal A): Claude caller -> Neon, Muse Wonder, Grok (no Claude seat)
  const s = buildSlots(C({ suggested_panel_n: 3 }), { caller_family: "claude" });
  ok(s.length === 3, "claude caller n=3");
  ok(/gemini/i.test(s[0].model_slug), "claude caller: neon leads");
  ok(s[1].model_slug === "meta/muse-wonder", "claude caller: muse-wonder second");
  ok(s[2].provider === "openrouter" && s[2].model_slug === "x-ai/grok-4.7", "claude caller: grok third via OR");
  ok(!s.some((x) => /claude|sonnet|opus/i.test(x.model_slug)), "claude caller: no claude seat");
}
{
  // Caller awareness (Proposal A): OpenAI caller -> Opus, Muse Wonder, Grok (no GPT seat)
  const s = buildSlots(C({ suggested_panel_n: 3 }), { caller_family: "openai" });
  ok(s.length === 3, "openai caller n=3");
  ok(/opus/i.test(s[0].model_slug), "openai caller: opus leads");
  ok(s[1].model_slug === "meta/muse-wonder", "openai caller: muse-wonder second");
  ok(s[2].provider === "openrouter" && s[2].model_slug === "x-ai/grok-4.7", "openai caller: grok third via OR");
  ok(!s.some((x) => /gpt/i.test(x.model_slug)), "openai caller: no gpt seat");
}
{
  // Caller awareness (Proposal A): Google caller -> Opus, Muse Wonder, Grok (no Gemini seat)
  const s = buildSlots(C({ suggested_panel_n: 3 }), { caller_family: "google" });
  ok(s.length === 3, "google caller n=3");
  ok(/opus/i.test(s[0].model_slug), "google caller: opus leads");
  ok(s[1].model_slug === "meta/muse-wonder", "google caller: muse-wonder second");
  ok(s[2].provider === "openrouter" && s[2].model_slug === "x-ai/grok-4.7", "google caller: grok third via OR");
  ok(!s.some((x) => /gemini/i.test(x.model_slug)), "google caller: no gemini seat");
}
{
  // Caller awareness (Proposal A): Grok caller -> Opus, Muse Wonder, Neon (no Grok seat)
  const s = buildSlots(C({ suggested_panel_n: 3 }), { caller_family: "grok" });
  ok(s.length === 3, "grok caller n=3");
  ok(/opus/i.test(s[0].model_slug), "grok caller: opus leads");
  ok(s[1].model_slug === "meta/muse-wonder", "grok caller: muse-wonder second");
  ok(/gemini/i.test(s[2].model_slug), "grok caller: neon third");
  ok(!s.some((x) => x.provider === "grok-direct" || /grok/i.test(x.model_slug)), "grok caller: no grok opinion seat");
}
{
  // Caller awareness floor-to-2 (Proposal A: fast/reliable pairs on 2-seat calls)
  const sGrok = buildSlots(C({ suggested_panel_n: 1 }), { caller_family: "grok" });
  ok(sGrok.length === 2 && /opus/i.test(sGrok[0].model_slug) && sGrok[1].model_slug === "meta/muse-wonder", "grok caller panel_n=1 floors to 2 (opus + muse)");
  const sClaude = buildSlots(C({ suggested_panel_n: 1 }), { caller_family: "claude" });
  ok(sClaude.length === 2 && /gemini/i.test(sClaude[0].model_slug) && sClaude[1].model_slug === "meta/muse-wonder", "claude caller panel_n=1 floors to 2 (neon + muse)");
  const sOpenai = buildSlots(C({ suggested_panel_n: 1 }), { caller_family: "openai" });
  ok(sOpenai.length === 2 && /opus/i.test(sOpenai[0].model_slug) && sOpenai[1].model_slug === "meta/muse-wonder", "openai caller panel_n=1 floors to 2 (opus + muse)");
  const sGoogle = buildSlots(C({ suggested_panel_n: 1 }), { caller_family: "google" });
  ok(sGoogle.length === 2 && /opus/i.test(sGoogle[0].model_slug) && sGoogle[1].model_slug === "meta/muse-wonder", "google caller panel_n=1 floors to 2 (opus + muse)");
}
{
  // Deprecated needs_x adds gemini-grounded -> Claude caller fills Muse Wonder next
  const s = buildSlots(C({ needs_x: true, suggested_panel_n: 2 }), { caller_family: "claude" });
  ok(s[0].id === "gemini-grounded", "gemini-grounded capability seat leads");
  ok(s[1].provider === "openrouter" && s[1].model_slug === "meta/muse-wonder", "next reasoning seat for Claude caller is muse-wonder");
}

console.log("\nUnit: buildRoutePlan");
{
  const s = buildSlots(C({ needs_x: true, needs_grounding: true, domains: ["econ"], rationale: "rx" }), { caller_family: "claude", min_perspectives: 3 });
  const r = buildRoutePlan(s, C({ needs_x: true, needs_grounding: true, domains: ["econ"], rationale: "rx" }), "classifier", "google/gemini-3.5-flash-lite");
  ok(r.mode === "panel" && r.panel_n === 3, "mode/panel_n from seat count");
  ok(r.used_x_search === false && r.used_grounding === true, "deprecated needs_x leaves used_x_search false, used_grounding true");
  ok(r.models.includes("x-ai/grok-4.7"), "claude 3-seat panel records x-ai/grok-4.7 in models[]");
  ok(r.source === "classifier" && r.classifier_model === "google/gemini-3.5-flash-lite", "decided-by recorded");
  ok(r.classifier_error === undefined, "no error on clean path");
  ok(r.domains[0] === "econ" && r.rationale === "rx", "domains/rationale telemetry carried");
}
{
  const s = buildSlots(C(), {});
  const r = buildRoutePlan(s, C(), "prefilter", null, "boom");
  ok(r.source === "prefilter" && r.classifier_model === null && r.classifier_error === "boom", "fallback route carries classifier_error + null model");
}

console.log("\nUnit: buildSlots — engine:fusion");
{
  const s = buildSlots(C(), { engine: "fusion" });
  ok(s.length === 1 && s[0].id === "fusion", "fusion engine → single fusion seat");
  ok(s[0].model_slug === FUSION_MODEL_SLUG, "fusion seat uses openrouter/fusion slug");
  ok(s[0].fusion_preset === DEFAULT_FUSION_PRESET, "default fusion_preset is general-budget");
}
{
  const s = buildSlots(C({ suggested_panel_n: 4 }), { engine: "fusion", n: 4, exclude_family: "grok" });
  ok(s.length === 1 && s[0].id === "fusion", "fusion ignores panel_size and exclude_family");
}
{
  const s = buildSlots(C(), { engine: "fusion", fusion_preset: "general-high" });
  ok(s[0].fusion_preset === "general-high", "fusion_preset override honored on seat");
}
{
  const s = buildSlots(C({ needs_x: true }), { engine: "fusion", force_grounding: true });
  ok(s.length === 2, "fusion + capability → 1 capability (gemini-grounded) + 1 fusion");
  ok(s.some((x) => x.id === "gemini-grounded") && !s.some((x) => x.id === "grok-x"), "capability seat kept with fusion");
  ok(s[s.length - 1].id === "fusion", "fusion seat trails capabilities");
}
{
  const s = buildSlots(C(), {});
  ok(s.length === 2 && s[0].id !== "fusion", "default path unchanged without engine:fusion (2-seat floor)");
}

console.log("\nUnit: assemble — fusion synthesize + tags");
{
  const fusionSeat = {
    id: "fusion",
    provider: "openrouter",
    model_slug: FUSION_MODEL_SLUG,
    lens: "default",
    reasoning_effort: "high",
  };
  const route = { mode: "single", models: [FUSION_MODEL_SLUG], lens: "default", reasoning_effort: "high", used_x_search: false, used_grounding: false, panel_n: 1, source: "override", classifier_model: null, rationale: "r", engine: "fusion", fusion_preset: "general-budget" };
  const resp = await assemble({}, route, [{ seat: fusionSeat, status: "ok", text: "fusion answer" }], { synthesize: true }, false);
  ok(resp.answer === "fusion answer", "solo fusion + synthesize skips gemini judge");
  ok(!resp.raw, "synthesize path does not return raw");
}
{
  const fusionSeat = {
    id: "fusion",
    provider: "openrouter",
    model_slug: FUSION_MODEL_SLUG,
    lens: "default",
    reasoning_effort: "high",
  };
  const route = { mode: "single", models: [FUSION_MODEL_SLUG], lens: "default", reasoning_effort: "high", used_x_search: false, used_grounding: false, panel_n: 1, source: "override", classifier_model: null, rationale: "r" };
  const resp = await assemble({}, route, [{ seat: fusionSeat, status: "ok", text: "t" }], {}, false);
  ok(resp.raw?.[0]?.tags?.includes("fusion"), "fusion seat tagged fusion in raw output");
}

// B4: hybrid fusion + capability seat, synthesize. The solo-fusion shortcut must NOT
// fire (that regression silently dropped a co-succeeding grounded/x seat + its
// citations, oracleEngine.ts:723); both seats must reach the judge. Offline: stub
// global fetch so the OR judge call is deterministic and networkless.
console.log("\nUnit: assemble — hybrid fusion + capability synth (offline, stubbed OR judge)");
{
  const realFetch = globalThis.fetch;
  let judgeBody = null;
  globalThis.fetch = async (_url, init) => {
    judgeBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "MERGED: fusion + grounded" } }] }),
      text: async () => "",
    };
  };
  try {
    const fusionSeat = { id: "fusion", provider: "openrouter", model_slug: FUSION_MODEL_SLUG, lens: "default", reasoning_effort: "high" };
    const groundedSeat = { id: "gemini-grounded", provider: "openrouter", model_slug: "google/gemini-pro-latest", grounded: true, lens: "default", reasoning_effort: "high" };
    const route = { mode: "panel", models: [FUSION_MODEL_SLUG, "google/gemini-pro-latest"], lens: "default", reasoning_effort: "high", used_x_search: false, used_grounding: false, panel_n: 2, source: "override", classifier_model: null, rationale: "r", engine: "fusion", fusion_preset: "general-budget" };
    const results = [
      { seat: fusionSeat, status: "ok", text: "fusion answer" },
      { seat: groundedSeat, status: "ok", text: "grounded answer", citations: ["https://src.example/a"] },
    ];
    const resp = await assemble({ openrouterApiKey: "test-key" }, route, results, { synthesize: true }, false);
    ok(resp.answer === "MERGED: fusion + grounded", "hybrid → judge merges (solo-fusion shortcut skipped)");
    ok(!resp.raw, "hybrid synthesize returns answer, no raw");
    const judgeInput = (judgeBody?.messages ?? []).map((m) => m.content).join("\n");
    ok(judgeInput.includes("fusion answer") && judgeInput.includes("grounded answer"), "both seats fed to judge (capability seat not dropped)");
    ok(judgeInput.includes("https://src.example/a"), "capability citations preserved into judge input");
    ok(judgeBody?.model === "google/gemini-4-neon" && judgeBody?.reasoning?.effort === "low" && judgeBody?.service_tier === undefined, "synthesize judge sends neon low without priority");
    ok(route.used_grounding === true, "realized used_grounding true when grounded seat ok");
  } finally {
    globalThis.fetch = realFetch;
  }
}

console.log("\nUnit: assemble — REALIZED capability flags (route reflects what fired)");
{
  const cc = C({ needs_x: true, needs_grounding: true, suggested_panel_n: 2 });
  const seats = buildSlots(cc, {});
  const route = buildRoutePlan(seats, cc, "classifier", "m");
  ok(route.used_x_search === false && route.used_grounding === true, "planned flags: x false (deprecated), grounding true");
  const grounded = seats.find((s) => s.id === "gemini-grounded");
  const sonnet = seats.find((s) => s.id !== "gemini-grounded");
  // grounded seat TIMED OUT, sonnet ok → grounding must drop to false
  const resp = await assemble(
    {},
    route,
    [
      { seat: sonnet, status: "ok", text: "t" },
      { seat: grounded, status: "timeout", error: "timed out" },
    ],
    {},
    false,
  );
  ok(resp.route.used_grounding === false, "timed-out grounded seat → used_grounding flips to false (no lie)");
  ok(resp.route.used_x_search === false, "used_x_search stays false");
  ok(resp.degraded === true, "a non-ok seat marks the response degraded");
}
{
  const cc = C({ needs_grounding: true });
  const seats = buildSlots(cc, {});
  const route = buildRoutePlan(seats, cc, "classifier", "m");
  const grounded = seats.find((s) => s.id === "gemini-grounded");
  const resp = await assemble({}, route, [{ seat: grounded, status: "ok", text: "t", citations: ["c"] }], {}, false);
  ok(resp.route.used_grounding === true, "ok grounded seat → used_grounding stays true");
}

console.log("\nUnit: caller_family=google never seats Neon (auto grounding & force_grounding)");
{
  const sAuto = buildSlots(C({ needs_grounding: true, suggested_panel_n: 3 }), { caller_family: "google" });
  ok(sAuto.length === 3, "google + needs_grounding keeps 3 seats");
  ok(!sAuto.some((x) => /gemini|neon/i.test(x.model_slug)), "google + needs_grounding never seats Gemini/Neon");
  ok(!sAuto.some((x) => x.grounded), "google + classifier-only needs_grounding drops auto grounded seat");
  ok(/opus/i.test(sAuto[0].model_slug) && sAuto[1].model_slug === "meta/muse-wonder" && /grok/i.test(sAuto[2].model_slug), "google + needs_grounding fills opus → muse-wonder → grok");

  const sForced = buildSlots(C({ suggested_panel_n: 3 }), { caller_family: "google", force_grounding: true });
  ok(sForced.length === 3, "google + force_grounding keeps 3 seats");
  ok(sForced[0].id === "gpt-grounded" && sForced[0].grounded === true && /gpt/i.test(sForced[0].model_slug), "google + force_grounding seats gpt-grounded (non-Gemini)");
  ok(!sForced.some((x) => /gemini|neon/i.test(x.model_slug)), "google + force_grounding never seats Gemini/Neon");
}

console.log("\nUnit: synthesizeJudgeSlug — first in line for second perspectives");
{
  ok(/opus/i.test(synthesizeJudgeSlug("grok")), "grok caller judge → opus");
  ok(/gemini-4-neon/i.test(synthesizeJudgeSlug("claude")), "claude caller judge → neon");
  ok(/opus/i.test(synthesizeJudgeSlug("openai")), "openai caller judge → opus");
  ok(/opus/i.test(synthesizeJudgeSlug("google")), "google caller judge → opus");
  ok(/gemini-4-neon/i.test(synthesizeJudgeSlug("unknown")), "unknown caller judge → neon fallback");

  const realFetch = globalThis.fetch;
  const models = [];
  globalThis.fetch = async (_url, init) => {
    models.push(JSON.parse(init.body).model);
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "MERGED" } }] }),
      text: async () => "",
    };
  };
  try {
    const s1 = { id: "reason-0", provider: "openrouter", model_slug: "x-ai/grok-4.7", lens: "default", reasoning_effort: "medium" };
    const s2 = { id: "reason-1", provider: "openrouter", model_slug: "~anthropic/claude-sonnet-latest", lens: "default", reasoning_effort: "medium" };
    const route = { mode: "panel", models: [s1.model_slug, s2.model_slug], lens: "default", reasoning_effort: "medium", used_x_search: false, used_grounding: false, panel_n: 2, source: "override", classifier_model: null, rationale: "r" };
    const results = [
      { seat: s1, status: "ok", text: "a1" },
      { seat: s2, status: "ok", text: "a2" },
    ];
    await assemble({ openrouterApiKey: "test-key" }, route, results, { synthesize: true, caller_family: "google" }, false);
    await assemble({ openrouterApiKey: "test-key" }, route, results, { synthesize: true, caller_family: "grok" }, false);
    ok(/opus/i.test(models[0]), "assemble synthesize with caller_family=google uses opus judge (not neon)");
    ok(/opus/i.test(models[1]), "assemble synthesize with caller_family=grok uses opus judge");
  } finally {
    globalThis.fetch = realFetch;
  }
}

console.log("\nUnit: assemble — recovery_note when OR dies and Grok recovers");
{
  const cc = C({ suggested_panel_n: 3 });
  const seats = buildSlots(cc, {});
  const route = buildRoutePlan(seats, cc, "classifier", "m");
  // Force a grok-direct + openrouter gemini pair if not already present.
  const grokSeat = {
    id: "reason-grok",
    provider: "openrouter",
    model_slug: "x-ai/grok-4.7",
    reasoning_effort: "medium",
    lens: "default",
  };
  const gptSeat = {
    id: "reason-gpt",
    provider: "openrouter",
    model_slug: "openai/gpt-5.6-terra",
    reasoning_effort: "high",
    lens: "default",
  };
  const gemSeat = {
    id: "gemini-grounded",
    provider: "openrouter",
    model_slug: "~google/gemini-pro-latest",
    grounded: true,
    reasoning_effort: "high",
    lens: "default",
  };
  const resp = await assemble(
    {},
    route,
    [
      { seat: grokSeat, status: "ok", text: "grok lived", transport: "direct" },
      {
        seat: gptSeat,
        status: "timeout",
        error: "The operation was aborted due to timeout",
      },
      {
        seat: gemSeat,
        status: "timeout",
        error: "OpenRouter /chat/completions network failure: The operation was aborted due to timeout",
      },
    ],
    {},
    false,
  );
  ok(resp.degraded === true, "recovery_note case is degraded");
  ok(
    typeof resp.recovery_note === "string" && /OpenRouter stalled/i.test(resp.recovery_note),
    "recovery_note names OpenRouter stall + Grok recovery",
  );
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
