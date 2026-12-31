/**
 * buy_queue — single source of truth for the leftover-funded Budget Bot buy list.
 *
 * Storage: ~/.local/state/astra/buy-queue/buy-queue.json (override with BUY_QUEUE_PATH).
 * Kept in its own directory separate from ~/.local/state/budget-bot/ so grok-mcp
 * never needs write access to Plaid tokens or bank state.
 */
import { readFile, writeFile, rename, mkdir, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";

export type BuyPri = "A" | "B" | "C" | "D";

export interface BuyQueueItem {
  id: string;
  name: string;
  pri: BuyPri;
  amount_cents: number;
  merchant: string;
  match: string;
  confirm: boolean;
  not_before: string;
  notes?: string;
  display_only?: boolean;
}

export interface BuyQueueStore {
  schema: "buy-queue/v1";
  updated: string | null;
  items: BuyQueueItem[];
}

const BAND_ORDER: Record<string, number> = { A: 0, B: 1, C: 2, D: 3 };
const COSTCO_MATCH = "COSTCO|COSTCO WHSE";

export function defaultBuyQueuePath(): string {
  return process.env.BUY_QUEUE_PATH || join(homedir(), ".local/state/astra/buy-queue/buy-queue.json");
}

function todayPt(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function isCostcoMerchant(merchant: string): boolean {
  return /\bcostco\b/i.test(merchant || "");
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function matchForMerchant(merchant: string): string {
  const cleaned = (merchant || "").trim();
  if (!cleaned) return "";
  if (isCostcoMerchant(cleaned)) return COSTCO_MATCH;
  const parts = cleaned.split(/\s*\/\s*|\s+or\s+/i).map((p) => p.trim()).filter(Boolean);
  const patterns: string[] = [];
  for (const p of parts) {
    const words = p.split(/[\s\-]+/).filter(Boolean);
    if (words.length) {
      patterns.push(words.map(escapeRegex).join("[\\s\\-]*"));
    }
  }
  return patterns.join("|");
}

export function slugifyName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (slug || "item").slice(0, 48);
}

export function sortItems(items: BuyQueueItem[]): BuyQueueItem[] {
  return [...items].sort((a, b) => {
    const ba = BAND_ORDER[String(a.pri || "").toUpperCase()] ?? 99;
    const bb = BAND_ORDER[String(b.pri || "").toUpperCase()] ?? 99;
    if (ba !== bb) return ba - bb;
    if (a.amount_cents !== b.amount_cents) return a.amount_cents - b.amount_cents;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
}

export async function readBuyQueue(storePath = defaultBuyQueuePath()): Promise<BuyQueueStore> {
  try {
    const raw = await readFile(storePath, "utf8");
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed?.items) ? (parsed.items as BuyQueueItem[]) : [];
    return {
      schema: "buy-queue/v1",
      updated: typeof parsed?.updated === "string" ? parsed.updated : null,
      items: sortItems(items),
    };
  } catch (err: any) {
    if (err?.code === "ENOENT") {
      return { schema: "buy-queue/v1", updated: null, items: [] };
    }
    throw err;
  }
}

export async function writeBuyQueue(
  items: BuyQueueItem[],
  storePath = defaultBuyQueuePath(),
): Promise<BuyQueueStore> {
  const dir = dirname(storePath);
  await mkdir(dir, { recursive: true });
  const store: BuyQueueStore = {
    schema: "buy-queue/v1",
    updated: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    items: sortItems(items),
  };
  const tmp = `${storePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  await writeFile(tmp, JSON.stringify(store, null, 2) + "\n", "utf8");
  try {
    await chmod(tmp, 0o644);
  } catch {
    // ignore chmod failure on exotic fs
  }
  await rename(tmp, storePath);
  return store;
}

function findItemIndex(items: BuyQueueItem[], query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) throw new Error("id is required to identify the item");
  const exact = items.findIndex((it) => it.id.toLowerCase() === q);
  if (exact >= 0) return exact;
  const matches = items
    .map((it, idx) => ({ it, idx }))
    .filter(({ it }) => it.id.toLowerCase().includes(q) || it.name.toLowerCase().includes(q));
  if (matches.length === 1) return matches[0].idx;
  if (matches.length === 0) throw new Error(`No buy-queue item matches "${query}"`);
  throw new Error(
    `Ambiguous id "${query}" — matches: ${matches.map((m) => `${m.it.id} (${m.it.name})`).join(", ")}`,
  );
}

function formatDollars(cents: number): string {
  const dollars = cents / 100;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
}

export function formatBuyQueueMarkdown(store: BuyQueueStore): string {
  const items = sortItems(store.items);
  if (!items.length) return "# Buy queue\n\n(empty)\n";
  const lines = [`# Buy queue (updated ${store.updated || "unknown"})`, ""];
  let currentBand = "";
  for (const it of items) {
    const band = String(it.pri || "Other").toUpperCase();
    if (band !== currentBand) {
      if (currentBand) lines.push("");
      lines.push(`## ${band}`);
      currentBand = band;
    }
    const merch = it.merchant ? ` @ ${it.merchant}` : " (any merchant — asks)";
    const askTag = it.merchant && it.confirm ? " [ask]" : "";
    const note = it.notes ? ` — ${it.notes}` : "";
    lines.push(`- **${it.name}** (${formatDollars(it.amount_cents)}${merch}${askTag}) \`id:${it.id}\`${note}`);
  }
  lines.push("");
  return lines.join("\n");
}

export async function handleBuyQueueAction(
  input: {
    action: "list" | "add" | "update" | "remove";
    id?: string;
    name?: string;
    amount_dollars?: number;
    pri?: BuyPri;
    merchant?: string;
    confirm?: boolean;
    notes?: string;
    not_before?: string;
  },
  storePath = defaultBuyQueuePath(),
): Promise<Record<string, unknown>> {
  const store = await readBuyQueue(storePath);

  if (input.action === "list") {
    return {
      ok: true,
      updated: store.updated,
      count: store.items.length,
      items: store.items.map((it) => ({
        ...it,
        amount_dollars: Number((it.amount_cents / 100).toFixed(2)),
      })),
    };
  }

  if (input.action === "add") {
    const name = (input.name || "").trim();
    if (!name) throw new Error("name is required for action='add'");
    if (typeof input.amount_dollars !== "number" || !Number.isFinite(input.amount_dollars) || input.amount_dollars <= 0) {
      throw new Error("amount_dollars (positive number) is required for action='add'");
    }
    const id = (input.id ? slugifyName(input.id) : slugifyName(name));
    if (store.items.some((it) => it.id.toLowerCase() === id.toLowerCase())) {
      throw new Error(`Item with id "${id}" already exists — use action='update' instead`);
    }
    const merchant = (input.merchant || "").trim();
    const confirm =
      typeof input.confirm === "boolean"
        ? input.confirm
        : (!merchant || isCostcoMerchant(merchant));
    const item: BuyQueueItem = {
      id,
      name,
      pri: input.pri || "B",
      amount_cents: Math.round(input.amount_dollars * 100),
      merchant,
      match: matchForMerchant(merchant),
      confirm,
      not_before: (input.not_before || "").trim() || todayPt(),
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    };
    const saved = await writeBuyQueue([...store.items, item], storePath);
    return { ok: true, action: "added", item, count: saved.items.length, updated: saved.updated };
  }

  if (input.action === "update") {
    const target = input.id || input.name || "";
    const idx = findItemIndex(store.items, target);
    const prev = store.items[idx];
    const next: BuyQueueItem = { ...prev };
    if (input.name !== undefined && input.name.trim()) next.name = input.name.trim();
    if (input.pri !== undefined) next.pri = input.pri;
    if (input.amount_dollars !== undefined) {
      if (!Number.isFinite(input.amount_dollars) || input.amount_dollars <= 0) {
        throw new Error("amount_dollars must be a positive number");
      }
      next.amount_cents = Math.round(input.amount_dollars * 100);
    }
    if (input.merchant !== undefined) {
      const m = input.merchant.trim();
      next.merchant = m;
      next.match = matchForMerchant(m);
      if (input.confirm === undefined && (!m || isCostcoMerchant(m))) {
        next.confirm = true;
      }
    }
    if (input.confirm !== undefined) next.confirm = input.confirm;
    if (input.not_before !== undefined && input.not_before.trim()) next.not_before = input.not_before.trim();
    if (input.notes !== undefined) {
      const n = input.notes.trim();
      if (n) next.notes = n;
      else delete next.notes;
    }
    const items = [...store.items];
    items[idx] = next;
    const saved = await writeBuyQueue(items, storePath);
    return { ok: true, action: "updated", item: next, count: saved.items.length, updated: saved.updated };
  }

  if (input.action === "remove") {
    const target = input.id || input.name || "";
    const idx = findItemIndex(store.items, target);
    const [removed] = store.items.splice(idx, 1);
    const saved = await writeBuyQueue(store.items, storePath);
    return { ok: true, action: "removed", removed, count: saved.items.length, updated: saved.updated };
  }

  throw new Error(`Unsupported action: ${(input as any).action}`);
}

export function registerBuyQueue(server: any, storePath?: string): void {
  server.registerTool(
    "buy_queue",
    {
      title: "Buy Queue",
      description:
        "Read or edit Zavdi's live leftover-funded Budget Bot buy queue (wishlist) SSOT — NOT standing todos and NOT memory KB. " +
        "Actions: 'list' (sorted A→D, then lowest price), 'add' (requires name + amount_dollars; defaults pri='B'), " +
        "'update' (match by id or unique substring; change pri/price/merchant/confirm/notes), 'remove' (match by id or unique substring). " +
        "Budget Bot automatically matches posted charges against these rows.",
      inputSchema: {
        action: z.enum(["list", "add", "update", "remove"]).describe("Operation to perform on the live buy queue."),
        id: z.string().optional().describe("Item id (or unique substring of id/name) for update/remove; optional explicit slug for add."),
        name: z.string().optional().describe("Display name of the item (required for add; optional rename for update)."),
        amount_dollars: z.number().positive().optional().describe("Target price in USD (required for add; e.g. 120 or 246)."),
        pri: z.enum(["A", "B", "C", "D"]).optional().describe("Priority band: A (highest) through D (lowest). Default 'B' on add."),
        merchant: z.string().optional().describe("Expected merchant name (blank string = match by amount and ask before clearing)."),
        confirm: z.boolean().optional().describe("True to ask Yes/No before clearing on a matching charge; false to auto-clear named merchant."),
        notes: z.string().optional().describe("Product specs, SKU locks, or context (empty string clears notes on update)."),
        not_before: z.string().optional().describe("YYYY-MM-DD floor date ignoring older ledger charges (defaults to today PT on add)."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
      },
    },
    async (input: any) => {
      try {
        const res = await handleBuyQueueAction(input, storePath || defaultBuyQueuePath());
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      } catch (err) {
        return {
          content: [{ type: "text", text: `buy_queue failed: ${(err as Error).message}` }],
          isError: true,
        };
      }
    },
  );

  server.registerResource(
    "budget-buy-queue",
    "budget://buy-queue",
    {
      title: "Budget Bot Buy Queue",
      description: "Live leftover-funded buy queue (wishlist) sorted by priority band A→D and price.",
      mimeType: "text/markdown",
    },
    async (uri: URL) => {
      const store = await readBuyQueue(storePath || defaultBuyQueuePath());
      return {
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: formatBuyQueueMarkdown(store) }],
      };
    },
  );
}
