// @vitest-environment happy-dom
import { useLocalStorage } from '@vueuse/core'
import { computed, effectScope, nextTick, type ComputedRef, type EffectScope, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_VOTE_STATE_VERSION,
  createLocalVoteDefaultState,
  createLocalVoteStateSerializer,
  parseLocalVoteState,
  type LocalVoteState,
} from '~~/app/utils/localVoteState'

const DEFAULT_NAME = 'Votación'
const STORAGE_KEY = 'recuento-local-vote'

function option(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    label: `Option ${id}`,
    color: '#86efac',
    count: 0,
    shortcut: null,
    canWin: true,
    ...overrides,
  }
}

function parse(raw: unknown) {
  return parseLocalVoteState(raw, DEFAULT_NAME)
}

const validState: LocalVoteState = {
  version: LOCAL_VOTE_STATE_VERSION,
  name: 'Elección de presidencia',
  open: true,
  options: [
    { id: 'a', label: 'A favor', color: '#86efac', count: 3, shortcut: '1', canWin: true },
    { id: 'b', label: 'En contra', color: null, count: 1, shortcut: '2', canWin: false },
    { id: 'c', label: 'Abstención', color: '#fde68a', count: 0, shortcut: '3', canWin: true },
  ],
  history: ['a', 'b', 'a', 'a'],
  redoHistory: ['c'],
  minimumVotes: 2,
  maxWinners: 1,
}

describe('parseLocalVoteState', () => {
  it('keeps a valid state unchanged', () => {
    const raw = structuredClone(validState)
    expect(parse(raw)).toEqual(validState)
    // A JSON round trip (what localStorage stores) changes nothing either.
    expect(parse(JSON.parse(JSON.stringify(validState)))).toEqual(validState)
  })

  it('returns a copy that does not share arrays or options with the input', () => {
    const raw = structuredClone(validState)
    const parsed = parse(raw)

    parsed.options[0]!.count = 99
    parsed.history.push('c')

    expect(raw.options[0]!.count).toBe(3)
    expect(raw.history).toEqual(['a', 'b', 'a', 'a'])
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', '{"name":"x"}'],
    ['a number', 42],
    ['a boolean', true],
    ['an array', [option('a')]],
    ['a function', () => validState],
  ])('falls back to the default state for %s', (_label, raw) => {
    expect(parse(raw)).toEqual(createLocalVoteDefaultState(DEFAULT_NAME))
  })

  it('builds the default state with the given name', () => {
    expect(createLocalVoteDefaultState('Local')).toEqual({
      version: LOCAL_VOTE_STATE_VERSION,
      name: 'Local',
      open: false,
      options: [],
      history: [],
      redoHistory: [],
      minimumVotes: null,
      maxWinners: null,
    })
  })

  it('fills the defaults in for an empty object', () => {
    expect(parse({})).toEqual(createLocalVoteDefaultState(DEFAULT_NAME))
  })

  describe('options', () => {
    it('drops options that are not objects instead of throwing', () => {
      const parsed = parse({
        options: [null, undefined, 'a', 7, true, ['a'], option('a', { count: 2 })],
      })

      expect(parsed.options.map((o) => o.id)).toEqual(['a'])
      expect(parsed.options[0]!.count).toBe(2)
    })

    it.each([
      ['no id', { id: undefined }],
      ['a numeric id', { id: 1 }],
      ['an empty id', { id: '' }],
      ['no label', { label: undefined }],
      ['a numeric label', { label: 5 }],
      ['a null label', { label: null }],
    ])('drops an option with %s', (_label, overrides) => {
      const parsed = parse({ options: [option('x', overrides), option('ok')] })
      expect(parsed.options.map((o) => o.id)).toEqual(['ok'])
    })

    it.each([
      ['missing', undefined],
      ['a string', '5'],
      ['null', null],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['negative', -1],
    ])('drops an option whose count is %s', (_label, count) => {
      const parsed = parse({ options: [option('x', { count }), option('ok', { count: 4 })] })

      expect(parsed.options.map((o) => o.id)).toEqual(['ok'])
      // A string count would have turned the total into string concatenation.
      expect(parsed.options.reduce((sum, o) => sum + o.count, 0)).toBe(4)
    })

    it('keeps zero counts', () => {
      expect(parse({ options: [option('a', { count: 0 })] }).options).toHaveLength(1)
    })

    it('keeps the first of several options with the same id', () => {
      const parsed = parse({
        options: [
          option('a', { label: 'First', count: 1 }),
          option('b'),
          option('a', { label: 'Second', count: 50 }),
        ],
        history: ['a', 'b', 'a'],
      })

      expect(parsed.options.map((o) => [o.id, o.label, o.count])).toEqual([
        ['a', 'First', 1],
        ['b', 'Option b', 0],
      ])
      expect(parsed.history).toEqual(['a', 'b', 'a'])
    })

    it('sets a non-string color to null and keeps string colors', () => {
      const parsed = parse({
        options: [
          option('a', { color: 123 }),
          option('b', { color: undefined }),
          option('c', { color: null }),
          option('d', { color: '#fca5a5' }),
        ],
      })

      expect(parsed.options.map((o) => o.color)).toEqual([null, null, null, '#fca5a5'])
    })

    it('defaults canWin to true unless it is a boolean', () => {
      const parsed = parse({
        options: [
          option('a', { canWin: undefined }),
          option('b', { canWin: 'false' }),
          option('c', { canWin: false }),
          option('d', { canWin: true }),
        ],
      })

      expect(parsed.options.map((o) => o.canWin)).toEqual([true, true, false, true])
    })

    it('drops unknown option fields', () => {
      const parsed = parse({ options: [option('a', { extra: 'x', version: 3 })] })
      expect(Object.keys(parsed.options[0]!).sort()).toEqual(
        ['canWin', 'color', 'count', 'id', 'label', 'shortcut'].sort()
      )
    })

    it('reassigns shortcuts by position after dropping corrupt options', () => {
      const raw = Array.from({ length: 11 }, (_, i) => option(`o${i}`, { shortcut: 'z' }))
      raw.splice(1, 0, { id: 'bad' } as never)

      const parsed = parse({ options: raw })

      expect(parsed.options.map((o) => o.shortcut)).toEqual([
        '1',
        '2',
        '3',
        '4',
        '5',
        '6',
        '7',
        '8',
        '9',
        null,
        null,
      ])
    })

    it('treats a non-array options value as no options', () => {
      expect(parse({ options: { a: option('a') } }).options).toEqual([])
      expect(parse({ options: 'a' }).options).toEqual([])
    })
  })

  describe('history and redoHistory', () => {
    it.each(['history', 'redoHistory'] as const)(
      'keeps only string ids of kept options in %s, in order',
      (field) => {
        const parsed = parse({
          options: [option('a'), option('b'), { id: 'gone', label: 'x', count: -1 }],
          [field]: ['a', 1, null, 'gone', 'missing', { id: 'a' }, ['b'], 'b', 'a'],
        })

        expect(parsed[field]).toEqual(['a', 'b', 'a'])
      }
    )

    it('treats a non-array history as empty', () => {
      const parsed = parse({ options: [option('a')], history: 'a', redoHistory: { 0: 'a' } })

      expect(parsed.history).toEqual([])
      expect(parsed.redoHistory).toEqual([])
    })
  })

  describe('scalar fields', () => {
    it.each([
      ['a string', 'true'],
      ['a number', 1],
      ['null', null],
    ])('uses the default open flag when open is %s', (_label, open) => {
      expect(parse({ open }).open).toBe(false)
    })

    it('keeps a boolean open flag', () => {
      expect(parse({ open: true }).open).toBe(true)
      expect(parse({ open: false }).open).toBe(false)
    })

    it.each([
      ['a string', '3'],
      ['zero', 0],
      ['negative', -2],
      ['a fraction', 1.5],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['null', null],
      ['an object', { value: 3 }],
    ])('sets minimumVotes and maxWinners to null when they are %s', (_label, value) => {
      const parsed = parse({ minimumVotes: value, maxWinners: value })

      expect(parsed.minimumVotes).toBeNull()
      expect(parsed.maxWinners).toBeNull()
    })

    it('keeps positive whole minimumVotes and maxWinners', () => {
      const parsed = parse({ minimumVotes: 1, maxWinners: 12 })

      expect(parsed.minimumVotes).toBe(1)
      expect(parsed.maxWinners).toBe(12)
    })

    it.each(['Votación local', 'Votación temporal', 'Temporary vote'])(
      'replaces the legacy default name %j',
      (name) => {
        expect(parse({ name }).name).toBe(DEFAULT_NAME)
      }
    )

    it.each([
      ['empty', ''],
      ['a number', 5],
      ['null', null],
      ['an object', { es: 'Votación' }],
    ])('uses the default name when the stored name is %s', (_label, name) => {
      expect(parse({ name }).name).toBe(DEFAULT_NAME)
    })

    it('keeps a custom name', () => {
      expect(parse({ name: 'Asamblea general' }).name).toBe('Asamblea general')
    })

    it('always writes the current version', () => {
      expect(parse({ version: 1 }).version).toBe(LOCAL_VOTE_STATE_VERSION)
      expect(parse({ version: 'x' }).version).toBe(LOCAL_VOTE_STATE_VERSION)
    })
  })

  it('never throws, even when reading the value throws', () => {
    const throwingGetter = Object.defineProperty({}, 'options', {
      enumerable: true,
      get() {
        throw new Error('boom')
      },
    })
    const throwingProxy = new Proxy(
      {},
      {
        get() {
          throw new Error('boom')
        },
      }
    )
    const throwingOption = { options: [throwingGetter] }

    for (const raw of [throwingGetter, throwingProxy, throwingOption]) {
      expect(() => parse(raw)).not.toThrow()
      expect(parse(raw)).toEqual(createLocalVoteDefaultState(DEFAULT_NAME))
    }
  })
})

describe('createLocalVoteStateSerializer', () => {
  const serializer = createLocalVoteStateSerializer(DEFAULT_NAME)

  it.each([
    ['invalid JSON', 'not json'],
    ['truncated JSON', '{"options":[{"id":"a"'],
    ['an empty string', ''],
    ['JSON null', 'null'],
    ['a JSON array', '[1,2]'],
    ['a JSON string', '"text"'],
  ])('reads %s as the default state', (_label, raw) => {
    expect(serializer.read(raw)).toEqual(createLocalVoteDefaultState(DEFAULT_NAME))
  })

  it('sanitises what it reads', () => {
    const parsed = serializer.read(
      JSON.stringify({ ...validState, options: [null, ...validState.options] })
    )
    expect(parsed).toEqual(validState)
  })

  it('writes JSON that reads back to the same state', () => {
    const written = serializer.write(validState)

    expect(JSON.parse(written)).toEqual(validState)
    expect(serializer.read(written)).toEqual(validState)
  })
})

describe('useLocalStorage with the local vote serializer', () => {
  let scope: EffectScope

  beforeEach(() => {
    localStorage.clear()
    scope = effectScope()
  })

  afterEach(() => {
    scope.stop()
    localStorage.clear()
  })

  function useStoredVote() {
    return scope.run(() =>
      useLocalStorage<LocalVoteState>(
        STORAGE_KEY,
        () => createLocalVoteDefaultState(DEFAULT_NAME),
        { serializer: createLocalVoteStateSerializer(DEFAULT_NAME) }
      )
    )!
  }

  it('reads a valid stored state as is', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(validState))
    expect(useStoredVote().value).toEqual(validState)
  })

  it.each([
    ['invalid JSON', 'not json'],
    ['JSON null', 'null'],
    ['a null option', '{"options":[null]}'],
  ])('falls back to a valid state when the stored value is %s', (_label, raw) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(STORAGE_KEY, raw)

    const state = useStoredVote()

    expect(state.value).toEqual(createLocalVoteDefaultState(DEFAULT_NAME))
    expect(errors).not.toHaveBeenCalled()
  })

  it('sanitises corrupt values written by another tab', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(validState))
    const state = useStoredVote()

    const corrupt = JSON.stringify({
      ...validState,
      options: [null, { id: 'a', label: 'A', count: '5' }, validState.options[1]],
    })
    localStorage.setItem(STORAGE_KEY, corrupt)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: STORAGE_KEY,
        oldValue: JSON.stringify(validState),
        newValue: corrupt,
        storageArea: localStorage,
      })
    )
    await nextTick()

    expect(state.value.options.map((o) => o.id)).toEqual(['b'])
    expect(state.value.options[0]!.shortcut).toBe('1')
    expect(state.value.history).toEqual(['b'])

    localStorage.setItem(STORAGE_KEY, 'null')
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: STORAGE_KEY,
        newValue: 'null',
        storageArea: localStorage,
      })
    )
    await nextTick()

    expect(state.value).toEqual(createLocalVoteDefaultState(DEFAULT_NAME))
  })
})

describe('useLocalVote', () => {
  let scope: EffectScope

  beforeEach(() => {
    localStorage.clear()
    scope = effectScope()
    // The composable relies on Nuxt auto-imports; provide them as globals.
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('useI18n', () => ({
      t: (key: string) => (key === 'localVote.title' ? DEFAULT_NAME : key),
    }))
  })

  afterEach(() => {
    scope.stop()
    localStorage.clear()
  })

  // The subset of the composable these tests use. It is imported through a
  // variable so tsconfig.scripts.json does not typecheck the composable, whose
  // auto-imports only Nuxt's generated types declare.
  interface LocalVoteApi {
    state: Ref<LocalVoteState>
    totalVotes: ComputedRef<number>
    canUndo: ComputedRef<boolean>
    canRedo: ComputedRef<boolean>
    addOption: (label: string) => void
    incrementOption: (id: string) => void
  }

  async function setup() {
    const modulePath = '~~/app/composables/useLocalVote'
    const { useLocalVote } = (await import(/* @vite-ignore */ modulePath)) as {
      useLocalVote: () => LocalVoteApi
    }
    return scope.run(() => useLocalVote())!
  }

  it('restores a valid stored state unchanged', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(validState))

    const vote = await setup()

    expect(vote.state.value).toEqual(validState)
    expect(vote.totalVotes.value).toBe(4)
    expect(vote.canUndo.value).toBe(true)
    expect(vote.canRedo.value).toBe(true)
  })

  it.each([
    ['JSON null', 'null'],
    ['a null option', '{"options":[null],"open":true}'],
    ['a string count', '{"options":[{"id":"a","label":"A","count":"5"}],"open":true}'],
  ])('stays valid when another tab stores %s', async (_label, raw) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(validState))
    const vote = await setup()

    localStorage.setItem(STORAGE_KEY, raw)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: STORAGE_KEY,
        oldValue: JSON.stringify(validState),
        newValue: raw,
        storageArea: localStorage,
      })
    )
    await nextTick()

    expect(parseLocalVoteState(vote.state.value, DEFAULT_NAME)).toEqual(vote.state.value)
    expect(typeof vote.totalVotes.value).toBe('number')
    expect(vote.totalVotes.value).toBe(0)
  })

  it.each([
    ['invalid JSON', 'not json'],
    ['a null option', '{"options":[null],"open":true}'],
    ['a string count', '{"options":[{"id":"a","label":"A","count":"5"}],"open":true}'],
  ])('loads a usable vote when the stored value is %s', async (_label, raw) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(STORAGE_KEY, raw)

    const vote = await setup()

    expect(typeof vote.totalVotes.value).toBe('number')
    expect(vote.totalVotes.value).toBe(0)

    vote.addOption('Sí')
    vote.state.value.open = true
    vote.incrementOption(vote.state.value.options.at(-1)!.id)
    expect(vote.totalVotes.value).toBe(1)

    // Mutations persist a valid state.
    await nextTick()
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(parseLocalVoteState(stored, DEFAULT_NAME)).toEqual(stored)
    expect(stored.options.map((o: { label: string }) => o.label)).toEqual(['Sí'])
  })

  it.each([
    ['invalid JSON', 'not json', createLocalVoteDefaultState(DEFAULT_NAME)],
    [
      'a null option',
      '{"options":[null],"name":"Asamblea"}',
      { ...createLocalVoteDefaultState(DEFAULT_NAME), name: 'Asamblea' },
    ],
    [
      'a string count',
      '{"options":[{"id":"a","label":"A","count":"5"}],"open":true}',
      { ...createLocalVoteDefaultState(DEFAULT_NAME), open: true },
    ],
  ])(
    'replaces a stored value with %s by the sanitised state on load',
    async (_label, raw, expected) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      localStorage.setItem(STORAGE_KEY, raw)

      const vote = await setup()
      await nextTick()

      // No mutation has run: only the load itself may rewrite storage.
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
      expect(stored).toEqual(expected)
      expect(stored).toEqual(vote.state.value)
    }
  )
})
