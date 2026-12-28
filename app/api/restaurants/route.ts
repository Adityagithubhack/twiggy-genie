import { searchRestaurants } from "@/lib/commerce";
import { jsonError } from "@/lib/errors";

export const runtime = "nodejs";

/** GET /restaurants?query=&cuisine=&city=&area=&open_only=&page=&page_size= */
export async function GET(req: Request) {
  try {
    const q = new URL(req.url).searchParams;
    const result = await searchRestaurants({
      query: q.get("query") ?? q.get("q") ?? undefined,
      cuisine: q.get("cuisine") ?? undefined,
      city: q.get("city") ?? undefined,
      area: q.get("area") ?? undefined,
      openOnly: q.get("open_only") === "true",
      vegFriendly: q.get("veg_friendly") === "true" || q.get("veg") === "true",
      diet: (["veg", "nonveg", "egg"].includes(q.get("diet") ?? "")
        ? q.get("diet") : undefined) as "veg" | "nonveg" | "egg" | undefined,
      priceBand: q.get("price_band") != null ? Number(q.get("price_band")) : undefined,
      minRating: q.get("min_rating") != null ? Number(q.get("min_rating")) : undefined,
      sort: (["rating", "price_low", "price_high"].includes(q.get("sort") ?? "")
        ? q.get("sort") : undefined) as "rating" | "price_low" | "price_high" | undefined,
      page: Number(q.get("page") ?? 1),
      pageSize: Number(q.get("page_size") ?? 20),
    });
    return Response.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
