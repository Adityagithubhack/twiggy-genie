import { getAuthUser } from "@/lib/auth";
import { viewCart } from "@/lib/commerce";
import { jsonError, unauthorized } from "@/lib/errors";

export const runtime = "nodejs";

/** GET /cart (bearer auth) */
export async function GET(req: Request) {
  try {
    const user = await getAuthUser(req);
    if (!user) throw unauthorized();
    return Response.json(await viewCart(user));
  } catch (err) {
    return jsonError(err);
  }
}
