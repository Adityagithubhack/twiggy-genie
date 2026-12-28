import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { setupDb, teardownDb, makeUser, chat } from "./helpers";
import { cityInMessage, updateMemory, type AgentEvent } from "../lib/agent";
import { viewCart } from "../lib/commerce";

let pool: Pool;
before(async () => { pool = await setupDb(); });
after(async () => { await teardownDb(pool); });

// 28 Dec screenshot flow: "Pasta" -> "Delhi" gave random veg dishes,
// then Bengaluru alternatives (rasmalai/gulab jamun), a network
// hiccup, and "said why goes" parsed as a dish. Genie must remember
// the city and every other stated preference, say clearly when a
// dish is not available, and only offer relevant alternatives.

test("city parsing: corrections point at the intended city", () => {
  assert.equal(cityInMessage("I said in delhi why goes to bengaluru"), "Delhi");
  assert.equal(cityInMessage("not Bengaluru, Delhi"), "Delhi");
  assert.equal(cityInMessage("pasta in Mumbai"), "Mumbai");
  assert.equal(cityInMessage("near Saket"), "Delhi");
  assert.equal(cityInMessage("near Koramangala"), "Bengaluru");
});

test("memory: city, diet, budget, spice, allergens, quantity are kept", () => {
  let m = updateMemory({}, "spicy veg biryani in Mumbai under 400, no peanuts, for two");
  assert.equal(m.city, "Mumbai");
  assert.equal(m.diet, "veg");
  assert.equal(m.budget, 400);
  assert.equal(m.spice, "spicy");
  assert.deepEqual(m.avoid, ["peanut"]);
  assert.equal(m.quantity, 2);
  m = updateMemory(m, "dosa");
  assert.equal(m.city, "Mumbai", "later messages keep earlier info");
  assert.equal(m.budget, 400);
  m = updateMemory(m, "actually Pune, no budget limit");
  assert.equal(m.city, "Pune", "new city replaces old");
  assert.equal(m.budget, undefined, "explicit clear works");
});

test("chat: Pasta -> Delhi searches pasta in Delhi, relevant alternatives only", async () => {
  const user = await makeUser(pool, { diet: "veg", allergens: ["peanut"] });
  await chat(user, "Pasta");
  const { reply, options } = await chat(user, "Delhi");
  assert.match(reply, /not available/i, "clearly says pasta is not available");
  assert.match(reply, /Delhi/);
  assert.ok(options.length >= 1, "relevant alternatives listed");
  assert.ok(options.every((o) => o.city === "Delhi"), "all options in Delhi");
  assert.ok(
    options.every((o) => /noodles|manchurian|fried rice/i.test(o.name)),
    `only noodle-style alternatives, got ${options.map((o) => o.name).join(", ")}`);
  assert.doesNotMatch(reply, /rasmalai|gulab jamun|pav bhaji|masala dosa|medu vada/i,
    "no irrelevant padding");
  assert.equal((await viewCart(user)).item_count, 0, "no auto-add");
});

test("chat: corrections re-run the intended search in the remembered city", async () => {
  const user = await makeUser(pool, { diet: "veg", allergens: ["peanut"] });
  await chat(user, "Pasta");
  await chat(user, "Delhi");
  const again = await chat(user, "I said pasta");
  assert.match(again.reply, /sorry/i);
  assert.ok(again.options.length >= 1);
  assert.ok(again.options.every((o) => o.city === "Delhi"));
  const fixed = await chat(user, "I said in delhi why goes to bengaluru");
  assert.match(fixed.reply, /sorry/i);
  assert.doesNotMatch(fixed.reply, /said why goes/i, "complaint is not a dish");
  assert.ok(fixed.options.length >= 1);
  assert.ok(fixed.options.every((o) => o.city === "Delhi"), "stays in Delhi");
});

test("chat: remembered city and preferences apply to later searches", async () => {
  const user = await makeUser(pool, { diet: "nonveg", allergens: [] });
  const first = await chat(user, "biryani in Mumbai under 400, only veg, no peanuts");
  const memory = first.events
    .filter((e): e is Extract<AgentEvent, { type: "memory" }> => e.type === "memory")
    .at(-1)?.memory;
  assert.equal(memory?.city, "Mumbai");
  assert.equal(memory?.budget, 400);
  assert.equal(memory?.diet, "veg");
  assert.deepEqual(memory?.avoid, ["peanut"]);

  const second = await chat(user, "dosa");
  assert.ok(second.options.length >= 1);
  assert.ok(second.options.every((o) => o.city === "Mumbai"),
    "city remembered, not profile Bengaluru");
  assert.doesNotMatch(second.reply, /nonveg|egg ·/i, "veg preference remembered");
  for (const m of second.reply.matchAll(/est\. total Rs\.(\d+)/g)) {
    assert.ok(Number(m[1]) <= 400, `budget remembered, est total ${m[1]}`);
  }

  const moved = await chat(user, "paneer tikka in Pune");
  assert.ok(moved.options.every((o) => o.city === "Pune"));
  const afterMove = await chat(user, "dal makhani");
  assert.ok(afterMove.options.length >= 1);
  assert.ok(afterMove.options.every((o) => o.city === "Pune"),
    "new city replaces the old one everywhere");
});

test("chat: quantity is remembered", async () => {
  const user = await makeUser(pool, { diet: "nonveg", allergens: [] });
  await chat(user, "chicken biryani for two in Hyderabad");
  const second = await chat(user, "egg biryani");
  assert.ok(second.options.length >= 1);
  assert.ok(second.options.every((o) => o.city === "Hyderabad"));
  assert.ok(second.options.every((o) => o.quantity === 2), "for-two remembered");
});

test("chat: no relevant alternative means saying so, no random list", async () => {
  const user = await makeUser(pool, { diet: "nonveg", allergens: [] });
  const { reply, options } = await chat(user, "sushi in Delhi");
  assert.match(reply, /not available/i);
  assert.equal(options.length, 0, "no irrelevant numbered list");
  assert.equal((await viewCart(user)).item_count, 0);
});
