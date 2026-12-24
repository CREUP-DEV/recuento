import { nextTick, reactive } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useCountEdit } from '@/composables/useCountEdit'

function setup() {
  const state = reactive({ option: { count: 10, version: 5 }, canEdit: true })
  const submit = vi.fn()
  const edit = useCountEdit({
    option: () => state.option,
    canEdit: () => state.canEdit,
    submit,
  })
  edit.startEditingCount()
  return { state, submit, edit }
}

describe('useCountEdit', () => {
  it('submits once for Enter and the blur that follows, with the version first seen', () => {
    const { state, submit, edit } = setup()
    edit.countInput.value = 20
    state.option = { count: 11, version: 6 }

    edit.confirmCount()
    edit.confirmCount()

    expect(submit).toHaveBeenCalledExactlyOnceWith(20, 5)
  })

  it('submits nothing for the blur after Escape', () => {
    const { submit, edit } = setup()
    edit.countInput.value = 20

    edit.cancelCountEdit()
    edit.confirmCount()

    expect(submit).not.toHaveBeenCalled()
  })

  it.each(['10', 11, '', -1, 1.5])(
    'submits nothing for %j: unchanged, already current or invalid',
    (typed) => {
      const { state, submit, edit } = setup()
      state.option = { count: 11, version: 6 }
      edit.countInput.value = typed

      edit.confirmCount()

      expect(submit).not.toHaveBeenCalled()
      expect(edit.isEditingCount.value).toBe(false)
    }
  )

  it('drops the edit when the count stops taking edits', async () => {
    const { state, submit, edit } = setup()
    edit.countInput.value = 20
    state.canEdit = false
    await nextTick()

    edit.confirmCount()

    expect(submit).not.toHaveBeenCalled()
  })
})
