import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { setupDb, teardownDb, makeUser, chat } from "./helpers";
import { parseRefinement, tokenMatches } from "../lib/agent";
import { viewCart } from "../lib/commerce";

let pool: Pool;
before(async () => { pool = await setupDb(); });
after(async () => { await teardownDb(pool); });

test("advanced search helpers: refinements and typo tolerance", () => {
  assert.equal(parseRefinement("show more"), "more");
  assert.equal(parseRefinement("cheaper"), "cheaper");
  assert.equal(parseRefinement("only veg"), "veg");
  assert.equal(parseRefinement("biryani in Delhi"), null);
  assert.equal(tokenMatches("biryani", "biryani"), true);
  assert.equal(tokenMatches("biryani", "biryanni"), true);
  assert.equal(tokenMatches("dosa", "dose"), false);
});

test("chat: misspelled dish still finds the intended list, no auto-add", async () => {
  const user = await makeUser(pool, { diet: "nonveg", city: "Hyderabad" });
  const { reply, options } = await chat(user, "chiken biriyani in Hyderabad");
  assert.ok(options.length >= 1, reply);
  assert.ok(options.every((o) => /biryani/i.test(o.name)), reply);
  assert.equal((await viewCart(user)).item_count, 0);
});

test("chat: cheapest first sorts by price and badges the cheapest", async () => {
  const user = await makeUser(pool, { diet: "nonveg", allergens: [] });
  const { reply, options } = await chat(user, "cheapest biryani in Hyderabad");
  assert.ok(options.length >= 2, reply);
  const prices = options.map((o) => o.price);
  assert.deepEqual(prices, [...prices].sort((a, b) => a - b), reply);
  assert.match(reply, /Cheapest/);
  assert.match(reply, /est\. total Rs\./);
});

test("chat: non-veg, mild and minimum rating filters are honoured", async () => {
  const user = await makeUser(pool, { diet: "nonveg", allergens: [] });
  const { reply, options } = await chat(
    user, "only non-veg mild chicken in Delhi, 4.0+ rated");
  assert.ok(options.length >= 1, reply);
  assert.match(reply, /nonveg/);
  assert.doesNotMatch(reply, /spice [3-5]\/5/);
});

test("chat: 'show more' excludes the previous list", async () => {
  const user = await makeUser(pool, { diet: "veg", allergens: [] });
  const first = await chat(user, "paneer tikka in Delhi");
  assert.ok(first.options.length >= 1, first.reply);
  const more = await chat(user, "show more");
  const firstIds = new Set(first.options.map((o) => o.menu_item_id));
  assert.ok(more.options.every((o) => !firstIds.has(o.menu_item_id)), more.reply);
  assert.equal((await viewCart(user)).item_count, 0, "still no auto-add");
});

test("chat: 'only veg' refinement re-runs the previous craving", async () => {
  const user = await makeUser(pool, { diet: "nonveg", allergens: [] });
  await chat(user, "biryani in Delhi");
  const veg = await chat(user, "only veg");
  assert.ok(veg.options.length >= 1, veg.reply);
  assert.match(veg.reply, /· veg ·/);
  assert.doesNotMatch(veg.reply, /· nonveg ·/);
});
