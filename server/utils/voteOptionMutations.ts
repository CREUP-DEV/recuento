import type { H3Event } from 'h3'
import type { z } from 'zod'
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm'
import { db } from '#db'
import { voteOptions, votes } from '#db/schema'
import {
  DEFAULT_OPTION_COLORS,
  VOTE_SHORTCUTS,
  countsByDefault,
  getVoteShortcut,
} from '~~/shared/constants/voteOptions'
import type {
  createOptionSchema,
  reorderOptionsSchema,
  updateOptionSchema,
} from '#validation/options'
import { requireOptionInAdminScope, requireVoteInAdminScope } from './adminVoteScope'
import { apiError } from './apiErrors'
import { writeAuditLog } from './auditLog'
import { isUniqueViolation } from './dbErrors'
import { pickDefined } from './pickDefined'
import { hasRecordedVotes } from './recordedVotes'
import { emitContentChanged } from './sseManager'
import { emitVoteCountUpdate } from './voteCountEmitter'

const SHORTCUT_UNIQUE_INDEX = 'idx_vote_options_shortcut_unique'

interface VoteRef {
  eventId: string
  voteId: string
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Locks the vote FOR SHARE until the transaction ends and checks it again
 * there: the lookup before the transaction holds no lock, so a concurrent
 * deleteEvent (or vote delete) or open could otherwise land in between. The
 * lock conflicts with both, which update the vote row.
 *
 * Structural changes (`requireClosed`) take FOR NO KEY UPDATE instead, so two
 * of them on one vote run one after the other: concurrent deletes or a delete
 * and a reorder would otherwise renumber the same option rows in different
 * orders and deadlock, and two creates would pick the same next order. They
 * only run on a closed vote, so no count or open waits behind them for long.
 *
 * `requireNoVotes` also refuses a closed vote that holds votes: its result is
 * already published, and the panel shows it read-only.
 */
async function lockVoteForOptionChange(
  tx: Transaction,
  { eventId, voteId }: VoteRef,
  { requireClosed, requireNoVotes }: { requireClosed: boolean; requireNoVotes: boolean }
) {
  const [locked] = await tx
    .select({ open: votes.open })
    .from(votes)
    .where(and(eq(votes.id, voteId), eq(votes.eventId, eventId), isNull(votes.deletedAt)))
    .for(requireClosed ? 'no key update' : 'share')
  if (!locked) throw apiError(404, 'voteNotFound')
  if (requireClosed && locked.open) throw apiError(409, 'optionChangeWhileOpen')
  if (requireNoVotes && (await hasRecordedVotes(tx, voteId))) {
    throw apiError(409, 'voteResultRecorded')
  }
}

/** Maps a lost race on the shortcut index to the same 409 as the pre-check. */
function rethrowShortcutConflict(error: unknown): never {
  if (isUniqueViolation(error, SHORTCUT_UNIQUE_INDEX)) {
    throw apiError(409, 'duplicateAccessShortcut')
  }
  throw error
}

export async function createVoteOption(
  event: H3Event,
  { eventId, voteId }: VoteRef,
  data: z.infer<typeof createOptionSchema>
) {
  const vote = await requireVoteInAdminScope(eventId, voteId)
  if (vote.open) throw apiError(409, 'optionChangeWhileOpen')

  const created = await db
    .transaction(async (tx) => {
      await lockVoteForOptionChange(
        tx,
        { eventId, voteId },
        { requireClosed: true, requireNoVotes: true }
      )

      const existingOptions = await tx
        .select({ id: voteOptions.id, order: voteOptions.order, shortcut: voteOptions.shortcut })
        .from(voteOptions)
        .where(and(eq(voteOptions.voteId, voteId), isNull(voteOptions.deletedAt)))

      if (data.shortcut && existingOptions.some((option) => option.shortcut === data.shortcut)) {
        throw apiError(409, 'duplicateAccessShortcut')
      }

      const nextOrder =
        existingOptions.reduce((maxOrder, option) => Math.max(maxOrder, option.order), -1) + 1
      const defaultColor = DEFAULT_OPTION_COLORS[nextOrder % DEFAULT_OPTION_COLORS.length]
      const fallbackShortcut =
        VOTE_SHORTCUTS.find(
          (shortcut) => !existingOptions.some((option) => option.shortcut === shortcut)
        ) ?? null

      const [inserted] = await tx
        .insert(voteOptions)
        .values({
          voteId,
          label: data.label,
          color: data.color ?? defaultColor,
          shortcut: data.shortcut ?? fallbackShortcut,
          order: nextOrder,
          canWin: data.canWin ?? countsByDefault(data.label),
        })
        .returning()

      return inserted
    })
    .catch(rethrowShortcutConflict)

  emitContentChanged({ type: 'content-changed', scope: 'options', eventId, voteId })
  if (created) {
    await writeAuditLog(event, {
      action: 'option.create',
      targetType: 'option',
      targetId: created.id,
      after: created,
    })
  }

  return created
}

export async function updateVoteOption(
  event: H3Event,
  { eventId, voteId, optionId }: VoteRef & { optionId: string },
  data: z.infer<typeof updateOptionSchema>
) {
  const vote = await requireVoteInAdminScope(eventId, voteId)
  const existing = await requireOptionInAdminScope(eventId, voteId, optionId)

  // Whether an option counts can still be corrected once the vote holds votes
  // (a blank option left counting); the rest of the option cannot change then.
  const changesOption =
    data.label !== undefined || data.color !== undefined || data.shortcut !== undefined
  const isStructuralChange = changesOption || data.canWin !== undefined

  if (vote.open && isStructuralChange) throw apiError(409, 'optionChangeWhileOpen')

  if (data.shortcut) {
    const [existingShortcut] = await db
      .select({ id: voteOptions.id })
      .from(voteOptions)
      .where(
        and(
          eq(voteOptions.voteId, voteId),
          eq(voteOptions.shortcut, data.shortcut),
          isNull(voteOptions.deletedAt),
          ne(voteOptions.id, optionId)
        )
      )
      .limit(1)

    if (existingShortcut) throw apiError(409, 'duplicateAccessShortcut')
  }

  const updateData = pickDefined(data, ['label', 'color', 'shortcut', 'canWin'])
  if (Object.keys(updateData).length === 0) throw apiError(400, 'missingUpdateFields')

  // The pre-check above runs outside any lock: a concurrent update can still
  // take the shortcut first, and then the unique index rejects this one.
  const [updated] = await db
    .transaction(async (tx) => {
      await lockVoteForOptionChange(
        tx,
        { eventId, voteId },
        { requireClosed: isStructuralChange, requireNoVotes: changesOption }
      )
      return tx
        .update(voteOptions)
        .set(updateData)
        .where(
          and(
            eq(voteOptions.id, optionId),
            eq(voteOptions.voteId, voteId),
            isNull(voteOptions.deletedAt)
          )
        )
        .returning()
    })
    .catch(rethrowShortcutConflict)

  if (!updated) throw apiError(404, 'optionNotFound')

  if (isStructuralChange) emitVoteCountUpdate(voteId)
  emitContentChanged({ type: 'content-changed', scope: 'options', eventId, voteId })

  await writeAuditLog(event, {
    action: 'option.update',
    targetType: 'option',
    targetId: optionId,
    before: existing,
    after: updated,
  })

  return updated
}

export async function reorderVoteOptions(
  event: H3Event,
  { eventId, voteId }: VoteRef,
  { orderedIds, colorOverrides }: z.infer<typeof reorderOptionsSchema>
) {
  const vote = await requireVoteInAdminScope(eventId, voteId)
  if (vote.open) throw apiError(409, 'optionChangeWhileOpen')

  const { before, after } = await db.transaction(async (tx) => {
    await lockVoteForOptionChange(
      tx,
      { eventId, voteId },
      { requireClosed: true, requireNoVotes: true }
    )

    const existingOptions = await tx
      .select({ id: voteOptions.id, order: voteOptions.order, color: voteOptions.color })
      .from(voteOptions)
      .where(and(eq(voteOptions.voteId, voteId), isNull(voteOptions.deletedAt)))
      .orderBy(asc(voteOptions.order))

    const existingIds = existingOptions.map((option) => option.id).sort()
    const nextIds = [...orderedIds].sort()

    const hasDuplicates = new Set(orderedIds).size !== orderedIds.length
    const sameSet =
      existingIds.length === nextIds.length &&
      existingIds.every((id, index) => id === nextIds[index])

    if (hasDuplicates || !sameSet) throw apiError(400, 'invalidOptionSet')

    // Move current orders out of the constrained range first so the final
    // reassignment cannot collide with the unique (vote_id, order) index.
    await tx.execute(
      sql`UPDATE vote_options
          SET "order" = "order" + ${orderedIds.length},
              shortcut = CASE
                WHEN shortcut IS NULL THEN NULL
                ELSE CONCAT('__tmp__', id)
              END,
              updated_at = now()
          WHERE vote_id = ${voteId} AND deleted_at IS NULL`
    )

    const orderCases = orderedIds.map((id, idx) => sql`WHEN ${id} THEN ${sql.raw(String(idx))}`)
    const shortcutCases = orderedIds.map((id, idx) => sql`WHEN ${id} THEN ${getVoteShortcut(idx)}`)
    await tx.execute(
      sql`UPDATE vote_options
          SET "order"  = CASE id ${sql.join(orderCases, sql` `)} END,
              shortcut = CASE id ${sql.join(shortcutCases, sql` `)} END,
              updated_at = now()
          WHERE vote_id = ${voteId} AND deleted_at IS NULL`
    )

    if (colorOverrides && Object.keys(colorOverrides).length > 0) {
      const colorCases = Object.entries(colorOverrides).map(
        ([id, color]) => sql`WHEN ${id} THEN ${color}`
      )
      await tx.execute(
        sql`UPDATE vote_options
            SET color = CASE id ${sql.join(colorCases, sql` `)} ELSE color END,
                updated_at = now()
            WHERE vote_id = ${voteId} AND deleted_at IS NULL`
      )
    }

    const reordered = await tx
      .select()
      .from(voteOptions)
      .where(and(eq(voteOptions.voteId, voteId), isNull(voteOptions.deletedAt)))
      .orderBy(asc(voteOptions.order))

    return { before: existingOptions, after: reordered }
  })

  emitVoteCountUpdate(voteId)
  emitContentChanged({ type: 'content-changed', scope: 'options', eventId, voteId })

  await writeAuditLog(event, {
    action: 'option.reorder',
    targetType: 'vote',
    targetId: voteId,
    before: before.map(({ id, order, color }) => ({ id, order, color })),
    after: after.map(({ id, order, color }) => ({ id, order, color })),
  })

  return after
}

/** Soft-deletes an option of a closed vote and renumbers the rest. */
export async function deleteVoteOption(
  event: H3Event,
  { eventId, voteId, optionId }: VoteRef & { optionId: string }
) {
  const vote = await requireVoteInAdminScope(eventId, voteId)
  await requireOptionInAdminScope(eventId, voteId, optionId)

  if (vote.open) throw apiError(409, 'optionChangeWhileOpen')

  const deleted = await db.transaction(async (tx) => {
    await lockVoteForOptionChange(
      tx,
      { eventId, voteId },
      { requireClosed: true, requireNoVotes: true }
    )

    const [removed] = await tx
      .update(voteOptions)
      .set({ deletedAt: new Date(), shortcut: null })
      .where(
        and(
          eq(voteOptions.id, optionId),
          eq(voteOptions.voteId, voteId),
          isNull(voteOptions.deletedAt)
        )
      )
      .returning()

    const remainingOptions = await tx
      .select({ id: voteOptions.id })
      .from(voteOptions)
      .where(and(eq(voteOptions.voteId, voteId), isNull(voteOptions.deletedAt)))
      .orderBy(asc(voteOptions.order))

    for (const [index, option] of remainingOptions.entries()) {
      await tx
        .update(voteOptions)
        .set({
          order: index,
          shortcut: getVoteShortcut(index),
        })
        .where(eq(voteOptions.id, option.id))
    }

    return removed
  })

  if (!deleted) throw apiError(404, 'optionNotFound')

  emitContentChanged({ type: 'content-changed', scope: 'options', eventId, voteId })
  await writeAuditLog(event, {
    action: 'option.delete',
    targetType: 'option',
    targetId: optionId,
    before: deleted,
  })
}
