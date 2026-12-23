import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { setupDb, teardownDb, loginToken, apiReq, dishWhere } from "./helpers";
import { POST as mcp, GET as mcpGet } from "../app/api/mcp/route";

let pool: Pool;
let token: string;
before(async () => { pool = await setupDb(); token = await loginToken(); });
after(async () => { await teardownDb(pool); });

async function rpc(method: string, params: unknown = {}, tok: string | undefined = token) {
  const res = await mcp(apiReq("/mcp", {
    method: "POST", token: tok,
    body: { jsonrpc: "2.0", id: 1, method, params },
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function callTool(name: string, args: Record<string, unknown> = {}, tok?: string) {
  const { body } = await rpc("tools/call", { name, arguments: args }, tok);
  return body.result as {
    isError: boolean;
    structuredContent: Record<string, never>;
    content: { type: string; text: string }[];
  };
}

test("MCP: bearer token required on every request", async () => {
  const res = await mcp(apiReq("/mcp", {
    method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  }));
  assert.equal(res.status, 401);
  const bad = await rpc("tools/list", {}, "garbage-token");
  assert.equal(bad.status, 401);
});

test("MCP: initialize echoes supported protocol, ping, notifications 202", async () => {
  const init = await rpc("initialize", { protocolVersion: "2024-11-05" });
  assert.equal(init.body.result.protocolVersion, "2024-11-05");
  assert.equal(init.body.result.serverInfo.name, "twiggy-genie");
  assert.ok(init.body.result.capabilities.tools);

  const ping = await rpc("ping");
  assert.deepEqual(ping.body.result, {});

  const note = await mcp(apiReq("/mcp", {
    method: "POST", token,
    body: { jsonrpc: "2.0", method: "notifications/initialized" },
  }));
  assert.equal(note.status, 202);
});

test("MCP: tools/list is exactly the 6 brief tools with typed schemas", async () => {
  const { body } = await rpc("tools/list");
  const tools = body.result.tools as {
    name: string; description: string;
    inputSchema: { type: string; required?: string[] };
  }[];
  assert.deepEqual(tools.map((t) => t.name), [
    "search_restaurants", "get_menu", "add_to_cart",
    "view_cart", "place_order", "track_order",
  ]);
  for (const t of tools) {
    assert.ok(t.description.length > 20, t.name);
    assert.equal(t.inputSchema.type, "object", t.name);
  }
  const required = Object.fromEntries(tools.map((t) => [t.name, t.inputSchema.required ?? []]));
  assert.deepEqual(required.get_menu, ["restaurant_id"]);
  assert.deepEqual(required.add_to_cart, ["menu_item_id"]);
  assert.deepEqual(required.track_order, ["order_id"]);
});

test("MCP: all 6 tools end-to-end (search -> menu -> cart -> order -> track)", async () => {
  const priya = await loginToken("priya@twiggy.dev", "priya1234");

  const search = await callTool("search_restaurants",
    { cuisine: "Biryani", city: "Hyderabad", open_only: true }, priya);
  assert.equal(search.isError, false);
  const restaurants = (search.structuredContent as unknown as
    { restaurants: { id: string }[] }).restaurants;
  assert.ok(restaurants.length > 0);

  const menuRes = await callTool("get_menu",
    { restaurant_id: restaurants[0].id, veg_only: true }, priya);
  const items = (menuRes.structuredContent as unknown as
    { items: { id: string; veg_type: string }[] }).items;
  assert.ok(items.length > 0 && items.every((i) => i.veg_type === "veg"));

  const added = await callTool("add_to_cart",
    { menu_item_id: items[0].id, quantity: 2 }, priya);
  assert.equal((added.structuredContent as unknown as { item_count: number }).item_count, 2);

  const cart = await callTool("view_cart", {}, priya);
  const cartBody = cart.structuredContent as unknown as { total: number; item_count: number };
  assert.equal(cartBody.item_count, 2);
  assert.ok(cartBody.total > 0);

  const order = await callTool("place_order", { address: "MCP test" }, priya);
  const orderBody = order.structuredContent as unknown as
    { order_id: number; status: string; eta_minutes: number };
  assert.equal(orderBody.status, "placed");
  assert.ok(orderBody.eta_minutes > 0);

  const tracked = await callTool("track_order", { order_id: orderBody.order_id }, priya);
  const trackBody = tracked.structuredContent as unknown as
    { status: string; status_steps_total: number };
  assert.equal(trackBody.status, "placed");
  assert.equal(trackBody.status_steps_total, 5);

  // Cross-user: demo's token cannot track priya's order over MCP either.
  const peek = await callTool("track_order", { order_id: orderBody.order_id }, token);
  assert.equal(peek.isError, true);
  assert.equal((peek.structuredContent as unknown as
    { error: { code: string } }).error.code, "order_not_found");
});

test("MCP: tool failures are structured isError results an assistant can recover from", async () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ["nope_tool", {}, "unknown_tool"],
    ["get_menu", {}, "missing_restaurant_id"],
    ["get_menu", { restaurant_id: "R999" }, "restaurant_not_found"],
    ["add_to_cart", {}, "missing_item_id"],
    ["add_to_cart", { menu_item_id: "D9999" }, "item_not_found"],
    ["add_to_cart", { menu_item_id: "D0001", quantity: 1.5 }, "invalid_quantity"],
    ["track_order", {}, "missing_order_id"],
    ["track_order", { order_id: 999999 }, "order_not_found"],
  ];
  for (const [name, args, code] of cases) {
    const r = await callTool(name, args);
    assert.equal(r.isError, true, name);
    const err = (r.structuredContent as unknown as
      { error: { code: string; message: string; hint?: string } }).error;
    assert.equal(err.code, code, name);
    assert.ok(err.message.length > 0, name);
    assert.equal(r.content[0].type, "text");
    assert.equal(JSON.parse(r.content[0].text).error.code, code, name);
  }

  const closedDish = await dishWhere(pool, "r.is_open = false");
  const closed = await callTool("add_to_cart", { menu_item_id: closedDish.id });
  assert.equal(closed.isError, true);
  assert.equal((closed.structuredContent as unknown as
    { error: { code: string } }).error.code, "restaurant_closed");
});

test("MCP: protocol errors (unknown method, batch, bad arguments, GET)", async () => {
  const unknown = await rpc("resources/list");
  assert.equal(unknown.body.error.code, -32601);

  const batch = await mcp(apiReq("/mcp", {
    method: "POST", token, body: [{ jsonrpc: "2.0", id: 1, method: "ping" }],
  }));
  assert.equal((await batch.json()).error.code, -32600);

  const badArgs = await rpc("tools/call", { name: "view_cart", arguments: "x" });
  assert.equal(badArgs.body.error.code, -32602);

  const malformed = await mcp(new Request("http://localhost/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: "{not json",
  }));
  assert.equal((await malformed.json()).error.code, -32700);

  const get = await mcpGet();
  assert.equal(get.status, 405);
});
