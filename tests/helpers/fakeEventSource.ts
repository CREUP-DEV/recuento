import { vi } from 'vitest'

// Browser stand-ins for the SSE client (makeSSEClient in
// app/composables/useSSEConnection.ts): an EventSource whose events the test
// fires by hand, and window/document targets that keep their listeners.

type Listener = (e: { data: string }) => void

export class FakeEventSource {
  /** Every source opened since the last `installFakeSSEBrowser()`, in order. */
  static instances: FakeEventSource[] = []

  listeners = new Map<string, Listener[]>()
  onerror: (() => void) | null = null
  closed = false
  constructor(public url: string) {
    FakeEventSource.instances.push(this)
  }
  addEventListener(name: string, fn: Listener) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn])
  }
  emit(name: string, data = '{}') {
    for (const fn of this.listeners.get(name) ?? []) fn({ data })
  }
  fail() {
    this.onerror?.()
  }
  close() {
    this.closed = true
  }
}

/** The source opened in position `index`; throws if there is none. */
export function fakeEventSource(index: number) {
  const found = FakeEventSource.instances[index]
  if (!found) throw new Error(`no EventSource #${index}`)
  return found
}

export type BrowserListener = (e?: { persisted?: boolean }) => void

/**
 * Mirrors EventTarget: adding the same function twice keeps one copy, and
 * removing needs the very function that was added, so a leaked listener
 * stays visible to the assertions.
 */
export class FakeTarget {
  listeners = new Map<string, Set<BrowserListener>>()
  addEventListener(name: string, fn: BrowserListener) {
    const set = this.listeners.get(name) ?? new Set()
    set.add(fn)
    this.listeners.set(name, set)
  }
  removeEventListener(name: string, fn: BrowserListener) {
    const set = this.listeners.get(name)
    if (!set) return
    set.delete(fn)
    if (set.size === 0) this.listeners.delete(name)
  }
  /** Event names with at least one listener, sorted. */
  names() {
    return [...this.listeners.keys()].sort()
  }
  count() {
    let total = 0
    for (const set of this.listeners.values()) total += set.size
    return total
  }
  /** The single listener for `name`; throws if there is none or several. */
  only(name: string) {
    const set = this.listeners.get(name)
    if (!set || set.size !== 1) {
      throw new Error(`expected one ${name} listener, found ${set?.size ?? 0}`)
    }
    const [fn] = set
    return fn!
  }
}

export class FakeDocument extends FakeTarget {
  visibilityState = 'visible'
}

/**
 * Empties the source registry and stubs `EventSource`, `window` and
 * `document` (the Vitest config unstubs globals after each test).
 */
export function installFakeSSEBrowser() {
  FakeEventSource.instances = []
  const windowStub = new FakeTarget()
  const documentStub = new FakeDocument()
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('window', windowStub)
  vi.stubGlobal('document', documentStub)
  return { windowStub, documentStub }
}
