import { eq } from 'drizzle-orm'
import { defineEventHandler, getRouterParam } from 'h3'
import { db } from '#db'
import { votes } from '#db/schema'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'
import { pickDefined } from '#server-utils/pickDefined'
import { requireVoteInAdminScope } from '#server-utils/adminVoteScope'
import { emitContentChanged, emitVoteStatusChange } from '#server-utils/sseManager'
import { emitVoteCountUpdate } from '#server-utils/voteCountEmitter'
import { updateVoteSchema } from '#validation/votes'
import { generateVoteSlug, isVoteSlugConflict } from '#server-utils/slug'
import { writeAuditLog } from '#server-utils/auditLog'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  const voteId = getRouterParam(event, 'voteId')
  if (!eventId || !voteId) {
    throw apiError(400, 'requiredIds')
  }

  const currentVote = await requireVoteInAdminScope(eventId, voteId)

  const data = await readValidatedJsonBody(event, updateVoteSchema)

  if (currentVote.open && data.visible === false) {
    throw apiError(409, 'voteHiddenOpenBlocked')
  }

  if (currentVote.open && (data.minimumVotes !== undefined || data.maxWinners !== undefined)) {
    throw apiError(409, 'voteResultSettingsLocked')
  }

  const updateData = pickDefined(data, [
    'name',
    'slug',
    'visible',
    'minimumVotes',
    'maxWinners',
    'confettiEnabled',
  ])
  const renamedWithoutSlug =
    data.name && data.slug === undefined && data.name !== currentVote.name ? data.name : null

  if (Object.keys(updateData).length === 0) {
    throw apiError(400, 'missingUpdateFields')
  }

  // A transaction keeps the slug's advisory lock until the update commits.
  const [updated] = await db
    .transaction(async (tx) => {
      if (renamedWithoutSlug) {
        updateData.slug = await generateVoteSlug(renamedWithoutSlug, eventId, tx, voteId)
      }
      return tx.update(votes).set(updateData).where(eq(votes.id, voteId)).returning()
    })
    .catch((error: unknown) => {
      if (isVoteSlugConflict(error)) throw apiError(409, 'voteSlugTaken')
      throw error
    })

  if (!updated) {
    throw apiError(404, 'voteNotFound')
  }

  if (data.visible !== undefined) {
    emitVoteStatusChange({
      type: 'vote-status-change',
      voteId: updated.id,
      eventId,
      open: updated.open,
      visible: updated.visible,
      startedAt: updated.startedAt?.toISOString() ?? null,
      endedAt: updated.endedAt?.toISOString() ?? null,
    })
  }

  if (
    !updated.open &&
    (data.minimumVotes !== undefined ||
      data.maxWinners !== undefined ||
      data.confettiEnabled !== undefined)
  ) {
    emitVoteCountUpdate(voteId)
  }

  emitContentChanged({ type: 'content-changed', scope: 'vote', eventId, voteId })
  await writeAuditLog(event, {
    action: 'vote.update',
    targetType: 'vote',
    targetId: voteId,
    before: currentVote,
    after: updated,
  })

  return { data: updated }
})
