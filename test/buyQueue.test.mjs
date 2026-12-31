/**
 * Unit tests for src/buyQueue.ts (isolated temp store, no prod writes).
 *   node test/buyQueue.test.mjs
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  handleBuyQueueAction,
  matchForMerchant,
  registerBuyQueue,
} from "../build/buyQueue.js";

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

const dir = mkdtempSync(join(tmpdir(), "buy-queue-test-"));
const storePath = join(dir, "buy-queue.json");

console.log("Unit: buy_queue SSOT tool & resource");

try {
  // matchForMerchant
  check("matchForMerchant blank -> empty", matchForMerchant("") === "");
  check("matchForMerchant costco", matchForMerchant("Costco") === "COSTCO|COSTCO WHSE");
  check("matchForMerchant multi-word", matchForMerchant("Gaucho Ninja") === "Gaucho[\\s\\-]*Ninja");

  // Empty list
  const empty = await handleBuyQueueAction({ action: "list" }, storePath);
  check("empty list ok & 0 items", empty.ok === true && empty.count === 0);

  // Add items across A/B/C/D
  const a1 = await handleBuyQueueAction(
    { action: "add", name: "Window tinting", amount_dollars: 500, pri: "D", merchant: "", notes: "1990 Accord" },
    storePath,
  );
  check("add blank-merchant sets confirm=true", a1.item.confirm === true && a1.item.match === "");
  check("add stores amount_cents", a1.item.amount_cents === 50000 && a1.item.pri === "D");

  const a2 = await handleBuyQueueAction(
    { action: "add", name: "Gaucho Ninja boots", amount_dollars: 246, pri: "A", merchant: "Gaucho Ninja", confirm: true },
    storePath,
  );
  check("add named merchant regex + confirm", a2.item.match === "Gaucho[\\s\\-]*Ninja" && a2.item.confirm === true);

  const a3 = await handleBuyQueueAction(
    { action: "add", name: "Immersion blender", amount_dollars: 50, pri: "B", merchant: "Amazon" },
    storePath,
  );
  check("add named merchant defaults confirm=false", a3.item.confirm === false);

  // Duplicate rejected
  let dupThrew = false;
  try {
    await handleBuyQueueAction({ action: "add", name: "Immersion blender", amount_dollars: 50 }, storePath);
  } catch {
    dupThrew = true;
  }
  check("duplicate id rejected", dupThrew);

  // Sort order A -> B -> D
  const listed = await handleBuyQueueAction({ action: "list" }, storePath);
  check(
    "list sorted A -> B -> D",
    listed.items.map((i) => i.pri).join(",") === "A,B,D",
  );

  // Update by unique substring: promote D -> C, change price, clear notes
  const u1 = await handleBuyQueueAction(
    { action: "update", id: "tint", pri: "C", amount_dollars: 475, notes: "" },
    storePath,
  );
  check("update promotes D->C & reprices", u1.item.pri === "C" && u1.item.amount_cents === 47500 && !u1.item.notes);

  // Remove by substring
  const r1 = await handleBuyQueueAction({ action: "remove", id: "blender" }, storePath);
  check("remove deletes matching item", r1.removed.id === "immersion-blender" && r1.count === 2);

  // MCP tool + budget://buy-queue resource end-to-end
  const server = new McpServer({ name: "test", version: "1.0.0" });
  registerBuyQueue(server, storePath);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  try {
    const toolRes = await client.callTool({ name: "buy_queue", arguments: { action: "list" } });
    const parsed = JSON.parse(toolRes.content[0].text);
    check("MCP buy_queue list returns 2 items", parsed.ok === true && parsed.count === 2);

    const resList = await client.listResources();
    check(
      "resources/list includes budget://buy-queue",
      resList.resources.some((r) => r.uri === "budget://buy-queue"),
    );
    const resRead = await client.readResource({ uri: "budget://buy-queue" });
    const md = resRead.contents[0].text;
    check("budget://buy-queue renders A & C headers", md.includes("## A") && md.includes("## C"));
  } finally {
    await client.close();
    await server.close();
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
