import { defineEventHandler, getRouterParam } from 'h3'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'
import { requireVoteInAdminScope } from '#server-utils/adminVoteScope'
import { updateVote } from '#server-utils/voteMutations'
import { updateVoteSchema } from '#validation/votes'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  const voteId = getRouterParam(event, 'voteId')
  if (!eventId || !voteId) {
    throw apiError(400, 'requiredIds')
  }

  const currentVote = await requireVoteInAdminScope(eventId, voteId)
  const data = await readValidatedJsonBody(event, updateVoteSchema)

  return { data: await updateVote(event, eventId, currentVote, data) }
})
