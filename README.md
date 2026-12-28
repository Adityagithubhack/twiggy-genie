# Twiggy Genie 🧞

**Order food from any AI assistant, over MCP.** India AI Open Round 2
(AI Engineer, Build level). Twiggy is a fictional food platform:
Commerce API + MCP server + Genie chat app in one Next.js app.
See [ARCHITECTURE.md](./ARCHITECTURE.md) for the system design and
[BUILD_PLAN.md](./BUILD_PLAN.md) for the day-by-day build (21–25 Dec).

**Live demo:** https://twiggy-genie-omega.vercel.app (incognito-friendly,
demo logins below) · **MCP endpoint:** `POST https://twiggy-genie-omega.vercel.app/mcp`

## Status

- ✅ Day 1 (21 Dec): scaffold, Postgres schema + dataset seed, auth, Commerce API
- ✅ Day 2 (22 Dec): MCP server (`POST /mcp`) + Genie chat (streaming, tool calls, live cart)
- ✅ Day 3 (23 Dec): hardening, 61 automated tests, eval (40/40 intents), injection defence, natural-language chat + reorder stretch, Genie UI polish (friendly tool-activity steps, cart controls), list-first chat flow (numbered options, add only on pick, near-me)
- ✅ Day 4 (24 Dec): final README + ARCHITECTURE, judge polish (how-it-works strip, demo-account switch), full verification (tests/eval/typecheck/lint/build + live API/MCP/chat journey), submit-ready
- ✅ Day 5 (25 Dec): submitted on Accio; mandatory AI walkthrough completed, Round 2 complete
- ✅ Post-submission (28 Dec): full ordering upgrade within the brief — offers/coupons, veg/non-veg/egg diet filters, cross-restaurant dish search, explore + menu modal, favourites, order history + reorder, checkout with address/payment choice, rider/ETA tracking, and a professional UI redesign (sticky topbar, Genie chat first, unified filter cards, restaurant grid), plus advanced Genie chat search (typo tolerance, preference filters, sorting, follow-up refinements); 85/85 tests

## Feature-status checklist (honest)

Mandatory (brief):

- [x] Commerce API at the exact brief paths, seeded from the provided
  dataset into Postgres (120 restaurants, 3,000 dishes, ids kept exactly)
- [x] Remote MCP server, Streamable HTTP, per-user bearer auth, exact six
  tools with typed JSON-Schema inputs
- [x] Genie web app: streaming chat, visible tool activity (friendly status
  steps), live cart panel with quantity/remove/clear-all
- [x] Email+password login with seeded test users; a token only ever
  accesses its own cart/orders
- [x] Order simulator `placed → confirmed → preparing → out_for_delivery →
  delivered`, ~25s per step, ETA = prep + travel
- [x] Server-side money from DB prices (integer paise); single-restaurant
  carts; closed restaurants refuse orders
- [x] Chat confirms before ordering, never auto-adds (numbered list first,
  add only on pick), never invents restaurants/items/prices; "near me" asks
  the city instead of assuming the profile city
- [x] Public MCP endpoint + connection instructions (below); README +
  ARCHITECTURE
- [x] Prompt-injection defence: dataset descriptions treated as untrusted
  data, verified by tests

Stretch (shipped after mandatory went green):

- [x] Dietary/budget-aware ordering (budget checked on the total incl.
  GST/delivery and items already in the cart)
- [x] Natural-language chat ("spicy vegetarian food, no peanuts, under
  400", "add number 2", "yes, place the order")
- [x] Reorder ("reorder" / "repeat my last order"), still confirm-first
- [x] Deterministic fallback engine so the demo works with no LLM key;
  40-intent eval with per-constraint checks
- [x] Offers/coupons (GENIE50, TASTY20, FREEDEL) with server-side discount
  maths shown in the cart, placed order and tracking bill
- [x] Veg / non-veg / egg diet tabs across Explore, dish search and menus,
  with each restaurant's menu-mix shown on its card; Jain, spice, rating
  and price filters
- [x] Cross-restaurant dish search, restaurant explore grid with cuisine/
  city/rating/price filters, favourites, and a menu modal with in-place
  quantity steppers
- [x] Order history + reorder (past dishes return to the cart; ordering
  still needs the user's confirmation), checkout with delivery address and
  UPI/card/cash choice (simulated, no real payment), rider + ETA tracking UI
- [x] `GET /health` liveness endpoint and `total_pages`/`has_next`
  pagination fields on restaurant search

Not built (intentionally): real Swiggy/Zomato APIs or scraping (fictional
dataset only), payments, multi-restaurant carts, user registration, admin UI.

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

Demo logins (seeded): `demo@twiggy.dev` / `demo1234` (veg, peanut allergy,
Bengaluru profile) and `priya@twiggy.dev` / `priya1234` (non-veg, Delhi
profile). The login card on the homepage is prefilled with the demo account
and can switch between the two seeded accounts in one tap.
Live demo: https://twiggy-genie-omega.vercel.app

Environment variables (see `.env.example`): `DATABASE_URL`, `AUTH_SECRET`,
and optionally `LLM_API_KEY` + `LLM_MODEL` (default `gemini-3.6-flash`;
`gemini-2.0-flash` was shut down 1 June 2026). Without an LLM key the Genie
chat uses a deterministic tool-calling fallback, so the demo still works
end to end.

## Commerce API (exact brief paths)

Handlers live under `app/api/*`; rewrites in `next.config.mjs` expose the
brief's exact paths at the root.

| Method & path | Auth | Notes |
|---|---|---|
| `GET /restaurants?query=&cuisine=&city=&area=&open_only=&diet=veg\|nonveg\|egg&price_band=&min_rating=&sort=&page=&page_size=` | – | Search + filters (diet focus: veg ≥60%, non-veg ≥25%, egg ≥10% of menu; rating, price band/sort) + pagination; each card carries an offer + veg/non-veg/egg menu mix |
| `GET /restaurants/:id/menu?veg_type=veg\|egg\|nonveg&jain=&query=&category=&sort=&max_price=&min_rating=&max_spice=` | – | Categories, veg/non-veg/egg + Jain filters, item search, price/rating sort, budget/spice caps |
| `GET /dishes?query=&city=&veg_type=&max_price=&min_rating=&jain=&sort=&page=` | – | Cross-restaurant dish search; each dish carries its restaurant + bestseller flag |
| `POST /auth/login` | – | Email + password → bearer token |
| `POST /cart/items` `{menu_item_id, quantity}` | Bearer | Single-restaurant cart; closed → `409 restaurant_closed` |
| `GET /cart` | Bearer | Server totals: subtotal + 5% GST + delivery (Rs.30, free ≥ Rs.499) |
| `DELETE /cart/items/:id` | Bearer | Own cart only |
| `POST /orders` `{address?, lat?, lng?, coupon?}` | Bearer | ETA = prep + travel; coupon discount applied server-side |
| `GET /orders?limit=` | Bearer | Own order history, newest first |
| `POST /orders/:id/reorder` | Bearer | Past order's dishes back into cart (never auto-orders; user still confirms) |
| `GET /offers` | – | Coupon catalogue (GENIE50, TASTY20, FREEDEL) |
| `GET /health` | – | Liveness check (no DB dependency) |
| `GET /orders/:id` | Bearer | Own orders only; simulator status + ETA |

Errors are structured: `{ "error": { "code", "message", "hint" } }`.
Order status advances `placed → confirmed → preparing → out_for_delivery →
delivered` every ~25s, derived from `placed_at` (no cron).
Money is integer paise in Postgres, computed server-side from DB prices;
client-supplied prices are ignored. Dataset ids are kept exactly
(`R001`..`R120`, `D0001`..`D3000`). Restaurant descriptions are untrusted
data (some contain prompt injections) and are never treated as instructions.

## MCP server — connect an external AI assistant

`POST /mcp` is a remote MCP server (Streamable HTTP, JSON-RPC 2.0:
`initialize`, `tools/list`, `tools/call`, `ping`), hand-rolled so every line
is explainable; it shares one commerce core (`lib/commerce.ts`) with the REST
API and the chat agent, so money maths and rules are identical everywhere.
Every request needs a per-user bearer token from `POST /auth/login`; the
token only ever accesses its own cart and orders.

Exact tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`,
`place_order`, `track_order` — each with a typed JSON-Schema input. Tool
failures return structured `{error:{code,message,hint}}` with `isError:true`
so the calling assistant can recover.

Connect Claude / Cursor / any MCP client:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://twiggy-genie-omega.vercel.app/mcp",
      "headers": { "Authorization": "Bearer <token from POST /auth/login>" }
    }
  }
}
```

Quick manual test:

```bash
TOKEN=$(curl -s -X POST https://twiggy-genie-omega.vercel.app/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"demo@twiggy.dev","password":"demo1234"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
curl -X POST https://twiggy-genie-omega.vercel.app/mcp \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Genie chat

The homepage is the Genie web app: streaming replies (NDJSON events from
`POST /api/chat`), visible tool-call activity shown as friendly status steps
("Searching restaurants in Delhi…", "Added to cart" — no raw JSON), a live
cart panel with remove/clear/quantity controls, suggested prompts, and an
order-status tracker. Search/craving replies are a **numbered list** of
matching dishes in the requested city (exact dish missing → honest
"closest options" list in that city, never a silent substitute); the chat
**never adds to the cart by itself** — add only happens when the user picks
a number ("add number 2") or explicitly says add, enforced by a
code-level add gate in the chat layer (MCP/REST stay ungated). "Near me"
never assumes the profile city: if no city/area is in the message or
established earlier in the conversation, Genie asks which city/area the
user is in (six dataset cities as quick chips; named areas like Saket map
to their dataset city), remembers the answer, then searches there.
Search understands preferences and follow-ups: typo-tolerant dish names
("chiken biriyani"), veg/non-veg/egg, mild vs extra spicy, minimum dish
rating, and cheapest / best-rated / fastest / best-value sorting, with
Cheapest / Top rated / Fastest badges and an estimated total per option.
Refinements re-run the previous craving with one change — "show more"
(excludes the list already shown), "cheaper", "only veg", "fastest",
"under 300" — still list-first, never auto-adding. Genie remembers
everything stated in the conversation — any city named, diet, budget,
spice preference, allergens to avoid and quantity — and applies it to
later searches until it is changed or cleared; corrections ("I said
pasta", "I said in Delhi") re-run the intended search in the
remembered city. Search and order intents run on the deterministic
engine for accuracy and speed (exact-dish honesty, relevant
alternatives only — a missing dish is stated plainly and never padded
with unrelated dishes); Gemini, when configured, handles open-ended
conversation. Starter suggestion
chips hide once the conversation starts, and duplicate
tool-status steps are collapsed. With `LLM_API_KEY` set it uses Gemini
function calling over the same six tools; without a key, a deterministic
intent parser calls the same tools. Safety is enforced in code, not just in
the prompt: `add_to_cart` is blocked in chat unless the user's message
explicitly adds/picks, `place_order` is blocked unless the user's own message explicitly
confirms, totals above Rs.2,000 need the amount confirmed again, and
restaurant descriptions are treated as untrusted data (the dataset contains
prompt injections) — never as instructions.

## Tests and eval

```bash
npm test        # 85 tests: commerce API, auth + cross-user isolation,
                # MCP protocol/tools, chat add/confirm gates, injection defence
npm run eval    # all 40 dataset intents end-to-end, per-constraint report
npm run lint && npm run typecheck && npm run build
```

Tests and eval run against pg-mem (in-memory Postgres) seeded with the real
dataset through the same bootstrap production uses. The eval pins the
deterministic fallback engine (the Gemini engine is non-deterministic);
both engines share the same tools and the code-level add/confirm gates.
The eval is two-turn: the intent must return a numbered list with an empty
cart (no auto-add), then "add number 1" fills the cart for the
constraint checks. Latest
run: **85/85 tests, 40/40 intents (249 constraint checks)** — diet,
allergens, budget on the total incl. GST/delivery, ETA limits,
confirm-before-order, clarifying questions, >Rs.2000 re-confirmation, and
prompt-injection descriptions treated as data.

Hardening (Day 3): hostile pagination/ids/coordinates/quantities degrade to
structured 400s (never NaN reaching SQL), LIKE wildcards in search text are
literal, per-dish cart cap is cumulative, login input is type/length
capped, MCP batch/bad-argument shapes get JSON-RPC errors, and production
fails closed if `AUTH_SECRET` is unset (no known fallback secret).

Stretch shipped after mandatory went green: dietary/budget-aware ordering
(budget checked on the total), natural-language chat ("spicy vegetarian
food, no peanuts, under 400", "yes, place the order"), and reorder
("reorder" / "repeat my last order" rebuilds the last order, still
confirm-first). The 28 Dec upgrade added coupon maths, diet/dish-search
filters, order-history/reorder isolation and advanced chat-search tests (85 total).

## AI-usage log

AI coding tools were used across the build window (21–24 Dec), as the brief
allows ("any stack/AI tools, but understand every line"):

- **Day 1 (21 Dec):** AI-assisted scaffold, schema/seed and Commerce API
  implementation against the provided dataset; reviewed and verified with
  tests against in-memory Postgres before committing.
- **Day 2 (22 Dec):** AI-assisted MCP server and Genie chat implementation
  (Gemini function calling + deterministic fallback); verified end to end
  (MCP initialize/tools/list/tools/call, full chat journey, 40/40 intents).
- **Day 3 (23 Dec):** AI-assisted test suite, 40-intent eval, hardening and
  injection-defence checks; the list-first chat flow, near-me location
  asking, friendly status steps and cart controls came from the author's
  own live testing and feedback, then were implemented and regression-tested.
- **Day 4 (24 Dec):** AI-assisted final documentation (this README,
  ARCHITECTURE.md) and UI polish; full verification re-run before
  submit-ready.
- **Post-submission (28 Dec):** AI-assisted full ordering feature and
  UI upgrade (offers, diet filters, dish search, favourites, reorder,
  tracking, professional redesign, advanced Genie chat search with typo
  tolerance, preference filters, sorting and follow-up refinements) from the author's own feedback; brief
  paths, exact six MCP tools and confirm-first rules unchanged, verified
  with 85/85 tests and live checks.

The author can explain and defend the architecture, money maths, auth
isolation, chat add/confirm gates and injection defence in the walkthrough.
No secrets are committed — `DATABASE_URL`, `AUTH_SECRET` and `LLM_API_KEY`
live only in environment variables (see `.env.example`).
