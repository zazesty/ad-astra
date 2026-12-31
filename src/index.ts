import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { getOdds, DEFAULT_ODDS_SOURCES, ODDS_SOURCES } from "./oddsTool.js";
import { registerAskPanel } from "./panel.js";
import { registerNewsDigest } from "./newsDigest.js";

import { registerMemoryTools, loadMemoryIndexRaw } from "./memory.js";
import { loadLensesRaw } from "./lenses.js";
import { registerGetMetrics } from "./metrics.js";
import { registerResearchFanout } from "./researchFanout.js";
import { registerStandingTodoAdd, registerStandingTodoUpdate } from "./standingTodo.js";
import { registerPersonalMemorySync } from "./personalMemorySync.js";
import { registerOperatorContext } from "./operatorContext.js";
import { registerBuyQueue } from "./buyQueue.js";
import {
  budgetProfileFromUserAgent,
  shortUserAgent,
  callerFamilyFromUserAgent,
  type BudgetProfile,
  type CallerFamily,
} from "./budgetProfile.js";

const XAI_API_KEY = process.env.XAI_API_KEY;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
// Which transport ask_panel's gemini specs use. Code falls back to "direct"
// (@google/genai SDK) when unset; prod env sets GEMINI_TRANSPORT="openrouter"
// (both verification gates passed 2026-06-15). Grok routes via OpenRouter.
const GEMINI_TRANSPORT = process.env.GEMINI_TRANSPORT === "openrouter" ? "openrouter" : "direct";
const XAI_BASE_URL = "https://api.x.ai/v1";
const PORT = Number(process.env.PORT ?? 3000);

function loadAstraIcon(): { png: Buffer; dataUri: string } | null {
  try {
    const png = readFileSync(join(process.cwd(), "assets/astra-icon.png"));
    return { png, dataUri: `data:image/png;base64,${png.toString("base64")}` };
  } catch (e) {
    console.error(`[mcp] astra icon missing: ${(e as Error).message}`);
    return null;
  }
}

const ASTRA_ICON = loadAstraIcon();

export function buildServer(
  budget: BudgetProfile = budgetProfileFromUserAgent(undefined),
  callerFamily?: CallerFamily,
) {
  const server = new McpServer({
    name: "grok-mcp-remote",
    title: "Astra",
    version: "1.0.0",
    ...(ASTRA_ICON
      ? { icons: [{ src: ASTRA_ICON.dataUri, mimeType: "image/png", sizes: ["128x128"] }] }
      : {}),
  });

  server.registerTool(
    "get_odds",
    {
      title: "Get Odds",
      description:
        "Current prediction-market odds for a topic, sorted by salience. Rows include implied probability, outcome, " +
          "volume/unit, real vs play money, liquidity, resolution URL and close_date. close_date is the event/expiry " +
          "date, NOT a live trading cutoff; a past date does not mean trading closed, since markets usually trade until " +
          "resolution. Defaults: polymarket and kalshi (real money, USD volume). Opt-in venues: manifold (play money, " +
          "mana volume); metaculus (play-money community forecasts, forecaster-count volume, open " +
          "binary/multiple-choice only); predictit (real money, US politics, null volume/liquidity because its feed " +
          "omits them). Include optional venues by passing the full sources list.",
      inputSchema: {
        query: z
          .string()
          .refine((s) => s.trim().length > 0, {
            message: "query must not be empty or whitespace-only",
          })
          .describe("Topic to search, e.g. 'fed rate cut', 'california governor primary'. Broader terms return more markets."),
        limit: z.number().int().min(1).max(25).optional().describe("Max markets to return (default 5)."),
        sources: z
          .array(z.enum(ODDS_SOURCES as unknown as [string, ...string[]]))
          .optional()
          .describe("Venues to query. Default ['polymarket','kalshi']. Opt in with a full list, e.g. ['polymarket','kalshi','manifold'] or ['predictit']."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
      },
    },
    async ({ query, limit, sources }) => {
      try {
        const result = await getOdds(query, limit ?? 5, sources ?? [...DEFAULT_ODDS_SOURCES]);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `get_odds failed: ${(err as Error).message}` }], isError: true };
      }
    }
  );

  registerAskPanel(server, {
    xaiApiKey: XAI_API_KEY,
    geminiApiKey: GEMINI_API_KEY,
    openrouterApiKey: OPENROUTER_API_KEY,
    geminiTransport: GEMINI_TRANSPORT,
    xaiBaseUrl: XAI_BASE_URL,
    budget,
    callerFamily,
  });

  // On-demand news digest. Reuses the same Gemini/Grok cores + transport as
  // ask_panel; summarization is ungrounded by design (feeds.json is the source).
  registerNewsDigest(server, {
    z,
    geminiApiKey: GEMINI_API_KEY,
    openrouterApiKey: OPENROUTER_API_KEY,
    geminiTransport: GEMINI_TRANSPORT,
    xaiApiKey: XAI_API_KEY,
    xaiBaseUrl: XAI_BASE_URL,
  });

  // Shared file-backed memory KB (/root/memory). Four tools: search / retrieve /
  // upsert / list. MCP is the single read/write authority.
  registerMemoryTools(server);
  registerGetMetrics(server);
  registerStandingTodoAdd(server);
  registerStandingTodoUpdate(server);
  registerPersonalMemorySync(server);
  registerOperatorContext(server);
  registerBuyQueue(server);
  registerResearchFanout(server, {
    xaiApiKey: XAI_API_KEY,
    geminiApiKey: GEMINI_API_KEY,
    openrouterApiKey: OPENROUTER_API_KEY,
    geminiTransport: GEMINI_TRANSPORT,
    budget,
    xaiBaseUrl: XAI_BASE_URL,
  });

  // Memory KB index as a resource so clients can fetch the full tagged TOC
  // without a tool call (consistent with lenses://frames).
  server.registerResource(
    "memory-index",
    "memory://index",
    {
      title: "Memory KB Index",
      description: "Tagged index and TOC of the shared memory store (the MCP-queryable astra/grok-mcp KB). Read this directly for overview; use the memory_* tools for search/upsert.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: "text/markdown", text: loadMemoryIndexRaw() || "(empty)" }],
    }),
  );

  // Lens menu as a readable resource (not a tool param), so any client can
  // discover the frames and edits to lenses.md need no schema change / redeploy.
  server.registerResource(
    "lenses",
    "lenses://frames",
    {
      title: "Analytical lenses",
      description: "Menu of analytical frames. Pass a lens name in the `lens` field of an ask_panel spec to apply it via the system prompt.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: "text/markdown", text: loadLensesRaw() || "(no lenses defined)" }],
    }),
  );

  return server;
}

const app = express();
app.use(express.json());

if (ASTRA_ICON) {
  const sendIcon = (_req: express.Request, res: express.Response) => {
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(ASTRA_ICON.png);
  };
  app.get(["/favicon.ico", "/astra-icon.png"], sendIcon);
}

// Mount path comes from the MCP_PATH env var (set in the off-repo env file),
// comma-separated for multiple mounts. Never hardcode it here.
const MCP_PATHS = (process.env.MCP_PATH ?? "/mcp")
  .split(",")
  .map((p) => p.trim())
  .filter(Boolean);

const SLOW_TOOLS = new Set(["ask_panel", "research_fanout", "get_news_digest"]);

// Stateless: a fresh server + transport per request. Simple and fine for a single-tool personal server.
app.post(MCP_PATHS, async (req, res) => {
  const rawUa = req.get("user-agent");
  const ua = shortUserAgent(rawUa);
  const budget = budgetProfileFromUserAgent(rawUa);
  const callerFamily = callerFamilyFromUserAgent(rawUa);
  const method = typeof req.body?.method === "string" ? req.body.method : "?";
  const tool = typeof req.body?.params?.name === "string" ? req.body.params.name : "-";
  const t0 = Date.now();
  let finished = false;
  if (SLOW_TOOLS.has(tool) || tool === "-") {
    console.error(`[mcp] start method=${method} tool=${tool} ua=${ua} caller=${callerFamily} profile=${budget.name}`);
  }
  const server = buildServer(budget, callerFamily);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    if (!finished) {
      console.error(
        `[mcp] client-closed-early method=${method} tool=${tool} ua=${ua} caller=${callerFamily} profile=${budget.name} ms=${Date.now() - t0}`,
      );
    }
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    finished = true;
    if (SLOW_TOOLS.has(tool) || tool === "-") {
      console.error(`[mcp] done method=${method} tool=${tool} ua=${ua} caller=${callerFamily} profile=${budget.name} ms=${Date.now() - t0}`);
    }
  } catch (e) {
    console.error(
      `[mcp] handler-error method=${method} tool=${tool} ua=${ua} caller=${callerFamily} profile=${budget.name} ms=${Date.now() - t0}: ${(e as Error).message}`,
    );
    throw e;
  }
});

// Stateless mode does not use long-lived GET/DELETE sessions.
app.get(MCP_PATHS, (_req, res) => res.status(405).send("Method Not Allowed"));
app.delete(MCP_PATHS, (_req, res) => res.status(405).send("Method Not Allowed"));

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isMain) {
  app.listen(PORT, "127.0.0.1", () => console.log(`grok-mcp listening on 127.0.0.1:${PORT} (${MCP_PATHS.length} mount(s))`));
}
