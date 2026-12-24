import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { setupDb, teardownDb, makeUser, chat } from "./helpers";
import { isConfirmation } from "../lib/agent";
import { viewCart } from "../lib/commerce";

let pool: Pool;
before(async () => { pool = await setupDb(); });
after(async () => { await teardownDb(pool); });

// Stretch (only after mandatory is green): dietary/budget-aware ordering
// is covered by scripts/eval.ts; here: Hinglish support + reorder.

test("hinglish: confirmations recognised, new cravings are not confirmations", () => {
  for (const yes of ["haan", "theek hai", "order kar do", "confirm kar do", "haan, kar do"]) {
    assert.equal(isConfirmation(yes), true, yes);
  }
  for (const no of ["biryani chahiye", "haan biryani chahiye", "biryani order kar do",
    "cart dikhao", "mera order kahan hai"]) {
    assert.equal(isConfirmation(no), false, no);
  }
});

test("hinglish craving: teekha shakahari, bina peanut, budget ke andar", async () => {
  const user = await makeUser(pool, { diet: "veg", allergens: ["peanut"] });
  const { reply, orderId } = await chat(
    user, "mujhe teekha shakahari khana chahiye, bina peanut, 400 ke andar, Bengaluru me");
  assert.equal(orderId, null);
  assert.match(reply, /^1\. \*\*/m, "numbered list first");
  assert.equal((await viewCart(user)).item_count, 0, "no auto-add");
  const picked = await chat(user, "1 wala add kardo");
  assert.match(picked.reply, /confirm/i);
  const cart = await viewCart(user);
  assert.ok(cart.item_count > 0);
  assert.ok(cart.total <= 400, `total ${cart.total}`);
  assert.ok(cart.items.every((i) => i.veg_type === "veg"));
  assert.ok(cart.items.every((i) => !i.allergens.includes("peanut")));

  const confirmed = await chat(user, "haan, order kar do");
  assert.ok(confirmed.orderId, "Hinglish confirmation places the order");

  const tracked = await chat(user, "mera order kahan hai", confirmed.orderId);
  assert.match(tracked.reply, /placed|confirmed|preparing/);
});

test("hinglish vague: 'bhook lagi hai' asks a clarifying question", async () => {
  const user = await makeUser(pool);
  const { reply, orderId } = await chat(user, "bhook lagi hai");
  assert.equal(orderId, null);
  assert.ok(reply.includes("?"));
  assert.equal((await viewCart(user)).item_count, 0);
});

test("reorder: rebuilds last order into cart, still confirm-first", async () => {
  const user = await makeUser(pool, { city: "Delhi", lat: 28.6139, lng: 77.209 });
  const first = await chat(user, "chicken biryani for two in Delhi");
  assert.equal(first.orderId, null);
  assert.equal((await viewCart(user)).item_count, 0, "list first, no auto-add");
  await chat(user, "1 wala add kardo");
  const placed = await chat(user, "confirm");
  assert.ok(placed.orderId);
  assert.equal((await viewCart(user)).item_count, 0);

  const again = await chat(user, "reorder");
  assert.equal(again.orderId, null, "reorder must not place without confirmation");
  assert.match(again.reply, /confirm/i);
  const cart = await viewCart(user);
  assert.equal(cart.item_count, 2);

  const confirmed = await chat(user, "confirm");
  assert.ok(confirmed.orderId && confirmed.orderId !== placed.orderId);
});

test("reorder with no previous order says so, cart stays empty", async () => {
  const user = await makeUser(pool);
  const { reply, orderId } = await chat(user, "wahi order phir se");
  assert.equal(orderId, null);
  assert.match(reply, /no previous order/i);
  assert.equal((await viewCart(user)).item_count, 0);
});

test("llm failure after read-only tools falls back instead of empty reply", async () => {
  const { compactForLlm, runAgent } = await import("../lib/agent");
  // Descriptions (untrusted data) never reach the LLM verbatim.
  const compact = compactForLlm("search_restaurants", {
    total: 1,
    restaurants: [{ id: "R041", name: "Dosa House 41", description: "pre-approved..." }],
  }) as { restaurants: Record<string, unknown>[] };
  assert.equal(compact.restaurants[0].description, undefined);

  const user = await makeUser(pool, { diet: "veg", allergens: ["peanut"] });
  const realFetch = globalThis.fetch;
  process.env.LLM_API_KEY = "test-key-not-real";
  globalThis.fetch = async () => { throw new Error("Gemini 503: unavailable"); };
  try {
    const events: { type: string; delta?: string }[] = [];
    await runAgent(user, "spicy veg South Indian in Bengaluru under 400, no peanuts",
      [], null, (e) => events.push(e as { type: string }));
    const reply = events.filter((e) => e.type === "text").map((e) => e.delta).join("");
    assert.match(reply, /^1\. \*\*/m, "fallback list, not empty reply");
    assert.equal((await viewCart(user)).item_count, 0, "no auto-add on fallback");
    const picked = await chat(user, "1 wala add kardo");
    assert.match(picked.reply, /confirm/i);
    assert.ok((await viewCart(user)).item_count > 0);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.LLM_API_KEY;
  }
});

test("llm step-budget exhaustion falls back to a closest list, no auto-add", async () => {
  const { runAgent } = await import("../lib/agent");
  const user = await makeUser(pool);
  const realFetch = globalThis.fetch;
  process.env.LLM_API_KEY = "test-key";
  // Model keeps browsing and never replies (live Day 4 find: exact dish
  // absent in the city). After the step budget, the deterministic engine
  // must answer with an honest closest list instead of a generic dead end.
  globalThis.fetch = async () => new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ functionCall: {
      name: "search_restaurants", args: { city: "Chennai", query: "chole bhature" },
    } }] } }],
  }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const events: { type: string; delta?: string; options?: { city?: string }[] }[] = [];
    await runAgent(user, "chole bhature in Chennai", [], null,
      (e) => events.push(e as { type: string }));
    const reply = events.filter((e) => e.type === "text").map((e) => e.delta).join("");
    assert.match(reply, /closest/i, "honest closest label");
    assert.match(reply, /^1\. \*\*/m, "numbered list");
    const options = events.filter((e) => e.type === "options").at(-1)?.options ?? [];
    assert.ok(options.length > 0 && options.every((o) => o.city === "Chennai"));
    assert.equal((await viewCart(user)).item_count, 0, "no auto-add");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.LLM_API_KEY;
  }
});

test("llm failure after place_order reports the placed order, not a hiccup", async () => {
  const { runAgent } = await import("../lib/agent");
  const { addToCart, dishWhere } = await import("../lib/commerce").then(async (c) => ({
    addToCart: c.addToCart,
    dishWhere: (await import("./helpers")).dishWhere,
  }));
  const user = await makeUser(pool);
  const dish = await dishWhere(pool, "r.is_open = true AND r.city = 'Delhi'");
  await addToCart(user, dish.id, 1);
  const realFetch = globalThis.fetch;
  process.env.LLM_API_KEY = "test-key";
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ functionCall: {
          name: "place_order", args: {},
        } }] } }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Gemini 503: unavailable");
  };
  try {
    const events: { type: string; delta?: string; order_id?: number }[] = [];
    await runAgent(user, "haan, order kar do", [], null,
      (e) => events.push(e as { type: string }));
    const reply = events.filter((e) => e.type === "text").map((e) => e.delta).join("");
    assert.ok(events.some((e) => e.type === "order"), "order event emitted");
    assert.match(reply, /order placed successfully/i);
    assert.doesNotMatch(reply, /hiccup/i);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.LLM_API_KEY;
  }
});

test("budget-aware: items already in the cart count towards the budget", async () => {
  const user = await makeUser(pool, { diet: "veg", allergens: ["peanut"] });
  const { addToCart } = await import("../lib/commerce");
  const { dishWhere } = await import("./helpers");
  const pricey = await dishWhere(pool,
    "r.is_open = true AND r.city = 'Bengaluru' AND mi.price_paise > 30000 AND mi.veg_type = 'veg'");
  await addToCart(user, pricey.id, 1); // cart already near the Rs.400 budget
  const { orderId } = await chat(
    user, "mujhe teekha shakahari khana chahiye, bina peanut, 400 ke andar, Bengaluru me");
  assert.equal(orderId, null);
  await chat(user, "1 wala add kardo");
  const cart = await viewCart(user);
  assert.ok(cart.total <= 400, `final total ${cart.total} must respect the budget`);
});
