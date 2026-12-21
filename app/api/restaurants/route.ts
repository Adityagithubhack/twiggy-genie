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
      page: Number(q.get("page") ?? 1),
      pageSize: Number(q.get("page_size") ?? 20),
    });
    return Response.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
