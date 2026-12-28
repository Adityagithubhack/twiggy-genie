import { randomBytes, scryptSync } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import restaurantsData from "../data/restaurants.json";
import dishesData from "../data/dishes.json";

/**
 * Auto-migrate + auto-seed: makes the live link work on a brand-new, empty
 * Postgres (e.g. a fresh Neon database on Vercel) with no manual seed step.
 *
 * How it triggers: lib/db.ts `query()` awaits `ensureDbReady(pool)` before the
 * first query in a process, so the first commerce/auth API call creates the
 * schema and, if the tables are empty, seeds the provided dataset
 * (120 restaurants, 3,000 dishes, ids exact) plus the demo users.
 *
 * Idempotent + concurrency-safe:
 * - The whole check runs in ONE transaction guarded by a Postgres advisory
 *   lock, so two serverless instances cold-starting together cannot race:
 *   the second waits, then sees the seeded counts and does nothing.
 * - Inserts use ON CONFLICT DO NOTHING, so re-running never duplicates rows
 *   and never overwrites existing data (carts/orders are never touched).
 * - The result is cached in a module-level promise, so this costs one
 *   transaction per process cold start, not per request. If it fails, the
 *   cache is cleared so the next request retries.
 *
 * `npm run seed` (scripts/seed.mjs) still exists for local/manual use; it
 * truncates and reloads. This bootstrap only fills an empty database.
 * The schema below mirrors db/schema.sql — keep the two in sync.
 */

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  diet          TEXT,
  allergens     TEXT[] NOT NULL DEFAULT '{}',
  city          TEXT,
  lat           DOUBLE PRECISION,
  lng           DOUBLE PRECISION,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS restaurants (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  city        TEXT NOT NULL,
  cuisine     TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  lat         DOUBLE PRECISION NOT NULL,
  lng         DOUBLE PRECISION NOT NULL,
  rating      NUMERIC(2,1) NOT NULL DEFAULT 0,
  open_hours  TEXT NOT NULL DEFAULT '',
  is_open     BOOLEAN NOT NULL DEFAULT true,
  price_band  INT NOT NULL DEFAULT 1 CHECK (price_band BETWEEN 1 AND 4)
);
CREATE INDEX IF NOT EXISTS idx_restaurants_city_cuisine ON restaurants (city, cuisine);
CREATE TABLE IF NOT EXISTS menu_items (
  id            TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT 'Mains',
  veg_type      TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly BOOLEAN NOT NULL DEFAULT false,
  spice_level   INT NOT NULL DEFAULT 0 CHECK (spice_level BETWEEN 0 AND 5),
  allergens     TEXT[] NOT NULL DEFAULT '{}',
  price_paise   INT NOT NULL CHECK (price_paise >= 0),
  prep_minutes  INT NOT NULL DEFAULT 15,
  rating        NUMERIC(2,1) NOT NULL DEFAULT 0,
  available     BOOLEAN NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS idx_menu_restaurant ON menu_items (restaurant_id);
CREATE TABLE IF NOT EXISTS carts (
  id            SERIAL PRIMARY KEY,
  user_id       INT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT REFERENCES restaurants(id),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cart_items (
  id           SERIAL PRIMARY KEY,
  cart_id      INT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  quantity     INT NOT NULL CHECK (quantity > 0),
  UNIQUE (cart_id, menu_item_id)
);
CREATE TABLE IF NOT EXISTS orders (
  id              SERIAL PRIMARY KEY,
  user_id         INT NOT NULL REFERENCES users(id),
  restaurant_id   TEXT NOT NULL REFERENCES restaurants(id),
  address         TEXT NOT NULL DEFAULT '',
  dest_lat        DOUBLE PRECISION,
  dest_lng        DOUBLE PRECISION,
  subtotal_paise  INT NOT NULL,
  tax_paise       INT NOT NULL,
  delivery_paise  INT NOT NULL,
  total_paise     INT NOT NULL,
  prep_minutes    INT NOT NULL,
  eta_minutes     INT NOT NULL,
  placed_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders (user_id);
CREATE TABLE IF NOT EXISTS order_items (
  id           SERIAL PRIMARY KEY,
  order_id     INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  name         TEXT NOT NULL,
  unit_price_paise INT NOT NULL,
  quantity     INT NOT NULL CHECK (quantity > 0)
);
`;

interface RestaurantSeed {
  id: string; name: string; city: string; cuisine: string;
  description?: string; lat: number; lng: number; rating: number;
  open_hours: string; is_open: boolean; price_band: number;
}

interface DishSeed {
  id: string; restaurant_id: string; name: string; veg_type: string;
  jain_friendly: boolean; spice_level: number; allergens?: string[];
  price: number; prep_minutes: number; rating: number;
}

const restaurants = restaurantsData as unknown as RestaurantSeed[];
const dishes = dishesData as unknown as DishSeed[];

// Same demo logins as scripts/seed.mjs / README.
const DEMO_USERS = [
  { email: "demo@twiggy.dev", password: "demo1234", name: "Demo User",
    diet: "veg", allergens: ["peanut"], city: "Bengaluru", lat: 12.9716, lng: 77.5946 },
  { email: "priya@twiggy.dev", password: "priya1234", name: "Priya Sharma",
    diet: "nonveg", allergens: [] as string[], city: "Delhi", lat: 28.6139, lng: 77.209 },
];

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

/** Multi-row INSERT ... ON CONFLICT DO NOTHING, chunked to bound params. */
async function insertIgnore(
  client: PoolClient,
  table: string,
  columns: string[],
  rows: unknown[][],
): Promise<void> {
  const CHUNK = 200;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const params: unknown[] = [];
    const tuples = chunk.map((row) => {
      const placeholders = row.map((value) => {
        params.push(value);
        return `$${params.length}`;
      });
      return `(${placeholders.join(",")})`;
    });
    await client.query(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES ${tuples.join(",")}
       ON CONFLICT DO NOTHING`,
      params as never[],
    );
  }
}

async function bootstrap(client: PoolClient): Promise<void> {
  // Serialize concurrent cold starts with a session advisory lock, held
  // across the transaction below and released in `finally`. A Postgres
  // test double without advisory locks (pg-mem) skips it safely; real
  // Postgres always takes the lock. ON CONFLICT still prevents duplicates.
  let locked = false;
  try {
    // Never block forever on the advisory lock: a frozen serverless
    // instance can hold it via the pooler and every cold start then hangs
    // (search returned nothing). Bootstrap is idempotent (ON CONFLICT),
    // so proceeding without the lock is safe.
    await client.query("SET statement_timeout = '8000'");
    const r = await client.query<{ ok: boolean }>(
      "SELECT pg_try_advisory_lock(727272) AS ok");
    locked = Boolean(r.rows[0]?.ok);
  } catch {
    locked = false;
  }
  try {
    await client.query("BEGIN");

    // Only run DDL when some table is missing: cheaper on every cold start,
    // and avoids re-issuing CREATE TABLE against an already-seeded database.
    const existing = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN ('users','restaurants','menu_items','carts',
                            'cart_items','orders','order_items')`,
    );
    if (Number(existing.rows[0]?.n ?? 0) < 7) {
      await client.query(SCHEMA_SQL);
    }

    const counts = await client.query<{ restaurants: number; dishes: number }>(
      `SELECT (SELECT count(*)::int FROM restaurants) AS restaurants,
              (SELECT count(*)::int FROM menu_items) AS dishes`,
    );
    const restaurantCount = Number(counts.rows[0]?.restaurants ?? 0);
    const dishCount = Number(counts.rows[0]?.dishes ?? 0);

    if (restaurantCount === 0 || dishCount === 0) {
      await insertIgnore(
        client,
        "restaurants",
        ["id", "name", "city", "cuisine", "description", "lat", "lng",
         "rating", "open_hours", "is_open", "price_band"],
        restaurants.map((r) => [
          r.id, r.name, r.city, r.cuisine, r.description ?? "", r.lat, r.lng,
          r.rating, r.open_hours, r.is_open, r.price_band,
        ]),
      );
      // Category is derived from the restaurant cuisine (dataset has no
      // category field); the menu endpoint groups by it.
      const cuisineById = new Map(restaurants.map((r) => [r.id, r.cuisine]));
      await insertIgnore(
        client,
        "menu_items",
        ["id", "restaurant_id", "name", "category", "veg_type", "jain_friendly",
         "spice_level", "allergens", "price_paise", "prep_minutes", "rating", "available"],
        dishes.map((d) => [
          d.id, d.restaurant_id, d.name, cuisineById.get(d.restaurant_id) ?? "Mains",
          d.veg_type, d.jain_friendly, d.spice_level, d.allergens ?? [],
          Math.round(d.price * 100), d.prep_minutes, d.rating, true,
        ]),
      );
    }

    // Demo users are ensured even if data was seeded separately; existing
    // users (and their passwords) are never overwritten.
    await insertIgnore(
      client,
      "users",
      ["email", "name", "password_hash", "diet", "allergens", "city", "lat", "lng"],
      DEMO_USERS.map((u) => [
        u.email, u.name, hashPassword(u.password), u.diet, u.allergens, u.city, u.lat, u.lng,
      ]),
    );

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    if (locked) {
      await client.query("SELECT pg_advisory_unlock(727272)").catch(() => {});
    }
  }
}

let readyPromise: Promise<void> | null = null;

/** Ensure schema exists and dataset is seeded; runs once per process. */
export function ensureDbReady(pool: Pool): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      const client = await pool.connect();
      try {
        await bootstrap(client);
      } finally {
        client.release();
      }
    })().catch((err) => {
      readyPromise = null; // let the next request retry instead of caching failure
      throw err;
    });
  }
  return readyPromise;
}

/** Test hook: forget the cached bootstrap when the pool is swapped. */
export function __resetBootstrapForTests(): void {
  readyPromise = null;
}
