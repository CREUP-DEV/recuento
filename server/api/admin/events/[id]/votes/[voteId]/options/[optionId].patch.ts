import { defineEventHandler, getRouterParam } from 'h3'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'
import { updateVoteOption } from '#server-utils/voteOptionMutations'
import { updateOptionSchema } from '#validation/options'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  const voteId = getRouterParam(event, 'voteId')
  const optionId = getRouterParam(event, 'optionId')
  if (!eventId || !optionId || !voteId) throw apiError(400, 'requiredIds')

  const data = await readValidatedJsonBody(event, updateOptionSchema)

  return { data: await updateVoteOption(event, { eventId, voteId, optionId }, data) }
})
