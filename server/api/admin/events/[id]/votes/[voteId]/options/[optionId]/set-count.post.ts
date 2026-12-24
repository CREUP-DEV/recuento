import { defineEventHandler, getRouterParam } from 'h3'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'
import { setOptionCount } from '#server-utils/voteCounting'
import { setCountSchema } from '#validation/options'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  const voteId = getRouterParam(event, 'voteId')
  const optionId = getRouterParam(event, 'optionId')
  if (!eventId || !optionId || !voteId) throw apiError(400, 'requiredIds')

  const { count, expectedVersion } = await readValidatedJsonBody(event, setCountSchema)

  return {
    data: await setOptionCount(event, { eventId, voteId, optionId }, count, expectedVersion),
  }
})
