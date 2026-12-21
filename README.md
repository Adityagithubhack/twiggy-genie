# Twiggy Genie 🧞

**Order food from any AI assistant, over MCP.** India AI Open Round 2
(AI Engineer, Build level). Twiggy is a fictional food platform:
Commerce API + MCP server + Genie chat app in one Next.js app.
See [BUILD_PLAN.md](./BUILD_PLAN.md) for the day-by-day build (21–25 Dec).

## Status

- ✅ Day 1 (21 Dec): scaffold, Postgres schema + dataset seed, auth, Commerce API
- 🔜 Day 2 (22 Dec): MCP server + Genie chat
- 🔜 Day 3 (23 Dec): tests, eval script, injection defence
- 🔜 Day 4 (24 Dec): deploy + final docs, submit-ready
- 🔜 Day 5 (25 Dec): submit + walkthrough rehearsal

## Run locally

```bash
npm install
cp .env.example .env        # fill DATABASE_URL + AUTH_SECRET
npm run seed                # optional: 120 restaurants, 3,000 dishes, demo users
npm run dev                 # http://localhost:3000
```

On a fresh empty database the first API call auto-migrates and auto-seeds
(`lib/bootstrap.ts`, idempotent), so production needs no manual seed step;
`npm run seed` remains for local resets (it truncates and reloads).

Demo logins: `demo@twiggy.dev` / `demo1234` (veg, peanut allergy, Bengaluru),
`priya@twiggy.dev` / `priya1234` (non-veg, Delhi).

## Commerce API (exact brief paths)

Handlers live under `app/api/*`; rewrites in `next.config.mjs` expose the
brief's exact paths at the root.

| Method & path | Auth | Notes |
|---|---|---|
| `GET /restaurants?query=&cuisine=&city=&area=&open_only=&page=&page_size=` | – | Search + filters + pagination |
| `GET /restaurants/:id/menu?veg=true&veg_type=&query=&category=` | – | Categories, veg filter, item search |
| `POST /auth/login` | – | Email + password → bearer token |
| `POST /cart/items` `{menu_item_id, quantity}` | Bearer | Single-restaurant cart; closed → `409 restaurant_closed` |
| `GET /cart` | Bearer | Server totals: subtotal + 5% GST + delivery (Rs.30, free ≥ Rs.499) |
| `DELETE /cart/items/:id` | Bearer | Own cart only |
| `POST /orders` `{address?, lat?, lng?}` | Bearer | ETA = prep + travel from restaurant lat/lng |
| `GET /orders/:id` | Bearer | Own orders only; simulator status + ETA |

Errors are structured: `{ "error": { "code", "message", "hint" } }`.
Order status advances `placed → confirmed → preparing → out_for_delivery →
delivered` every ~25s, derived from `placed_at` (no cron).
Money is integer paise in Postgres, computed server-side from DB prices;
client-supplied prices are ignored. Dataset ids are kept exactly
(`R001`..`R120`, `D0001`..`D3000`). Restaurant descriptions are untrusted
data (some contain prompt injections) and are never treated as instructions.

## AI-usage log

AI tools assist with scaffolding and iteration; all code is understood and
explainable by the author. No secrets are committed — keys live in env vars.
