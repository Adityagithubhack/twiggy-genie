import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { Pool } from "pg";
import { setupDb, teardownDb, makeUser, loginToken, apiReq, dishWhere } from "./helpers";
import { POST as login } from "../app/api/auth/login/route";
import { GET as getCart } from "../app/api/cart/route";
import { DELETE as removeItem } from "../app/api/cart/items/[id]/route";
import { GET as getOrder } from "../app/api/orders/[id]/route";
import { addToCart, placeOrder, trackOrder, viewCart } from "../lib/commerce";
import { issueToken, verifyToken } from "../lib/auth";

let pool: Pool;
before(async () => { pool = await setupDb(); });
after(async () => { await teardownDb(pool); });

const loginReq = (body: unknown) => login(apiReq("/auth/login", { method: "POST", body }));

test("login: seeded demo users work, response carries no password material", async () => {
  const res = await loginReq({ email: "demo@twiggy.dev", password: "demo1234" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.token);
  assert.equal(body.user.email, "demo@twiggy.dev");
  assert.equal(body.user.diet, "veg");
  assert.ok(!JSON.stringify(body).includes("password"));
});

test("login: wrong password and unknown email share one 401 code", async () => {
  for (const body of [
    { email: "demo@twiggy.dev", password: "wrong" },
    { email: "nobody@twiggy.dev", password: "demo1234" },
  ]) {
    const res = await loginReq(body);
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.code, "invalid_credentials");
  }
});

test("login: missing / non-string / oversized credentials are 400, not 500", async () => {
  for (const body of [{}, { email: "demo@twiggy.dev" },
    { email: 42, password: "x" },
    { email: "demo@twiggy.dev", password: "x".repeat(10_000) }]) {
    const res = await loginReq(body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 60));
  }
});

test("tokens: tampered, malformed and expired tokens are rejected", async () => {
  const token = await loginToken();
  assert.ok(verifyToken(token));

  const [body, sig] = token.split(".");
  const tampered = `${body}.${sig.slice(0, -2)}aa`;
  assert.equal(verifyToken(tampered), null);
  assert.equal(verifyToken(`${token}.extra`), null);
  assert.equal(verifyToken("not-a-token"), null);
  assert.equal(verifyToken(""), null);

  // Expired token, correctly signed with the dev secret used in tests.
  const payload = Buffer.from(JSON.stringify(
    { sub: 1, email: "demo@twiggy.dev", exp: 1 })).toString("base64url");
  const expiredSig = createHmac("sha256", "dev-only-insecure-secret-change-me")
    .update(payload).digest().toString("base64url");
  assert.equal(verifyToken(`${payload}.${expiredSig}`), null);

  // Forged payload (different user) with the original signature.
  const forged = Buffer.from(JSON.stringify(
    { sub: 2, email: "priya@twiggy.dev", exp: 9999999999 })).toString("base64url");
  assert.equal(verifyToken(`${forged}.${sig}`), null);
  void issueToken;
});

test("cross-user isolation: carts are invisible and untouchable", async () => {
  const a = await makeUser(pool);
  const b = await makeUser(pool);
  const dish = await dishWhere(pool, "r.is_open = true");
  const cartA = await addToCart(a, dish.id, 2);

  assert.equal((await viewCart(b)).item_count, 0);

  // B tries to delete A's cart item via the API with B's own token:
  // B has no login password known to the test helper flow, so use the
  // core-level check plus an API check with the two demo accounts below.
  const { removeCartItem } = await import("../lib/commerce");
  await assert.rejects(removeCartItem(b, cartA.items[0].cart_item_id),
    (e: { code?: string }) => e.code === "cart_item_not_found");
  assert.equal((await viewCart(a)).item_count, 2); // A's cart intact
});

test("cross-user isolation: orders cannot be tracked or placed from another cart", async () => {
  const a = await makeUser(pool);
  const b = await makeUser(pool);
  const dish = await dishWhere(pool, "r.is_open = true");
  await addToCart(a, dish.id, 1);
  const order = await placeOrder(a, { address: "A's home" });

  await assert.rejects(trackOrder(b, order.order_id),
    (e: { code?: string; status?: number }) =>
      e.code === "order_not_found" && e.status === 404);
  const own = await trackOrder(a, order.order_id);
  assert.equal(own.order_id, order.order_id);
  assert.equal(own.address, "A's home");

  // B's cart is empty even though A just ordered: B cannot place A's order.
  await assert.rejects(placeOrder(b),
    (e: { code?: string }) => e.code === "cart_empty");
});

test("API isolation with demo accounts: priya cannot see demo's cart/order", async () => {
  const demo = await loginToken("demo@twiggy.dev", "demo1234");
  const priya = await loginToken("priya@twiggy.dev", "priya1234");
  const dish = await dishWhere(pool, "r.is_open = true");

  const { POST: addItem } = await import("../app/api/cart/items/route");
  const added = await (await addItem(apiReq("/cart/items", {
    method: "POST", token: demo, body: { menu_item_id: dish.id },
  }))).json();
  const cartItemId = added.items[0].cart_item_id;

  const priyaCart = await (await getCart(apiReq("/cart", { token: priya }))).json();
  assert.ok(!priyaCart.items.some(
    (i: { cart_item_id: number }) => i.cart_item_id === cartItemId));

  const del = await removeItem(
    apiReq(`/cart/items/${cartItemId}`, { method: "DELETE", token: priya }),
    { params: Promise.resolve({ id: String(cartItemId) }) });
  assert.equal(del.status, 404);

  const { POST: createOrder } = await import("../app/api/orders/route");
  const order = await (await createOrder(apiReq("/orders", {
    method: "POST", token: demo, body: {},
  }))).json();
  const peek = await getOrder(apiReq(`/orders/${order.order_id}`, { token: priya }),
    { params: Promise.resolve({ id: String(order.order_id) }) });
  assert.equal(peek.status, 404);
  assert.equal((await peek.json()).error.code, "order_not_found");
});
