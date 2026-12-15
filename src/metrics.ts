import { appendFile, mkdir, readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { wireReasoningEffort } from "./geminiCore.js";

export type MetricsTool = "oracle" | "panel" | "research_fanout";

// Gemini rows in this log through 2026-09-20 are Gemini Pro
// (~google/gemini-pro-latest, or the panel slug "gemini" which resolved to it).
// Gemini Flash latest, with priority requested on Google calls, starts 2026-09-27.
// Gemini 4 Argon replaces that Flash pin on 2026-10-13. Gemini 4 Neon replaces
// Argon on 2026-11-18 (omits service_tier after standard-vs-priority probe).
// Do not pool eras.
// Sol fast is off (2026-11-18 bakeoff: 6.2-sol medium standard clears <10s p90
// at 1x cost; fast is tiebreaker-only under time limits when dropping effort is
// inadequate for quality or speed). Anthropic speed:fast and xAI priority stay
// scrubbed.
// Google priority is deprecated for all Gemini models (2026-11-18: Tier 1 AI
// Studio sheds to default while Vertex fallback bills ~1.8x with no latency win).
// Do not add the scrubbed Anthropic/xAI tiers back.
// served_tier (2026-10-13) is the OpenRouter response field, not the request.
// A Sol fast hit is "priority". A shed is "default". Absent means no response
// tier (timeout, or upstream null).
export interface SeatMetricRecord {
  ts: string;
  tool: MetricsTool;
  route_mode?: string;
  seat_id: string;
  family: string;
  model_slug: string;
  transport: "or" | "direct";
  grounded_requested: boolean;
  grounding_fired: boolean;
  x_search_fired: boolean;
  reasoning_effort: string;
  latency_ms: number;
  failover_fired: boolean;
  timed_out: boolean;
  ok: boolean;
  degraded?: boolean;
  error_class?: string;
  question_hash: string;
  prompt_preview?: string;
  /** OpenRouter response service_tier. Sol fast hit = "priority". */
  served_tier?: string;
  /** Canonical analytical lens name ("default", "none", "pre-mortem", etc.). */
  lens?: string;
}

function stateDir(): string {
  return process.env.STATE_DIRECTORY?.replace(/\/+$/, "") || "/tmp/grok-mcp-state";
}

function metricsPathForDate(d: Date): string {
  const day = d.toISOString().slice(0, 10);
  return join(stateDir(), `metrics-${day}.jsonl`);
}

/**
 * Effort written to the seat log. An explicit level is that level. When the
 * caller omits it, Neon/Argon (and the bare "gemini" seat token) and Grok are
 * low, Flash and Pro are unspecified (the field is omitted; Google's Flash
 * default is medium), and Sonnet/GPT are medium. Null on Neon/Argon/Grok or
 * Flash logs unspecified.
 */
export function loggedReasoningEffort(modelSlug: string | undefined, requested?: string | null): string {
  const wired = wireReasoningEffort(modelSlug, requested);
  if (wired) return wired;
  const s = (modelSlug ?? "").toLowerCase();
  if (s.includes("opus") || s === "opus") return "low";
  if (s.includes("muse") || s === "muse") return "low";
  if (s.includes("sonnet") || s.includes("claude") || s.includes("anthropic")) return "medium";
  if (s === "grok" || s.includes("grok")) return "low";
  if (s.includes("gpt") || s.includes("openai")) return "medium";
  return "unspecified";
}

export function hashQuestion(prompt: string): string {
  return createHash("sha256").update(prompt.trim()).digest("hex").slice(0, 16);
}

export function familyFromSlug(modelSlug: string, provider?: string): string {
  const s = modelSlug.toLowerCase();
  if (s.includes("fusion")) return "fusion";
  if (s === "grok" || provider === "grok-direct" || s.includes("grok")) return "grok";
  if (s.includes("gemini") || s.includes("argon") || s.includes("neon")) return "gemini";
  if (s.includes("gpt") || s.includes("openai")) return "openai";
  if (s.includes("claude") || s.includes("anthropic") || s === "opus" || s === "sonnet") return "claude";
  if (s.includes("muse") || s.startsWith("meta/")) return "meta";
  if (s.includes("auto")) return "auto";
  return "other";
}

/**
 * True when an error message looks like a seat/fetch *timeout* (not a generic abort).
 * Bare "aborted" / socket-reset must NOT count as timeout — that inflated timeout_rate
 * and biased the panel-failover gate (B3). Require explicit timeout language.
 *
 * Node/undici AbortSignal.timeout surfaces:
 *   "The operation was aborted due to timeout"  (TimeoutError)
 * which historically missed the "timed out" regex → metrics said "other" and
 * oracle seat status stayed "error" instead of "timeout".
 */
export function isAttemptTimeoutError(error?: string): boolean {
  const msg = (error || "").toLowerCase();
  // Explicit timeout wording (withTimeout, AbortSignal.timeout, DOM TimeoutError).
  if (/timed out|timeouterror|signal timed out/.test(msg)) return true;
  // AbortSignal.timeout / undici: "aborted due to timeout" (no "timed out" substring).
  if (msg.includes("aborted") && msg.includes("timeout")) return true;
  if (msg.includes("aborterror") && msg.includes("timeout")) return true;
  return false;
}

export function classifyError(status: string, error?: string): string | undefined {
  if (status === "timeout") return "timeout";
  const msg = (error || "").toLowerCase();
  if (!msg) return status === "ok" ? undefined : "other";
  // Prefer timeout over transient_or when the message is clearly a wall-clock abort
  // (seat withTimeout OR AbortSignal.timeout) — dashboard timeout_rate stays honest.
  if (isAttemptTimeoutError(error)) return "timeout";
  if (msg.includes("grounding_fired:false")) return "grounding_miss";
  if (msg.includes("openrouter") && (msg.includes("429") || /\b5\d{2}\b/.test(msg) || msg.includes("transient") || msg.includes("abort") || msg.includes("timeout"))) {
    return "transient_or";
  }
  // Raw AbortSignal / network blips without the OpenRouter prefix still look like OR hangs.
  if ((msg.includes("aborted") || msg.includes("econnreset") || msg.includes("fetch failed")) && !msg.includes("grounding")) {
    return "transient_or";
  }
  if (/\b4\d{2}\b/.test(msg) || msg.includes("400") || msg.includes("401") || msg.includes("403") || msg.includes("404")) {
    return "client_4xx";
  }
  return "other";
}

/** Append one seat metric line. Never throws — failures are logged only. */
export async function recordSeatMetric(rec: SeatMetricRecord): Promise<void> {
  try {
    const dir = stateDir();
    await mkdir(dir, { recursive: true });
    const line = JSON.stringify({
      ...rec,
      ...(process.env.METRICS_LOG_PROMPTS === "1" && rec.prompt_preview
        ? { prompt_preview: rec.prompt_preview.slice(0, 200) }
        : {}),
    });
    await appendFile(metricsPathForDate(new Date(rec.ts)), line + "\n", "utf8");
  } catch (e) {
    console.error(`[metrics] write failed: ${(e as Error).message}`);
  }
}

/** One research_fanout invocation. Legs stay in the seat log; this is the route. */
export interface FanoutRunRecord {
  ts: string;
  question_hash: string;
  elapsed_ms: number;
  decompose_ms: number;
  decompose_source: string;
  legs_ms: number;
  synth_ms?: number;
  synth_ok?: boolean;
  degraded: boolean;
  leg_count: number;
  ok_legs: number;
  max_legs: number;
  error?: string;
}

function fanoutPathForDate(d: Date): string {
  const day = d.toISOString().slice(0, 10);
  return join(stateDir(), `fanout-${day}.jsonl`);
}

/** Append one fanout route line. Never throws. */
export async function recordFanoutRun(rec: FanoutRunRecord): Promise<void> {
  try {
    const dir = stateDir();
    await mkdir(dir, { recursive: true });
    await appendFile(fanoutPathForDate(new Date(rec.ts)), JSON.stringify(rec) + "\n", "utf8");
  } catch (e) {
    console.error(`[metrics] fanout write failed: ${(e as Error).message}`);
  }
}

export function summarizeFanoutRuns(runs: FanoutRunRecord[]): Record<string, unknown> {
  const elapsed = runs.map((r) => r.elapsed_ms).filter((n) => n >= 0).sort((a, b) => a - b);
  const decompose = runs.map((r) => r.decompose_ms).filter((n) => n >= 0).sort((a, b) => a - b);
  const synth = runs
    .map((r) => r.synth_ms)
    .filter((n): n is number => typeof n === "number" && n >= 0)
    .sort((a, b) => a - b);
  const degraded = runs.filter((r) => r.degraded).length;
  const n = runs.length;
  return {
    run_count: n,
    degraded_rate: n ? degraded / n : 0,
    elapsed_ms: { p50: percentile(elapsed, 50), p90: percentile(elapsed, 90), p99: percentile(elapsed, 99) },
    decompose_ms: { p50: percentile(decompose, 50), p90: percentile(decompose, 90), p99: percentile(decompose, 99) },
    synth_ms: {
      n: synth.length,
      p50: percentile(synth, 50),
      p90: percentile(synth, 90),
      p99: percentile(synth, 99),
    },
  };
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

async function loadMetricsInWindow(opts: {
  window_days?: number;
  since?: string;
  tool?: MetricsTool;
}): Promise<SeatMetricRecord[]> {
  const dir = stateDir();
  let files: string[] = [];
  try {
    files = (await readdir(dir)).filter((f) => f.startsWith("metrics-") && f.endsWith(".jsonl"));
  } catch {
    return [];
  }

  const sinceMs = opts.since
    ? new Date(opts.since).getTime()
    : Date.now() - (opts.window_days ?? 7) * 86_400_000;

  const rows: SeatMetricRecord[] = [];
  for (const f of files.sort()) {
    const day = f.slice("metrics-".length, -".jsonl".length);
    const dayMs = new Date(`${day}T00:00:00Z`).getTime();
    if (dayMs + 86_400_000 < sinceMs) continue;
    try {
      const raw = await readFile(join(dir, f), "utf8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const rec = JSON.parse(line) as SeatMetricRecord;
          if (new Date(rec.ts).getTime() < sinceMs) continue;
          if (opts.tool && rec.tool !== opts.tool) continue;
          rows.push(rec);
        } catch {
          /* skip malformed */
        }
      }
    } catch {
      /* skip unreadable */
    }
  }
  return rows;
}

type GroupKey = "family" | "transport" | "route_mode" | "model_slug" | "lens";

function groupValue(rec: SeatMetricRecord, by: GroupKey): string {
  switch (by) {
    case "family": return rec.family;
    case "transport": return rec.transport;
    case "route_mode": return rec.route_mode || "unknown";
    case "model_slug": return rec.model_slug;
    case "lens": return rec.lens || "unknown";
  }
}

export function computeMetricsStats(
  rows: SeatMetricRecord[],
  groupBy: GroupKey = "family",
): Record<string, unknown> {
  const groups = new Map<string, SeatMetricRecord[]>();
  for (const r of rows) {
    const k = groupValue(r, groupBy);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }

  function summarize(bucket: SeatMetricRecord[]) {
    const latencies = bucket.map((r) => r.latency_ms).filter((n) => n >= 0).sort((a, b) => a - b);
    const n = bucket.length;
    const groundedReq = bucket.filter((r) => r.grounded_requested);
    const groundingMiss = groundedReq.filter((r) => !r.grounding_fired).length;
    const failovers = bucket.filter((r) => r.failover_fired).length;
    const timeouts = bucket.filter((r) => r.timed_out).length;
    const degraded = bucket.filter((r) => r.degraded).length;
    const errors: Record<string, number> = {};
    for (const r of bucket) {
      if (r.error_class) errors[r.error_class] = (errors[r.error_class] || 0) + 1;
    }
    return {
      seat_count: n,
      latency_ms: {
        p50: percentile(latencies, 50),
        p90: percentile(latencies, 90),
        p99: percentile(latencies, 99),
      },
      grounding_miss_rate: groundedReq.length ? groundingMiss / groundedReq.length : 0,
      failover_rate: n ? failovers / n : 0,
      timeout_rate: n ? timeouts / n : 0,
      // Per-seat degraded (ok===false), NOT run-level "sibling failed" (B1).
      degraded_rate: n ? degraded / n : 0,
      error_class: errors,
    };
  }

  const by_group: Record<string, ReturnType<typeof summarize>> = {};
  for (const [k, v] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    by_group[k] = summarize(v);
  }

  return {
    window: {
      seat_count: rows.length,
      since: rows.length ? rows.map((r) => r.ts).sort()[0] : null,
      until: rows.length ? rows.map((r) => r.ts).sort().at(-1) : null,
    },
    group_by: groupBy,
    overall: summarize(rows),
    by_group,
  };
}

async function loadFanoutInWindow(opts: {
  window_days?: number;
  since?: string;
}): Promise<FanoutRunRecord[]> {
  const dir = stateDir();
  let files: string[] = [];
  try {
    files = (await readdir(dir)).filter((f) => f.startsWith("fanout-") && f.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const sinceMs = opts.since
    ? new Date(opts.since).getTime()
    : Date.now() - (opts.window_days ?? 7) * 86_400_000;
  const rows: FanoutRunRecord[] = [];
  for (const f of files.sort()) {
    const day = f.slice("fanout-".length, -".jsonl".length);
    const dayMs = new Date(`${day}T00:00:00Z`).getTime();
    if (dayMs + 86_400_000 < sinceMs) continue;
    try {
      const raw = await readFile(join(dir, f), "utf8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const rec = JSON.parse(line) as FanoutRunRecord;
          if (new Date(rec.ts).getTime() < sinceMs) continue;
          rows.push(rec);
        } catch {
          /* skip malformed */
        }
      }
    } catch {
      /* skip unreadable */
    }
  }
  return rows;
}

export async function queryMetrics(opts: {
  window_days?: number;
  since?: string;
  group_by?: GroupKey;
  tool?: MetricsTool;
}): Promise<Record<string, unknown>> {
  const rows = await loadMetricsInWindow(opts);
  const stats = computeMetricsStats(rows, opts.group_by ?? "family");
  if (!opts.tool || opts.tool === "research_fanout") {
    const runs = await loadFanoutInWindow(opts);
    if (runs.length) stats.fanout = summarizeFanoutRuns(runs);
  }
  return stats;
}

export function registerGetMetrics(server: any) {
  server.registerTool(
    "get_metrics",
    {
      title: "Get Metrics",
      description:
        "Read on-demand seat-execution metrics: p50/p90/p99 latency, grounding-miss, failover and timeout rates, and " +
          "error-class breakdown, grouped by family/transport/route_mode/model_slug/lens. Covers oracle/panel and " +
          "research_fanout seat logs in $STATE_DIRECTORY. Pull-only; no email digest.",
      inputSchema: {
        window_days: z
          .number()
          .int()
          .min(1)
          .max(90)
          .optional()
          .describe("Look-back window in days (default 7). Ignored if since is set."),
        since: z
          .string()
          .optional()
          .describe("ISO date/time lower bound (overrides window_days)."),
        group_by: z
          .enum(["family", "transport", "route_mode", "model_slug", "lens"])
          .optional()
          .describe("Grouping dimension (default family)."),
        tool: z
          .enum(["oracle", "panel", "research_fanout"])
          .optional()
          .describe("Filter seat logs: oracle, panel, or research_fanout."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
      },
    },
    async (args: {
      window_days?: number;
      since?: string;
      group_by?: GroupKey;
      tool?: MetricsTool;
    }) => {
      try {
        const stats = await queryMetrics(args);
        return { content: [{ type: "text", text: JSON.stringify(stats, null, 2) }] };
      } catch (err) {
        return {
          content: [{ type: "text", text: `get_metrics failed: ${(err as Error).message}` }],
          isError: true,
        };
      }
    },
  );
}