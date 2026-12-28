import { getAuthUser } from "@/lib/auth";
import { viewCart } from "@/lib/commerce";
import { jsonError, unauthorized } from "@/lib/errors";

export const runtime = "nodejs";

/** GET /cart?coupon=GENIE50 (bearer auth) */
export async function GET(req: Request) {
  try {
    const user = await getAuthUser(req);
    if (!user) throw unauthorized();
    const coupon = new URL(req.url).searchParams.get("coupon") ?? undefined;
    return Response.json(await viewCart(user, coupon));
  } catch (err) {
    return jsonError(err);
  }
}
