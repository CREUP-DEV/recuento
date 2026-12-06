import { and, eq, isNull } from 'drizzle-orm'
import { defineEventHandler, getRouterParam, readMultipartFormData } from 'h3'
import { db } from '#db'
import { events } from '#db/schema'
import { saveBannerImage } from '#server-utils/adminImageUpload'
import { apiError } from '#server-utils/apiErrors'
import { deleteBannerFileIfUnused } from '#server-utils/bannerCleanup'
import { emitContentChanged } from '#server-utils/sseManager'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw apiError(400, 'requiredId')

  const [ev] = await db
    .select({ id: events.id, banner: events.banner })
    .from(events)
    .where(and(eq(events.id, id), isNull(events.deletedAt)))
    .limit(1)
  if (!ev) throw apiError(404, 'eventNotFound')

  const formData = await readMultipartFormData(event)
  if (!formData || formData.length === 0) {
    throw apiError(400, 'bannerMissingFile')
  }

  // The admin page sends the image as the 'file' part.
  const file = formData.find((part) => part.name === 'file')
  if (!file || !file.filename || !file.data) {
    throw apiError(400, 'bannerInvalidFile')
  }

  // Named by the event id, which never changes: a slug can pass to another
  // event, and two events must never share a stored file by accident.
  const storagePath = await saveBannerImage({
    data: file.data,
    filename: file.filename,
    prefix: `event-${ev.id}`,
  })

  try {
    await db.update(events).set({ banner: storagePath }).where(eq(events.id, id))
  } catch (error) {
    // Nothing points at the new file, unless it is the current one again.
    if (storagePath !== ev.banner) await deleteBannerFileIfUnused(storagePath)
    throw error
  }

  // Same content gives the same name, which must stay.
  if (ev.banner && ev.banner !== storagePath) {
    await deleteBannerFileIfUnused(ev.banner)
  }

  emitContentChanged({ type: 'content-changed', scope: 'event', eventId: id })

  return { data: { storagePath } }
})
