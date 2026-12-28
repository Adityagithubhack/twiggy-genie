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
      sort: (["rating", "price_low", "price_high"].includes(q.get("sort") ?? "")
        ? q.get("sort") : undefined) as "rating" | "price_low" | "price_high" | undefined,
      maxPrice: q.get("max_price") != null ? Number(q.get("max_price")) : undefined,
      jainOnly: q.get("jain") === "true",
      minRating: q.get("min_rating") != null ? Number(q.get("min_rating")) : undefined,
      maxSpice: q.get("max_spice") != null ? Number(q.get("max_spice")) : undefined,
    });
    return Response.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
