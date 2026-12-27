import { defineEventHandler, setHeader } from 'h3'
import { closeSessionsByGoogleSub } from '#server-utils/accountSessions'
import { readValidatedJsonBody } from '#server-utils/apiErrors'
import { writeAuditLog } from '#server-utils/auditLog'
import { assertServiceToken } from '#server-utils/serviceToken'
import { revokeSessionsSchema } from '#validation/internal'

// Called by the Intranet, server to server, to sign an account out of every
// CREUP app at once. The same contract in asambleas, web and recuento, hence
// the bare body: `{ matched }` says whether the account has a user here.
export default defineEventHandler(async (event) => {
  assertServiceToken(event)
  setHeader(event, 'cache-control', 'no-store')
  const { google_sub: googleSub } = await readValidatedJsonBody(event, revokeSessionsSchema)

  const userIds = await closeSessionsByGoogleSub(googleSub)
  for (const userId of userIds) {
    await writeAuditLog(event, {
      action: 'sessions.revoke',
      targetType: 'user',
      targetId: userId,
      after: { source: 'service' },
    })
  }

  return { matched: userIds.length > 0 }
})
