import { defineEventHandler, getRouterParam } from 'h3'
import { apiError } from '#server-utils/apiErrors'
import { changeOptionCount } from '#server-utils/voteCounting'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  const voteId = getRouterParam(event, 'voteId')
  const optionId = getRouterParam(event, 'optionId')
  if (!eventId || !optionId || !voteId) throw apiError(400, 'requiredIds')

  return { data: await changeOptionCount({ eventId, voteId, optionId }, 'decrement') }
})
