export const runtime = "nodejs";

/**
 * GET /health — liveness probe for uptime checks and deploy verification.
 * Deliberately does not touch the database: it answers "is the app up?",
 * so a database outage never makes the whole service look down.
 */
export async function GET() {
  return Response.json(
    {
      status: "ok",
      service: "twiggy-genie",
      time: new Date().toISOString(),
      uptime_seconds: Math.floor(process.uptime()),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
