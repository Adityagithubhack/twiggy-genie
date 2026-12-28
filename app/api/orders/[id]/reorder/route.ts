import { getAuthUser } from "@/lib/auth";
import { reorder } from "@/lib/commerce";
import { jsonError, unauthorized } from "@/lib/errors";

export const runtime = "nodejs";

/** POST /orders/:id/reorder — past order's dishes back into the cart.
 *  Never places the order; the user still confirms (bearer auth). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) throw unauthorized();
    const { id } = await params;
    return Response.json(await reorder(user, Number(id)));
  } catch (err) {
    return jsonError(err);
  }
}
