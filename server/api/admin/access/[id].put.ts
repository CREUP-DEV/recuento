import { defineEventHandler, getRouterParam } from 'h3'
import { eq } from 'drizzle-orm'
import { db } from '#db'
import { adminAccess } from '#db/schema'
import {
  adminAccessPublicColumns,
  assertAdminAccessCanBeRevoked,
  getAdminAccessForUpdate,
} from '#server-utils/adminAccess'
import { writeAuditLog } from '#server-utils/auditLog'
import { updateAdminAccessSchema } from '#validation/adminAccess'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw apiError(400, 'requiredId')

  const data = await readValidatedJsonBody(event, updateAdminAccessSchema)

  const { before, updated } = await db.transaction(async (tx) => {
    const entry = await getAdminAccessForUpdate(tx, id)
    if (!entry) throw apiError(404, 'accessNotFound')

    if (!data.active) {
      await assertAdminAccessCanBeRevoked(tx, entry)
    }

    const [row] = await tx
      .update(adminAccess)
      .set({ active: data.active })
      .where(eq(adminAccess.id, id))
      .returning(adminAccessPublicColumns)

    if (!row) throw apiError(500, 'accessUpdateFailed')

    return { before: entry, updated: row }
  })

  await writeAuditLog(event, {
    action: 'admin_access.update',
    targetType: 'admin_access',
    targetId: id,
    before,
    after: updated,
  })

  return { data: updated }
})
