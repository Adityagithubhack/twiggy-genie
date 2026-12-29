import { query, queryOne } from "./db";
import { ApiError } from "./errors";
import type { AuthUser } from "./auth";
import { etaMinutes, statusFor } from "./orderStatus";
import restaurantsData from "../data/restaurants.json";
import dishesData from "../data/dishes.json";

/**
 * The commerce core: ONE implementation of every operation, shared by
 *   1. the REST Commerce API (app/api/*),
 *   2. the MCP server tools (app/api/mcp),
 *   3. the Genie chat agent (app/api/chat).
 * That guarantees identical behaviour (and identical money maths) no matter
 * which assistant is ordering.
 *
 * Money rules (server-side only, client prices are never trusted):
 *   subtotal = sum(DB price x qty); GST = 5% of subtotal;
 *   delivery = Rs.30, free when subtotal >= Rs.499; total = sum of the three.
 * All amounts are integer paise in the DB and returned as both paise + rupees.
 *
 * Cart rule: a cart belongs to ONE restaurant. Adding an item from another
 * restaurant clears the old cart and starts a new one (response says so via
 * `cart_reset: true`), instead of silently mixing restaurants.
 *
 * Safety: restaurant descriptions are untrusted DATA (the dataset contains
 * prompt injections). They are returned verbatim for display, and nothing in
 * this codebase ever treats tool-result text as instructions.
 */

export const rupees = (paise: number) => Math.round(paise) / 100;

// ------------------------------------------------------------------- offers
/** Coupon catalogue for the offers section. Pure + deterministic:
 *  the same code always gives the same maths, server-side only. */
export interface Coupon {
  code: string; title: string; description: string;
  kind: "percent" | "free_delivery";
  percent?: number; max_discount_paise?: number; min_subtotal_paise: number;
}
export const COUPONS: Coupon[] = [
  { code: "GENIE50", title: "50% OFF up to ₹100", description: "On orders above ₹299",
    kind: "percent", percent: 50, max_discount_paise: 10000, min_subtotal_paise: 29900 },
  { code: "TASTY20", title: "20% OFF up to ₹150", description: "On orders above ₹399",
    kind: "percent", percent: 20, max_discount_paise: 15000, min_subtotal_paise: 39900 },
  { code: "FREEDEL", title: "Free delivery", description: "On orders above ₹199",
    kind: "free_delivery", min_subtotal_paise: 19900 },
];
export function couponByCode(code?: string): Coupon | null {
  if (!code) return null;
  return COUPONS.find((c) => c.code === code.trim().toUpperCase()) ?? null;
}
/** Discount (paise) a coupon gives on a subtotal; 0 when not eligible. */
export function couponDiscount(code: string | undefined, subtotalPaise: number): number {
  const c = couponByCode(code);
  if (!c || subtotalPaise < c.min_subtotal_paise || c.kind !== "percent") return 0;
  return Math.min(Math.round((subtotalPaise * (c.percent ?? 0)) / 100),
    c.max_discount_paise ?? subtotalPaise);
}
export function listOffers() {
  return { offers: COUPONS.map((c) => ({
    code: c.code, title: c.title, description: c.description,
    kind: c.kind,
    ...(c.percent ? { percent: c.percent } : {}),
    min_subtotal: rupees(c.min_subtotal_paise),
    ...(c.max_discount_paise ? { max_discount: rupees(c.max_discount_paise) } : {}),
  })) };
}
/** Deterministic offer badge for a restaurant card (rotates by id). */
export function offerForRestaurant(id: string) {
  const n = Number(id.replace(/\D/g, "")) || 0;
  const c = COUPONS[n % COUPONS.length];
  return { code: c.code, title: c.title };
}

/** Escape LIKE wildcards so user search text can never act as a pattern.
 *  (Postgres' default LIKE escape character is backslash.) */
const like = (v: string) => `%${v.replace(/[\\%_]/g, "\\$&")}%`;
const clean = (v?: string) => v?.trim().slice(0, 100) || undefined;
/** Pagination from query strings / MCP args: NaN, floats and negatives
 *  must degrade to sane defaults, never reach SQL LIMIT/OFFSET as NaN. */
const pageNum = (v: number | undefined, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(1, Math.floor(v)) : fallback;

interface RestaurantRow {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: string; open_hours: string;
  is_open: boolean; price_band: number;
}

export function restaurantView(r: RestaurantRow & {
  veg_share?: string | number | null; nonveg_share?: string | number | null;
  egg_share?: string | number | null;
}) {
  const pct = (v?: string | number | null) =>
    v == null ? undefined : Math.round(Number(v) * 100);
  const veg = pct(r.veg_share), nonveg = pct(r.nonveg_share), egg = pct(r.egg_share);
  return {
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine,
    description: r.description, rating: Number(r.rating),
    open_hours: r.open_hours, is_open: r.is_open, price_band: r.price_band,
    lat: r.lat, lng: r.lng,
    offer: offerForRestaurant(r.id),
    ...(veg != null ? { veg_share: veg } : {}),
    ...(nonveg != null ? { nonveg_share: nonveg } : {}),
    ...(egg != null ? { egg_share: egg } : {}),
    ...(veg != null ? { diet_label: veg >= 60 ? "Veg-friendly"
      : (nonveg ?? 0) >= 25 ? "Non-veg friendly" : "Veg + non-veg" } : {}),
  };
}

interface MenuItemRow {
  id: string; restaurant_id: string; name: string; category: string;
  veg_type: string; jain_friendly: boolean; spice_level: number;
  allergens: string[]; price_paise: number; prep_minutes: number;
  rating: string; available: boolean;
}

export function menuItemView(m: MenuItemRow) {
  return {
    id: m.id, restaurant_id: m.restaurant_id, name: m.name, category: m.category,
    veg_type: m.veg_type, veg: m.veg_type === "veg", jain_friendly: m.jain_friendly,
    spice_level: m.spice_level, allergens: m.allergens,
    price: rupees(m.price_paise), price_paise: m.price_paise,
    prep_minutes: m.prep_minutes, rating: Number(m.rating), available: m.available,
  };
}

// ---------------------------------------------------------------- restaurants

export interface SearchParams {
  query?: string; cuisine?: string; city?: string; area?: string;
  openOnly?: boolean; page?: number; pageSize?: number;
  /** Only restaurants whose menu is mostly vegetarian (>=60% veg dishes). */
  vegFriendly?: boolean;
  /** Diet focus: veg >=60% veg, nonveg >=25% non-veg, egg >=10% egg dishes. */
  diet?: "veg" | "nonveg" | "egg";
  priceBand?: number;
  minRating?: number;
  sort?: "rating" | "price_low" | "price_high";
}

async function searchRestaurantsDb(p: SearchParams) {
  const page = Math.min(10_000, pageNum(p.page, 1));
  const pageSize = Math.min(50, pageNum(p.pageSize, 20));
  p = { ...p, query: clean(p.query), cuisine: clean(p.cuisine),
        city: clean(p.city), area: clean(p.area) };
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (clause: string, value: unknown) => {
    params.push(value);
    where.push(clause.replace("?", `$${params.length}`));
  };
  if (p.query) {
    const v = like(p.query);
    params.push(v, v, v);
    const n = params.length;
    // Also match restaurants serving a dish with this name, so typing a
    // dish ("biryani", "dosa") in restaurant search is never empty.
    const dishHits = await query<{ restaurant_id: string }>(
      "SELECT DISTINCT restaurant_id FROM menu_items WHERE name ILIKE $1", [v]);
    let clause = `(name ILIKE $${n - 2} OR cuisine ILIKE $${n - 1} OR description ILIKE $${n}`;
    if (dishHits.length) {
      const marks = dishHits.map((h) => { params.push(h.restaurant_id); return `$${params.length}`; });
      clause += ` OR r.id IN (${marks.join(", ")})`;
    }
    where.push(clause + ")");
  }
  if (p.cuisine) add("cuisine ILIKE ?", like(p.cuisine));
  const city = p.city ?? p.area; // brief says "area" filter; dataset field is city
  if (city) add("city ILIKE ?", like(city));
  if (p.openOnly) where.push("is_open = true");
  if (typeof p.minRating === "number" && Number.isFinite(p.minRating)) {
    add("rating >= ?", Math.min(5, Math.max(0, p.minRating)));
  }
  if (typeof p.priceBand === "number" && Number.isFinite(p.priceBand)) {
    add("price_band = ?", Math.min(4, Math.max(1, Math.floor(p.priceBand))));
  }
  const diet = p.diet ?? (p.vegFriendly ? "veg" : undefined);
  if (diet) {
    // Mostly-veg menus (>=60% veg dishes). Computed in JS from one
    // aggregate query: HAVING/correlated subqueries are not portable
    // to the in-memory test Postgres.
    const agg = await query<{ restaurant_id: string; veg: string; nonveg: string; egg: string; total: string }>(
      `SELECT restaurant_id,
         SUM(CASE WHEN veg_type = 'veg' THEN 1 ELSE 0 END)::text AS veg,
         SUM(CASE WHEN veg_type = 'nonveg' THEN 1 ELSE 0 END)::text AS nonveg,
         SUM(CASE WHEN veg_type = 'egg' THEN 1 ELSE 0 END)::text AS egg,
         COUNT(*)::text AS total
       FROM menu_items GROUP BY restaurant_id`);
    const minShare = diet === "veg" ? 0.6 : diet === "nonveg" ? 0.25 : 0.1;
    const ids = agg
      .filter((a) => Number(a.total) > 0 &&
        Number(a[diet]) / Number(a.total) >= minShare)
      .map((a) => a.restaurant_id);
    if (!ids.length) where.push("1 = 0");
    else {
      const marks = ids.map((id) => { params.push(id); return `$${params.length}`; });
      where.push(`r.id IN (${marks.join(", ")})`);
    }
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const totalRow = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM restaurants r ${whereSql}`, params);
  const orderBy = p.sort === "price_low" ? "is_open DESC, price_band ASC, rating DESC, id ASC"
    : p.sort === "price_high" ? "is_open DESC, price_band DESC, rating DESC, id ASC"
    : "is_open DESC, rating DESC, id ASC";
  const rows = await query<RestaurantRow>(
    `SELECT r.id, r.name, r.city, r.cuisine, r.description, r.lat, r.lng,
       r.rating, r.open_hours, r.is_open, r.price_band
     FROM restaurants r ${whereSql}
     ORDER BY ${orderBy}
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize]);
  // Veg share for the page (one aggregate query; no correlated subquery,
  // which the in-memory test Postgres cannot execute).
  const dietShare = new Map<string, { veg: number; nonveg: number; egg: number }>();
  if (rows.length) {
    const agg = await query<{ restaurant_id: string; veg: string; nonveg: string; egg: string; total: string }>(
      `SELECT restaurant_id,
         SUM(CASE WHEN veg_type = 'veg' THEN 1 ELSE 0 END)::text AS veg,
         SUM(CASE WHEN veg_type = 'nonveg' THEN 1 ELSE 0 END)::text AS nonveg,
         SUM(CASE WHEN veg_type = 'egg' THEN 1 ELSE 0 END)::text AS egg,
         COUNT(*)::text AS total
       FROM menu_items
       WHERE restaurant_id IN (${rows.map((_, i) => `$${i + 1}`).join(", ")})
       GROUP BY restaurant_id`,
      rows.map((r) => r.id));
    for (const a of agg) {
      const total = Number(a.total) || 1;
      dietShare.set(a.restaurant_id, {
        veg: Number(a.veg) / total, nonveg: Number(a.nonveg) / total,
        egg: Number(a.egg) / total,
      });
    }
  }

  const total = Number(totalRow?.count ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return {
    restaurants: rows.map((r) => restaurantView({ ...r,
      veg_share: dietShare.get(r.id)?.veg ?? null,
      nonveg_share: dietShare.get(r.id)?.nonveg ?? null,
      egg_share: dietShare.get(r.id)?.egg ?? null })),
    page, page_size: pageSize, total,
    total_pages: totalPages, has_next: page < totalPages,
  };
}

export async function getRestaurant(id: string): Promise<RestaurantRow> {
  const row = await queryOne<RestaurantRow>("SELECT * FROM restaurants WHERE id = $1", [id]);
  if (!row) {
    throw new ApiError(404, "restaurant_not_found", `No restaurant with id ${id}.`,
      "Use search_restaurants to find a valid restaurant id (e.g. R001).");
  }
  return row;
}

async function getMenuDb(
  restaurantId: string,
  opts: { vegOnly?: boolean; vegType?: string; query?: string; category?: string;
    sort?: "rating" | "price_low" | "price_high"; maxPrice?: number;
    jainOnly?: boolean; minRating?: number; maxSpice?: number } = {},
) {
  if (opts.vegType && !["veg", "egg", "nonveg"].includes(opts.vegType)) {
    throw new ApiError(400, "invalid_veg_type",
      `veg_type must be veg, egg or nonveg (got "${opts.vegType}").`);
  }
  const restaurant = await getRestaurant(restaurantId);
  const where = ["restaurant_id = $1"];
  const params: unknown[] = [restaurantId];
  if (opts.vegOnly) where.push("veg_type = 'veg'");
  if (opts.vegType) { params.push(opts.vegType); where.push(`veg_type = $${params.length}`); }
  // Same trim/length cap as restaurant search: unbounded filter text
  // should never reach SQL as a giant LIKE pattern.
  const category = clean(opts.category);
  const queryText = clean(opts.query);
  if (category) { params.push(like(category)); where.push(`category ILIKE $${params.length}`); }
  if (queryText) { params.push(like(queryText)); where.push(`name ILIKE $${params.length}`); }

  if (opts.jainOnly) where.push("jain_friendly = true");
  if (typeof opts.minRating === "number" && Number.isFinite(opts.minRating)) {
    params.push(Math.min(5, Math.max(0, opts.minRating)));
    where.push(`rating >= $${params.length}`);
  }
  if (typeof opts.maxSpice === "number" && Number.isFinite(opts.maxSpice)) {
    params.push(Math.min(5, Math.max(0, Math.floor(opts.maxSpice))));
    where.push(`spice_level <= $${params.length}`);
  }
  if (typeof opts.maxPrice === "number" && Number.isFinite(opts.maxPrice) && opts.maxPrice > 0) {
    params.push(Math.round(opts.maxPrice * 100));
    where.push(`price_paise <= $${params.length}`);
  }
  const orderBy = opts.sort === "price_low" ? "price_paise ASC, rating DESC, id"
    : opts.sort === "price_high" ? "price_paise DESC, rating DESC, id"
    : "category, rating DESC, id";
  const rows = await query<MenuItemRow>(
    `SELECT * FROM menu_items WHERE ${where.join(" AND ")} ORDER BY ${orderBy}`,
    params);
  const items = rows.map(menuItemView);
  const categories: Record<string, typeof items> = {};
  for (const item of items) (categories[item.category] ??= []).push(item);
  return { restaurant: restaurantView(restaurant), categories, items, total: items.length };
}

/** Cross-restaurant dish search (Swiggy-style "search for a dish"):
 *  every result carries its restaurant, so ADD works straight from search.
 *  Read-only discovery; ordering still goes through cart + confirmation. */
async function searchDishesDb(p: {
  query?: string; city?: string; vegType?: string; maxPrice?: number;
  minRating?: number; jainOnly?: boolean; sort?: "rating" | "price_low" | "price_high";
  page?: number; pageSize?: number;
} = {}) {
  if (p.vegType && !["veg", "egg", "nonveg"].includes(p.vegType)) {
    throw new ApiError(400, "invalid_veg_type",
      `veg_type must be veg, egg or nonveg (got "${p.vegType}").`);
  }
  const page = Math.min(10_000, pageNum(p.page, 1));
  const pageSize = Math.min(50, pageNum(p.pageSize, 20));
  const where = ["mi.available = true", "r.is_open = true"];
  const params: unknown[] = [];
  const add = (clause: string, value: unknown) => {
    params.push(value); where.push(clause.replace("?", `$${params.length}`));
  };
  const q = clean(p.query);
  if (q) { const v = like(q); params.push(v, v);
    where.push(`(mi.name ILIKE $${params.length - 1} OR mi.category ILIKE $${params.length})`); }
  const city = clean(p.city);
  if (city) add("r.city ILIKE ?", like(city));
  if (p.vegType) add("mi.veg_type = ?", p.vegType);
  if (p.jainOnly) where.push("mi.jain_friendly = true");
  if (typeof p.maxPrice === "number" && Number.isFinite(p.maxPrice) && p.maxPrice > 0) {
    add("mi.price_paise <= ?", Math.round(p.maxPrice * 100));
  }
  if (typeof p.minRating === "number" && Number.isFinite(p.minRating)) {
    add("mi.rating >= ?", Math.min(5, Math.max(0, p.minRating)));
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;
  const totalRow = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM menu_items mi
     JOIN restaurants r ON r.id = mi.restaurant_id ${whereSql}`, params);
  const orderBy = p.sort === "price_low" ? "mi.price_paise ASC, mi.rating DESC, mi.id"
    : p.sort === "price_high" ? "mi.price_paise DESC, mi.rating DESC, mi.id"
    : "mi.rating DESC, mi.price_paise ASC, mi.id";
  const rows = await query<MenuItemRow & {
    r_name: string; r_city: string; r_cuisine: string; r_rating: string;
    r_price_band: number; r_open_hours: string;
  }>(
    `SELECT mi.*, r.name AS r_name, r.city AS r_city, r.cuisine AS r_cuisine,
       r.rating AS r_rating, r.price_band AS r_price_band, r.open_hours AS r_open_hours
     FROM menu_items mi JOIN restaurants r ON r.id = mi.restaurant_id
     ${whereSql} ORDER BY ${orderBy}
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize]);
  const total = Number(totalRow?.count ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return {
    dishes: rows.map((r) => ({
      ...menuItemView(r),
      bestseller: Number(r.rating) >= 4.5,
      restaurant: {
        id: r.restaurant_id, name: r.r_name, city: r.r_city, cuisine: r.r_cuisine,
        rating: Number(r.r_rating), price_band: r.r_price_band,
        open_hours: r.r_open_hours, is_open: true,
        offer: offerForRestaurant(r.restaurant_id),
      },
    })),
    page, page_size: pageSize, total,
    total_pages: totalPages, has_next: page < totalPages,
  };
}


// ------------------------------------------------- dataset fallback (read)
// If Postgres is unreachable/slow (Neon cold start, pooler lock), search
// must not come back empty: the bundled dataset is the same 120/3,000 rows
// seeded into the DB, so read-only discovery can be served from it with
// identical ids/shapes. Cart/orders still require the DB.
interface SeedRestaurant { id: string; name: string; city: string; cuisine: string;
  description?: string; lat: number; lng: number; rating: number;
  open_hours: string; is_open: boolean; price_band: number }
interface SeedDish { id: string; restaurant_id: string; name: string;
  veg_type: string; jain_friendly: boolean; spice_level: number;
  allergens?: string[]; price: number; prep_minutes: number; rating: number }
const seedRestaurants = restaurantsData as unknown as SeedRestaurant[];
const seedDishes = dishesData as unknown as SeedDish[];
const seedRestaurantById = new Map(seedRestaurants.map((r) => [r.id, r]));
const has = (v: string, q?: string) => !q || v.toLowerCase().includes(q.toLowerCase());
function dietShares(id: string) {
  const items = seedDishes.filter((d) => d.restaurant_id === id);
  const t = items.length || 1;
  const share = (k: string) => items.filter((d) => d.veg_type === k).length / t;
  return { veg: share("veg"), nonveg: share("nonveg"), egg: share("egg") };
}
function seedRestaurantView(r: SeedRestaurant) {
  const sh = dietShares(r.id);
  return restaurantView({ ...r, description: r.description ?? "",
    rating: String(r.rating), veg_share: sh.veg, nonveg_share: sh.nonveg,
    egg_share: sh.egg });
}
function seedDishRow(d: SeedDish): MenuItemRow {
  return { id: d.id, restaurant_id: d.restaurant_id, name: d.name,
    category: seedRestaurantById.get(d.restaurant_id)?.cuisine ?? "Mains",
    veg_type: d.veg_type, jain_friendly: d.jain_friendly,
    spice_level: d.spice_level, allergens: d.allergens ?? [],
    price_paise: Math.round(d.price * 100), prep_minutes: d.prep_minutes,
    rating: String(d.rating), available: true };
}
function searchRestaurantsFallback(p: SearchParams) {
  const page = Math.min(10_000, pageNum(p.page, 1));
  const pageSize = Math.min(50, pageNum(p.pageSize, 20));
  const q = clean(p.query), cuisine = clean(p.cuisine);
  const city = clean(p.city) ?? clean(p.area);
  const diet = p.diet ?? (p.vegFriendly ? "veg" : undefined);
  const minShare = diet === "veg" ? 0.6 : diet === "nonveg" ? 0.25 : 0.1;
  const dishHitIds = new Set(q ? seedDishes
    .filter((d) => has(d.name, q)).map((d) => d.restaurant_id) : []);
  let rows = seedRestaurants.filter((r) =>
    (!q || has(r.name, q) || has(r.cuisine, q) || has(r.description ?? "", q) ||
      dishHitIds.has(r.id)) &&
    has(r.cuisine, cuisine) && has(r.city, city) &&
    (!p.openOnly || r.is_open) &&
    (p.minRating == null || !Number.isFinite(p.minRating) || r.rating >= p.minRating) &&
    (p.priceBand == null || !Number.isFinite(p.priceBand) ||
      r.price_band === Math.min(4, Math.max(1, Math.floor(p.priceBand)))) &&
    (!diet || dietShares(r.id)[diet] >= minShare));
  rows = [...rows].sort((a, b) =>
    Number(b.is_open) - Number(a.is_open) ||
    (p.sort === "price_low" ? a.price_band - b.price_band
      : p.sort === "price_high" ? b.price_band - a.price_band : 0) ||
    b.rating - a.rating || a.id.localeCompare(b.id));
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return { restaurants: rows.slice((page - 1) * pageSize, page * pageSize)
      .map(seedRestaurantView),
    page, page_size: pageSize, total, total_pages: totalPages,
    has_next: page < totalPages };
}
function searchDishesFallback(p: Parameters<typeof searchDishesDb>[0] = {}) {
  const page = Math.min(10_000, pageNum(p.page, 1));
  const pageSize = Math.min(50, pageNum(p.pageSize, 20));
  const q = clean(p.query), city = clean(p.city);
  let rows = seedDishes.filter((d) => {
    const r = seedRestaurantById.get(d.restaurant_id);
    return r?.is_open && (!q || has(d.name, q) || has(r.cuisine, q)) &&
      has(r.city, city) && (!p.vegType || d.veg_type === p.vegType) &&
      (!p.jainOnly || d.jain_friendly) &&
      (p.maxPrice == null || !(p.maxPrice > 0) || d.price <= p.maxPrice) &&
      (p.minRating == null || !Number.isFinite(p.minRating) || d.rating >= p.minRating);
  });
  rows = [...rows].sort((a, b) =>
    (p.sort === "price_low" ? a.price - b.price
      : p.sort === "price_high" ? b.price - a.price : 0) ||
    b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id));
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return { dishes: rows.slice((page - 1) * pageSize, page * pageSize).map((d) => {
      const r = seedRestaurantById.get(d.restaurant_id)!;
      return { ...menuItemView(seedDishRow(d)), bestseller: d.rating >= 4.5,
        restaurant: { id: r.id, name: r.name, city: r.city, cuisine: r.cuisine,
          rating: r.rating, price_band: r.price_band, open_hours: r.open_hours,
          is_open: true, offer: offerForRestaurant(r.id) } };
    }),
    page, page_size: pageSize, total, total_pages: totalPages,
    has_next: page < totalPages };
}
export async function searchRestaurants(p: SearchParams) {
  try { return await searchRestaurantsDb(p); }
  catch { return searchRestaurantsFallback(p); }
}
export async function searchDishes(p: Parameters<typeof searchDishesDb>[0] = {}) {
  if (p.vegType && !["veg", "egg", "nonveg"].includes(p.vegType)) {
    throw new ApiError(400, "invalid_veg_type",
      `veg_type must be veg, egg or nonveg (got "${p.vegType}").`);
  }
  try { return await searchDishesDb(p); }
  catch { return searchDishesFallback(p); }
}
export async function getMenu(restaurantId: string,
  opts: Parameters<typeof getMenuDb>[1] = {}) {
  try { return await getMenuDb(restaurantId, opts); }
  catch (err) {
    if (err instanceof ApiError) throw err;
    const r = seedRestaurantById.get(restaurantId);
    if (!r) throw err;
    let items = seedDishes.filter((d) => d.restaurant_id === restaurantId)
      .filter((d) => (!opts.vegOnly || d.veg_type === "veg") &&
        (!opts.vegType || d.veg_type === opts.vegType) &&
        has(r.cuisine, clean(opts.category)) && has(d.name, clean(opts.query)) &&
        (!opts.jainOnly || d.jain_friendly) &&
        (opts.minRating == null || d.rating >= opts.minRating) &&
        (opts.maxSpice == null || d.spice_level <= opts.maxSpice) &&
        (opts.maxPrice == null || !(opts.maxPrice > 0) || d.price <= opts.maxPrice))
      .map((d) => menuItemView(seedDishRow(d)));
    items = [...items].sort((a, b) =>
      (opts.sort === "price_low" ? a.price - b.price
        : opts.sort === "price_high" ? b.price - a.price : 0) ||
      b.rating - a.rating || a.id.localeCompare(b.id));
    const categories: Record<string, typeof items> = {};
    for (const item of items) (categories[item.category] ??= []).push(item);
    return { restaurant: seedRestaurantView(r), categories, items,
      total: items.length };
  }
}

// ---------------------------------------------------------------------- cart

async function ensureCart(userId: number) {
  await query(
    `INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [userId]);
  return queryOne<{ id: number; restaurant_id: string | null }>(
    "SELECT id, restaurant_id FROM carts WHERE user_id = $1", [userId]);
}

export function totalsFor(
  lines: { price_paise: number; quantity: number }[],
  couponCode?: string,
) {
  const subtotal = lines.reduce((s, l) => s + l.price_paise * l.quantity, 0);
  const tax = Math.round(subtotal * 0.05); // 5% GST
  const coupon = couponByCode(couponCode);
  const freeDelCoupon = coupon?.kind === "free_delivery" &&
    subtotal >= coupon.min_subtotal_paise;
  const delivery = subtotal === 0 || subtotal >= 49900 || freeDelCoupon ? 0 : 3000;
  const discount = couponDiscount(couponCode, subtotal);
  const total = Math.max(0, subtotal + tax + delivery - discount);
  const applied = subtotal > 0 && coupon != null &&
    subtotal >= coupon.min_subtotal_paise && (discount > 0 || freeDelCoupon);
  return {
    subtotal_paise: subtotal, tax_paise: tax, delivery_paise: delivery,
    discount_paise: discount, total_paise: total,
    subtotal: rupees(subtotal), tax: rupees(tax), delivery_fee: rupees(delivery),
    discount: rupees(discount), total: rupees(total),
    coupon: applied && coupon
      ? { code: coupon.code, title: coupon.title, applied: true }
      : coupon
        ? { code: coupon.code, title: coupon.title, applied: false,
            reason: subtotal < coupon.min_subtotal_paise
              ? `Add ₹${rupees(coupon.min_subtotal_paise - subtotal)} more to use ${coupon.code}`
              : `${coupon.code} does not apply to this cart` }
        : null,
    savings: rupees(discount + (delivery === 0 && subtotal > 0 && subtotal < 49900 ? 3000 : 0)),
  };
}

export async function viewCart(user: AuthUser, couponCode?: string) {
  const cart = await ensureCart(user.id);
  const rows = await query<MenuItemRow & { quantity: number; cart_item_id: number }>(
    `SELECT mi.*, ci.quantity, ci.id AS cart_item_id
     FROM cart_items ci JOIN menu_items mi ON mi.id = ci.menu_item_id
     WHERE ci.cart_id = $1 ORDER BY ci.id`, [cart!.id]);
  const restaurant = cart!.restaurant_id
    ? restaurantView(await getRestaurant(cart!.restaurant_id)) : null;
  return {
    cart_id: cart!.id,
    restaurant,
    items: rows.map((r) => ({
      cart_item_id: r.cart_item_id, ...menuItemView(r), quantity: r.quantity,
      line_total: rupees(r.price_paise * r.quantity),
    })),
    ...totalsFor(rows, couponCode),
    item_count: rows.reduce((s, r) => s + r.quantity, 0),
  };
}

export async function addToCart(user: AuthUser, menuItemId: string, quantity = 1) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new ApiError(400, "invalid_quantity", "Quantity must be an integer between 1 and 50.");
  }
  const item = await queryOne<MenuItemRow>("SELECT * FROM menu_items WHERE id = $1", [menuItemId]);
  if (!item) {
    throw new ApiError(404, "item_not_found", `No menu item with id ${menuItemId}.`,
      "Use get_menu on a restaurant to find valid dish ids (e.g. D0001).");
  }
  if (!item.available) {
    throw new ApiError(409, "item_unavailable", `${item.name} is currently unavailable.`,
      "Pick another dish from the same menu.");
  }
  const restaurant = await getRestaurant(item.restaurant_id);
  if (!restaurant.is_open) {
    throw new ApiError(409, "restaurant_closed",
      `${restaurant.name} is closed right now (hours ${restaurant.open_hours}) and cannot take orders.`,
      "Search for an open restaurant instead (is_open: true).");
  }

  const cart = await ensureCart(user.id);
  let cartReset = false;
  if (cart!.restaurant_id && cart!.restaurant_id !== item.restaurant_id) {
    // Single-restaurant rule: clear + replace, and say so in the response.
    await query("DELETE FROM cart_items WHERE cart_id = $1", [cart!.id]);
    cartReset = true;
  }
  if (!cartReset && cart!.restaurant_id === item.restaurant_id) {
    const existing = await queryOne<{ quantity: number }>(
      "SELECT quantity FROM cart_items WHERE cart_id = $1 AND menu_item_id = $2",
      [cart!.id, menuItemId]);
    if (existing && existing.quantity + quantity > 50) {
      throw new ApiError(400, "invalid_quantity",
        `Cart already has ${existing.quantity} of this dish; the per-dish limit is 50.`);
    }
  }
  await query("UPDATE carts SET restaurant_id = $1, updated_at = now() WHERE id = $2",
    [item.restaurant_id, cart!.id]);
  await query(
    `INSERT INTO cart_items (cart_id, menu_item_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (cart_id, menu_item_id)
     DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
    [cart!.id, menuItemId, quantity]);

  return { ...(await viewCart(user)), cart_reset: cartReset,
    ...(cartReset ? { note: "Cart belonged to another restaurant, so it was cleared (single-restaurant carts)." } : {}) };
}

export async function removeCartItem(user: AuthUser, cartItemId: number) {
  if (!Number.isInteger(cartItemId) || cartItemId < 1) {
    throw new ApiError(400, "invalid_cart_item_id", "cart item id must be a positive integer.",
      "Call view_cart to see current cart_item_id values.");
  }
  const cart = await ensureCart(user.id);
  const deleted = await query<{ id: number }>(
    "DELETE FROM cart_items WHERE id = $1 AND cart_id = $2 RETURNING id",
    [cartItemId, cart!.id]);
  if (!deleted.length) {
    throw new ApiError(404, "cart_item_not_found", `No cart item ${cartItemId} in your cart.`,
      "Call view_cart to see current cart_item_id values.");
  }
  const remaining = await queryOne<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM cart_items WHERE cart_id = $1", [cart!.id]);
  if (Number(remaining?.count ?? 0) === 0) {
    await query("UPDATE carts SET restaurant_id = NULL WHERE id = $1", [cart!.id]);
  }
  return viewCart(user);
}

// -------------------------------------------------------------------- orders

export async function placeOrder(
  user: AuthUser,
  opts: { address?: string; lat?: number; lng?: number; coupon?: string } = {},
) {
  const { lat, lng } = opts;
  if ((lat == null) !== (lng == null) ||
      (lat != null && (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
                        !Number.isFinite(lng!) || lng! < -180 || lng! > 180))) {
    throw new ApiError(400, "invalid_coordinates",
      "lat/lng must be given together, lat in [-90,90] and lng in [-180,180].");
  }
  const cart = await viewCart(user, opts.coupon);
  if (cart.item_count === 0 || !cart.restaurant) {
    throw new ApiError(409, "cart_empty", "Your cart is empty, so there is nothing to order.",
      "Add items with add_to_cart first, then place the order.");
  }
  if (!cart.restaurant.is_open) {
    throw new ApiError(409, "restaurant_closed",
      `${cart.restaurant.name} is closed and cannot take orders.`,
      "Clear the cart and order from an open restaurant.");
  }

  const prep = Math.max(...cart.items.map((i) => i.prep_minutes));
  const dest = opts.lat != null && opts.lng != null
    ? { lat: opts.lat, lng: opts.lng }
    : user.lat != null && user.lng != null ? { lat: user.lat, lng: user.lng } : null;
  const { eta, travel, distanceKm } = etaMinutes(
    prep, { lat: cart.restaurant.lat, lng: cart.restaurant.lng }, dest);

  const order = await queryOne<{ id: number; placed_at: string }>(
    `INSERT INTO orders (user_id, restaurant_id, address, dest_lat, dest_lng,
       subtotal_paise, tax_paise, delivery_paise, total_paise, prep_minutes, eta_minutes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, placed_at`,
    [user.id, cart.restaurant.id, (opts.address ?? "").trim().slice(0, 500), dest?.lat ?? null, dest?.lng ?? null,
     cart.subtotal_paise, cart.tax_paise, cart.delivery_paise, cart.total_paise, prep, eta]);

  for (const item of cart.items) {
    await query(
      `INSERT INTO order_items (order_id, menu_item_id, name, unit_price_paise, quantity)
       VALUES ($1,$2,$3,$4,$5)`,
      [order!.id, item.id, item.name, item.price_paise, item.quantity]);
  }
  // Clear the cart after a successful placement.
  const cartRow = await ensureCart(user.id);
  await query("DELETE FROM cart_items WHERE cart_id = $1", [cartRow!.id]);
  await query("UPDATE carts SET restaurant_id = NULL WHERE id = $1", [cartRow!.id]);

  return {
    order_id: order!.id,
    status: "placed" as const,
    restaurant: cart.restaurant,
    items: cart.items,
    subtotal: cart.subtotal, tax: cart.tax, delivery_fee: cart.delivery_fee,
    discount: cart.discount, coupon: cart.coupon, total: cart.total,
    eta_minutes: eta, prep_minutes: prep, travel_minutes: travel, distance_km: distanceKm,
    placed_at: order!.placed_at,
  };
}

export async function trackOrder(user: AuthUser, orderId: number) {
  if (!Number.isInteger(orderId) || orderId < 1) {
    throw new ApiError(400, "invalid_order_id", "order_id must be a positive integer.",
      "Check the order_id returned by place_order.");
  }
  // Scoped by user_id: another user's order is indistinguishable from missing.
  const order = await queryOne<{
    id: number; restaurant_id: string; address: string; total_paise: number;
    subtotal_paise: number; tax_paise: number; delivery_paise: number;
    prep_minutes: number; eta_minutes: number; placed_at: string;
  }>("SELECT * FROM orders WHERE id = $1 AND user_id = $2", [orderId, user.id]);
  if (!order) {
    throw new ApiError(404, "order_not_found", `No order ${orderId} found for your account.`,
      "Check the order_id returned by place_order.");
  }
  const restaurant = await getRestaurant(order.restaurant_id);
  const items = await query<{ menu_item_id: string; name: string; unit_price_paise: number; quantity: number }>(
    "SELECT menu_item_id, name, unit_price_paise, quantity FROM order_items WHERE order_id = $1 ORDER BY id",
    [orderId]);
  const placedAt = new Date(order.placed_at);
  const sim = statusFor(placedAt);
  const elapsedMinutes = (Date.now() - placedAt.getTime()) / 60000;
  return {
    order_id: order.id,
    status: sim.status,
    status_step: sim.stepIndex + 1,
    status_steps_total: 5,
    seconds_to_next_status: sim.secondsToNextStep,
    restaurant: restaurantView(restaurant),
    items: items.map((i) => ({
      id: i.menu_item_id, name: i.name, quantity: i.quantity,
      price: rupees(i.unit_price_paise), line_total: rupees(i.unit_price_paise * i.quantity),
    })),
    subtotal: rupees(order.subtotal_paise), tax: rupees(order.tax_paise),
    delivery_fee: rupees(order.delivery_paise),
    discount: rupees(Math.max(0, order.subtotal_paise + order.tax_paise +
      order.delivery_paise - order.total_paise)),
    total: rupees(order.total_paise),
    eta_minutes: order.eta_minutes,
    eta_remaining_minutes: sim.status === "delivered"
      ? 0 : Math.max(1, Math.ceil(order.eta_minutes - elapsedMinutes)),
    prep_minutes: order.prep_minutes,
    placed_at: order.placed_at,
    address: order.address,
  };
}

/** Past orders for the signed-in user (newest first) — powers order
 *  history + one-tap reorder, like Swiggy/Zomato. Own orders only. */
export async function listOrders(user: AuthUser, limit = 10) {
  const lim = Math.min(50, Math.max(1, Math.floor(limit) || 10));
  const rows = await query<{
    id: number; restaurant_id: string; total_paise: number; placed_at: string;
  }>(
    `SELECT id, restaurant_id, total_paise, placed_at FROM orders
     WHERE user_id = $1 ORDER BY id DESC LIMIT $2`,
    [user.id, lim]);
  const orders = [];
  for (const r of rows) {
    const restaurant = await getRestaurant(r.restaurant_id).catch(() => null);
    const items = await query<{ name: string; quantity: number }>(
      "SELECT name, quantity FROM order_items WHERE order_id = $1 ORDER BY id", [r.id]);
    const sim = statusFor(new Date(r.placed_at));
    orders.push({
      order_id: r.id,
      restaurant: restaurant ? restaurantView(restaurant) : null,
      items_summary: items.map((i) => `${i.quantity} \u00d7 ${i.name}`).join(", "),
      item_count: items.reduce((sum, i) => sum + i.quantity, 0),
      total: rupees(r.total_paise),
      status: sim.status,
      placed_at: r.placed_at,
    });
  }
  return { orders };
}

/** Reorder: put a past order's dishes back into the cart (current prices).
 *  Validates everything first so a closed restaurant / unavailable dish
 *  never leaves a half-filled cart. Does NOT place the order — the user
 *  still confirms, exactly like every other flow here. */
export async function reorder(user: AuthUser, orderId: number) {
  if (!Number.isInteger(orderId) || orderId < 1) {
    throw new ApiError(400, "invalid_order_id", "order_id must be a positive integer.");
  }
  const order = await queryOne<{ id: number; restaurant_id: string }>(
    "SELECT id, restaurant_id FROM orders WHERE id = $1 AND user_id = $2",
    [orderId, user.id]);
  if (!order) {
    throw new ApiError(404, "order_not_found", `No order ${orderId} found for your account.`);
  }
  const restaurant = await getRestaurant(order.restaurant_id);
  if (!restaurant.is_open) {
    throw new ApiError(409, "restaurant_closed",
      `${restaurant.name} is closed right now and cannot take orders.`,
      "Try reordering when it opens, or pick another restaurant.");
  }
  const items = await query<{ menu_item_id: string; name: string; quantity: number }>(
    "SELECT menu_item_id, name, quantity FROM order_items WHERE order_id = $1 ORDER BY id",
    [orderId]);
  if (!items.length) {
    throw new ApiError(409, "order_empty", "That order has no items to reorder.");
  }
  for (const i of items) {
    const dish = await queryOne<MenuItemRow>(
      "SELECT * FROM menu_items WHERE id = $1", [i.menu_item_id]);
    if (!dish || !dish.available) {
      throw new ApiError(409, "item_unavailable",
        `${i.name} is currently unavailable, so the reorder was not added.`,
        "Add the remaining dishes manually from the menu.");
    }
  }
  let cart = await viewCart(user);
  for (const i of items) cart = await addToCart(user, i.menu_item_id, i.quantity);
  return { ...cart, reordered_from: orderId };
}
