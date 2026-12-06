import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import {
  isShortcutIgnoredAt,
  resolveShortcutAction,
  type KeyboardShortcutOption,
} from '@/utils/voteKeyboard'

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
    if (isShortcutIgnoredAt(e.target)) return

    const action = resolveShortcutAction(e, options.value, {
      canUndo: Boolean(onUndo),
      canRedo: Boolean(onRedo),
    })
    if (!action) return

    e.preventDefault()

    if (action.type === 'increment') {
      onIncrement(action.optionId)
      flashOption(action.optionId)
      return
    }

    const optionId = action.type === 'redo' ? onRedo?.() : onUndo?.()
    if (optionId) {
      flashOption(optionId)
    }
  }

  onMounted(() => window.addEventListener('keydown', handleKeydown))
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', handleKeydown)
    if (flashTimeout) clearTimeout(flashTimeout)
  })

  return { flashingOptionId, flashOption }
}
