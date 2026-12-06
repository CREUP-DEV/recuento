import { defineEventHandler, getRouterParam } from 'h3'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'
import { reorderVoteOptions } from '#server-utils/voteOptionMutations'
import { reorderOptionsSchema } from '#validation/options'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  const voteId = getRouterParam(event, 'voteId')
  if (!eventId || !voteId) throw apiError(400, 'requiredIds')

  const data = await readValidatedJsonBody(event, reorderOptionsSchema)

  return { data: await reorderVoteOptions(event, { eventId, voteId }, data) }
})
