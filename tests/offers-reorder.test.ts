import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { setupDb, teardownDb, makeUser, dishWhere } from "./helpers";
import {
  addToCart, couponDiscount, getMenu, listOffers, listOrders,
  placeOrder, reorder, searchRestaurants, totalsFor, trackOrder, viewCart,
} from "../lib/commerce";

let pool: Pool;
before(async () => { pool = await setupDb(); });
after(async () => { await teardownDb(pool); });

test("offers catalogue + coupon maths (caps, minimums, free delivery)", () => {
  const codes = listOffers().offers.map((o) => o.code);
  assert.deepEqual(codes, ["GENIE50", "TASTY20", "FREEDEL"]);
  // API consumers can render offer badges without parsing the title text.
  const [genie, , freeDelOffer] = listOffers().offers;
  assert.equal(genie.kind, "percent");
  assert.equal(genie.percent, 50);
  assert.equal(freeDelOffer.kind, "free_delivery");
  assert.equal("percent" in freeDelOffer, false);
  assert.equal(couponDiscount("GENIE50", 40000), 10000); // 50% capped at Rs.100
  assert.equal(couponDiscount("genie50", 29900), 10000); // case-insensitive, at min
  assert.equal(couponDiscount("GENIE50", 29899), 0); // below minimum
  assert.equal(couponDiscount("TASTY20", 50000), 10000); // 20% of Rs.500
  assert.equal(couponDiscount("NOPE", 99900), 0);
  const withCoupon = totalsFor([{ price_paise: 40000, quantity: 1 }], "GENIE50");
  assert.equal(withCoupon.discount_paise, 10000);
  assert.equal(withCoupon.coupon?.applied, true);
  assert.equal(withCoupon.total_paise, 40000 + 2000 + 3000 - 10000);
  const freeDel = totalsFor([{ price_paise: 20000, quantity: 1 }], "FREEDEL");
  assert.equal(freeDel.delivery_paise, 0);
  const notYet = totalsFor([{ price_paise: 10000, quantity: 1 }], "GENIE50");
  assert.equal(notYet.coupon?.applied, false);
  assert.match(notYet.coupon?.reason ?? "", /more to use GENIE50/);
  // No coupon: maths unchanged from before offers existed.
  assert.equal(totalsFor([{ price_paise: 40000, quantity: 1 }]).total_paise, 45000);
});

test("veg-friendly + rating + sort filters on restaurant search", async () => {
  const veg = await searchRestaurants({ vegFriendly: true, openOnly: true, pageSize: 50 });
  assert.ok(veg.total > 0 && veg.total < 120);
  for (const r of veg.restaurants) assert.ok((r.veg_share ?? 0) >= 60, r.name);
  assert.ok(veg.restaurants[0].offer.code.length > 0);
  const rated = await searchRestaurants({ minRating: 4.5, pageSize: 50 });
  assert.ok(rated.restaurants.every((r) => r.rating >= 4.5));
  const cheap = await searchRestaurants({ sort: "price_low", pageSize: 50 });
  const bands = cheap.restaurants.filter((r) => r.is_open).map((r) => r.price_band);
  assert.deepEqual(bands, [...bands].sort((a, b) => a - b));
});

test("menu veg filter + price sort + max price", async () => {
  const { restaurants } = await searchRestaurants(
    { openOnly: true, vegFriendly: true, pageSize: 5 });
  let menu = await getMenu(restaurants[0].id,
    { vegOnly: true, sort: "price_low", maxPrice: 300 });
  for (const r of restaurants.slice(1)) {
    if (menu.items.length) break;
    menu = await getMenu(r.id, { vegOnly: true, sort: "price_low", maxPrice: 300 });
  }
  assert.ok(menu.items.length > 0);
  assert.ok(menu.items.every((i) => i.veg && i.price <= 300));
  const prices = menu.items.map((i) => i.price);
  assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
});

test("order history + reorder refills cart without placing an order", async () => {
  const user = await makeUser(pool);
  const dish = await dishWhere(pool, "mi.veg_type = 'veg' AND r.is_open");
  await addToCart(user, dish.id, 2);
  const order = await placeOrder(user, { coupon: "GENIE50" });
  assert.equal((await viewCart(user)).item_count, 0);

  const history = await listOrders(user);
  assert.equal(history.orders.length, 1);
  assert.equal(history.orders[0].order_id, order.order_id);
  assert.match(history.orders[0].items_summary, /2 ×/);

  const cart = await reorder(user, order.order_id);
  assert.equal(cart.reordered_from, order.order_id);
  assert.equal(cart.item_count, 2);
  assert.equal(cart.items[0].id, dish.id);
  // Reorder alone must not create a second order.
  assert.equal((await listOrders(user)).orders.length, 1);
  // Another user cannot reorder (or even see) this order.
  const other = await makeUser(pool);
  await assert.rejects(reorder(other, order.order_id), /No order/);
  assert.equal((await listOrders(other)).orders.length, 0);
});

test("coupon discount survives into the placed order + tracking bill", async () => {
  const user = await makeUser(pool);
  const dish = await dishWhere(pool, "mi.price_paise >= 30000 AND r.is_open");
  await addToCart(user, dish.id, 1);
  const before = await viewCart(user, "GENIE50");
  assert.ok(before.discount > 0);
  const order = await placeOrder(user, { coupon: "GENIE50" });
  assert.equal(order.discount, before.discount);
  assert.equal(order.total, before.total);
  const tracked = await trackOrder(user, order.order_id);
  assert.equal(tracked.discount, before.discount);
  assert.equal(tracked.total, before.total);
});

test("non-veg + egg diet filters mirror veg-friendly", async () => {
  const { searchDishes } = await import("../lib/commerce");
  const nonveg = await searchRestaurants({ diet: "nonveg", openOnly: true, pageSize: 50 });
  assert.ok(nonveg.total > 0 && nonveg.total < 120);
  for (const r of nonveg.restaurants) {
    assert.ok((r.nonveg_share ?? 0) >= 25, r.name);
    assert.ok(r.diet_label);
  }
  const egg = await searchRestaurants({ diet: "egg", openOnly: true, pageSize: 50 });
  assert.ok(egg.total > 0);
  for (const r of egg.restaurants) assert.ok((r.egg_share ?? 0) >= 10, r.name);
  const band = await searchRestaurants({ priceBand: 1, pageSize: 50 });
  assert.ok(band.restaurants.every((r) => r.price_band === 1));

  const dishes = await searchDishes(
    { query: "biryani", vegType: "nonveg", maxPrice: 500, pageSize: 20 });
  assert.ok(dishes.total > 0);
  assert.ok(dishes.dishes.every((d) => d.veg_type === "nonveg" && d.price <= 500));
  assert.ok(dishes.dishes.every((d) => d.restaurant.name && d.restaurant.is_open));
  const vegDishes = await searchDishes({ vegType: "veg", minRating: 4.5, pageSize: 20 });
  assert.ok(vegDishes.dishes.every((d) => d.veg && d.rating >= 4.5 && d.bestseller));
  await assert.rejects(searchDishes({ vegType: "vegan" }), /veg_type must be/);
});

test("menu jain + spice + rating filters", async () => {
  const { restaurants } = await searchRestaurants({ openOnly: true, pageSize: 20 });
  let found = 0;
  for (const r of restaurants) {
    const menu = await getMenu(r.id, { jainOnly: true, maxSpice: 2, minRating: 4 });
    assert.ok(menu.items.every((i) => i.jain_friendly && i.spice_level <= 2 && i.rating >= 4));
    found += menu.items.length;
    if (found > 0) break;
  }
  assert.ok(found > 0);
});
