import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { newDb } from "pg-mem";
import type { Pool } from "pg";
import { __setPoolForTests } from "../lib/db";
import { GET as listRestaurants } from "../app/api/restaurants/route";
import { POST as login } from "../app/api/auth/login/route";

/**
 * Production regression test: a fresh, EMPTY Postgres (no schema, no seed —
 * exactly what a new Neon database looks like) must self-heal on first API
 * use via lib/bootstrap.ts, and a second call must not duplicate data.
 * pg-mem stands in for Postgres; production runs the same SQL on Neon.
 */

let pool: Pool;

before(() => {
  const db = newDb();
  const { Pool: PgMemPool } = db.adapters.createPg();
  pool = new PgMemPool() as unknown as Pool;
  __setPoolForTests(pool);
});

after(async () => {
  __setPoolForTests(null);
  await pool.end();
});

test("empty DB: first /restaurants call auto-migrates + auto-seeds", async () => {
  const res = await listRestaurants(
    new Request("http://localhost/restaurants?page_size=50"),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.total, 120);
  assert.equal(body.restaurants.length, 50);
  assert.match(body.restaurants[0].id, /^R\d{3}$/); // ordered by rating, ids exact
});

test("second call does not duplicate: still 120 restaurants, 3000 dishes", async () => {
  const res = await listRestaurants(
    new Request("http://localhost/restaurants?page_size=1"),
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).total, 120);

  const counts = await pool.query<{ restaurants: number; dishes: number; users: number }>(
    `SELECT (SELECT count(*)::int FROM restaurants) AS restaurants,
            (SELECT count(*)::int FROM menu_items) AS dishes,
            (SELECT count(*)::int FROM users) AS users`,
  );
  // Number() normalizes pg vs pg-mem count representations.
  assert.deepEqual(
    {
      restaurants: Number(counts.rows[0].restaurants),
      dishes: Number(counts.rows[0].dishes),
      users: Number(counts.rows[0].users),
    },
    { restaurants: 120, dishes: 3000, users: 2 },
  );
});

test("demo login works against the auto-seeded users", async () => {
  const res = await login(
    new Request("http://localhost/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "demo@twiggy.dev", password: "demo1234" }),
    }),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.token);
  assert.equal(body.user.email, "demo@twiggy.dev");
});
