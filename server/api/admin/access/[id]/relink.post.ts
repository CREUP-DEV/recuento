import { defineEventHandler, getRouterParam } from 'h3'
import { relinkAdminAccess } from '#server-utils/accountSessions'
import { apiError } from '#server-utils/apiErrors'
import { writeAuditLog } from '#server-utils/auditLog'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw apiError(400, 'requiredId')

  const relinked = await relinkAdminAccess(id)

  await writeAuditLog(event, {
    action: 'admin_access.relink',
    targetType: 'admin_access',
    targetId: id,
    after: relinked,
  })

  return { data: relinked }
})
