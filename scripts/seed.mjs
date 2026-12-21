/**
 * Seed Twiggy Genie from the provided dataset (data/restaurants.json +
 * data/dishes.json, ids kept exactly: R001..R120, D0001..D3000) and create
 * demo users. Usage: DATABASE_URL=... npm run seed
 * Safe to re-run: tables are truncated and reloaded.
 */
import { readFileSync } from "node:fs";
import { randomBytes, scryptSync } from "node:crypto";
import pg from "pg";

const { Pool } = pg;
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL)
    ? undefined
    : { rejectUnauthorized: false },
});

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

const load = (file) => JSON.parse(readFileSync(new URL(`../data/${file}`, import.meta.url), "utf8"));

async function main() {
  const restaurants = load("restaurants.json");
  const dishes = load("dishes.json");

  const schema = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
  await pool.query(schema);
  await pool.query(
    "TRUNCATE order_items, orders, cart_items, carts, menu_items, restaurants, users RESTART IDENTITY CASCADE",
  );

  for (const r of restaurants) {
    await pool.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [r.id, r.name, r.city, r.cuisine, r.description ?? "", r.lat, r.lng,
       r.rating, r.open_hours, r.is_open, r.price_band],
    );
  }

  // Category is derived from the restaurant cuisine (dataset has no category
  // field); menu endpoint groups by it.
  const cuisineById = new Map(restaurants.map((r) => [r.id, r.cuisine]));
  for (const d of dishes) {
    await pool.query(
      `INSERT INTO menu_items (id, restaurant_id, name, category, veg_type, jain_friendly,
         spice_level, allergens, price_paise, prep_minutes, rating, available)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true)`,
      [d.id, d.restaurant_id, d.name, cuisineById.get(d.restaurant_id) ?? "Mains",
       d.veg_type, d.jain_friendly, d.spice_level, d.allergens ?? [],
       Math.round(d.price * 100), d.prep_minutes, d.rating],
    );
  }

  const demoUsers = [
    { email: "demo@twiggy.dev", password: "demo1234", name: "Demo User",
      diet: "veg", allergens: ["peanut"], city: "Bengaluru", lat: 12.9716, lng: 77.5946 },
    { email: "priya@twiggy.dev", password: "priya1234", name: "Priya Sharma",
      diet: "nonveg", allergens: [], city: "Delhi", lat: 28.6139, lng: 77.2090 },
  ];
  for (const u of demoUsers) {
    await pool.query(
      `INSERT INTO users (email, name, password_hash, diet, allergens, city, lat, lng)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [u.email, u.name, hashPassword(u.password), u.diet, u.allergens, u.city, u.lat, u.lng],
    );
  }

  console.log(`Seeded ${restaurants.length} restaurants, ${dishes.length} dishes, ${demoUsers.length} demo users.`);
  console.log("Demo logins: demo@twiggy.dev / demo1234 · priya@twiggy.dev / priya1234");
  await pool.end();
}

main().catch((err) => { console.error(err); process.exit(1); });
