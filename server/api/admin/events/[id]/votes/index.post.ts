import { defineEventHandler, getRouterParam } from 'h3'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'
import { createVote, requireVoteParentEvent } from '#server-utils/voteMutations'
import { createVoteSchema } from '#validation/votes'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  if (!eventId) throw apiError(400, 'requiredEventId')

  await requireVoteParentEvent(eventId)
  const data = await readValidatedJsonBody(event, createVoteSchema)

  return { data: await createVote(event, eventId, data) }
})
