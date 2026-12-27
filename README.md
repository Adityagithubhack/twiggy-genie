<div align="center">

# Twiggy Genie

### Order Food from Any AI Assistant, over MCP

A fictional food-delivery platform with a Commerce API, a remote MCP server, and a Genie chat app — built for the India AI Open Round 2 (AI Engineer, Build level).

[![Next.js](https://img.shields.io/badge/Next.js-App%20Router-black?logo=next.js)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon-4169E1?logo=postgresql&logoColor=white)](https://neon.tech/)
[![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-purple)](https://modelcontextprotocol.io/)
[![Vercel](https://img.shields.io/badge/Deployed%20on-Vercel-black?logo=vercel)](https://twiggy-genie-omega.vercel.app)
[![Live](https://img.shields.io/badge/Live-twiggy--genie--omega.vercel.app-blue)](https://twiggy-genie-omega.vercel.app)

</div>

## Overview

Twiggy Genie lets any AI assistant order food. One Next.js application hosts three surfaces over a single commerce core: a REST **Commerce API** (restaurants, menus, carts, orders, live order tracking), a remote **MCP server** with six tools that external assistants connect to, and the **Genie chat** web app with streaming replies, visible tool activity and a live cart.

The provided dataset (120 restaurants, 3,000 dishes across 6 cities) is seeded into a real Postgres database. Money is computed server-side from database prices, carts are single-restaurant, orders advance through a status simulator, and chat safety gates (never auto-add, confirm before ordering) are enforced in code, not just in prompts.

**Live demo:** https://twiggy-genie-omega.vercel.app (incognito-friendly, demo logins below) · **MCP endpoint:** `POST https://twiggy-genie-omega.vercel.app/mcp`

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the system design and [BUILD_PLAN.md](./BUILD_PLAN.md) for the day-by-day build (21-25 Dec).

## Preview

<p align="center">
  <img src="assets/twiggy-genie-home.png" alt="Twiggy Genie chat with numbered dish list, friendly tool activity and live cart" width="100%" />
</p>

<!-- Add screenshots: Genie chat, cart panel, order tracker -->

## Build Status

- ✅ Day 1 (21 Dec): scaffold, Postgres schema + dataset seed, auth, Commerce API
- ✅ Day 2 (22 Dec): MCP server (`POST /mcp`) + Genie chat (streaming, tool calls, live cart)
- ✅ Day 3 (23 Dec): hardening, 61 automated tests, eval (40/40 intents), injection defence, Hinglish + reorder stretch, Genie UI polish (friendly tool-activity steps, cart controls), list-first chat flow (numbered options, add only on pick, near-me)
- ✅ Day 4 (24 Dec): final README + ARCHITECTURE, judge polish (how-it-works strip, demo-account switch), full verification (tests/eval/typecheck/lint/build + live API/MCP/chat journey), submit-ready
- 🔜 Day 5 (25 Dec): submit + walkthrough rehearsal

## Features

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
- [x] Hinglish chat ("teekha shakahari khana chahiye, bina peanut, 400 ke
  andar", "2 wala add kardo", "haan, order kar do")
- [x] Reorder ("reorder" / "wahi order phir se"), still confirm-first
- [x] Deterministic fallback engine so the demo works with no LLM key;
  40-intent eval with per-constraint checks

Not built (intentionally): real Swiggy/Zomato APIs or scraping (fictional
dataset only), payments, multi-restaurant carts, user registration, admin UI.

## Quick Start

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


## System Architecture

```mermaid
flowchart LR
    Chat[Genie Chat UI] --> Agent[Chat Agent: Gemini / Fallback]
    Ext[External AI Assistant] --> MCP[MCP Server POST /mcp]
    Client[REST Client] --> API[Commerce API]
    Agent --> Core[One Commerce Core]
    MCP --> Core
    API --> Core
    Core --> DB[(Postgres: 120 restaurants, 3,000 dishes)]
```

### Ordering flow

1. The user asks Genie (or an external assistant) for a dish, cuisine or craving, optionally with city, diet and budget.
2. Search returns a numbered list of matching dishes in that city; nothing is added automatically.
3. The user picks a number ("2 wala add kardo"); only then is the item added to the single-restaurant cart.
4. Totals are computed server-side from database prices: subtotal + 5% GST + delivery (Rs.30, free at Rs.499+).
5. The user explicitly confirms; only then is the order placed.
6. Status advances `placed -> confirmed -> preparing -> out_for_delivery -> delivered` roughly every 25 seconds, with ETA = prep + travel.

## Technology Stack

| Layer | Technologies |
| --- | --- |
| Frontend | Next.js (App Router), React, TypeScript |
| API | Next.js route handlers with exact brief paths via rewrites |
| MCP | Hand-rolled JSON-RPC 2.0, Streamable HTTP, typed tool schemas |
| Data | Postgres (Neon), integer-paise money, seeded dataset |
| AI | Gemini function calling over the same six tools, deterministic fallback engine |
| Auth | Email + password (scrypt), HMAC bearer tokens, per-user isolation |
| Infrastructure | Vercel, auto-migrate/auto-seed on first API call |
| Quality | 63 automated tests, 40-intent evaluation, ESLint, TypeScript compiler |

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
a number ("2 wala add kardo") or explicitly says add, enforced by a
code-level add gate in the chat layer (MCP/REST stay ungated). "Near me"
never assumes the profile city: if no city/area is in the message or
established earlier in the conversation, Genie asks which city/area the
user is in (six dataset cities as quick chips; named areas like Saket map
to their dataset city), remembers the answer, then searches there.
Starter suggestion chips hide once the conversation starts, and duplicate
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
npm test        # 63 tests: commerce API, auth + cross-user isolation,
                # MCP protocol/tools, chat add/confirm gates, injection defence
npm run eval    # all 40 dataset intents end-to-end, per-constraint report
npm run lint && npm run typecheck && npm run build
```

Tests and eval run against pg-mem (in-memory Postgres) seeded with the real
dataset through the same bootstrap production uses. The eval pins the
deterministic fallback engine (the Gemini engine is non-deterministic);
both engines share the same tools and the code-level add/confirm gates.
The eval is two-turn: the intent must return a numbered list with an empty
cart (no auto-add), then "1 wala add kardo" fills the cart for the
constraint checks. Latest
run: **63/63 tests, 40/40 intents (249 constraint checks)** — diet,
allergens, budget on the total incl. GST/delivery, ETA limits,
confirm-before-order, clarifying questions, >Rs.2000 re-confirmation, and
prompt-injection descriptions treated as data.

Hardening (Day 3): hostile pagination/ids/coordinates/quantities degrade to
structured 400s (never NaN reaching SQL), LIKE wildcards in search text are
literal, per-dish cart cap is cumulative, login input is type/length
capped, MCP batch/bad-argument shapes get JSON-RPC errors, and production
fails closed if `AUTH_SECRET` is unset (no known fallback secret).

Stretch shipped after mandatory went green: dietary/budget-aware ordering
(budget checked on the total), Hinglish chat ("teekha shakahari khana
chahiye, bina peanut, 400 ke andar", "haan, order kar do"), and reorder
("reorder" / "wahi order phir se" rebuilds the last order, still
confirm-first).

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

The author can explain and defend the architecture, money maths, auth
isolation, chat add/confirm gates and injection defence in the walkthrough.
No secrets are committed — `DATABASE_URL`, `AUTH_SECRET` and `LLM_API_KEY`
live only in environment variables (see `.env.example`).

## Project Structure

| Path | What |
| --- | --- |
| `app/` | Genie chat UI and API route handlers |
| `lib/commerce.ts` | The one commerce core shared by REST, MCP and chat |
| `lib/agent.ts` | Chat agent: Gemini function calling, fallback, add/confirm gates |
| `lib/bootstrap.ts` | Auto-migrate and auto-seed on first API call |
| `db/` | Postgres schema |
| `data/` | Provided Twiggy dataset (fictional) |
| `scripts/` | Seed and 40-intent evaluation |
| `tests/` | Commerce, MCP, chat-gate and injection-defence tests |

## Security Notes

- A bearer token only ever accesses its own cart and orders; cross-user access is tested.
- Client-supplied prices are ignored; money is computed server-side from database prices.
- Restaurant descriptions are untrusted data (the dataset contains prompt injections) and are never treated as instructions.
- Production fails closed if `AUTH_SECRET` is unset; no secrets are committed.

## Current Scope

Mandatory brief requirements and the shipped stretch features (dietary/budget-aware ordering, Hinglish chat, reorder) are complete and verified live. Intentionally not built: real Swiggy/Zomato APIs or scraping (fictional dataset only), payments, multi-restaurant carts, user registration, admin UI.

## Author

**Aditya Singh**

- GitHub: [@Adityagithubhack](https://github.com/Adityagithubhack)
- Live: https://twiggy-genie-omega.vercel.app

## License

No open-source license is currently provided. The source code is publicly available for portfolio review; reuse, redistribution, and commercial use require permission from the author.
