import type { H3Event } from 'h3'
import { db } from '#db'
import { auditLog } from '#db/schema'
import { logError } from './logger'
import type { AdminSession } from './requireAuth'

interface AuditLogInput {
  action: string
  targetType: string
  targetId: string
  before?: unknown
  after?: unknown
}

/**
 * Records an admin mutation. Callers run it after the mutation has committed
 * (and often after it was broadcast), so it never throws: a failed insert is
 * logged and the request still reports the stored change.
 */
export async function writeAuditLog(event: H3Event, input: AuditLogInput) {
  const session = event.context.adminSession as AdminSession | undefined

  try {
    await db.insert(auditLog).values({
      actorEmail: session?.user.email ?? null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      before: input.before ?? null,
      after: input.after ?? null,
    })
  } catch (error) {
    // before/after can hold emails (admin access entries): log only the target.
    logError(
      'audit.write',
      error,
      { action: input.action, targetType: input.targetType, targetId: input.targetId },
      event
    )
  }
}
