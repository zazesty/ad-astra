/**
 * Unit tests for Grok-chat vs Grok-Build budget envelopes + opus remap.
 *   node test/budgetProfile.test.mjs
 */
import {
  budgetProfileFromUserAgent,
  shortUserAgent,
  CLI_BUDGET,
  CHAT_BUDGET,
  CLAUDE_BUDGET,
  callerFamilyFromUserAgent,
} from "../build/budgetProfile.js";
import { canStartAttempt, capAttemptMs, MIN_NEXT_ATTEMPT_MS } from "../build/timeouts.js";
import { applyOpusRemap, normalizePanelModel } from "../build/panel.js";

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

console.log("Unit: budgetProfile + opus remap + attempt cap");

check("grok-cli → cli", budgetProfileFromUserAgent("grok-cli/1.0.13").name === "cli");
check("grok-cli case", budgetProfileFromUserAgent("Grok-CLI/1").name === "cli");
check("Claude-User → claude", budgetProfileFromUserAgent("Claude-User").name === "claude");
check("Claude case insensitive", budgetProfileFromUserAgent("claude-code/0.1").name === "claude");
check("claude fanoutOuterMs 55s", budgetProfileFromUserAgent("Claude-User").fanoutOuterMs === 55_000);
check("claude fanoutLegSeatMs 50s", budgetProfileFromUserAgent("Claude-User").fanoutLegSeatMs === 50_000);
check("empty UA → chat", budgetProfileFromUserAgent(undefined).name === "chat");
check("empty UA fanoutOuterMs 50s", budgetProfileFromUserAgent(undefined).fanoutOuterMs === 50_000);
check("browser UA → chat", budgetProfileFromUserAgent("Mozilla/5.0").name === "chat");
check("chat outer 50s", budgetProfileFromUserAgent("").panelOuterMs === 50_000);
check("cli outer 110s", budgetProfileFromUserAgent("grok-cli/x").panelOuterMs === CLI_BUDGET.panelOuterMs);
check(
  "claude panel outer == chat panel outer",
  budgetProfileFromUserAgent("Claude-User").panelOuterMs === CHAT_BUDGET.panelOuterMs,
);
check("chat OR abort < outer", CHAT_BUDGET.panelOrAttemptMs < CHAT_BUDGET.panelOuterMs);
check("cli gemini seat 100s", CLI_BUDGET.panelGeminiSeatMs === 100_000);

check("shortUserAgent truncates", shortUserAgent("x".repeat(200)).length === 120);
check("shortUserAgent strips newline", !shortUserAgent("a\nb").includes("\n"));

const recent = Date.now() - 5_000;
check("canStartAttempt plenty", canStartAttempt(recent, 50_000) === true);
const spent = Date.now() - 45_000;
check("canStartAttempt tight", canStartAttempt(spent, 50_000) === false);
check("MIN_NEXT_ATTEMPT_MS is 12s", MIN_NEXT_ATTEMPT_MS === 12_000);

check("capAttemptMs respects remaining", capAttemptMs(spent, 50_000, 40_000) < 10_000);
check("capAttemptMs floor 1s", capAttemptMs(Date.now() - 49_800, 50_000, 40_000) === 1_000);

const passthrough = applyOpusRemap({ model: "sonnet" });
check("sonnet passthrough", passthrough.model === "sonnet" && !passthrough.remapped_from);
const opusNorm = applyOpusRemap({ model: "opus" });
check("opus normalizes to sonnet seat (now backed by Opus low)", opusNorm.model === "sonnet" && !opusNorm.remapped_from);
check(
  "opus keeps explicit opus slug",
  applyOpusRemap({ model: "opus", model_slug: "~anthropic/claude-opus-latest" }).model_slug ===
    "~anthropic/claude-opus-latest",
);
check(
  "sonnet keeps explicit opus slug",
  applyOpusRemap({ model: "sonnet", model_slug: "~anthropic/claude-opus-latest" }).model === "sonnet" &&
    applyOpusRemap({ model: "sonnet", model_slug: "~anthropic/claude-opus-latest" }).model_slug ===
      "~anthropic/claude-opus-latest",
);
check(
  "opus keeps explicit sonnet slug",
  applyOpusRemap({ model: "opus", model_slug: "~anthropic/claude-sonnet-latest" }).model_slug ===
    "~anthropic/claude-sonnet-latest",
);
check("opus token normalizes to sonnet", normalizePanelModel("opus") === "sonnet");
check("gemini token normalizes to neon", normalizePanelModel("gemini") === "neon");
check("argon token normalizes to neon", normalizePanelModel("argon") === "neon");
check("neon token stays neon", normalizePanelModel("neon") === "neon");
check("openai token normalizes to sol", normalizePanelModel("openai") === "sol");
check("sol token stays sol", normalizePanelModel("sol") === "sol");


check("caller grok connectors", callerFamilyFromUserAgent("grok-connectors-manager/0.1.0") === "grok");
check("caller grok cli", callerFamilyFromUserAgent("grok-cli/1.0.77") === "grok");
check("caller claude user falls back to unknown", callerFamilyFromUserAgent("Claude-User") === "unknown");
check("caller openai mcp falls back to unknown", callerFamilyFromUserAgent("openai-mcp/1.0.0") === "unknown");
check("caller google", callerFamilyFromUserAgent("Google") === "google");
check("caller unknown curl", callerFamilyFromUserAgent("curl/8.14.1") === "unknown");
check("caller unknown null", callerFamilyFromUserAgent(null) === "unknown");

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
