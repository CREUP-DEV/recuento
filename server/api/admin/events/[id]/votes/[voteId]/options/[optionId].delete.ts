import { defineEventHandler, getRouterParam, setResponseStatus } from 'h3'
import { apiError } from '#server-utils/apiErrors'
import { deleteVoteOption } from '#server-utils/voteOptionMutations'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  const optionId = getRouterParam(event, 'optionId')
  const voteId = getRouterParam(event, 'voteId')
  if (!eventId || !optionId || !voteId) {
    throw apiError(400, 'requiredIds')
  }

  await deleteVoteOption(event, { eventId, voteId, optionId })

  setResponseStatus(event, 204)
  return null
})
