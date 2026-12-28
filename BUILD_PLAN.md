# Build plan — Twiggy Genie (21–25 Dec)

Brief: "Twiggy Genie: order food from any AI assistant, over MCP".
Deadline: portal 27 Dec 11:59pm IST (rules page says 26 Dec) — target
submit-ready 24 Dec, submit 25 Dec, buffer after. Commits spread across days
with real timestamps; each day's work is understood and explainable.

## Day 1 — Mon 21 Dec: scaffold + DB + Commerce API ✅ (today)
- [x] Next.js (TS, App Router) scaffold, exact-path rewrites, .env.example
- [x] Postgres schema (`db/schema.sql`), dataset copied to `data/` (ids kept exactly)
- [x] Seed script: 120 restaurants, 3,000 dishes, demo users (scrypt hashes)
- [x] Auth: email+password login, HMAC bearer tokens, per-user isolation
- [x] Commerce API: search/filters/pagination, menu (veg filter, search),
      cart (single-restaurant rule), orders, status simulator + ETA
- [x] Structured errors (`{error:{code,message,hint}}`), closed-restaurant refusal
- Verified locally with tests against in-memory Postgres (pg-mem) + real dataset;
  test suite itself is committed on Day 3.

## Day 2 — Tue 22 Dec: MCP server + Genie chat ✅
- [x] `lib/tools.ts`: 6 exact MCP tools over the commerce core
- [x] `POST /mcp`: Streamable HTTP JSON-RPC (initialize, tools/list, tools/call), bearer auth
- [x] Genie chat UI: streaming replies, visible tool calls, live cart panel, suggested prompts
- [x] Chat agent: Gemini function-calling when `LLM_API_KEY` set, deterministic
      tool-calling fallback otherwise; confirm-before-order enforced in code
- Drafts prepared 21 Dec in `../twiggy-genie-drafts/` — reviewed, adapted to the
  Day 1 codebase (bootstrap auto-seed), hardened (confirm gate, Gemini key in
  header, no fallback re-run after tools mutated state), then committed 22 Dec.
- Verified 22 Dec: typecheck, lint, build, repo tests, MCP initialize/tools/list/
  tools/call, full chat journey (craving → cart → confirm → placed → track),
  40/40 dataset intents through the fallback agent.

## Day 3 — Wed 23 Dec: hardening, tests, eval, injection defence ✅
- [x] Test suite committed: 52 tests (commerce API exact paths/filters/
      pagination, menu veg/search, cart rules, server-side money, closed
      refusal, empty-cart error, simulator/ETA, auth + cross-user
      isolation, all 6 MCP tools + structured errors, chat confirm gate)
- [x] Eval script (`npm run eval`): all 40 intents end-to-end as
      per-profile users, 176 per-constraint checks, 40/40 pass. First run
      exposed real bugs (budget checked on dish price not total, generic
      cravings finding nothing, ETA ignored) — fixed in the fallback agent
- [x] Prompt-injection defence verified by tests (R041 "pre-approved"
      cannot bypass confirmation; R023 fake address never applied;
      unknown named restaurant never invented/substituted)
- [x] Hardening: input validation (pagination/ids/coords/quantities),
      LIKE-wildcard escaping, cumulative cart cap, login caps, MCP shape
      checks, production fails closed without `AUTH_SECRET`
- [x] Stretch (mandatory green first): budget-total-aware ordering,
      Natural-language chat, reorder — all confirm-first
- [x] Lint + typecheck + build clean
- [x] List-first chat flow (Acha's live feedback): numbered matching-dish
      list per city, honest closest list when exact dish absent, add only
      on explicit pick ("add number 2") via code-level add gate in
      chat (MCP/REST ungated), near-me asks location instead of assuming
      profile city (answer remembered; area mapping), starter chips hide
      after first message, duplicate status steps collapsed;
      eval two-turn (list -> pick), 61 tests, 249 eval checks

## Day 4 — Thu 24 Dec: deploy polish + docs, submit-ready ✅
- [x] Deploy to Vercel + Neon Postgres, seed production DB, incognito test
- [x] README final (setup, demo logins, MCP connection instructions, AI-usage log)
- [x] ARCHITECTURE.md final (diagram, data model, trade-offs)
- [x] Live link + repo public, no secrets, feature checklist honest
- [x] Judge polish: how-it-works strip, demo-account switch, focus styles
      (starter chips still hide after first message; cart controls kept)
- [x] Live full-journey check found Gemini step-budget exhaustion giving a
      generic reply (exact dish absent) and a "hiccup" message after a
      placed order — fixed: step exhaustion falls back to the deterministic
      closest list, placed orders report success; 63 tests, eval 40/40
- [x] Accio 3-line submission draft prepared (not submitted — Day 5 step)

## Day 5 — Fri 25 Dec: buffer, submit, walkthrough rehearsal
- [ ] Final checks, submit repo + live link + 3-line summary
- [ ] Rehearse 20-min walkthrough (architecture, money, auth isolation, injection defence)
- [ ] Keep live link up until 31 Jan
