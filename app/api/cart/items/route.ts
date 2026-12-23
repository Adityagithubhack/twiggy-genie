import { getAuthUser } from "@/lib/auth";
import { addToCart } from "@/lib/commerce";
import { ApiError, jsonError, unauthorized } from "@/lib/errors";

export const runtime = "nodejs";

/** POST /cart/items { menu_item_id | item_id | dish_id, quantity? } (bearer auth) */
export async function POST(req: Request) {
  try {
    const user = await getAuthUser(req);
    if (!user) throw unauthorized();
    const body = await req.json().catch(() => ({}));
    const menuItemId = body.menu_item_id ?? body.item_id ?? body.dish_id ?? body.id;
    if (!menuItemId) {
      throw new ApiError(400, "missing_item_id", "menu_item_id is required (e.g. \"D0001\").");
    }
    const quantity = body.quantity === undefined ? 1
      : typeof body.quantity === "number" || typeof body.quantity === "string"
        ? Number(body.quantity) : NaN; // addToCart validates -> structured 400
    return Response.json(await addToCart(user, String(menuItemId).slice(0, 32), quantity));
  } catch (err) {
    return jsonError(err);
  }
}
