import { defineEventHandler, getRouterParam, setResponseStatus } from 'h3'
import { apiError } from '#server-utils/apiErrors'
import { deleteEvent } from '#server-utils/eventMutations'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw apiError(400, 'requiredId')

  await deleteEvent(event, id)

  setResponseStatus(event, 204)
  return null
})
