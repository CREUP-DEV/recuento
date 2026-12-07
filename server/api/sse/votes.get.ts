import { defineEventHandler } from 'h3'
import { openVotesSSEStream } from '#server-utils/sseStream'

export default defineEventHandler(openVotesSSEStream)
