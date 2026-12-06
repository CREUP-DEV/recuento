import { defineEventHandler, getRequestHeader, setResponseHeader } from 'h3'
import { resolveRequestId } from '#server-utils/requestId'

export default defineEventHandler((event) => {
  const requestId = resolveRequestId(getRequestHeader(event, 'x-request-id'))

  event.context.requestId = requestId
  setResponseHeader(event, 'x-request-id', requestId)
})
