import { defineEventHandler, getRouterParam, readMultipartFormData } from 'h3'
import { requireEventInAdminScope } from '#server-utils/adminVoteScope'
import { apiError } from '#server-utils/apiErrors'
import { replaceEventBanner } from '#server-utils/eventBanner'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw apiError(400, 'requiredId')

  const existing = await requireEventInAdminScope(id)

  const formData = await readMultipartFormData(event)
  if (!formData || formData.length === 0) {
    throw apiError(400, 'bannerMissingFile')
  }

  // The admin page sends the image as the 'file' part.
  const file = formData.find((part) => part.name === 'file')
  if (!file || !file.filename || !file.data) {
    throw apiError(400, 'bannerInvalidFile')
  }

  const storagePath = await replaceEventBanner(existing, {
    data: file.data,
    filename: file.filename,
  })

  return { data: { storagePath } }
})
