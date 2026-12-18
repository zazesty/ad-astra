/**
 * Shared model pins (oracle, panel, classifier).
 * Bump deliberately when the OpenRouter / provider catalog moves.
 * Prefer versioned pins over floating aliases unless latency-irrelevant.
 * Exception: GPT_OPENROUTER_SLUG is the floating Sol alias (2026-10-03).
 */

/**
 * OpenAI diversity seat. `~openai/gpt-sol-latest` always tracks the current Sol.
 * Blank effort stays at Sol's medium default. Consortium caps a classifier
 * "high" at medium. The MCP schema does not accept a caller effort override.
 */
export const GPT_OPENROUTER_SLUG = "~openai/gpt-sol-latest";

/**
 * Meta Muse Wonder diversity seat (replaced openrouter/auto-beta as 4th auto-fill
 * seat on 2026-12-14 after bakeoff: low cleared 4/4 at 15.4s avg / 23.2s max).
 */
export const MUSE_WONDER_OPENROUTER_SLUG = "meta/muse-wonder";

/**
 * Legacy OpenRouter Auto Router slug (kept for internal n=1 test fallback & back-compat).
 */
export const OPENROUTER_AUTO_SLUG = "openrouter/auto-beta";

/**
 * ask_panel Claude seat via OpenRouter (Anthropic): Opus latest at low effort
 * (upgraded from Sonnet medium on 2026-12-14 after bakeoff: opus-5.5 low cleared
 * 3/3 at 21.9-29.1s with sharper depth than sonnet-5.5 medium). Floating
 * `~…-latest` aliases track the current gen. The public enum keeps `sonnet` for
 * cached-client compatibility and routes it (and `opus`) to Opus low.
 */
export const CLAUDE_OPUS_OPENROUTER_SLUG = "~anthropic/claude-opus-latest";
export const CLAUDE_SONNET_OPENROUTER_SLUG = "~anthropic/claude-sonnet-latest";

/**
 * Gemini flash-lite generation (classifier + research_fanout *decompose* only —
 * evidence limbs are pro/grounded, not flash-lite).
 *
 * OpenRouter has no `gemini-flash-lite-latest` alias (the classifier calls OR first).
 * AI Studio does have `gemini-flash-lite-latest`. The pin stays versioned.
 *
 * **Upgrade recipe:** change `GEMINI_FLASH_LITE_VER` only (e.g. `"3.6-flash-lite"`).
 * OR + direct slugs derive from it. Failover is transport-level (OR → AI Studio
 * direct, same generation) — not an older flash-lite gen.
 */
export const GEMINI_FLASH_LITE_VER = "3.5-flash-lite";
export const GEMINI_FLASH_LITE_OR = `google/gemini-${GEMINI_FLASH_LITE_VER}` as const;
export const GEMINI_FLASH_LITE_DIRECT = "gemini-flash-lite-latest" as const;

export const GEMINI_HELIUM_OR = "google/gemini-helium";
export const GEMINI_HELIUM_DIRECT = "gemini-helium";
export const GEMINI_HYDROGEN_OR = "google/gemini-4-hydrogen";
export const GEMINI_HYDROGEN_DIRECT = "gemini-4-hydrogen";

/**
 * ask_panel / oracle / newsDigest Grok seat via OpenRouter (xAI).
 * Switched off xAI direct (2026-11-15); grok_x_search / live-X is soft-deprecated
 * because OpenRouter serves Grok without native X search.
 */
export const GROK_OPENROUTER_SLUG = "x-ai/grok-4.7";
