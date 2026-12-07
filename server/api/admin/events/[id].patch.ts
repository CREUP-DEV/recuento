import { defineEventHandler, getRouterParam } from 'h3'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'
import { requireEventInAdminScope } from '#server-utils/adminVoteScope'
import { updateEvent } from '#server-utils/eventMutations'
import { updateEventSchema } from '#validation/events'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw apiError(400, 'requiredId')

  // Looked up before the body: an unknown event answers 404 whatever it holds.
  const existing = await requireEventInAdminScope(id)
  const data = await readValidatedJsonBody(event, updateEventSchema)

  return { data: await updateEvent(event, existing, data) }
})
