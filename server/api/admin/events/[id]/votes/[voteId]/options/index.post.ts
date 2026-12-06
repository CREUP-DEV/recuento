import { defineEventHandler, getRouterParam } from 'h3'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'
import { createVoteOption } from '#server-utils/voteOptionMutations'
import { createOptionSchema } from '#validation/options'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  const voteId = getRouterParam(event, 'voteId')
  if (!eventId || !voteId) throw apiError(400, 'requiredIds')

  const data = await readValidatedJsonBody(event, createOptionSchema)

  return { data: await createVoteOption(event, { eventId, voteId }, data) }
})
