import { defineEventHandler, getRouterParam } from 'h3'
import { apiError } from '#server-utils/apiErrors'
import { closeVote } from '#server-utils/voteLifecycle'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  const voteId = getRouterParam(event, 'voteId')
  if (!eventId || !voteId) throw apiError(400, 'requiredIds')

  return { data: await closeVote(event, eventId, voteId) }
})
