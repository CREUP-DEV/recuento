import { defineEventHandler } from 'h3'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { apiError, readValidatedJsonBody } from '~~/server/utils/apiErrors'
import { runHandler } from '../helpers/h3'

const schema = z.object({
  label: z.string().min(1),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/, 'invalidColor')
    .optional(),
})

const handler = defineEventHandler(async (event) => {
  const body = await readValidatedJsonBody(event, schema)
  return { data: body }
})

describe('readValidatedJsonBody', () => {
  it('returns the parsed body', async () => {
    const res = await runHandler(handler, { method: 'POST', body: { label: 'Sí' } })
    expect(res.status).toBe(200)
    expect(res.json).toEqual({ data: { label: 'Sí' } })
  })

  it('answers 400 with the first issue as the message key', async () => {
    const res = await runHandler(handler, {
      method: 'POST',
      body: { label: 'Sí', color: 'red' },
    })
    expect(res.status).toBe(400)
    expect(res.json).toMatchObject({
      message: 'invalidColor',
      data: { messageKey: 'invalidColor', fields: ['color'] },
    })
  })

  it('falls back to invalidRequestBody for issues without an API key', async () => {
    const res = await runHandler(handler, { method: 'POST', body: { label: 42 } })
    expect(res.status).toBe(400)
    expect(res.json).toMatchObject({
      message: 'invalidRequestBody',
      data: { messageKey: 'invalidRequestBody', fields: ['label'] },
    })
  })

  it('treats a missing or malformed body as invalid, never as a 500', async () => {
    const missing = await runHandler(handler, { method: 'POST' })
    expect(missing.status).toBe(400)
    const malformed = await runHandler(handler, {
      method: 'POST',
      body: '{"label":',
      headers: { 'content-type': 'application/json' },
    })
    expect(malformed.status).toBe(400)
  })
})

describe('apiError', () => {
  it('hides the details of an unhandled error, like Nitro', async () => {
    const res = await runHandler(
      defineEventHandler(() => {
        throw new Error('connect ECONNREFUSED 10.0.0.5:5432 password=secret')
      })
    )
    expect(res.status).toBe(500)
    expect(res.text).not.toContain('secret')
    expect(res.json).toMatchObject({ message: 'Server Error' })
  })

  it('sends the key as message and data.messageKey, with params and extra data', async () => {
    const res = await runHandler(
      defineEventHandler(() => {
        throw apiError(409, 'voteOpenConflict', {
          params: { name: 'Q1' },
          data: { openEventId: 'e1' },
        })
      })
    )
    expect(res.status).toBe(409)
    expect(res.json).toMatchObject({
      message: 'voteOpenConflict',
      data: { messageKey: 'voteOpenConflict', params: { name: 'Q1' }, openEventId: 'e1' },
    })
  })
})
