import { and, eq, isNull, ne } from 'drizzle-orm'
import { db } from '#db'
import { voteOptions } from '#db/schema'
import { pickDefined } from '#server-utils/pickDefined'
import { requireOptionInAdminScope, requireVoteInAdminScope } from '#server-utils/adminVoteScope'
import { emitContentChanged } from '#server-utils/sseManager'
import { emitVoteCountUpdate } from '#server-utils/voteCountEmitter'
import { updateOptionSchema } from '#validation/options'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  const optionId = getRouterParam(event, 'optionId')
  const voteId = getRouterParam(event, 'voteId')
  if (!eventId || !optionId || !voteId) {
    throw apiError(400, 'requiredIds')
  }

  const data = await readValidatedJsonBody(event, updateOptionSchema)
  const vote = await requireVoteInAdminScope(eventId, voteId)
  await requireOptionInAdminScope(eventId, voteId, optionId)

  const isStructuralChange =
    data.label !== undefined ||
    data.color !== undefined ||
    data.shortcut !== undefined ||
    data.canWin !== undefined

  if (vote.open && isStructuralChange) {
    throw apiError(409, 'optionChangeWhileOpen')
  }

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

    if (existingShortcut) {
      throw apiError(409, 'duplicateAccessShortcut')
    }
  }

  const updateData = pickDefined(data, ['label', 'color', 'shortcut', 'canWin'])

  if (Object.keys(updateData).length === 0) {
    throw apiError(400, 'missingUpdateFields')
  }

  const [updated] = await db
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

  if (!updated) {
    throw apiError(404, 'optionNotFound')
  }

  if (isStructuralChange) {
    await emitVoteCountUpdate(voteId)
  }

  emitContentChanged({ type: 'content-changed', scope: 'options', eventId, voteId })

  return { data: updated }
})
