/**
 * Shared test setup: every suite runs against pg-mem (in-memory Postgres)
 * seeded with the REAL dataset through the same bootstrap production uses
 * (lib/bootstrap.ts), so tests cover the seeded ids/prices/rules, not
 * fixtures invented for the test. Each test file gets its own process and
 * therefore its own fresh database.
 */
delete process.env.LLM_API_KEY; // chat tests pin the deterministic engine

import { newDb } from "pg-mem";
import type { Pool } from "pg";
import { __setPoolForTests } from "../lib/db";
import { hashPassword, type AuthUser } from "../lib/auth";
import { searchRestaurants } from "../lib/commerce";
import { runAgent, type AgentEvent, type ChatOption } from "../lib/agent";
import { POST as login } from "../app/api/auth/login/route";

export async function setupDb(): Promise<Pool> {
  const db = newDb();
  const { Pool: PgMemPool } = db.adapters.createPg();
  const pool = new PgMemPool() as unknown as Pool;
  __setPoolForTests(pool);
  await searchRestaurants({ pageSize: 1 }); // first query triggers bootstrap
  return pool;
}

export async function teardownDb(pool: Pool): Promise<void> {
  __setPoolForTests(null);
  await pool.end();
}

let userSeq = 0;
/** Fresh isolated user (own cart/orders) with a profile. */
export async function makeUser(
  pool: Pool,
  profile: Partial<AuthUser> = {},
): Promise<AuthUser> {
  userSeq++;
  const email = `test${userSeq}@twiggy.dev`;
  const rows = await pool.query<{ id: number }>(
    `INSERT INTO users (email, name, password_hash, diet, allergens, city, lat, lng)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [email, `Test ${userSeq}`, hashPassword("test1234"),
     profile.diet ?? "nonveg", profile.allergens ?? [],
     profile.city ?? "Bengaluru", profile.lat ?? 12.9716, profile.lng ?? 77.5946],
  );
  return {
    id: rows.rows[0].id, email, name: `Test ${userSeq}`,
    diet: profile.diet ?? "nonveg", allergens: profile.allergens ?? [],
    city: profile.city ?? "Bengaluru",
    lat: profile.lat ?? 12.9716, lng: profile.lng ?? 77.5946,
  };
}

/** Log in through the real route handler; returns the bearer token. */
export async function loginToken(
  email = "demo@twiggy.dev", password = "demo1234",
): Promise<string> {
  const res = await login(new Request("http://localhost/auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  }));
  const body = await res.json();
  if (res.status !== 200) throw new Error(`login failed: ${JSON.stringify(body)}`);
  return body.token as string;
}

export function apiReq(
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {},
): Request {
  return new Request(`http://localhost${path}`, {
    method: opts.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

/** One dish row straight from the seeded dataset (fixture selection only). */
export async function dishWhere(
  pool: Pool, where: string,
): Promise<{ id: string; restaurant_id: string; name: string; price_paise: number;
             veg_type: string; allergens: string[]; prep_minutes: number }> {
  const rows = await pool.query(
    `SELECT mi.* FROM menu_items mi JOIN restaurants r ON r.id = mi.restaurant_id
     WHERE ${where} ORDER BY mi.id LIMIT 1`);
  if (!rows.rows.length) throw new Error(`no dish matches: ${where}`);
  return rows.rows[0];
}

/** Run one chat turn, collecting events + the streamed reply text. */
export async function chat(
  user: AuthUser, message: string, lastOrderId: number | null = null,
): Promise<{ events: AgentEvent[]; reply: string; orderId: number | null; options: ChatOption[] }> {
  const events: AgentEvent[] = [];
  await runAgent(user, message, [], lastOrderId, (e) => events.push(e));
  const reply = events
    .filter((e): e is Extract<AgentEvent, { type: "text" }> => e.type === "text")
    .map((e) => e.delta).join("");
  const order = events.find(
    (e): e is Extract<AgentEvent, { type: "order" }> => e.type === "order");
  const options = events
    .filter((e): e is Extract<AgentEvent, { type: "options" }> => e.type === "options")
    .at(-1)?.options ?? [];
  return { events, reply, orderId: order?.order_id ?? null, options };
}
