import { searchDishes } from "@/lib/commerce";
import { jsonError } from "@/lib/errors";

export const runtime = "nodejs";

/** GET /dishes?query=&city=&veg_type=veg|egg|nonveg&max_price=&min_rating=&jain=true&sort=&page=&page_size= */
export async function GET(req: Request) {
  try {
    const q = new URL(req.url).searchParams;
    const num = (k: string) => q.get(k) != null ? Number(q.get(k)) : undefined;
    return Response.json(await searchDishes({
      query: q.get("query") ?? q.get("q") ?? undefined,
      city: q.get("city") ?? undefined,
      vegType: q.get("veg_type") ?? (q.get("veg") === "true" ? "veg" : undefined),
      maxPrice: num("max_price"), minRating: num("min_rating"),
      jainOnly: q.get("jain") === "true",
      sort: (["rating", "price_low", "price_high"].includes(q.get("sort") ?? "")
        ? q.get("sort") : undefined) as "rating" | "price_low" | "price_high" | undefined,
      page: Number(q.get("page") ?? 1), pageSize: Number(q.get("page_size") ?? 20),
    }));
  } catch (err) { return jsonError(err); }
}
