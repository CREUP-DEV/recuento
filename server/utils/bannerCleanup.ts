import { and, eq, isNull } from 'drizzle-orm'
import { db } from '#db'
import { events } from '#db/schema'
import { deleteBannerFile } from './bannerPaths'
import { logError } from './logger'

/**
 * Deletes a stored banner once no event (deleted ones aside) points at it, so
 * replacing or removing one event's banner never breaks another's. Run it
 * after the update that dropped the reference. Never throws: if the check
 * fails the file stays, since a leftover file costs only disk space.
 */
export async function deleteBannerFileIfUnused(publicPath: string): Promise<void> {
  try {
    const [inUse] = await db
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.banner, publicPath), isNull(events.deletedAt)))
      .limit(1)
    if (inUse) return
  } catch (error) {
    logError('banner.cleanup', error, { publicPath })
    return
  }

  await deleteBannerFile(publicPath)
}
