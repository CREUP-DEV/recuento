// Pure keyboard-shortcut logic for vote counting, kept free of Nuxt
// auto-imports so it can be tested without the Nuxt runtime.

export interface KeyboardShortcutOption {
  id: string
  shortcut: string | null
}

export type VoteShortcutAction =
  | { type: 'increment'; optionId: string }
  | { type: 'undo' }
  | { type: 'redo' }

type ShortcutKeyEvent = Pick<
  KeyboardEvent,
  'key' | 'repeat' | 'isComposing' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
>

// Keys typed into a field, or pressed while a modal, menu or listbox has the
// focus, belong to that control: they must never count a vote behind it.
const SHORTCUT_IGNORED_CONTAINERS =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

export function isShortcutIgnoredAt(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  ) {
    return true
  }
  return target.closest(SHORTCUT_IGNORED_CONTAINERS) !== null
}

/**
 * Maps a keydown to the vote action it triggers, or null when it triggers
 * none. Does not look at the event target: check `isShortcutIgnoredAt` too.
 */
export function resolveShortcutAction(
  e: ShortcutKeyEvent,
  options: readonly KeyboardShortcutOption[],
  { canUndo, canRedo }: { canUndo: boolean; canRedo: boolean }
): VoteShortcutAction | null {
  // A held key auto-repeats keydown: each repeat would record another vote
  // (or undo another one). Only a fresh press counts.
  if (e.repeat || e.isComposing) return null
  if (e.ctrlKey || e.metaKey || e.altKey) return null

  if (e.key === 'Backspace' && e.shiftKey && canRedo) return { type: 'redo' }
  if (e.key === 'Backspace' && canUndo) return { type: 'undo' }

  const pressedKey = e.key.length === 1 ? e.key.toUpperCase() : e.key
  const option = options.find((o) => o.shortcut === pressedKey)
  return option ? { type: 'increment', optionId: option.id } : null
}
