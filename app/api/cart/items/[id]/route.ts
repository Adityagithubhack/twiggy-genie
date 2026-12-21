import { getAuthUser } from "@/lib/auth";
import { removeCartItem } from "@/lib/commerce";
import { jsonError, unauthorized } from "@/lib/errors";

export const runtime = "nodejs";

/** DELETE /cart/items/:id — :id is the cart_item_id from GET /cart (bearer auth) */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) throw unauthorized();
    const { id } = await params;
    return Response.json(await removeCartItem(user, Number(id)));
  } catch (err) {
    return jsonError(err);
  }
}
