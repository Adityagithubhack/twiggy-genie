import { test } from "node:test";
import assert from "node:assert/strict";
import { GET } from "../app/api/health/route";

test("GET /health: ok, no-store, and needs no database", async () => {
  const res = await GET();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.equal(body.status, "ok");
  assert.equal(body.service, "twiggy-genie");
  assert.ok(!Number.isNaN(Date.parse(body.time)));
  assert.ok(Number.isInteger(body.uptime_seconds) && body.uptime_seconds >= 0);
});
