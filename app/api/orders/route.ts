import { getAuthUser } from "@/lib/auth";
import { placeOrder } from "@/lib/commerce";
import { jsonError, unauthorized } from "@/lib/errors";

export const runtime = "nodejs";

/** POST /orders { address?, lat?, lng? } — places order from current cart (bearer auth) */
export async function POST(req: Request) {
  try {
    const user = await getAuthUser(req);
    if (!user) throw unauthorized();
    const body = await req.json().catch(() => ({}));
    const order = await placeOrder(user, {
      address: typeof body.address === "string" ? body.address : undefined,
      lat: body.lat != null ? Number(body.lat) : undefined,
      lng: body.lng != null ? Number(body.lng) : undefined,
    });
    return Response.json(order, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
