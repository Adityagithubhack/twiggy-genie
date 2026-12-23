import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { queryOne } from "./db";

/**
 * Auth, deliberately dependency-free so every line is explainable:
 * - Passwords: Node `crypto.scrypt` with a per-user random salt.
 * - Bearer tokens: a minimal HMAC-SHA256 signed token (headerless JWT-style):
 *   base64url(JSON payload) + "." + base64url(HMAC(payload, AUTH_SECRET)).
 *   Payload: { sub: userId, email, exp }.
 * The same token authenticates the Commerce API, the MCP server and chat.
 * Every cart/order query is scoped by the token's user id, so a token can
 * only ever touch its own user's cart and orders.
 */

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  diet: string | null;
  allergens: string[];
  city: string | null;
  lat: number | null;
  lng: number | null;
}

const TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

function secret(): string | null {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  // Fail closed in production: a known fallback secret would let anyone
  // forge a token for any user. Local dev keeps a clearly-labelled default.
  return process.env.NODE_ENV === "production"
    ? null : "dev-only-insecure-secret-change-me";
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex) return false;
  const actual = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

export function issueToken(user: { id: number; email: string }): string {
  const payload = {
    sub: user.id,
    email: user.email,
    exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
  };
  const body = b64url(JSON.stringify(payload));
  const key = secret();
  if (!key) throw new Error("AUTH_SECRET is not configured");
  const sig = createHmac("sha256", key).update(body).digest();
  return `${body}.${b64url(sig)}`;
}

export function verifyToken(token: string): { userId: number; email: string } | null {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [body, sig] = parts;
  const key = secret();
  if (!key) return null;
  const expected = createHmac("sha256", key).update(body).digest();
  const actual = Buffer.from(sig, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!Number.isInteger(payload.sub) || payload.sub < 1 ||
        typeof payload.exp !== "number" || payload.exp < Date.now() / 1000) return null;
    return { userId: payload.sub, email: String(payload.email ?? "") };
  } catch {
    return null;
  }
}

/** Resolve the bearer-token user for a request, or null if unauthenticated. */
export async function getAuthUser(req: Request): Promise<AuthUser | null> {
  const header = req.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const claims = verifyToken(match[1].trim());
  if (!claims) return null;
  const row = await queryOne<{
    id: number; email: string; name: string; diet: string | null;
    allergens: string[]; city: string | null; lat: number | null; lng: number | null;
  }>(
    "SELECT id, email, name, diet, allergens, city, lat, lng FROM users WHERE id = $1",
    [claims.userId],
  );
  return row ?? null;
}
