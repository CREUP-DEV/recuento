// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, ref, type App, type Ref } from 'vue'
import { useVoteKeyboard } from '@/composables/useVoteKeyboard'
import {
  isShortcutIgnoredAt,
  resolveShortcutAction,
  type KeyboardShortcutOption,
} from '@/utils/voteKeyboard'

const options: KeyboardShortcutOption[] = [
  { id: 'yes', shortcut: '1' },
  { id: 'no', shortcut: '2' },
  { id: 'letter', shortcut: 'A' },
  { id: 'named', shortcut: 'Enter' },
  { id: 'none', shortcut: null },
]

const both = { canUndo: true, canRedo: true }

function key(init: KeyboardEventInit & { key: string }) {
  return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('isShortcutIgnoredAt', () => {
  function mount(html: string) {
    document.body.innerHTML = html
  }

  it('lets plain elements and non-elements through', () => {
    mount('<main><button id="b">x</button><div id="d"><span id="s">t</span></div></main>')
    expect(isShortcutIgnoredAt(document.getElementById('b'))).toBe(false)
    expect(isShortcutIgnoredAt(document.getElementById('s'))).toBe(false)
    expect(isShortcutIgnoredAt(document.body)).toBe(false)
    expect(isShortcutIgnoredAt(null)).toBe(false)
    expect(isShortcutIgnoredAt(window)).toBe(false)
    expect(isShortcutIgnoredAt(document)).toBe(false)
  })

  it('ignores form fields, also nested deep inside other markup', () => {
    mount(`
      <form><fieldset><label>n <input id="i" type="number"></label></fieldset></form>
      <div><textarea id="t"></textarea></div>
      <section><div><select id="sel"><option>a</option></select></div></section>
    `)
    expect(isShortcutIgnoredAt(document.getElementById('i'))).toBe(true)
    expect(isShortcutIgnoredAt(document.getElementById('t'))).toBe(true)
    expect(isShortcutIgnoredAt(document.getElementById('sel'))).toBe(true)
  })

  it('ignores a contenteditable element', () => {
    mount('<div id="ce" contenteditable="true">edit me</div>')
    const el = document.getElementById('ce')!
    // The guard relies on isContentEditable: make sure the DOM reports it.
    expect(el.isContentEditable).toBe(true)
    expect(isShortcutIgnoredAt(el)).toBe(true)
  })

  it.each(['dialog', 'alertdialog', 'menu', 'listbox'])(
    'ignores anything inside [role=%s], at any depth',
    (role) => {
      mount(`
        <div role="${role}" id="c">
          <div><p><button id="inner">ok</button></p></div>
        </div>
        <button id="outside">out</button>
      `)
      expect(isShortcutIgnoredAt(document.getElementById('c'))).toBe(true)
      expect(isShortcutIgnoredAt(document.getElementById('inner'))).toBe(true)
      expect(isShortcutIgnoredAt(document.getElementById('outside'))).toBe(false)
    }
  )

  it('does not ignore other roles', () => {
    mount('<div role="region"><div role="tablist"><button id="b">x</button></div></div>')
    expect(isShortcutIgnoredAt(document.getElementById('b'))).toBe(false)
  })
})

describe('resolveShortcutAction', () => {
  it('maps a digit to its option', () => {
    expect(resolveShortcutAction(key({ key: '1' }), options, both)).toEqual({
      type: 'increment',
      optionId: 'yes',
    })
    expect(resolveShortcutAction(key({ key: '2' }), options, both)).toEqual({
      type: 'increment',
      optionId: 'no',
    })
  })

  it('matches single characters regardless of case', () => {
    expect(resolveShortcutAction(key({ key: 'a' }), options, both)).toEqual({
      type: 'increment',
      optionId: 'letter',
    })
    expect(resolveShortcutAction(key({ key: 'A', shiftKey: true }), options, both)).toEqual({
      type: 'increment',
      optionId: 'letter',
    })
  })

  it('matches named keys exactly, without changing their case', () => {
    expect(resolveShortcutAction(key({ key: 'Enter' }), options, both)).toEqual({
      type: 'increment',
      optionId: 'named',
    })
    expect(resolveShortcutAction(key({ key: 'Escape' }), options, both)).toBeNull()
    // A named key is not uppercased: "Enter" must not become "ENTER".
    const upper = [{ id: 'x', shortcut: 'ENTER' }]
    expect(resolveShortcutAction(key({ key: 'Enter' }), upper, both)).toBeNull()
  })

  it('returns null for a key no option uses', () => {
    expect(resolveShortcutAction(key({ key: '9' }), options, both)).toBeNull()
    expect(resolveShortcutAction(key({ key: 'b' }), options, both)).toBeNull()
    expect(resolveShortcutAction(key({ key: '1' }), [], both)).toBeNull()
  })

  it('ignores auto-repeat and IME composition', () => {
    expect(resolveShortcutAction(key({ key: '1', repeat: true }), options, both)).toBeNull()
    expect(resolveShortcutAction(key({ key: '1', isComposing: true }), options, both)).toBeNull()
    expect(resolveShortcutAction(key({ key: 'Backspace', repeat: true }), options, both)).toBeNull()
    expect(
      resolveShortcutAction(key({ key: 'Backspace', shiftKey: true, repeat: true }), options, both)
    ).toBeNull()
  })

  it.each(['ctrlKey', 'metaKey', 'altKey'] as const)('ignores keys pressed with %s', (mod) => {
    expect(resolveShortcutAction(key({ key: '1', [mod]: true }), options, both)).toBeNull()
    expect(resolveShortcutAction(key({ key: 'Backspace', [mod]: true }), options, both)).toBeNull()
  })

  it('maps Backspace to undo and Shift+Backspace to redo', () => {
    expect(resolveShortcutAction(key({ key: 'Backspace' }), options, both)).toEqual({
      type: 'undo',
    })
    expect(resolveShortcutAction(key({ key: 'Backspace', shiftKey: true }), options, both)).toEqual(
      { type: 'redo' }
    )
  })

  it('falls back to undo on Shift+Backspace when redo is unavailable', () => {
    expect(
      resolveShortcutAction(key({ key: 'Backspace', shiftKey: true }), options, {
        canUndo: true,
        canRedo: false,
      })
    ).toEqual({ type: 'undo' })
  })

  it('treats Backspace as a plain key when neither undo nor redo is available', () => {
    const none = { canUndo: false, canRedo: false }
    expect(resolveShortcutAction(key({ key: 'Backspace' }), options, none)).toBeNull()
    expect(
      resolveShortcutAction(key({ key: 'Backspace', shiftKey: true }), options, none)
    ).toBeNull()
    expect(
      resolveShortcutAction(key({ key: 'Backspace' }), [{ id: 'bs', shortcut: 'Backspace' }], none)
    ).toEqual({ type: 'increment', optionId: 'bs' })
  })
})

describe('useVoteKeyboard', () => {
  let app: App | null = null
  let host: HTMLElement
  let onIncrement: ReturnType<typeof vi.fn<(id: string) => void>>
  let onUndo: ReturnType<typeof vi.fn<() => string | null>>
  let onRedo: ReturnType<typeof vi.fn<() => string | null>>
  let isActive: Ref<boolean>
  let api: ReturnType<typeof useVoteKeyboard>

  function mountComposable(history: 'both' | 'undo' | 'none' = 'both') {
    const Comp = defineComponent({
      setup() {
        api =
          history === 'both'
            ? useVoteKeyboard(ref(options), onIncrement, isActive, onUndo, onRedo)
            : history === 'undo'
              ? useVoteKeyboard(ref(options), onIncrement, isActive, onUndo)
              : useVoteKeyboard(ref(options), onIncrement, isActive)
        return () => h('div')
      },
    })
    app = createApp(Comp)
    app.mount(host)
  }

  function press(init: KeyboardEventInit & { key: string }, target: EventTarget = document.body) {
    const event = key(init)
    target.dispatchEvent(event)
    return event
  }

  beforeEach(() => {
    vi.useFakeTimers()
    host = document.createElement('div')
    document.body.appendChild(host)
    onIncrement = vi.fn<(id: string) => void>()
    onUndo = vi.fn<() => string | null>(() => 'yes')
    onRedo = vi.fn<() => string | null>(() => 'no')
    isActive = ref(true)
  })

  afterEach(() => {
    app?.unmount()
    app = null
    vi.useRealTimers()
  })

  it('increments, prevents the default and flashes the option for 300 ms', () => {
    mountComposable()
    const event = press({ key: '2' })
    expect(onIncrement).toHaveBeenCalledExactlyOnceWith('no')
    expect(event.defaultPrevented).toBe(true)
    expect(api.flashingOptionId.value).toBe('no')
    vi.advanceTimersByTime(299)
    expect(api.flashingOptionId.value).toBe('no')
    vi.advanceTimersByTime(1)
    expect(api.flashingOptionId.value).toBeNull()
  })

  it('leaves unmatched keys alone and does not prevent their default', () => {
    mountComposable()
    const event = press({ key: 'x' })
    expect(event.defaultPrevented).toBe(false)
    expect(onIncrement).not.toHaveBeenCalled()
    expect(api.flashingOptionId.value).toBeNull()
  })

  it('does nothing while inactive', () => {
    mountComposable()
    isActive.value = false
    const event = press({ key: '1' })
    expect(event.defaultPrevented).toBe(false)
    expect(onIncrement).not.toHaveBeenCalled()
  })

  it('does nothing for a held key, a modifier or a key typed into a field or dialog', () => {
    mountComposable()
    document.body.insertAdjacentHTML(
      'beforeend',
      '<input id="field"><div role="dialog"><button id="in-dialog">ok</button></div>' +
        '<div id="ce" contenteditable="true"></div>'
    )
    const events = [
      press({ key: '1', repeat: true }),
      press({ key: '1', isComposing: true }),
      press({ key: '1', ctrlKey: true }),
      press({ key: 'Backspace', metaKey: true }),
      press({ key: '1' }, document.getElementById('field')!),
      press({ key: '1' }, document.getElementById('in-dialog')!),
      press({ key: 'Backspace' }, document.getElementById('ce')!),
    ]
    expect(events.map((e) => e.defaultPrevented)).toEqual(events.map(() => false))
    expect(onIncrement).not.toHaveBeenCalled()
    expect(onUndo).not.toHaveBeenCalled()
  })

  it('undoes on Backspace and flashes the returned option', () => {
    mountComposable()
    const event = press({ key: 'Backspace' })
    expect(event.defaultPrevented).toBe(true)
    expect(onUndo).toHaveBeenCalledOnce()
    expect(onRedo).not.toHaveBeenCalled()
    expect(api.flashingOptionId.value).toBe('yes')
  })

  it('redoes on Shift+Backspace and flashes the returned option', () => {
    mountComposable()
    const event = press({ key: 'Backspace', shiftKey: true })
    expect(event.defaultPrevented).toBe(true)
    expect(onRedo).toHaveBeenCalledOnce()
    expect(onUndo).not.toHaveBeenCalled()
    expect(api.flashingOptionId.value).toBe('no')
  })

  it('falls back to undo on Shift+Backspace when only onUndo is given', () => {
    mountComposable('undo')
    const event = press({ key: 'Backspace', shiftKey: true })
    expect(event.defaultPrevented).toBe(true)
    expect(onUndo).toHaveBeenCalledOnce()
    expect(api.flashingOptionId.value).toBe('yes')
  })

  it('restarts the 300 ms flash timer on a second press', () => {
    mountComposable()
    press({ key: '1' })
    vi.advanceTimersByTime(200)
    press({ key: '2' })
    vi.advanceTimersByTime(200)
    // The first timer must not clear the second flash early.
    expect(api.flashingOptionId.value).toBe('no')
    vi.advanceTimersByTime(99)
    expect(api.flashingOptionId.value).toBe('no')
    vi.advanceTimersByTime(1)
    expect(api.flashingOptionId.value).toBeNull()
  })

  it('prevents the default but does not flash when undo or redo has nothing to do', () => {
    onUndo.mockReturnValue(null)
    onRedo.mockReturnValue(null)
    mountComposable()
    press({ key: '1' })
    expect(api.flashingOptionId.value).toBe('yes')
    expect(press({ key: 'Backspace' }).defaultPrevented).toBe(true)
    expect(press({ key: 'Backspace', shiftKey: true }).defaultPrevented).toBe(true)
    expect(onUndo).toHaveBeenCalledOnce()
    expect(onRedo).toHaveBeenCalledOnce()
    // The earlier flash is untouched: nothing new flashed, and nothing cleared it.
    expect(api.flashingOptionId.value).toBe('yes')
    vi.advanceTimersByTime(300)
    expect(api.flashingOptionId.value).toBeNull()
  })

  it('leaves Backspace alone without undo and redo callbacks', () => {
    mountComposable('none')
    expect(press({ key: 'Backspace' }).defaultPrevented).toBe(false)
    expect(api.flashingOptionId.value).toBeNull()
  })

  it('stops listening once unmounted', () => {
    mountComposable()
    app!.unmount()
    app = null
    expect(press({ key: '1' }).defaultPrevented).toBe(false)
    expect(onIncrement).not.toHaveBeenCalled()
  })
})
