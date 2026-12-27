import { defineEventHandler } from 'h3'
import { db } from '#db'
import { adminAccess } from '#db/schema'
import { adminAccessPublicColumns, normalizeAdminEmail } from '#server-utils/adminAccess'
import { writeAuditLog } from '#server-utils/auditLog'
import { createAdminAccessSchema } from '#validation/adminAccess'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'

export default defineEventHandler(async (event) => {
  const data = await readValidatedJsonBody(event, createAdminAccessSchema)
  const email = normalizeAdminEmail(data.email)

  const [created] = await db
    .insert(adminAccess)
    .values({ email, active: data.active })
    .onConflictDoNothing({ target: adminAccess.email })
    .returning(adminAccessPublicColumns)

  if (!created) {
    throw apiError(409, 'accessAlreadyExists')
  }

  await writeAuditLog(event, {
    action: 'admin_access.create',
    targetType: 'admin_access',
    targetId: created.id,
    after: created,
  })

  return { data: created }
})
