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
- **Accessibility:** `@nuxt/a11y`
- **Database:** PostgreSQL + Drizzle ORM
- **Auth (admin):** `better-auth` (Google OAuth), backed by Drizzle
- **Real-time:** Server-Sent Events (SSE) via in-process EventEmitter, relayed through PostgreSQL LISTEN/NOTIFY
- **Fonts:** `@nuxt/fonts` with Raleway (body), Red Rose (headings, `font-heading`) and Fira Code (live figures, `font-mono`), listed in `nuxt.config.ts` `fonts.families`
- **Icons:** `@iconify-json/tabler`, plus a local `recuento` collection in `app/assets/icons` (the two flags, `i-recuento-flag-es` / `i-recuento-flag-gb`). Nuxt UI's default Lucide icons are remapped to Tabler in `app/app.config.ts`; `fallbackToApi` is off, so an icon that is not bundled renders blank (`tests/app/icons.test.ts` guards this)
- **Analytics:** `nuxt-umami`
- **Tests:** Vitest (plain, no Nuxt runtime) with happy-dom for DOM tests

---

## Repository Structure

```
app/
  components/       Vue components (AppHeader, EventCard, VoteChart, etc.)
  assets/icons/     Local icon collection `recuento` (flags)
  utils/            Client helpers (initials, voteKeyboard, localVoteState, eventDates, localeDates, fetchErrors, errorDescriptions, liveVoteState, activeVoteEvents, voteEventBus, delayedRefetch, voteRefetchGuard, voteAnnouncements, optionColorDefaults, countChangeOutcome, countRequestQueue, optionOrder); auto-imported, so export names must be distinctive
  composables/      Shared Vue composables (useAuth, useVoteEvents, useVoteStream, useLiveVotePage, useActiveVote, useAdminVoteCounts, etc.)
  pages/            Route pages (public: index, events/, [eventId]/, [eventId]/[voteId]/index + projector, local; admin: admin/)
  app.config.ts     Nuxt UI icon remap (Lucide → Tabler)
  layouts/          default.vue + admin.vue
  middleware/       admin-auth.global.ts
server/
  api/              Nitro route handlers (admin/** protected, public routes, SSE)
  handlers/         admin-auth.ts (global admin middleware)
  routes/           Non-API server routes (auth, health)
  utils/            All server helpers (auth, logger, sseManager, sseStream, voteCounting, voteLifecycle, eventMutations, voteMutations, voteOptionMutations, eventBanner, slug, dbErrors, bannerPaths, bannerCleanup, etc.)
  db/               schema.ts, index.ts (Drizzle client)
shared/
  utils/            config.ts, winnerCalculation.ts, votePresentation.ts, optionVersions.ts (mergeOptionsByVersion)
  types/            sseEvents.ts (SSE payloads), api.ts (response envelopes and DTO types, see Response Envelopes)
  constants/        locales.ts (LOCALE_DEFINITIONS, DEFAULT_LOCALE_CODE), time.ts (APP_TIME_ZONE), adminRoutes.ts, apiErrors.ts (API_ERROR_KEYS), voteOptions.ts
i18n/locales/       es.json, en.json
drizzle/            Migrations
ops/                migrate.mjs, start.mjs
scripts/            verify.mjs (the pre-deploy gate), build-ops.mjs (bundles ops/*.mjs into dist/ops for the image)
tests/              Vitest suites (tests/app, tests/server, tests/shared, tests/ops), helpers/h3.ts, helpers/fakeDb.ts, helpers/googleSignIn.ts and helpers/fakeEventSource.ts; `*.db.test.ts` need TEST_DATABASE_URL (an empty throwaway PostgreSQL database with "test" in its name) and are skipped without it
deploy/             Deployment templates (NGINX vhost and maintenance page)
docker-compose.production.example.yml
```

---

## Language & Content Rules

### Code vs UI Text

- **All code and code comments MUST be written in English**.

### UI i18n

- All public and admin user-facing text MUST go through Nuxt i18n.
- Supported locales: **`es`** (default, fallback) and **`en`** (en-GB, secondary). `LOCALE_DEFINITIONS` in `shared/constants/locales.ts` lists them: `nuxt.config.ts` (`i18n.locales` and the per-locale route rules), `useLocaleSwitcher` and `tests/i18n.test.ts` read it, and `i18n.config.ts` takes its `fallbackLocale` from `DEFAULT_LOCALE_CODE`. A new locale needs every one of these steps:
  1. An entry in `LOCALE_DEFINITIONS`.
  2. Its JSON file in `i18n/locales/` with every key.
  3. A `locales.<code>` name in every locale file.
  4. Its Nuxt UI locale (`@nuxt/ui/locale`) imported into the `nuxtUiLocales` maps of `app/app.vue` and `app/error.vue`; without it, Nuxt UI's own strings (calendar, toasts, close and aria labels) stay in Spanish.
  5. A flag SVG in `app/assets/icons` for its `flag` icon (`i-recuento-flag-<name>`); without it the flag renders blank.
- `tests/i18n.test.ts` checks that both locales have the same keys, placeholders and number of plural forms, that every literal key used in the code exists, and that no key is unused. A key built at runtime (``t(`prefix.${x}`)``) must be listed with the exact keys it can produce in `DYNAMIC_KEYS` there. Delete unused keys from both files.
- Dates are shown in `APP_TIME_ZONE` (`Europe/Madrid`, `shared/constants/time.ts`) through `useLocaleFormatting`, so SSR and the browser render the same day; ranges use `formatDateRange`. The PostgreSQL session zone is always `APP_TIME_ZONE` too; the process `TZ` only affects log timestamps.
- When locale-specific resource is missing, fall back to Spanish.

---

## Server/API Conventions

### Route Handler Size

`server/api/**` files should primarily: parse params, validate input (Zod), enforce auth if needed, call DB query, return JSON payload. If handler exceeds ~50 lines, extract to `server/utils/` (as `voteCounting.ts`, `voteLifecycle.ts`, `eventMutations.ts`, `voteMutations.ts`, `voteOptionMutations.ts` and `eventBanner.ts` do for the event and vote handlers).

### Response Envelopes

- Use `{ data }` for single resources and `{ data, meta }` for lists or paginated results.
- Every list carries at least `meta.total` (`/api/events`, `/api/admin/events`; `/api/admin/access` adds `active` and `env`).
- Deletes answer 204 with no body (`setResponseStatus(event, 204); return null`).
- `GET /api/admin/session` is a deliberate exception: it returns a bare `{ authenticated, envAdmin }`, which `app/middleware/admin-auth.global.ts` reads.
- Response DTO types live in `shared/types/api.ts` (`ApiResponse<T>`, `ApiListResponse<T, M>`, `*Dto`, `AdminPanel*`), derived with `import type` from the server builders (`publicDtos.ts` return types, Drizzle `$inferSelect` rows) and wrapped in `JsonSerialized<T>` (dates become strings). Type `$fetch`/`useFetch` with them instead of writing response interfaces by hand. Nuxt auto-imports `shared/types`, so keep the names distinctive and still import them explicitly. The count routes (increment, decrement, set-count) answer `AdminOptionCountDto`, open `AdminVoteOpenedDto` and close `AdminVoteClosedDto` (the vote row plus `winnerIds` and `tiedIds`), all derived from the `voteCounting.ts` / `voteLifecycle.ts` return types; `tests/shared/apiTypes.test.ts` pins them at the type level (checked by `tsc -p tsconfig.scripts.json`).

### Admin Auth

- `/api/admin/**` protected globally by `server/handlers/admin-auth.ts`, registered in `nuxt.config.ts` `serverHandlers` as `middleware: true` without a route; it matches `/api/admin` and `/api/admin/*` itself. Never give it `route: '/api/admin/**'`: Nitro mounts it with `h3App.use(route)`, which prefix-matches literally, so the middleware would silently never run. A plain prefix route such as `/api/admin` fails open too: h3 strips the prefix from `event.path`, so the path check never matches and every request goes through unchecked (`tests/server/adminAuthMiddleware.test.ts` covers both).
- The middleware also enforces the same-origin check for unsafe methods (`server/utils/adminRequestProtection.ts`). Behind NGINX it depends on `Host` and `X-Forwarded-Proto` being forwarded.
- `requireAuth(event)` returns the verified session inside handlers.
- Session cached on `event.context.adminSession`.
- An account is its Google `sub`, never its address. `checkAdminIdentity` (`server/utils/adminAccess.ts`) decides, in this order: the address is in `ADMIN_EMAILS` (comma/whitespace separated, the reserve way in, always grants); an active `admin_access` row is bound to the `sub` (`google_sub`), whose shown email then follows the account (an unbound row that already has the new address decides instead: inactive it refuses, active the two merge into it, so an account never keeps a second row that lets it in); an active row has the address and no `google_sub`, and binds to it. A row bound to another account never grants by address. Always pass it `loadAdminIdentity(userId)`, never `session.user.email`.
- `google_sub` never leaves the server: select `adminAccessPublicColumns` for responses and audit rows.
- «Relink» (`POST /api/admin/access/[id]/relink`, `relinkAdminAccess` in `server/utils/accountSessions.ts`) is for an account deleted and created again in Google: it deletes the users of that entry through better-auth's `internalAdapter` (nothing else references `users`) and empties `google_sub`.
- Sign-in itself is gated in `server/utils/auth.ts` through better-auth's `user.validateUserInfo` (`validateGoogleIdentity`, `server/utils/googleIdentity.ts`), which also refuses with `identity_conflict` an address another Google account holds here (an `ADMIN_EMAILS` one is relinked on the spot instead), and `databaseHooks.session.create.before`. `overrideUserInfoOnSignIn` depends on that guard: never keep the first without the second. New non-admin Google accounts get no user row, and no account without admin access (new or returning) gets a session. Rows created before this gate existed are not removed. Refusals land on `/admin/login?error=...` (`onAPIError.errorURL`). better-auth has no `callbacks.signIn` option.
- `requireAuth` reads the session with `disableCookieCache`, so a closed session ends at once.
- `POST /api/internal/sessions/revoke` (`{ google_sub }` → `{ matched }`) closes every session of an account for the Intranet. It is outside `/api/admin` and guarded by `assertServiceToken` (`SESSION_REVOKE_TOKEN`); NGINX answers 404 to `/api/internal/` from outside. The contract is the same in `asambleas` and `web`.
- `/api/admin/session` returns `{ authenticated, envAdmin }` and should remain `Cache-Control: no-store`.

### SSE (Server-Sent Events)

- Real-time updates use the in-process EventEmitter in `server/utils/sseManager.ts`, also relayed through PostgreSQL `LISTEN/NOTIFY` (channel `recuento_sse`, started by `server/plugins/sse-listener.ts`; an instance skips its own notifications). The listener uses its own `pg.Client` built from the pool's options, outside the pool, so each instance opens up to `DATABASE_MAX_CONNECTIONS + 1` connections. On `error`/`end` it logs once and reconnects with jittered backoff (1 s doubling to 30 s), never with two clients at once and never after shutdown started. Notifications from other instances sent while it is down are lost; local delivery keeps working.
- Admin vote mutations (increment, decrement, set-count, open, close) emit events after DB write.
- The SSE endpoint at `/api/sse/votes` pushes updates to connected clients. Its logic lives in `server/utils/sseStream.ts` (`openVotesSSEStream`); `server/api/sse/votes.get.ts` only wraps it. Order: client IP, take a slot with `trackSSEConnection` (429), headers, the `connected` frame, then pings. It takes no filter: every client gets every vote event and filters on its own side.
- Every 20 s the stream sends a named `ping` event, not an SSE comment: comments never reach page scripts. The client (`makeSSEClient` in `app/composables/useSSEConnection.ts`) treats 50 s without any event as a dead connection and reconnects. It also reconnects on `pageshow` from the back/forward cache and when a stale tab becomes visible, and on `online` after a random 0-2 s (so a room of phones does not reconnect in the same instant): that wait replaces any pending backoff, and a `connected` during it cancels it. Keep the client timeout above two ping intervals.
- One stream per tab: every page and composable listens through the shared bus (`useVoteEvents`, below); `tests/app/liveStreamSource.test.ts` keeps `new EventSource` in `makeSSEClient` and `makeSSEClient(` in `useVoteEvents.ts` only. Public pages, the projector and `/admin/events/[id]` hold one stream; other admin pages hold none. Navigation keeps the same stream.
- Events sent while a client was disconnected are lost: pages reload their data on every real `connected` (the first one included, which covers the gap between the SSR load and the subscription) and skip a replayed one (`isReplayedVoteConnection`), since their own load is newer. The gap guards (`liveVoteState`, `activeVoteEvents`) reload on replays too and never read `replay`.
- Slow consumers: after every write (event or ping), more than `SSE_MAX_BUFFERED_BYTES` (256 KiB) unsent destroys the response. NGINX does not buffer `/api/sse/`, so a phone that went to sleep would otherwise back up into Node's memory.
- Connection caps live in `sseManager.ts`: 500 per IP (a whole assembly room shares one NAT IP) and 3000 per process by default, configurable through `SSE_MAX_CONNECTIONS_PER_IP` and `SSE_MAX_CONNECTIONS` (positive integers, read once at startup; an empty or invalid value falls back to the default with an `sse.config` warning, an unset one silently). With one stream per tab, 500 per IP is about 500 tabs. Do everything that can throw before `trackSSEConnection`, and release the slot exactly once: on client close, response close, shutdown, a failed write, a slow-consumer drop, and at once for a client that was already gone before the stream opened.

### Rate Limiting

- nuxt-security keys its limiter on client IP plus the matched route rule. The global bucket is sized for a room behind one IP (12000 requests per 5 minutes).
- `/api/admin/**` (session-gated, one request per +1/-1) and `/api/sse/**` (bounded by the connection caps) run with `rateLimiter: false`. Public reads deliberately stay in the global bucket. Intervals must be numbers in milliseconds.

### Error Handling

- Throw `apiError(statusCode, key, { params?, data? })` (`server/utils/apiErrors.ts`), never plain errors. `key` is one of `API_ERROR_KEYS` (`shared/constants/apiErrors.ts`); it goes out as the message and as `data.messageKey`. The server never sends user-facing text: add the key to `shared/constants/apiErrors.ts` and its text to `apiErrors.*` in both `i18n/locales/*.json`.
- A PostgreSQL unique violation is matched by constraint name with `isUniqueViolation(error, constraint)` (`server/utils/dbErrors.ts`, which looks through drizzle's `cause` wrapper) and answered with a 409 key: duplicate slugs give `eventSlugTaken` / `voteSlugTaken`, duplicate shortcuts `duplicateAccessShortcut`. Slug regeneration runs inside the transaction that holds its advisory lock. Lock order is events, then the open-vote advisory lock, then votes, then options. A new vote locks its event row `FOR SHARE` inside its transaction, and option create, update, reorder and delete lock their vote `FOR NO KEY UPDATE` (404 `voteNotFound` if it was deleted, 409 `optionChangeWhileOpen` if it opened since the lookup), so structural changes on one vote run one at a time and cannot deadlock on the option rows they renumber. `deleteEvent` soft-deletes the event row, takes the open-vote advisory lock (`OPEN_VOTE_LOCK_KEY` in `voteLifecycle.ts`, so a vote opened at the same moment is closed and broadcast) and then soft-deletes its votes, all in one transaction. Event and vote PATCHes only update rows that are not deleted: losing the race with a delete answers 404.
- Event date validation (`server/validation/events.ts`) reads naive values as wall-clock time in `APP_TIME_ZONE` and values with an offset as instants; it never depends on the process TZ.
- nuxt-security's `xssValidator` is off: it rejected legitimate labels such as `A -> B` with a bare 400. Zod validates input and Vue escapes output.
- Read request bodies with `readValidatedJsonBody(event, schema)`: a failed validation answers 400 (a ZodError thrown from a handler becomes a 500). Zod messages in `server/validation/*` are API error keys, so the first one becomes the `messageKey`.
- `createError` with a plain internal message is only for responses no UI displays (the SSE connection cap's 429, `/health`).

### Audit Log

`writeAuditLog` records access, event, vote and option changes, including `vote.open`, `vote.close` (counts, `winnerIds` and `tiedIds`), `option.set_count` (before/after count), `option.create`, `option.update` and `option.reorder`. Increment and decrement are never audited. `writeAuditLog` never throws: a failed insert is logged as `audit.write` (action and target only, since `before`/`after` can hold emails) and never fails the request. An audit written after the change has committed (set-count, open, close) must not fail it: the change is already stored and broadcast, so an error would make the admin roll back or retry something that happened.

### Health Check

`GET /health` — runs `SELECT 1` with a 3 s timeout. Returns `{ status: 'ok' | 'error', timestamp, checks, pool }` with 200/503 and `Cache-Control: no-store`; past pool errors are informational and never fail the check. The pool stats do not include the SSE relay connection, and the relay state is not reported. Rejects requests with `X-Forwarded-For` header (404).

---

## Database & Drizzle

### Schema Conventions

- All tables use CUID2 as primary key (`text('id').primaryKey().$defaultFn(cuid)`).
- Timestamps use `timestamp(..., { withTimezone: true, mode: 'date' })`. Exception: `events.start_date`/`end_date` use `mode: 'string'`, so they reach the client as PostgreSQL text in the session zone, which `server/db/index.ts` always sets to `APP_TIME_ZONE` (`Europe/Madrid`) whatever the process `TZ`, and `toEventDateInput` can take the calendar day without a UTC shift.
- `updatedAt` uses `.$onUpdate(() => sql\`now()\`)`.
- Use `date(...)` only for true date-only values.

### Migration Workflow

1. Edit `server/db/schema.ts`.
2. `pnpm db:generate` — creates migration file under `drizzle/`.
3. `pnpm db:migrate` — applies migrations via the project runner with advisory locking.

Never edit existing migration files.

---

## Frontend Composables — Use These, Do Not Reinvent

### useVoteEvents

The tab's one vote stream (`app/composables/useVoteEvents.ts` over `createVoteEventBus` in `app/utils/voteEventBus.ts`, with `makeSSEClient` underneath). `useVoteEvents({ onEvent, onReconnect?, onConnectionChange? })` subscribes in `onMounted` only (so SSR and hydration agree and a caller can seed during setup) and unsubscribes on unmount; it returns `isConnected`, `connectionState` (`connecting` / `connected` / `reconnecting`), `reconnect` (restarts the shared stream: the retry button) and `spreadDelay(maxMs)`. Outside a component use `subscribeToVoteEvents`. The bus:

- Opens the stream on the first subscriber and closes it 1 s after the last one leaves, so vote page → projector (which changes layout) reuses it.
- Hands every subscriber the same parsed payload (read-only); a subscriber that throws is logged and does not stop the others.
- Gives a subscriber that joins while the stream is up a replayed `connected` carrying `{ replay: true }` (a microtask later); one that joins while connecting waits for the real one. `onReconnect` fires only on a real reconnection after that subscriber saw a connection.
- `spreadDelay(maxMs)` is this tab's fixed random share of `maxMs`. Public pages wait `spreadDelay(VOTE_REFETCH_SPREAD_MS)` (1 s) before event-triggered reloads, through `createDelayedRefetch` (`app/utils/delayedRefetch.ts`: one timer, requests merge while it is pending, a delay of 0 runs at once), so a room of phones does not send the same GET together. Admin pages never wait.

### useVoteStream

Real-time state of one vote, built on `useVoteEvents` and `createLiveVoteState` (`app/utils/liveVoteState.ts`). It exposes `open`, `settings` (minimumVotes, maxWinners, confettiEnabled), `details`, `options`, `beginSeed`, `seed`, `refetch` and `reconnect`. It listens to the unfiltered shared stream and drops other votes' events itself. A caller that reloads on its own (the retry after a failed first load in `useLiveVotePage`) takes a ticket with `beginSeed()` before the request and passes it to `seed(snapshot, ticket)`, so a push that lands while the request is in flight wins. Counts merge by version; the non-versioned fields go through `createVoteRefetchGuard` (`app/utils/voteRefetchGuard.ts`), so a refetch sent before a push never overwrites it. The first `connected` it sees (real or replayed) refetches at once, so an open or close that lands between the page's first fetch and the subscription is never lost; later connections, `vote-closed` and `content-changed` refetch after `spreadDelay(VOTE_REFETCH_SPREAD_MS)` unless the third argument is `{ refetchSpread: false }`, and `content-changed` for another event is ignored once the vote's event is known. When the vote id changes (a retry resolves a slug to the real id) it refetches; on unmount it drops a pending refetch and ignores later responses. Show its `connectionState` with `LiveConnectionStatus`, which only warns that results may be out of date once an outage lasts 8 s and then offers a retry button (`retry` event → `reconnect`).

### useLiveVotePage

Shared by the public vote page and the projector: first load, one `useVoteStream`, winners and threshold marks, the sr-only `role="status"` announcement (opened, closed, closed with winners or a tie; never per count change) and confetti on close (never with a tie). Throws 404 only when the request answered 404. Its third argument goes to `useVoteStream`: the projector passes `{ refetchSpread: false }`, since it is the one screen the room watches.

### useApiErrorMessage

`getApiErrorDescription(error)` returns the translated reason from `data.messageKey` (or `undefined`); `getApiErrorMessage(error, fallback)` falls back to `fallback`. `getApiErrorDetails(error)` reads the error's extra `data` fields; note a `$fetch` error nests them as `error.data.data`.

### useActiveVote

The vote open right now, shared by every consumer of the tab (`AppHeader`, `BackToLiveButton`, the home banner): a module-level sync (`createActiveVoteSync` in `app/utils/activeVoteEvents.ts`) on the shared bus, started by the first mounted consumer and stopped by the last. It returns `activeVote`, `isLoading`, `hasLoaded` and `refresh`. It loads `/api/votes/active` at mount (the only load when the server refuses the stream with 429) and again on the first `connected`; later connections and an opened vote reload after the spread delay. A close of the active vote clears it with no request (only one vote can be open), and the refetch guard drops any response sent before it. A close that arrives while a load is in flight and before the sync holds that vote is remembered, so that load cannot bring the closed vote back; with nothing loaded and no load in flight, a close retries the load. `content-changed` reloads only for the active vote or its event, or before the first successful load; counts and winners are not kept. A failed load keeps the last known active vote. `hasLoaded` turns true after a successful load and back to false when the last consumer unmounts: the home page shows its own SSR `useFetch` data until then.

### useAuth

Better Auth Vue client wrapper with `signInWithGoogle` and `signOut`.

### useLocaleFormatting

Locale-aware date and number formatting (`formatDate`, `formatDateShort`, `formatDateTime`, `formatDateTimeShort`, `formatDateRange`, `formatNumber`, `languageTag`), always in `APP_TIME_ZONE`. The pure functions live in `app/utils/localeDates.ts` (`parseApiDate` also reads PostgreSQL's `timestamptz` text form, which Safari rejects).

### useLastGoodData

Nuxt 4 resets a `useFetch` `data` to its default when a refresh fails. `useLastGoodData(data)` puts the last good payload back and leaves `error` set: use it on pages refreshed by SSE or after mutations.

### useLocaleSwitcher

Language switcher items built from `LOCALE_DEFINITIONS`, used by `AppHeader` and the admin layout.

### useConfetti

`launchConfetti()` fires the close celebration (`canvas-confetti`, loaded on first use). It does nothing on the server or with `prefers-reduced-motion: reduce`. `useLiveVotePage` calls it when the vote closes with winners, no tie and `confettiEnabled`.

### useListFlipAnimation

FLIP animation for reordered option lists: bind `listContainerRef` to the list, give each row `data-option-id`, and wrap the change in `animateLayoutChange(mutate)`. It measures the rows before and after and slides them from their old position (220 ms), with no animation under `prefers-reduced-motion: reduce`. Used by `AdminVotePanel`.

### useLocalVote

State of the offline counter on `/local`, kept in `localStorage` (`recuento-local-vote`) and validated on every read, other tabs' writes included, through `app/utils/localVoteState.ts` (invalid data falls back to the defaults): options, counts, undo/redo history, shortcuts, minimum votes and max winners. Counts change only while the vote is open; a reorder or a set count clears the history.

### useSocials

The CREUP social links (label through i18n, Tabler icon, URL) shown by `AppFooter`.

### Error and empty states

- Detail pages throw a 404 only when the request answered 404 (`isNotFoundFetchError` in `app/utils/fetchErrors.ts`); any other failure renders `ErrorState` with a retry. List pages and the dashboard show `ErrorState` instead of an empty state or zeros when nothing loaded.
- A page that throws on purpose uses `createError({ status, data: { messageKey: 'errors.<key>' } })`. `error.vue` and the `NuxtErrorBoundary` in `app.vue` describe errors through `describeAppError` (`app/utils/errorDescriptions.ts`) and never show `statusMessage` or `error.message`.

### Images and theme

- Logo and banners are plain `<img>` with `width` and `height`. `@nuxt/image` is not installed: its `NuxtImg` (also behind Nuxt UI's `UColorModeImage`) adds an inline `onerror` during SSR that the CSP blocks, and the module serves a public sharp-backed `/_ipx/**` resizer. `tests/app/publicImages.test.ts` keeps it out of `package.json` and `nuxt.config.ts` and those components out of `app/`. Decorative banners use `alt=""`.
- `--ui-success`, `--ui-warning` and `--ui-error` are the 700 shades in light mode and 400 in dark: use the semantic utilities (`text-success`, `ring-warning`) instead of fixed green or amber shades; `tests/app/statusColors.test.ts` fails on any fixed red, orange, amber, yellow, lime, green or emerald text shade in `app/`. Winner chips use `bg-warning/5 text-warning ring-1 ring-warning/25 ring-inset`. `html` sets `font-feature-settings: "lnum"`.
- Option text colour on its button is chosen by WCAG contrast ratio (`shared/utils/votePresentation.ts`). Options without a colour are coloured by index modulo the length of `DEFAULT_OPTION_COLORS`, so never reorder it. Appending still changes the default of colourless options at an index at or past the old length: going from 4 to 8 colours moved index 4 to 7 from the cycled green, red, yellow and blue to the new colours. Options created before that stored the old cycled colour, so the reset-colour button also treats that old cycled default as the default.

### Projector mode

`/<event>/<vote>/projector` (`app/pages/[eventId]/[voteId]/projector.vue`) is a full-screen view of one vote for the projected screen: no layout, viewport-scaled type, fullscreen (button or `F`; it needs `fullscreen: ['self']` in `security.headers.permissionsPolicy`, because nuxt-security's defaults send `fullscreen=()`, and the button renders only after mount and when `document.fullscreenEnabled` is not false), screen wake lock, and controls that fade after 3 s idle but stay keyboard-focusable (`Esc` goes back). The public vote page links to it. `[eventId]/[voteId]/index.vue` and `projector.vue` live in a folder: never add `[eventId]/[voteId].vue` back, or Nuxt nests the folder under it.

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
- Every count change bumps `vote_options.version`, which increment, decrement and set-count return and SSE `vote-count-update` carries. `useOptimisticCounts` (used by `useAdminVoteCounts`) keeps the highest-version count per option, so a late response or an older snapshot never moves a count back. While an option has requests in flight its number is frozen at the burst's start plus its clicks; once they settle, the newest confirmed count replaces it. This matters for hidden votes, which get no SSE count updates. A failed request rolls back only its own click and history entry and reloads the event; requests that settle after the vote was closed or reopened touch nothing.
- Counts change only through increment, decrement and set-count, which require an open vote. The only count `UPDATE` is `updateOptionCountIfOpen` in `server/utils/voteCounting.ts`: its `EXISTS` check takes `FOR SHARE OF votes`, so closing a vote waits for counts in flight and a count that starts after the close stores nothing, and it always bumps `version`. set-count also locks the option `FOR UPDATE` (after the vote, the same order) to audit the exact previous count. Its body needs `expectedVersion`, the option version shown when the edit started: if the count changed since it answers 409 `optionCountChanged` and stores nothing, and if the option already holds the requested count it returns the row without writing, broadcasting or auditing, whatever the version. Open and close live in `server/utils/voteLifecycle.ts`. Opening locks the event row `FOR SHARE` and checks again that it is visible, and the open `UPDATE` only matches a vote that is still closed, visible and not deleted: when another request opened it meanwhile it answers 409 `voteAlreadyOpen`, when it was hidden 409 `voteOpenBlockedByHiddenVote`, when it was deleted 404 `voteNotFound`, and losing a race on the single-open-vote unique index answers 409 `voteOpenConflict`. On open the counts go out through `emitVoteCountUpdate`, so `thresholdReached` is right when a vote is reopened. `emitVoteCountUpdate` is debounced and returns void: call it without `await`.
- Count requests carry no deduplication: `x-request-id` only correlates logs (`server/middleware/request-id.ts` keeps a client id only if it matches `^[A-Za-z0-9-]{8,64}$`). The old `idempotency_keys` table was dropped (migration `0007`) one release after its last writer, so a rollback to `f9dc4ac` or older would break +1/-1: restore the matching database dump instead.
- The admin event page merges every snapshot (reload or SSE) by option version (`mergeOptionsByVersion` in `shared/utils/optionVersions.ts`), so one that arrives late never moves a count back. Undo waits for the click it undoes and sends nothing if that click was not stored, or if a set-count on that option or an open/close happened meanwhile. That history and its undo gate live in `useCountHistory` (tested); `useAdminVoteCounts` keeps the requests, toasts and `useOptimisticCounts`, and `resolveCountChangeFollowUp` (`app/utils/countChangeOutcome.ts`, tested) decides what a settled request means (stored, failed, no answer, stale, skipped undo) and whether it reloads or toasts. Count requests time out after 10 s. The option PATCH never accepts `count`.
- Mobile counter buttons show the shortcut, or the initials of the option label from the 10th option on (`getOptionButtonText` in `app/utils/initials.ts`).
- Keyboard shortcuts: assign keys per option via the `shortcut` field. `useVoteKeyboard` ignores auto-repeat (`e.repeat`), IME composition, form fields, `contenteditable` and anything inside a dialog, menu or listbox. In the admin panel they only work while the vote's card is expanded.
- Hiding a vote (or changing its minimum or winner limit) only updates a vote that is still closed, and hiding an event checks for an open vote again after updating the event row, in the same transaction: with the locks of `openVote`, a hidden vote or event never ends up with an open vote.
- Winners and ties come from `calculateWinners` (`shared/utils/winnerCalculation.ts`). When more options than places left are level on votes, they go to `tiedIds` and none of them to `winnerIds`; without a minimum or a limit there is one place. With only a minimum, every option that reaches it wins. `VoteTie` shows the tie.
- A new option whose label is a blank, abstention or invalid one (`countsByDefault` in `shared/constants/voteOptions.ts`) is stored with `canWin` false unless the request sends it.
- A closed vote that holds votes is read-only on the server too: changing its minimum or limit, or adding, editing, reordering or deleting its options, answers 409 `voteResultRecorded` (`hasRecordedVotes`, asked under the vote's row lock). `canWin` is the exception: the panel corrects it with the results on screen, it is audited as `option.update` and the public pages recalculate. Counts are corrected by reopening the vote.
- Set final count via direct input (`useCountEdit`, tested): Enter or blur submits once, Escape cancels, and an unchanged number sends nothing. An option takes no edit while it has requests in flight, and a click right after a set count waits for it, so the panel's own clicks never cause a version conflict.
- Closing waits for the count changes in flight (`settleCounts`, from `app/utils/countRequestQueue.ts`, tested) with new ones paused, and leaves the vote open with a warning if one was not stored or got no answer.
- `AdminVotePanel` is one vote's card on `/admin/events/[id]`. It keeps the vote actions (open/close, visibility, delete), both option lists (the open vote's counters and the closed vote's draggable editor, whose `sortableOptions` vuedraggable reorders in place) and the keyboard. Counting lives in `useAdminVoteCounts`; the move helpers in `app/utils/optionOrder.ts` (tested). The pieces in `app/components/admin/` only render; the panel sends every request: `AdminVoteHeader`, `AdminVoteSetupSettings` and `AdminVoteAddOption` (both unmounted once the vote leaves setup, and Vue drops an emit from an unmounted component, so they reach the panel through its `save` and `add` props, and it keeps the accordion's `open`; `tests/app/adminTemplates.test.ts` keeps `$fetch` and `defineEmits` out of them), `AdminVoteShortcutHints`, `AdminVoteCounterBar` (the mobile bar, teleported to `body`; it reports its height so the card leaves room), `AdminVoteSettingsModal` and `AdminConfirmDeleteModal`.

### Banner Upload

- Max 5 MB, sent as the multipart part named `file`. The format is checked from the decoded content (sharp metadata: jpeg, png, gif, webp or AVIF), not the extension: an SVG renamed `.png` gets `bannerUnsupportedFormat`, a non-image `bannerInvalidFile`.
- Cropped (cover) to 1400×400 without enlargement, converted to WebP and stored as `event-<event id>-<first 12 hex of its SHA-256>.webp`. A file is written once (created exclusively): an existing name already holds that content and is never rewritten. After the DB update the replaced file is deleted only when no other non-deleted event references it (`deleteBannerFileIfUnused` in `server/utils/bannerCleanup.ts`, which keeps the file if the check fails). Older slug-based names are still served. `replaceEventBanner` (`server/utils/eventBanner.ts`) stores the file, updates the row, deletes the new file if the update fails and the replaced one once it succeeds. The event PATCH only accepts `banner: null`; new banners go through `POST .../banner`.
- Served by `server/routes/banners/[filename].ts`: 304 from `stat` alone, otherwise read with `readFile` (a read that fails after the `stat` answers 404 `bannerNotFound` without cache headers), `Cache-Control: public, max-age=31536000, immutable` (a stored name never gets new content). `server/utils/bannerPaths.ts` holds the sharp-free path helpers; `adminImageUpload.ts` loads sharp lazily (`cache(false)`, `concurrency(1)`), so serving banners never loads it.
- Stored in `public/banners/` by default.
- In production, persist banners via `APP_BANNERS_DIR` (for example `/app/data/banners`) mounted to the same container path.

---

## Deployment Conventions

- Production deploys are local build + registry push + remote `docker compose`; no CI pipeline is required.
- The runtime image ships no `node_modules`: only `/app/.output` (self-contained Nitro), `/app/ops` (bundled by `pnpm build:ops`) and `/app/drizzle`. Anything run inside the app container must be bundled through `scripts/build-ops.mjs` (add a new `ops/*.mjs` entry point there) or use only Node built-ins.
- `deploy.sh` expects Compose service names in `COMPOSE_APP_SERVICE` / `COMPOSE_POSTGRES_SERVICE`, not `container_name` values.
- `COMPOSE_POSTGRES_SERVICE` is optional when production uses an external PostgreSQL instance.
- Topology: the VPS runs a shared root Compose that provides PostgreSQL and an NGINX container owning TLS; there is no host NGINX. The vhost template (`deploy/nginx/recuento.production.example.conf`) resolves the app at run time through an `upstream` with `resolver 127.0.0.11` and `server recuento-app:3000 resolve` (nginx >= 1.27.3) and a `keepalive` pool, so NGINX starts even while the app is down and then serves the maintenance page (`deploy/nginx/maintenance.html`, static ES/EN) for 502/503/504, always as a 503 (`error_page ... =503`): a proxy or CDN in front (Cloudflare, for one) may replace an origin 502/504 with its own error page, but passes a 503 through.
- NGINX must forward `Host` and `X-Forwarded-Proto` (the admin same-origin check depends on them), set `X-Forwarded-For` to `$remote_addr`, send `Connection ""` upstream (no upgrade map), gzip JSON/JS/CSS/SVG but not `/api/sse/`, disable buffering for `/api/sse/`, and block `/health`.
- The default `COMPOSE_APP_SERVICE` is `recuento-app`, the example Compose service name (it used to be `app`, with the same `container_name: recuento-app`). Before the pull, backup and migrations (and before a rollback recreates anything), the remote script stops if a container already holds the app's `container_name` for another Compose service (`check_app_container_name`); DEPLOYMENT.md, "Actualizar desde el servicio `app`", gives the two ways out. Never suggest `up -d --remove-orphans`: on the shared root Compose it is a global `up`. The example sets memory/CPU limits and `NODE_OPTIONS=--max-old-space-size` at about 75 % of the memory limit; its `postgres` service is for standalone use only. PostgreSQL 18 volumes mount at `/var/lib/postgresql`, never `/var/lib/postgresql/data` (`tests/ops/composeExamples.test.ts`); DEPLOYMENT.md, "Volumen de PostgreSQL 18", says how to keep existing data before touching a volume.
- `deploy.sh` refuses a working tree that differs from `HEAD` (untracked files included, whatever `status.showUntrackedFiles` says: it runs `git status --porcelain --untracked-files=normal`; keep local notes in `.git/info/exclude`) unless `--allow-dirty`, which tags `<sha>-dirty-<UTC>` and never moves `:latest`. The build site URL must start with `https://`, checked on its own before verify.
- Before migrating (deploy) or recreating (rollback) it checks, in a throwaway container of the target image, that uid 1000 can write `APP_BANNERS_DIR`: a deploy stops with a `chown` hint, a rollback only warns.
- Its top-level code runs in `main()` behind a `BASH_SOURCE` guard, so sourcing the file only defines functions. `tests/ops/deployScript.test.ts` does that: it runs `check_clean_tree` in a throwaway repository and `remote_run` with `docker` and `ssh` replaced by bash functions (on Windows it looks for Git Bash, since a bare `bash` may be WSL's, and skips when none is found).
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
- Server: Nitro auto-imports are off (`nitro.imports.autoImport: false`), so every server file imports what it uses: h3 helpers from `'h3'`, `defineNitroPlugin` and other runtime helpers from `'nitropack/runtime'`, `apiError` / `readValidatedJsonBody` from `'#server-utils/apiErrors'`. An import that leaves its directory uses an alias (`#db`, `#db/schema`, `#server-utils/<module>`, `#validation/<module>`, `~~/shared/...`); relative imports only between files of the same directory. `#server-utils` and `#validation` have no index file. `server/db/schema.ts` stays alias-free because drizzle-kit loads it directly. The aliases are declared in `nitro.alias`, the top-level `alias` (the app tsconfig typechecks handlers through typed `$fetch` routes) and `vitest.config.ts`; `tests/server/serverImportStyle.test.ts` checks they agree and that the rules hold. `server/utils` still feeds the `#imports` virtual module, so no export there may reuse an h3 helper name (it would replace the helper there; the event creation util is `createAdminEvent`, not `createEvent`); the same test checks it.
- `app/app.config.ts` is bundled into the server too: keep it a plain object (`satisfies AppConfigInput`), never a bare `defineAppConfig(...)` call, which would crash the built server at boot.

### Keep Related Files Updated

When you change code, review related files (AGENTS.md, README.md, i18n messages, migrations) and update them in the same task.

### Validation at Boundaries

Validate at the HTTP boundary (request body, query, params). Trust internal service calls after validation.

### Avoid Security Regressions

- Never expose raw stack traces or DB errors in API responses.
- All admin mutations require auth via global middleware.

---

## Testing

- `pnpm test` runs Vitest; `pnpm verify` runs `nuxt prepare`, lint (no `--fix`), `oxfmt --check` (single-threaded: multi-threaded, oxfmt 0.81 with Tailwind sorting segfaults now and then on Windows), `nuxt typecheck`, `tsc -p tsconfig.scripts.json` (root configs except `nuxt.config.ts` and `i18n.config.ts`, `ops/`, `scripts/`, `tests/`) and the tests, and stops at the first failure. `deploy.sh` runs it before building; `DEPLOY_SKIP_VERIFY=1` skips it.
- Tests live in `tests/` (never next to the code: Nuxt and Nitro scan `app/` and `server/` for auto-imports and routes) and import modules directly, with no Nuxt runtime. Code under test must import what it uses (`h3`, `vue`, `drizzle-orm`). Server handlers and utils import everything explicitly, so tests import them directly; when app logic sits behind Nuxt auto-imports (a composable), extract it into a pure module and test that.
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
