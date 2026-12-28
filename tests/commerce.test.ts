import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { setupDb, teardownDb, makeUser, loginToken, apiReq, dishWhere } from "./helpers";
import { GET as listRestaurants } from "../app/api/restaurants/route";
import { GET as menu } from "../app/api/restaurants/[id]/menu/route";
import { POST as addItem } from "../app/api/cart/items/route";
import { GET as getCart } from "../app/api/cart/route";
import { DELETE as removeItem } from "../app/api/cart/items/[id]/route";
import { POST as createOrder } from "../app/api/orders/route";
import { GET as getOrder } from "../app/api/orders/[id]/route";
import { addToCart, placeOrder, totalsFor, viewCart } from "../lib/commerce";
import { statusFor, etaMinutes, ORDER_STEPS } from "../lib/orderStatus";

let pool: Pool;
before(async () => { pool = await setupDb(); });
after(async () => { await teardownDb(pool); });

const menuReq = (id: string, qs = "") =>
  menu(apiReq(`/restaurants/${id}/menu${qs}`), { params: Promise.resolve({ id }) });

// ------------------------------------------------------------- restaurants
test("GET /restaurants: filters (cuisine+city+open_only) all hold", async () => {
  const res = await listRestaurants(apiReq(
    "/restaurants?cuisine=Biryani&city=Hyderabad&open_only=true&page_size=50"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.total > 0);
  for (const r of body.restaurants) {
    assert.equal(r.cuisine, "Biryani");
    assert.equal(r.city, "Hyderabad");
    assert.equal(r.is_open, true);
    assert.match(r.id, /^R\d{3}$/);
  }
});

test("GET /restaurants: query search + area alias for city", async () => {
  const byQuery = await (await listRestaurants(
    apiReq("/restaurants?query=dosa&page_size=50"))).json();
  assert.ok(byQuery.total > 0);
  const byArea = await (await listRestaurants(
    apiReq("/restaurants?area=Delhi&page_size=50"))).json();
  assert.ok(byArea.restaurants.every((r: { city: string }) => r.city === "Delhi"));
});

test("GET /restaurants: pagination is disjoint and complete", async () => {
  const page = async (p: number) => (await (await listRestaurants(
    apiReq(`/restaurants?page=${p}&page_size=50`))).json());
  const [p1, p2, p3] = [await page(1), await page(2), await page(3)];
  assert.equal(p1.total, 120);
  const ids = [...p1.restaurants, ...p2.restaurants, ...p3.restaurants]
    .map((r: { id: string }) => r.id);
  assert.equal(ids.length, 120);
  assert.equal(new Set(ids).size, 120);
  assert.equal(p1.total_pages, 3);
  assert.equal(p1.has_next, true);
  assert.equal(p3.has_next, false);
});

test("GET /restaurants: hostile pagination degrades, never 500s", async () => {
  for (const qs of ["page=abc", "page=-5", "page=1.5", "page_size=9999", "page_size=0"]) {
    const res = await listRestaurants(apiReq(`/restaurants?${qs}`));
    assert.equal(res.status, 200, qs);
    const body = await res.json();
    assert.ok(body.page >= 1 && body.page_size >= 1 && body.page_size <= 50, qs);
  }
});

test("GET /restaurants: LIKE wildcards in query are literal, not patterns", async () => {
  for (const q of ["%", "_", "%25"]) {
    const body = await (await listRestaurants(
      apiReq(`/restaurants?query=${encodeURIComponent(q)}`))).json();
    assert.equal(body.total, 0, `query ${q} must not match everything`);
  }
});

// --------------------------------------------------------------------- menu
test("GET /restaurants/:id/menu: veg filter, veg_type, search, categories", async () => {
  const veg = await (await menuReq("R001", "?veg=true")).json();
  assert.ok(veg.total > 0);
  assert.ok(veg.items.every((i: { veg_type: string }) => i.veg_type === "veg"));
  assert.ok(Object.keys(veg.categories).length > 0);

  const nonveg = await (await menuReq("R001", "?veg_type=nonveg")).json();
  assert.ok(nonveg.items.every((i: { veg_type: string }) => i.veg_type === "nonveg"));

  const dosa = await (await menuReq("R001", "?query=dosa")).json();
  assert.ok(dosa.total > 0);
  assert.ok(dosa.items.every((i: { name: string }) => /dosa/i.test(i.name)));
  assert.match(dosa.items[0].id, /^D\d{4}$/);
});

test("menu errors are structured: unknown restaurant 404, bad veg_type 400", async () => {
  const missing = await menuReq("R999");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "restaurant_not_found");

  const bad = await menuReq("R001", "?veg_type=vegan");
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "invalid_veg_type");
});

test("menu filters: whitespace-only query/category act as no filter", async () => {
  const all = await (await menuReq("R001")).json();
  const blank = await (await menuReq("R001", "?query=%20%20&category=%20")).json();
  assert.equal(blank.total, all.total);
  const huge = await menuReq("R001", `?query=${"x".repeat(5000)}`);
  assert.equal(huge.status, 200);
});

// --------------------------------------------------------------------- cart
test("cart: server-side money — client-supplied price is ignored", async () => {
  const token = await loginToken();
  const dish = await dishWhere(pool, "r.is_open = true");
  const res = await addItem(apiReq("/cart/items", {
    method: "POST", token,
    body: { menu_item_id: dish.id, quantity: 2, price: 1, total: 1 },
  }));
  assert.equal(res.status, 200);
  const cart = await res.json();
  const expected = totalsFor([{ price_paise: dish.price_paise, quantity: 2 }]);
  assert.equal(cart.subtotal_paise, expected.subtotal_paise);
  assert.equal(cart.tax_paise, Math.round(expected.subtotal_paise * 0.05)); // 5% GST
  assert.equal(cart.total_paise, expected.total_paise);
  assert.equal(cart.item_count, 2);
});

test("cart: delivery Rs.30, free at/above Rs.499 subtotal", () => {
  assert.equal(totalsFor([{ price_paise: 49899, quantity: 1 }]).delivery_paise, 3000);
  assert.equal(totalsFor([{ price_paise: 49900, quantity: 1 }]).delivery_paise, 0);
  assert.equal(totalsFor([]).total_paise, 0);
});

test("cart: single-restaurant rule clears + flags cart_reset", async () => {
  const user = await makeUser(pool);
  const a = await dishWhere(pool, "r.is_open = true AND r.id = 'R001'");
  const b = await dishWhere(pool, "r.is_open = true AND r.id <> 'R001'");
  await addToCart(user, a.id, 1);
  const cart = await addToCart(user, b.id, 1);
  assert.equal(cart.cart_reset, true);
  assert.equal(cart.restaurant?.id, b.restaurant_id);
  assert.equal(cart.items.length, 1);
  assert.equal(cart.items[0].id, b.id);
});

test("cart: quantity merges, invalid quantities are structured 400s", async () => {
  const user = await makeUser(pool);
  const dish = await dishWhere(pool, "r.is_open = true");
  await addToCart(user, dish.id, 2);
  const cart = await addToCart(user, dish.id, 3);
  assert.equal(cart.items[0].quantity, 5);
  for (const q of [0, -1, 1.5, 51, Number.NaN]) {
    await assert.rejects(addToCart(user, dish.id, q),
      (e: { code?: string }) => e.code === "invalid_quantity", `qty ${q}`);
  }
  await assert.rejects(addToCart(user, dish.id, 46), // 5 + 46 > per-dish cap 50
    (e: { code?: string }) => e.code === "invalid_quantity");
});

test("cart: closed restaurant and unknown item are refused", async () => {
  const user = await makeUser(pool);
  const closedDish = await dishWhere(pool, "r.is_open = false");
  await assert.rejects(addToCart(user, closedDish.id, 1),
    (e: { code?: string; status?: number }) =>
      e.code === "restaurant_closed" && e.status === 409);
  await assert.rejects(addToCart(user, "D9999", 1),
    (e: { code?: string }) => e.code === "item_not_found");
  assert.equal((await viewCart(user)).item_count, 0);
});

test("DELETE /cart/items/:id removes own item; repeat + bad id error cleanly", async () => {
  const user = await makeUser(pool);
  const token = await loginToken("priya@twiggy.dev", "priya1234");
  const dish = await dishWhere(pool, "r.is_open = true");
  const added = await (await addItem(apiReq("/cart/items", {
    method: "POST", token, body: { menu_item_id: dish.id },
  }))).json();
  const cartItemId = added.items[0].cart_item_id;

  const removed = await removeItem(
    apiReq(`/cart/items/${cartItemId}`, { method: "DELETE", token }),
    { params: Promise.resolve({ id: String(cartItemId) }) });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).item_count, 0);

  const again = await removeItem(
    apiReq(`/cart/items/${cartItemId}`, { method: "DELETE", token }),
    { params: Promise.resolve({ id: String(cartItemId) }) });
  assert.equal(again.status, 404);
  assert.equal((await again.json()).error.code, "cart_item_not_found");

  const badId = await removeItem(
    apiReq("/cart/items/abc", { method: "DELETE", token }),
    { params: Promise.resolve({ id: "abc" }) });
  assert.equal(badId.status, 400); // not a 500 from NaN reaching SQL
  void user;
});

// ------------------------------------------------------------------- orders
test("POST /orders: empty cart is a structured 409 cart_empty", async () => {
  const user = await makeUser(pool);
  await assert.rejects(placeOrder(user),
    (e: { code?: string; status?: number }) => e.code === "cart_empty" && e.status === 409);
});

test("order flow: placed -> cart cleared -> track with ETA = prep + travel", async () => {
  const user = await makeUser(pool);
  const dish = await dishWhere(pool, "r.is_open = true AND r.id = 'R001'");
  const rest = await pool.query("SELECT lat, lng FROM restaurants WHERE id = 'R001'");
  await addToCart(user, dish.id, 1);
  // Deliver to the restaurant's own coordinates: travel = 5 min floor.
  const order = await placeOrder(user, {
    address: "1 Test Street", lat: rest.rows[0].lat, lng: rest.rows[0].lng,
  });
  assert.equal(order.status, "placed");
  assert.equal(order.travel_minutes, 5);
  assert.equal(order.eta_minutes, order.prep_minutes + 5);
  assert.equal((await viewCart(user)).item_count, 0);

  const token = await loginToken();
  void token;
  const tracked = await getOrder(apiReq(`/orders/${order.order_id}`, {
    token: await loginToken("demo@twiggy.dev", "demo1234"),
  }), { params: Promise.resolve({ id: String(order.order_id) }) });
  // The order belongs to `user`, not demo: demo must NOT see it (isolation).
  assert.equal(tracked.status, 404);
});

test("POST /orders rejects invalid coordinates instead of NaN ETA", async () => {
  const user = await makeUser(pool);
  const dish = await dishWhere(pool, "r.is_open = true");
  await addToCart(user, dish.id, 1);
  for (const opts of [{ lat: Number.NaN, lng: 77 }, { lat: 91, lng: 77 }, { lat: 12 }]) {
    await assert.rejects(placeOrder(user, opts),
      (e: { code?: string }) => e.code === "invalid_coordinates");
  }
  assert.equal((await viewCart(user)).item_count, 1); // cart untouched
});

test("simulator: 5 steps, ~25s each, derived from placed_at", () => {
  const t0 = new Date("2026-12-23T10:00:00Z");
  const at = (sec: number) => statusFor(t0, new Date(t0.getTime() + sec * 1000));
  assert.deepEqual(ORDER_STEPS,
    ["placed", "confirmed", "preparing", "out_for_delivery", "delivered"]);
  assert.equal(at(0).status, "placed");
  assert.equal(at(24).status, "placed");
  assert.equal(at(25).status, "confirmed");
  assert.equal(at(50).status, "preparing");
  assert.equal(at(75).status, "out_for_delivery");
  assert.equal(at(100).status, "delivered");
  assert.equal(at(10_000).status, "delivered");
  assert.equal(at(100).secondsToNextStep, null);
  assert.ok((at(0).secondsToNextStep ?? 0) <= 25);
});

test("ETA maths: prep + travel, 22 km/h, 5 min floor, no-dest default", () => {
  const here = { lat: 12.9716, lng: 77.5946 };
  assert.deepEqual(etaMinutes(15, here, here), { eta: 20, travel: 5, distanceKm: 0 });
  assert.equal(etaMinutes(15, here, null).eta, 30);
  const far = etaMinutes(10, here, { lat: 13.0827, lng: 80.2707 }); // Bengaluru->Chennai
  assert.ok(far.travel > 60 && far.eta === 10 + far.travel);
});

test("GET /cart without a token is 401 structured", async () => {
  const res = await getCart(apiReq("/cart"));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "unauthorized");
  const orderRes = await createOrder(apiReq("/orders", { method: "POST", body: {} }));
  assert.equal(orderRes.status, 401);
});
