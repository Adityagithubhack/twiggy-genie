import { DbNotConfiguredError } from "./db";

/**
 * Structured, helpful errors everywhere: { error: { code, message, hint? } }.
 * The same shape is returned by the REST API and inside MCP tool results, so
 * an external assistant can read `code`/`hint` and recover (e.g. pick an open
 * restaurant, remove an unavailable item, add something to an empty cart).
 */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public hint?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function errorBody(err: unknown): { status: number; body: unknown } {
  if (err instanceof DbNotConfiguredError) {
    return {
      status: 503,
      body: {
        error: {
          code: "database_not_configured",
          message: "The database is not configured yet (DATABASE_URL is missing).",
          hint: "Set DATABASE_URL and run `npm run seed`, then retry.",
        },
      },
    };
  }
  if (err instanceof ApiError) {
    return {
      status: err.status,
      body: { error: { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) } },
    };
  }
  console.error(err);
  return {
    status: 500,
    body: { error: { code: "internal_error", message: "Something went wrong on the server." } },
  };
}

export function jsonError(err: unknown): Response {
  const { status, body } = errorBody(err);
  return Response.json(body, { status });
}

export const unauthorized = () =>
  new ApiError(401, "unauthorized", "A valid bearer token is required.",
    "Log in via POST /auth/login with a seeded demo account, then send Authorization: Bearer <token>.");
