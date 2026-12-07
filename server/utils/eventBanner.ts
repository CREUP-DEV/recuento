import { eq } from 'drizzle-orm'
import { db } from '#db'
import { events } from '#db/schema'
import { saveBannerImage } from './adminImageUpload'
import { deleteBannerFileIfUnused } from './bannerCleanup'
import { emitContentChanged } from './sseManager'

/**
 * Stores an uploaded banner for `eventRow` (an undeleted event), points the
 * event at it and deletes the file it replaces unless another event uses it.
 * Returns the stored path.
 */
export async function replaceEventBanner(
  eventRow: { id: string; banner: string | null },
  file: { data: Buffer; filename: string }
) {
  // Named by the event id, which never changes: a slug can pass to another
  // event, and two events must never share a stored file by accident.
  const storagePath = await saveBannerImage({
    data: file.data,
    filename: file.filename,
    prefix: `event-${eventRow.id}`,
  })

  try {
    await db.update(events).set({ banner: storagePath }).where(eq(events.id, eventRow.id))
  } catch (error) {
    // Nothing points at the new file, unless it is the current one again.
    if (storagePath !== eventRow.banner) await deleteBannerFileIfUnused(storagePath)
    throw error
  }

  // Same content gives the same name, which must stay.
  if (eventRow.banner && eventRow.banner !== storagePath) {
    await deleteBannerFileIfUnused(eventRow.banner)
  }

  emitContentChanged({ type: 'content-changed', scope: 'event', eventId: eventRow.id })

  return storagePath
}
