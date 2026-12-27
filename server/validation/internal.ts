import { z } from 'zod'

export const revokeSessionsSchema = z.object({
  google_sub: z.string().regex(/^[0-9]{1,64}$/),
})
