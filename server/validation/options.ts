import { z } from 'zod'
import { getDefaultApiErrorMessage } from '#server-utils/apiErrorMessages'

const shortcutField = z
  .string()
  .length(1, getDefaultApiErrorMessage('requiredShortcutSingleCharacter'))
  .nullable()
  .optional()

const HEX_COLOR_RE = /^#([0-9a-fA-F]{6})$/

const colorField = z
  .string()
  .length(7)
  .regex(HEX_COLOR_RE, getDefaultApiErrorMessage('invalidColor'))
  .nullable()
  .optional()

export const createOptionSchema = z.object({
  label: z.string().min(1).max(500),
  color: colorField,
  shortcut: shortcutField,
  canWin: z.boolean().optional().default(true),
})

// Counts change only through increment, decrement and set-count, which require
// an open vote. A count here would let a closed result be rewritten.
export const updateOptionSchema = z.object({
  label: z.string().min(1).max(500).optional(),
  color: colorField,
  shortcut: shortcutField,
  canWin: z.boolean().optional(),
})
