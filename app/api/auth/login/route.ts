import { queryOne } from "@/lib/db";
import { issueToken, verifyPassword } from "@/lib/auth";
import { ApiError, jsonError } from "@/lib/errors";

export const runtime = "nodejs";

/** POST /auth/login { email, password } -> { token, user } */
export async function POST(req: Request) {
  try {
    const { email, password } = await req.json().catch(() => ({}));
    if (!email || !password) {
      throw new ApiError(400, "missing_credentials", "Both email and password are required.");
    }
    const user = await queryOne<{
      id: number; email: string; name: string; password_hash: string;
      diet: string | null; allergens: string[]; city: string | null;
    }>("SELECT id, email, name, password_hash, diet, allergens, city FROM users WHERE email = $1",
      [String(email).toLowerCase()]);
    if (!user || !verifyPassword(String(password), user.password_hash)) {
      throw new ApiError(401, "invalid_credentials", "Email or password is incorrect.",
        "Try a seeded demo login from the README, e.g. demo@twiggy.dev / demo1234.");
    }
    return Response.json({
      token: issueToken(user),
      token_type: "Bearer",
      user: { id: user.id, email: user.email, name: user.name,
              diet: user.diet, allergens: user.allergens, city: user.city },
    });
  } catch (err) {
    return jsonError(err);
  }
}
