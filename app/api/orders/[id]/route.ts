import { getAuthUser } from "@/lib/auth";
import { trackOrder } from "@/lib/commerce";
import { jsonError, unauthorized } from "@/lib/errors";

export const runtime = "nodejs";

/** GET /orders/:id — status + ETA, own orders only (bearer auth) */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) throw unauthorized();
    const { id } = await params;
    return Response.json(await trackOrder(user, Number(id)));
  } catch (err) {
    return jsonError(err);
  }
}
