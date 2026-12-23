import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { setupDb, teardownDb, makeUser, chat } from "./helpers";
import { hasAddIntent, parseSelection } from "../lib/agent";
import { viewCart } from "../lib/commerce";

let pool: Pool;
before(async () => { pool = await setupDb(); });
after(async () => { await teardownDb(pool); });

// Acha's 23 Dec feedback: search must show a proper numbered list of
// matching dishes in that city, never auto-add, and "ye number wala add
// kardo" is what adds. "Near me" asks the location instead of silently
// using the profile city (Acha: "location bola tha puchne ko").

test("add intent: only explicit add / number pick counts", () => {
  for (const yes of ["add in cart", "2 wala add kardo", "add number 2",
    "cart me dalo", "pehla wala add karo", "ye wala add kardo"]) {
    assert.equal(hasAddIntent(yes), true, yes);
  }
  for (const no of ["malai chaap in Delhi", "biryani near me",
    "chicken biryani for two in Delhi", "confirm", "show my cart", ""]) {
    assert.equal(hasAddIntent(no), false, no);
  }
  assert.equal(parseSelection("2 wala add kardo"), 2);
  assert.equal(parseSelection("add number 3"), 3);
  assert.equal(parseSelection("pehla wala"), 1);
  assert.equal(parseSelection("track order 3"), null);
  assert.equal(parseSelection("confirm total 2500"), null);
});

test("chat: exact dish missing in city -> honest closest list, no auto-add", async () => {
  // Dataset has no chaap at all; demo profile is veg + peanut allergy.
  const user = await makeUser(pool, { diet: "veg", allergens: ["peanut"] });
  const { reply, orderId, options } = await chat(user, "malai chaap in Delhi");
  assert.equal(orderId, null);
  assert.match(reply, /exact nahi mila/i, "honest about the missing dish");
  assert.match(reply, /closest/i);
  assert.ok(options.length >= 4 && options.length <= 5, "numbered list");
  assert.ok(options.every((o) => o.city === "Delhi"), "closest are in Delhi");
  assert.match(options[0].name, /paneer tikka|kebab/i,
    "synonym closest first, not rasmalai dessert");
  assert.ok(!/\(D\d{4}\)/.test(reply), "no dish ids cluttering the reply");
  assert.equal((await viewCart(user)).item_count, 0, "nothing auto-added");
});

test("chat: '2 wala add kardo' adds exactly item 2, then asks confirm", async () => {
  const user = await makeUser(pool, { diet: "veg", allergens: ["peanut"] });
  const { options } = await chat(user, "malai chaap in Delhi");
  const second = options.find((o) => o.n === 2)!;
  const picked = await chat(user, "2 wala add kardo");
  assert.equal(picked.orderId, null, "add is not an order");
  assert.match(picked.reply, /confirm/i);
  const cart = await viewCart(user);
  assert.equal(cart.item_count, 1);
  assert.equal(cart.items[0].id, second.menu_item_id, "exactly item 2 added");
  assert.equal(cart.restaurant?.id, second.restaurant_id);
});

test("chat: number pick with no list asks to search first", async () => {
  const user = await makeUser(pool);
  const { reply, orderId } = await chat(user, "2 wala add kardo");
  assert.equal(orderId, null);
  assert.match(reply, /search/i);
  assert.equal((await viewCart(user)).item_count, 0);
});

test("chat: 'near me' asks location, never silently uses profile city", async () => {
  // Profile city is Bengaluru (makeUser default) — Acha's screenshot bug:
  // "malai chap near me" silently listed Bengaluru dishes.
  const user = await makeUser(pool, { diet: "veg", allergens: ["peanut"] });
  const asked = await chat(user, "malai chap near me");
  assert.match(asked.reply, /kis city\/area me ho/i, "asks the location");
  for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]) {
    assert.ok(asked.reply.includes(city), `offers ${city} as a choice`);
  }
  assert.equal(asked.options.length, 0, "no list before location is known");
  assert.doesNotMatch(asked.reply, /options:|exact nahi mila/i);
  assert.equal((await viewCart(user)).item_count, 0, "nothing added");

  // Answering the city searches the pending craving there.
  const answered = await chat(user, "Delhi");
  assert.match(answered.reply, /exact nahi mila/i, "chaap absent, honest closest");
  assert.ok(answered.options.length >= 1);
  assert.ok(answered.options.every((o) => o.city === "Delhi"),
    "list is Delhi, not profile-city Bengaluru");
  assert.equal((await viewCart(user)).item_count, 0, "still no auto-add");
});

test("chat: 'near me' after answering once reuses the conversation city", async () => {
  const user = await makeUser(pool, { diet: "veg", allergens: [] });
  await chat(user, "paneer tikka near me");
  const answered = await chat(user, "Saket me hu bro");
  assert.ok(answered.options.length >= 1);
  assert.ok(answered.options.every((o) => o.city === "Delhi"), "area maps to Delhi");
  const again = await chat(user, "dal makhani near me");
  assert.doesNotMatch(again.reply, /kis city\/area me ho/i, "does not re-ask");
  assert.ok(again.options.length >= 1);
  assert.ok(again.options.every((o) => o.city === "Delhi"));
});

test("chat: 'near me' uses a city named earlier in the conversation", async () => {
  const user = await makeUser(pool, { diet: "veg", allergens: ["peanut"] });
  await chat(user, "malai chaap in Delhi");
  const { reply, options } = await chat(user, "paneer tikka near me");
  assert.doesNotMatch(reply, /kis city\/area me ho/i, "city already established");
  assert.ok(options.length >= 1);
  assert.ok(options.every((o) => o.city === "Delhi"));
  assert.equal((await viewCart(user)).item_count, 0, "no auto-add");
});

test("chat: named area maps to its dataset city", async () => {
  const user = await makeUser(pool, { diet: "veg", allergens: [] });
  const { options } = await chat(user, "paneer tikka near Saket");
  assert.ok(options.length >= 1);
  assert.ok(options.every((o) => o.city === "Delhi"));
});

test("chat: explicit 'add ... in cart' with exact match adds directly", async () => {
  const user = await makeUser(pool, {
    diet: "nonveg", city: "Hyderabad", lat: 17.385, lng: 78.4867,
  });
  const { reply, orderId } = await chat(user, "add chicken biryani in cart");
  assert.equal(orderId, null);
  assert.match(reply, /Added \*\*.*[Bb]iryani/);
  assert.match(reply, /confirm/i);
  assert.ok((await viewCart(user)).item_count > 0);
});
