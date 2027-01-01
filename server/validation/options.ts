import { z } from 'zod'

// One key, so one UTF-16 unit, as `event.key` gives it. Zod's .length() counts code points since
// 4.6, which would let an emoji such as '😀' through.
const shortcutField = z
  .string()
  .refine((value) => value.length === 1, 'requiredShortcutSingleCharacter')
  .nullable()
  .optional()

export const HEX_COLOR_RE = /^#([0-9a-fA-F]{6})$/

const colorField = z.string().length(7).regex(HEX_COLOR_RE, 'invalidColor').nullable().optional()

// A vote never needs more options than this; the caps keep a request from
// carrying an unbounded list into one UPDATE.
export const MAX_OPTIONS_PER_REQUEST = 100
const optionIdField = z.string().min(1).max(64)

export const createOptionSchema = z.object({
  label: z.string().min(1).max(500),
  color: colorField,
  shortcut: shortcutField,
  // Left out, it depends on the label (countsByDefault).
  canWin: z.boolean().optional(),
})

// Counts change only through increment, decrement and set-count, which require
// an open vote. A count here would let a closed result be rewritten.
export const updateOptionSchema = z.object({
  label: z.string().min(1).max(500).optional(),
  color: colorField,
  shortcut: shortcutField,
  canWin: z.boolean().optional(),
})

export const reorderOptionsSchema = z.object({
  orderedIds: z.array(optionIdField).min(1).max(MAX_OPTIONS_PER_REQUEST),
  // Colors end up in style bindings, so only #rrggbb is accepted.
  colorOverrides: z
    .record(optionIdField, z.string().regex(HEX_COLOR_RE, 'invalidColor'))
    .refine((overrides) => Object.keys(overrides).length <= MAX_OPTIONS_PER_REQUEST)
    .optional(),
})

export const setCountSchema = z.object({
  count: z.number().int().min(0).max(999_999),
  // The option version the operator saw when they started editing.
  expectedVersion: z.number().int().min(0),
})
