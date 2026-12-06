import { defineNitroPlugin } from 'nitropack/runtime'
import { broadcastSSEShutdown } from '#server-utils/sseManager'

export default defineNitroPlugin(() => {
  process.once('SIGTERM', broadcastSSEShutdown)
  process.once('SIGINT', broadcastSSEShutdown)
})
