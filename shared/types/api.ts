// Response shapes of the API routes, shared by the server and the app.
//
// The DTO types are derived from what the server builds (Drizzle rows and the
// builders in server/utils/publicDtos.ts) through `import type`, which is
// erased at runtime: nothing from server/ reaches the client bundle.
//
// Nuxt auto-imports shared/types, so every export here is a global in app/
// and server/: keep the names distinctive.

import type { events, voteOptions, votes } from '#db/schema'
import type { AdminAccessListItem, listAdminAccess } from '#server-utils/adminAccess'
import type { toPublicEvent, toPublicVote, toPublicVoteOption } from '#server-utils/publicDtos'
import type { changeOptionCount } from '#server-utils/voteCounting'
import type { closeVote, openVote } from '#server-utils/voteLifecycle'

/**
 * What a value becomes once it has gone through JSON: Dates travel as ISO
 * strings. Local on purpose: nitropack's `Serialize` only resolves through the
 * generated .nuxt paths, which tsconfig.scripts.json does not have.
 */
export type JsonSerialized<T> = T extends Date
  ? string
  : T extends readonly (infer Item)[]
    ? JsonSerialized<Item>[]
    : T extends object
      ? { [Key in keyof T]: JsonSerialized<T[Key]> }
      : T

// ─── Envelopes ───────────────────────────────────────────────────────────────

/** A single resource. */
export interface ApiResponse<T> {
  data: T
}

/** The meta every list carries. */
export interface ApiListMeta {
  total: number
}

/** A list of resources. */
export interface ApiListResponse<T, M = ApiListMeta> {
  data: T[]
  meta: M
}

// ─── Public API ──────────────────────────────────────────────────────────────

export type PublicEventDto = JsonSerialized<ReturnType<typeof toPublicEvent>>
export type PublicVoteOptionDto = JsonSerialized<ReturnType<typeof toPublicVoteOption>>
export type PublicVoteDto = JsonSerialized<ReturnType<typeof toPublicVote>>

/** GET /api/events/:id */
export type PublicEventWithVotesDto = PublicEventDto & { votes: PublicVoteDto[] }

/** GET /api/events/:eventId/votes/:voteId and GET /api/votes/active */
export type PublicVoteWithEventDto = PublicVoteDto & { event: PublicEventDto }

// ─── Admin API ───────────────────────────────────────────────────────────────

/** An event row as the admin routes return it. */
export type AdminEventDto = JsonSerialized<typeof events.$inferSelect>
/** A vote row as the admin routes return it. */
export type AdminVoteDto = JsonSerialized<typeof votes.$inferSelect>
/** A vote option row as the admin routes return it. */
export type AdminVoteOptionDto = JsonSerialized<typeof voteOptions.$inferSelect>

/**
 * POST .../options/:optionId/increment, /decrement and /set-count: the stored
 * option row, with the `count` and `version` the panel merges.
 */
export type AdminOptionCountDto = JsonSerialized<Awaited<ReturnType<typeof changeOptionCount>>>

/** POST .../votes/:voteId/open */
export type AdminVoteOpenedDto = JsonSerialized<Awaited<ReturnType<typeof openVote>>>
/** POST .../votes/:voteId/close: the vote row plus the winners and ties it closed with. */
export type AdminVoteClosedDto = JsonSerialized<Awaited<ReturnType<typeof closeVote>>>

/** GET /api/admin/events */
export type AdminEventListItemDto = AdminEventDto & { votesCount: number }

/** GET /api/admin/stats */
export interface AdminStatsDto {
  totalEvents: number
  activeEvents: number
  openVotes: number
}

/** GET /api/admin/access */
export type AdminAccessItemDto = JsonSerialized<AdminAccessListItem>

/** The meta of GET /api/admin/access: total, active and env-protected entries. */
export type AdminAccessSummaryDto = Awaited<ReturnType<typeof listAdminAccess>>['summary']

/**
 * GET /api/admin/session. Deliberately not wrapped in { data }: the admin
 * route middleware reads this bare shape.
 */
export interface AdminSessionResponse {
  authenticated: boolean
  envAdmin: boolean
}

// What the admin event page keeps of GET /api/admin/events/:id. Narrower than
// the rows: SSE count updates merge options without the other row fields, and
// `version` is missing on a server that does not version counts (an image
// rolled back while a tab was open).

export type AdminPanelVoteOption = Pick<
  AdminVoteOptionDto,
  'id' | 'label' | 'color' | 'count' | 'shortcut' | 'canWin'
> & { version?: number }

export type AdminPanelVote = Pick<
  AdminVoteDto,
  | 'id'
  | 'slug'
  | 'name'
  | 'open'
  | 'visible'
  | 'startedAt'
  | 'endedAt'
  | 'minimumVotes'
  | 'maxWinners'
  | 'confettiEnabled'
> & { options: AdminPanelVoteOption[] }

export type AdminPanelEvent = Pick<
  AdminEventDto,
  'id' | 'slug' | 'name' | 'banner' | 'startDate' | 'endDate'
> & { votes: AdminPanelVote[] }
