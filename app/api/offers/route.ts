import { listOffers } from "@/lib/commerce";

export const runtime = "nodejs";

/** GET /offers — coupon catalogue shown in the cart (public). */
export async function GET() {
  return Response.json(listOffers());
}
