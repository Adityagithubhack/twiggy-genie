import { getAuthUser } from "@/lib/auth";
import { listOrders, placeOrder } from "@/lib/commerce";
import { jsonError, unauthorized } from "@/lib/errors";

export const runtime = "nodejs";

/** GET /orders — own order history, newest first (bearer auth) */
export async function GET(req: Request) {
  try {
    const user = await getAuthUser(req);
    if (!user) throw unauthorized();
    const limit = Number(new URL(req.url).searchParams.get("limit") ?? 10);
    return Response.json(await listOrders(user, limit));
  } catch (err) {
    return jsonError(err);
  }
}

/** POST /orders { address?, lat?, lng?, coupon? } — places order from current cart (bearer auth) */
export async function POST(req: Request) {
  try {
    const user = await getAuthUser(req);
    if (!user) throw unauthorized();
    const body = await req.json().catch(() => ({}));
    const order = await placeOrder(user, {
      address: typeof body.address === "string" ? body.address : undefined,
      lat: body.lat != null ? Number(body.lat) : undefined,
      lng: body.lng != null ? Number(body.lng) : undefined,
      coupon: typeof body.coupon === "string" ? body.coupon : undefined,
    });
    return Response.json(order, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
