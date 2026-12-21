import { getMenu } from "@/lib/commerce";
import { jsonError } from "@/lib/errors";

export const runtime = "nodejs";

/** GET /restaurants/:id/menu?veg=true&veg_type=veg|egg|nonveg&query=&category= */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const q = new URL(req.url).searchParams;
    const result = await getMenu(id, {
      vegOnly: q.get("veg") === "true",
      vegType: q.get("veg_type") ?? undefined,
      query: q.get("query") ?? q.get("q") ?? undefined,
      category: q.get("category") ?? undefined,
    });
    return Response.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
