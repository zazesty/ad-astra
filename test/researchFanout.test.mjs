/**
 * Unit tests for research_fanout pure helpers + timeouts shared module.
 *   node test/researchFanout.test.mjs
 */
import {
  coerceMode,
  dedupeCitations,
  ensureForceX,
  fanoutPhaseSeatRecords,
  MAX_LEGS_HARD,
  summarizeLegs,
} from "../build/researchFanout.js";
import { withTimeout, remainingMs, seatBudgetMs } from "../build/timeouts.js";
import { GEMINI_HELIUM_OR, GEMINI_HELIUM_DIRECT, GEMINI_HYDROGEN_OR, GEMINI_HYDROGEN_DIRECT } from "../build/modelPins.js";

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.error(`  ✗ ${name}`);
  }
}

console.log("Unit: research_fanout helpers + timeouts");

check("coerceMode default", coerceMode("nope") === "gemini_grounded");
check("coerceMode deprecated grok_x falls back to gemini_grounded", coerceMode("grok_x") === "gemini_grounded");
check("coerceMode deprecated x alias falls back to gemini_grounded", coerceMode("x_search") === "gemini_grounded");
check("coerceMode deprecated grok_grounded falls back to gemini_grounded", coerceMode("grok") === "gemini_grounded");

check("dedupeCitations order+unique", JSON.stringify(dedupeCitations(["a", "b", "a", ""])) === JSON.stringify(["a", "b"]));

const plans = ensureForceX([{ query: "q", mode: "gemini_grounded" }], true, 4);
check("ensureForceX is a deprecated no-op (no grok_x added)", plans.length === 1 && !plans.some((p) => p.mode === "grok_x"));
check("ensureForceX preserves leg count at max=1", ensureForceX([{ query: "q", mode: "gemini_grounded" }], true, 1).length === 1);
check("MAX_LEGS_HARD is 5", MAX_LEGS_HARD === 5);
check("GEMINI_HELIUM_OR is google/gemini-helium", GEMINI_HELIUM_OR === "google/gemini-helium");
check("GEMINI_HELIUM_DIRECT is gemini-helium", GEMINI_HELIUM_DIRECT === "gemini-helium");
check("GEMINI_HYDROGEN_OR is google/gemini-4-hydrogen", GEMINI_HYDROGEN_OR === "google/gemini-4-hydrogen");
check("GEMINI_HYDROGEN_DIRECT is gemini-4-hydrogen", GEMINI_HYDROGEN_DIRECT === "gemini-4-hydrogen");

const phases = fanoutPhaseSeatRecords({
  ts: "2026-11-06T00:00:00.000Z",
  question_hash: "abc",
  decompose_ms: 900,
  decompose_source: "classifier",
  synth_ms: 4200,
  gemini_transport: "or",
});
check("phase rows are decompose then synth", phases.map((r) => r.seat_id).join(",") === "decompose,synth");
check("decompose stays out of the gemini family", phases[0].family === "classifier" && phases[0].ok === true);
check("synth effort is unspecified", phases[1].family === "synth" && phases[1].reasoning_effort === "unspecified");
check("synth timeout is classified", fanoutPhaseSeatRecords({
  ts: "2026-11-06T00:00:00.000Z",
  question_hash: "abc",
  decompose_ms: 10,
  decompose_source: "fallback_single",
  synth_ms: 40000,
  synth_error: "research_fanout synth timed out after 40000ms",
  gemini_transport: "direct",
})[1].timed_out === true);
check("skipped decompose writes no row", fanoutPhaseSeatRecords({
  ts: "2026-11-06T00:00:00.000Z",
  question_hash: "abc",
  decompose_ms: 0,
  decompose_source: "not_run",
  gemini_transport: "or",
}).length === 0);

const t0 = Date.now() - 10_000;
check("remainingMs", remainingMs(t0, 85_000) <= 75_000 && remainingMs(t0, 85_000) >= 74_000);
check("seatBudgetMs caps", seatBudgetMs(t0, 85_000, 45_000) === 45_000);
check("seatBudgetMs claude cap 50s", seatBudgetMs(Date.now(), 55_000, 50_000) === 50_000);

let timed = false;
try {
  await withTimeout(new Promise((r) => setTimeout(r, 500)), 30, "t");
} catch (e) {
  timed = /timed out/.test(e.message);
}
check("withTimeout fires", timed);

// E2 soak contract (offline): partial legs → degraded + citation union from ok only.
{
  const partial = summarizeLegs([
    {
      id: "leg-0",
      query: "a",
      mode: "gemini_grounded",
      status: "ok",
      answer: "yes",
      citations: ["https://a.example/1", "https://a.example/2"],
      latency_ms: 100,
    },
    {
      id: "leg-1",
      query: "b",
      mode: "gemini_grounded",
      status: "timeout",
      citations: ["https://should-drop.example"],
      latency_ms: 45_000,
      error: "leg-1 timed out after 45000ms",
    },
    {
      id: "leg-2",
      query: "c",
      mode: "grok_x",
      status: "ok",
      answer: "social",
      citations: ["https://a.example/1", "https://x.example/3"],
      latency_ms: 200,
    },
  ]);
  check("E2 partial degraded", partial.degraded === true);
  check("E2 okCount 2/3", partial.okCount === 2 && partial.slots_status === "2/3 legs ok");
  check(
    "E2 citation union ok-only + dedupe",
    JSON.stringify(partial.citations) ===
      JSON.stringify(["https://a.example/1", "https://a.example/2", "https://x.example/3"]),
  );

  const allOk = summarizeLegs([
    {
      id: "leg-0",
      query: "a",
      mode: "gemini_grounded",
      status: "ok",
      answer: "x",
      citations: ["https://only.example"],
      latency_ms: 1,
    },
  ]);
  check("E2 all-ok not degraded", allOk.degraded === false && allOk.okCount === 1);

  const none = summarizeLegs([
    {
      id: "leg-0",
      query: "a",
      mode: "gemini_grounded",
      status: "error",
      citations: [],
      latency_ms: 1,
      error: "boom",
    },
  ]);
  check("E2 zero-ok degraded empty cites", none.degraded === true && none.citations.length === 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
