import { Pool, type QueryResultRow } from "pg";
import { ensureDbReady, __resetBootstrapForTests } from "./bootstrap";

/**
 * Single shared Postgres pool (plain SQL via `pg`, no ORM — every query in this
 * codebase is visible and explainable, which matters for the walkthrough).
 *
 * If DATABASE_URL is not set the app still builds and renders; API routes
 * return a structured 503 "database_not_configured" instead of crashing.
 */
let pool: Pool | null = null;

export class DbNotConfiguredError extends Error {
  constructor() {
    super("DATABASE_URL is not configured");
    this.name = "DbNotConfiguredError";
  }
}

export function isDbConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

function getPool(): Pool {
  if (pool) return pool;
  if (!process.env.DATABASE_URL) throw new DbNotConfiguredError();
  {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      // Neon (and most hosted Postgres) require TLS; local Postgres usually doesn't.
      ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL)
        ? undefined
        : { rejectUnauthorized: false },
      max: 2,
      // Serverless + Neon pooler: never hang a request forever waiting for
      // a connection or a stuck query (that left search sections empty).
      connectionTimeoutMillis: 6000,
      idleTimeoutMillis: 10000,
      query_timeout: 8000,
      statement_timeout: 8000,
      keepAlive: true,
    });
  }
  return pool;
}

/**
 * Test hook: swap in a pg-compatible pool (tests use pg-mem, an in-memory
 * Postgres, because CI/dev machines may not have a real Postgres; production
 * always uses the real `pg` Pool above with DATABASE_URL).
 */
export function __setPoolForTests(testPool: Pool | null): void {
  pool = testPool;
  __resetBootstrapForTests();
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const activePool = getPool();
  // First query in a process auto-migrates + auto-seeds an empty database
  // (see lib/bootstrap.ts), so a fresh Neon DB works with no manual seed.
  await ensureDbReady(activePool);
  const result = await activePool.query<T>(text, params as never[]);
  return result.rows;
}

export async function queryOne<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}
