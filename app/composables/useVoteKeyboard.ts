export interface KeyboardShortcutOption {
  id: string
  shortcut: string | null
}

// Keys typed into a field, or pressed while a modal, menu or listbox has the
// focus, belong to that control: they must never count a vote behind it.
const SHORTCUT_IGNORED_CONTAINERS =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

function isShortcutIgnoredAt(target: EventTarget | null) {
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

export function useVoteKeyboard(
  options: Ref<KeyboardShortcutOption[]>,
  onIncrement: (optionId: string) => void,
  isActive: Ref<boolean>,
  onUndo?: () => string | null,
  onRedo?: () => string | null
) {
  const flashingOptionId = ref<string | null>(null)
  let flashTimeout: ReturnType<typeof setTimeout> | null = null

  function flashOption(optionId: string) {
    flashingOptionId.value = optionId

    if (flashTimeout) clearTimeout(flashTimeout)

    flashTimeout = setTimeout(() => {
      flashingOptionId.value = null
    }, 300)
  }

  function handleKeydown(e: KeyboardEvent) {
    if (!isActive.value) return
    // A held key auto-repeats keydown: each repeat would record another vote
    // (or undo another one). Only a fresh press counts.
    if (e.repeat || e.isComposing) return
    if (isShortcutIgnoredAt(e.target)) return
    if (e.ctrlKey || e.metaKey || e.altKey) return

    if (e.key === 'Backspace' && e.shiftKey && onRedo) {
      e.preventDefault()

      const optionId = onRedo()

      if (optionId) {
        flashOption(optionId)
      }

      return
    }

    if (e.key === 'Backspace' && onUndo) {
      e.preventDefault()

      const optionId = onUndo()

      if (optionId) {
        flashOption(optionId)
      }

      return
    }

    const pressedKey = e.key.length === 1 ? e.key.toUpperCase() : e.key
    const option = options.value.find((o) => o.shortcut === pressedKey)
    if (!option) return

    e.preventDefault()
    onIncrement(option.id)
    flashOption(option.id)
  }

  onMounted(() => window.addEventListener('keydown', handleKeydown))
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', handleKeydown)
    if (flashTimeout) clearTimeout(flashTimeout)
  })

  return { flashingOptionId, flashOption }
}
