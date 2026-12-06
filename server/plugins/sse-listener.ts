import { defineNitroPlugin } from 'nitropack/runtime'
import { startSSEPostgresListener } from '#server-utils/sseManager'

export default defineNitroPlugin(() => {
  void startSSEPostgresListener()
})
