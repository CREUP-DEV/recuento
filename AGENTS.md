# Recuento CREUP — Agent Instructions

## Project Overview

Repository contains the real-time voting results viewer for **CREUP** assemblies.

Goals:

- Public page for viewing live and historical assembly voting results.
- Admin panel to manage events, votes, and vote options with real-time counting.
- Spanish-first localization strategy, with English (en-GB) as secondary language.
- No SEO — the site must not be indexed by search engines.

Current admin scope: events (name, dates, banner, visibility), votes (open/close, visibility), vote options (label, color, count, keyboard shortcut).

---

## Tech Stack

- **Framework:** Nuxt 4 + Nitro server routes
- **UI:** Nuxt UI v4 + Tailwind CSS 4
- **i18n:** `@nuxtjs/i18n` (JSON message files)
- **Image optimization:** `@nuxt/image`
- **Accessibility:** `@nuxt/a11y`
- **Database:** PostgreSQL + Drizzle ORM
- **Auth (admin):** `better-auth` (Google OAuth), backed by Drizzle
- **Real-time:** Server-Sent Events (SSE) via in-process EventEmitter, relayed through PostgreSQL LISTEN/NOTIFY
- **Icons:** `@iconify-json/tabler` (default), `@iconify-json/circle-flags`, `@iconify-json/lucide`
- **Analytics:** `nuxt-umami`
- **Tests:** Vitest (plain, no Nuxt runtime) with happy-dom for DOM tests

---

## Repository Structure

```
app/
  components/       Vue components (AppHeader, EventCard, VoteChart, etc.)
  utils/            Client helpers (initials, voteKeyboard, localVoteState, eventDates); auto-imported, so export names must be distinctive
  composables/      Shared Vue composables (useAuth, useVoteStream, useCountUp, etc.)
  pages/            Route pages (public: events/, votes/; admin: admin/)
  layouts/          default.vue + admin.vue
  middleware/       admin-auth.global.ts
server/
  api/              Nitro route handlers (admin/** protected, public routes, SSE)
  handlers/         admin-auth.ts (global admin middleware)
  routes/           Non-API server routes (auth, health)
  utils/            All server helpers (auth, logger, sseManager, adminAccess, etc.)
  db/               schema.ts, index.ts (Drizzle client)
shared/
  utils/            config.ts, winnerCalculation.ts, votePresentation.ts, optionVersions.ts (mergeOptionsByVersion)
  constants/        locales.ts, adminRoutes.ts, apiErrors.ts (API_ERROR_KEYS), voteOptions.ts
i18n/locales/       es.json, en.json
drizzle/            Migrations
ops/                migrate.mjs, start.mjs
scripts/            verify.mjs (the pre-deploy gate)
tests/              Vitest suites (tests/app, tests/server, tests/shared) and helpers/h3.ts
deploy/             Deployment templates (NGINX)
docker-compose.production.example.yml
```

---

## Language & Content Rules

### Code vs UI Text

- **All code and code comments MUST be written in English**.

### UI i18n

- All public and admin user-facing text MUST go through Nuxt i18n.
- Supported locales: **`es`** (default, fallback) and **`en`** (en-GB, secondary).
- When locale-specific resource is missing, fall back to Spanish.

---

## Server/API Conventions

### Route Handler Size

`server/api/**` files should primarily: parse params, validate input (Zod), enforce auth if needed, call DB query, return JSON payload. If handler exceeds ~50 lines, extract to `server/utils/`.

### Response Envelopes

- Use `{ data }` for single resources and `{ data, meta }` for lists or paginated results.

### Admin Auth

- `/api/admin/**` protected globally by `server/handlers/admin-auth.ts`, registered in `nuxt.config.ts` `serverHandlers` as `middleware: true` without a route; it matches `/api/admin` and `/api/admin/*` itself. Never give it `route: '/api/admin/**'`: Nitro mounts it with `h3App.use(route)`, which prefix-matches literally, so the middleware would silently never run. A plain prefix route such as `/api/admin` fails open too: h3 strips the prefix from `event.path`, so the path check never matches and every request goes through unchecked (`tests/server/adminAuthMiddleware.test.ts` covers both).
- The middleware also enforces the same-origin check for unsafe methods (`server/utils/adminRequestProtection.ts`). Behind NGINX it depends on `Host` and `X-Forwarded-Proto` being forwarded.
- `requireAuth(event)` returns the verified session inside handlers.
- Session cached on `event.context.adminSession`.
- Authorization: `ADMIN_EMAILS` env var (comma/whitespace separated) always grants access.
- Sign-in itself is gated in `server/utils/auth.ts` through better-auth `databaseHooks` (`user.create.before` and `session.create.before`): new non-admin Google accounts get no user row, and no account without admin access (new or returning) gets a session. Rows created before this gate existed are not removed. Refusals land on `/admin/login?error=...` (`onAPIError.errorURL`). better-auth has no `callbacks.signIn` option.
- `/api/admin/session` returns `{ authenticated, envAdmin }` and should remain `Cache-Control: no-store`.

### SSE (Server-Sent Events)

- Real-time updates use the in-process EventEmitter in `server/utils/sseManager.ts`, also relayed through PostgreSQL `LISTEN/NOTIFY` (channel `recuento_sse`, started by `server/plugins/sse-listener.ts`; an instance skips its own notifications). The listener holds one pool connection.
- Admin vote mutations (increment, decrement, set-count, open, close) emit events after DB write.
- The SSE endpoint at `/api/sse/votes` pushes updates to connected clients.
- Clients can filter by `?voteId=` query param.
- Every 20 s the stream sends a named `ping` event, not an SSE comment: comments never reach page scripts. The client (`makeSSEClient` in `app/composables/useSSEConnection.ts`) treats 50 s without any event as a dead connection and reconnects, and also reconnects at once on `online`, on `pageshow` from the back/forward cache and when a stale tab becomes visible. Keep the client timeout above two ping intervals.
- Events sent while a client was disconnected are lost: pages that only react to events reload their data in `onReconnect`.
- Connection caps live in `sseManager.ts`: 500 per IP (a whole assembly room shares one NAT IP) and 3000 per process. A public page holds two streams per tab (the `useActiveVote` singleton plus the page's own), so 500 per IP is about 250 tabs. Validate the request before `trackSSEConnection`, and release the slot exactly once (client close or shutdown).

### Rate Limiting

- nuxt-security keys its limiter on client IP plus the matched route rule. The global bucket is sized for a room behind one IP (12000 requests per 5 minutes).
- `/api/admin/**` (session-gated, one request per +1/-1) and `/api/sse/**` (bounded by the connection caps) run with `rateLimiter: false`. Intervals must be numbers in milliseconds.

### Error Handling

- Throw `apiError(statusCode, key, { params?, data? })` (`server/utils/apiErrors.ts`), never plain errors. `key` is one of `API_ERROR_KEYS` (`shared/constants/apiErrors.ts`); it goes out as the message and as `data.messageKey`. The server never sends user-facing text: add the key to `shared/constants/apiErrors.ts` and its text to `apiErrors.*` in both `i18n/locales/*.json`.
- Read request bodies with `readValidatedJsonBody(event, schema)`: a failed validation answers 400 (a ZodError thrown from a handler becomes a 500). Zod messages in `server/validation/*` are API error keys, so the first one becomes the `messageKey`.
- `createError` with a plain internal message is only for responses no UI displays (SSE filter, `/health`).

### Health Check

`GET /health` — runs `SELECT 1` with a 3 s timeout. Returns `{ status: 'ok' | 'error', timestamp, checks, pool }` with 200/503 and `Cache-Control: no-store`; past pool errors are informational and never fail the check. Rejects requests with `X-Forwarded-For` header (404).

---

## Database & Drizzle

### Schema Conventions

- All tables use CUID2 as primary key (`text('id').primaryKey().$defaultFn(cuid)`).
- Timestamps use `timestamp(..., { withTimezone: true, mode: 'date' })`.
- `updatedAt` uses `.$onUpdate(() => sql\`now()\`)`.
- Use `date(...)` only for true date-only values.

### Migration Workflow

1. Edit `server/db/schema.ts`.
2. `pnpm db:generate` — creates migration file under `drizzle/`.
3. `pnpm db:migrate` — applies migrations via the project runner with advisory locking.

Never edit existing migration files.

---

## Frontend Composables — Use These, Do Not Reinvent

### useSSEConnection

Per-component SSE connection (`makeSSEClient` underneath). Exposes `isConnected` and `connectionState` (`connecting` / `connected` / `reconnecting`), reconnects with exponential backoff plus the watchdog described under SSE, and calls `onReconnect` after a drop.

### useVoteStream

SSE composable for real-time vote updates, built on `useSSEConnection`; refetches the vote on every (re)connection. Show its `connectionState` with `LiveConnectionStatus`, which only warns that results may be out of date once an outage lasts 8 s.

### useApiErrorMessage

`getApiErrorDescription(error)` returns the translated reason from `data.messageKey` (or `undefined`); `getApiErrorMessage(error, fallback)` falls back to `fallback`. `getApiErrorDetails(error)` reads the error's extra `data` fields; note a `$fetch` error nests them as `error.data.data`.

### useCountUp

Smooth number animation using `requestAnimationFrame` with ease-out cubic easing.

### useActiveVote

Module-level singleton SSE connection. Shares one connection across all consumers on the same tab. Calls `refresh()` on reconnect and on `vote-status-change` events.

### useAuth

Better Auth Vue client wrapper with `signInWithGoogle` and `signOut`.

### useLocaleFormatting

Locale-aware date and number formatting using `Intl.DateTimeFormat` and `Intl.NumberFormat`.

---

## Admin UI Patterns

### Form Mutations

```
submit → $fetch → on success: toast.add({ color: 'success' }) + refresh()
                on error: toast.add({ title: t('admin.toasts.<action>Error'),
                                     description: getApiErrorDescription(e), color: 'error' })
```

Never redirect from a modal form. Use `refresh()` instead.

### Vote Counting

- +1/-1 buttons per option with immediate DB update and SSE broadcast.
- Every count change bumps `vote_options.version`, which increment, decrement and set-count return and SSE `vote-count-update` carries. `useOptimisticCounts` (used by `AdminVotePanel`) keeps the highest-version count per option, so a late response or an older snapshot never moves a count back. While an option has requests in flight its number is frozen at the burst's start plus its clicks; once they settle, the newest confirmed count replaces it. This matters for hidden votes, which get no SSE count updates. A failed request rolls back only its own click and history entry and reloads the event; requests that settle after the vote was closed or reopened touch nothing.
- Counts change only through increment, decrement and set-count, which require an open vote. Their `EXISTS` check takes `FOR SHARE OF votes`, so closing a vote waits for counts in flight and a count that starts after the close stores nothing.
- The admin event page merges every snapshot (reload or SSE) by option version (`mergeOptionsByVersion` in `shared/utils/optionVersions.ts`), so one that arrives late never moves a count back. Undo waits for the click it undoes and sends nothing if that click was not stored, or if a set-count on that option or an open/close happened meanwhile. That history and its undo gate live in `useCountHistory` (tested); `AdminVotePanel` keeps the requests, toasts and `useOptimisticCounts`. Count requests time out after 10 s. The option PATCH never accepts `count`.
- Keyboard shortcuts: assign keys per option via the `shortcut` field. `useVoteKeyboard` ignores auto-repeat (`e.repeat`), IME composition, form fields, `contenteditable` and anything inside a dialog, menu or listbox.
- Set final count via direct input.

### Banner Upload

- Max 5 MB; accepted formats: jpg, jpeg, png, gif, webp, avif.
- Auto-resized to 1400×400px and converted to WebP.
- Stored in `public/banners/`.
- In production, persist banners via `APP_BANNERS_DIR` (for example `/app/data/banners`) mounted to the same container path.

---

## Deployment Conventions

- Production deploys are local build + registry push + remote `docker compose`; no CI pipeline is required.
- `deploy.sh` expects Compose service names in `COMPOSE_APP_SERVICE` / `COMPOSE_POSTGRES_SERVICE`, not `container_name` values.
- `COMPOSE_POSTGRES_SERVICE` is optional when production uses an external PostgreSQL instance.
- NGINX must forward `Host` and `X-Forwarded-Proto` (the admin same-origin check depends on them), set `X-Forwarded-For` to `$remote_addr`, disable buffering for `/api/sse/`, and block `/health`.
- `deploy.sh` refuses to deploy while a visible vote is open, checking before the build and again after it. It asks on a TTY and stops otherwise, also when the check cannot run; `DEPLOY_ALLOW_OPEN_VOTE=true` skips it.
- It dumps the database before migrating (`DEPLOY_DB_BACKUP*`). A failed or empty dump stops the deploy; with `DEPLOY_DB_BACKUP=false` or no `COMPOSE_POSTGRES_SERVICE` (external PostgreSQL) it migrates without a dump. The password reaches `pg_dump` through a temporary `.pgpass`, never through argv.
- It records the running image in `.recuento-previous-image` (only if healthy) for `bash ./deploy.sh --rollback [tag]`, pinned to its registry digest and never as `:latest` (each deploy pushes the new build as `:latest`). A rollback pulls only when the image is not on the host. Restores (DEPLOYMENT.md) empty the `public` and `drizzle` schemas first and run `pg_restore --single-transaction` without `--clean`. A rollback never reverts migrations: keep migrations backwards compatible (add columns or tables; never rename or drop in the same release).
- In the remote script, test Compose services with `has_service`, never `docker compose config --services | grep -q`: under pipefail an early grep exit can fail the pipeline.
- **Image variable: `RECUENTO_IMAGE`, never a bare `IMAGE`.** Every compose file uses `${RECUENTO_IMAGE:-ghcr.io/creup-dev/recuento:latest}` and `deploy.sh` exports `RECUENTO_IMAGE`, so it can't collide with another project's image variable in a shared `.env`.

---

## Engineering Principles

### Import Aliases

- Use `@/` for app-layer imports (`app/**`).
- Use `~~/` for root/shared imports (`shared/**`).

### Keep Related Files Updated

When you change code, review related files (AGENTS.md, README.md, i18n messages, migrations) and update them in the same task.

### Validation at Boundaries

Validate at the HTTP boundary (request body, query, params). Trust internal service calls after validation.

### Avoid Security Regressions

- Never expose raw stack traces or DB errors in API responses.
- All admin mutations require auth via global middleware.

---

## Testing

- `pnpm test` runs Vitest; `pnpm verify` runs `nuxt prepare`, lint (no `--fix`), `prettier --check`, `nuxt typecheck`, `tsc -p tsconfig.scripts.json` (root configs except `nuxt.config.ts` and `i18n.config.ts`, `ops/`, `scripts/`, `tests/`) and the tests, and stops at the first failure. `deploy.sh` runs it before building; `DEPLOY_SKIP_VERIFY=1` skips it.
- Tests live in `tests/` (never next to the code: Nuxt and Nitro scan `app/` and `server/` for auto-imports and routes) and import modules directly, with no Nuxt runtime. Code under test must import what it uses (`h3`, `vue`, `drizzle-orm`); when logic sits behind auto-imports (a composable, a route handler), extract it into a pure module and test that.
- Mock `server/db` with `vi.mock`: tests never need PostgreSQL. Route handlers and migrations against a real database have no automated suite yet: check them by hand against a throwaway PostgreSQL before risky changes.
- `tests/helpers/h3.ts` runs handlers and middleware on a real h3 app whose error JSON matches Nitro production.
- A bug fix comes with a test that fails without it.

---

## Commit Guidelines

Follow Conventional Commits:

```
feat: add keyboard shortcuts for vote counting
fix: correct SSE reconnection on error
refactor: extract vote chart component
```

---

## Pull Request Checklist

- UI text uses i18n.
- Spanish remains default and fallback locale.
- Admin auth relies on global middleware path.
- Skeleton loaders and error states present for async sections.
- Accessibility verified (semantic HTML, keyboard nav, `alt` text).
- `pnpm verify` passes (lint, format, typechecks, tests); new logic has tests.
- If DB schema changed: migration generated and applied.
