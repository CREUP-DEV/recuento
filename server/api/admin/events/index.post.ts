import { defineEventHandler } from 'h3'
import { readValidatedJsonBody } from '#server-utils/apiErrors'
import { createAdminEvent } from '#server-utils/eventMutations'
import { createEventSchema } from '#validation/events'

export default defineEventHandler(async (event) => {
  const data = await readValidatedJsonBody(event, createEventSchema)

  return { data: await createAdminEvent(event, data) }
})
