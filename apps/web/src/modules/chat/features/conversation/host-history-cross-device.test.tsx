import { StrictMode } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLocalChatRuntime } from './useLocalChatRuntime'
import { LocalChatKitStore } from '../../services/chatkit-local/store'
import { getLocalChatKitRuntimeCache } from '../../services/chatkit-local/runtime-cache'

const state = vi.hoisted(() => ({ db: null as unknown, chats: [] as any[], threads: [] as any[] }))
vi.mock('@/providers/solid-database-provider', () => ({ useSolidDatabase: () => ({ db: state.db }) }))
vi.mock('@/modules/login/login-utils', () => ({ requestSessionRecovery: vi.fn() }))
vi.mock('@/lib/matrix/usePodInterfaceAccess', () => ({ usePodInterfaceAccess: () => null }))
vi.mock('@tanstack/react-db', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tanstack/react-db')>(),
  useLiveQuery: () => ({ data: state.chats }),
}))
vi.mock('../host-sessions/host-harness-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../host-sessions/host-harness-catalog')>()
  const entriesForChat = () => []
  const addDiscovered = () => false
  const isDiscoveredForChat = () => false
  const catalog = { entries: [], entriesForChat, addDiscovered, isDiscoveredForChat }
  return {
    ...actual,
    useHostSessionsCatalog: () => catalog,
  }
})
vi.mock('../../collections', () => ({
  chatCollection: {}, useThreadList: () => ({ data: state.threads }), projectChatSummary: vi.fn(async () => {}),
}))

const root = 'https://qa.invalid/alice/'
const chat = 'cross-device-chat'
const thread = 'cross-device-thread'
const uri = `${root}.data/chat/${chat}/index.ttl#${thread}`
const receipt = `${root}.data/chat/${chat}/2026/12/29/messages.ttl#reply`
const row = (id: string, content: string) => ({
  id: `chat/${chat}/2026/12/29/messages.ttl#${id}`,
  chat: `${root}.data/chat/${chat}/index.ttl#this`, thread: uri,
  role: 'assistant', content, status: 'completed', createdAt: new Date('2026-12-29T00:00:00Z'),
})
const rows = () => [row('old', 'OLD'), row('reply', 'NEW')]
function visibility(value: string) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value })
  document.dispatchEvent(new Event('visibilitychange'))
}
function setup(host = true) {
  const execute = vi.fn(async () => [row('old', 'OLD')])
  const query = { where: vi.fn().mockReturnThis(), orderBy: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), execute }
  const metadata = host ? { protocols: { hostHarness: { source: 'host-harness' } } } : {}
  const rawThread = {
    id: `chat/${chat}/index.ttl#${thread}`, parent: `${root}.data/chat/${chat}/index.ttl#this`, metadata,
    status: 'active', createdAt: new Date(1000), updatedAt: new Date(1000),
  }
  const db = {
    getDialect: () => ({ getPodUrl: () => root }),
    select: vi.fn(() => ({ from: vi.fn(() => query) })), findById: vi.fn(async () => rawThread),
    resolveRowIri: (_: unknown, value: { id: string }) => `${root}.data/${value.id}`,
  }
  state.db = db
  state.chats = [{ id: chat, metadata }]
  state.threads = [{ ...rawThread, id: thread }]
  const network = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ error: 'session_not_found' }), { status: 404, headers: { 'Content-Type': 'application/json' } }))
  const session = { info: { webId: `${root}profile/card#me`, sessionId: 'cross-device', isLoggedIn: true }, fetch: network }
  const queryClient = new QueryClient()
  const mount = (strict = false) => renderHook(() => useLocalChatRuntime({
    session: session as never, selectedThreadId: thread, selectedChatId: chat, sendDisabled: false,
  }), { wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{strict ? <StrictMode>{children}</StrictMode> : children}</QueryClientProvider> })
  const cache = getLocalChatKitRuntimeCache(db, session.info.webId)
  return { mount, execute, network, session, cache, db }
}
type Hook = ReturnType<ReturnType<typeof setup>['mount']>
async function load(hook: Hook) {
  let loaded!: Awaited<ReturnType<typeof hook.result.current.conversation.load>>
  await act(async () => { loaded = await hook.result.current.conversation.load(thread) })
  return loaded
}
async function prime(f: ReturnType<typeof setup>) {
  const hook = f.mount()
  await load(hook)
  expect(f.execute).toHaveBeenCalledTimes(1)
  hook.unmount()
  f.execute.mockImplementation(async () => rows())
}
beforeEach(() => { visibility('visible') })
afterEach(() => { cleanup() })

describe('cross-device warm host attachment', () => {
  it.each([101, 301, 501])('preserves local edits and unsaved items across %s persisted rows', async (count) => {
    const f = setup()
    await prime(f)
    const old = f.cache.threadItemsByThreadId.get(thread)![0]
    const edited = { ...old, content: [{ type: 'output_text' as const, text: 'LOCAL_EDIT', annotations: [] }] }
    const unsaved = { ...old, id: 'local-unsaved' }
    f.cache.threadItemsByThreadId.set(thread, [edited, unsaved])
    f.cache.locallyMutatedThreadIds.add(thread)
    f.execute.mockImplementation(async () => [row('old', 'OLD'), ...Array.from({length: count - 1}, (_, i) => row(`remote-${String(i).padStart(3, '0')}`, `REMOTE_${i}`))])
    const hook = f.mount()
    const loaded = await load(hook)
    expect(f.cache.threadItemsByThreadId.get(thread)).toContainEqual(edited)
    expect(loaded.items.some(entry => entry.item.id === unsaved.id)).toBe(true)
    expect(JSON.stringify(loaded)).toContain('LOCAL_EDIT')
    expect(loaded.items).toHaveLength(count + 1)
    expect(f.cache.completeThreadItemCaches.has(thread)).toBe(count < 500)
    expect(f.cache.threadItemsByThreadId.get(thread)!.length).toBeLessThanOrEqual(500)
    const queries = f.execute.mock.calls.length
    await load(hook)
    expect(f.execute).toHaveBeenCalledTimes(queries)
    hook.unmount()
    const reopened = await load(f.mount())
    expect(reopened.items).toHaveLength(count + 1)
    expect(JSON.stringify(reopened)).toContain('LOCAL_EDIT')
    expect(reopened.items.some(entry => entry.item.id === unsaved.id)).toBe(true)
  })


  it('retains the full runtime snapshot after a local save while the shared cache stays bounded', async () => {
    const f = setup()
    await prime(f)
    const old = f.cache.threadItemsByThreadId.get(thread)![0]
    f.cache.threadItemsByThreadId.set(thread, [old, { ...old, id: 'local-unsaved' }])
    f.cache.locallyMutatedThreadIds.add(thread)
    f.execute.mockImplementation(async () => [row('old', 'OLD'), ...Array.from({ length: 500 }, (_, i) => row(`remote-${String(i).padStart(3, '0')}`, `REMOTE_${i}`))])
    const authFetch = vi.fn(async () => new Response(null, { status: 204 }))
    const store = new LocalChatKitStore(f.db as never, f.session.info.webId, authFetch)
    await store.refreshThreadItems(thread, {}, { readFromPod: true })
    const edited = { ...old, status: 'in_progress' as const, content: [{ type: 'output_text' as const, text: 'LOCAL_SAVE', annotations: [] }] }
    await store.saveItem(thread, edited, {})
    const items = []
    let after: string | undefined
    do {
      const page = await store.loadThreadItems(thread, after, 250, 'asc', {})
      items.push(...page.data)
      after = page.has_more ? page.last_id : undefined
    } while (after)
    expect(items).toHaveLength(502)
    expect(items).toContainEqual(edited)
    expect(items.some(item => item.id === 'local-unsaved')).toBe(true)
    expect(f.cache.threadItemsByThreadId.get(thread)!.length).toBeLessThanOrEqual(500)
    expect(f.cache.threadItemsByThreadId.get(thread)).toContainEqual(edited)
    expect(f.cache.completeThreadItemCaches.has(thread)).toBe(false)
    store.dispose()
    // A new account/runtime cannot obtain the previous runtime's full view.
    const other = new LocalChatKitStore(f.db as never, `${root}profile/card#other`, authFetch)
    f.execute.mockImplementation(async () => [])
    expect((await other.loadThreadItems(thread, undefined, 250, 'asc', {})).data).toEqual([])
    other.dispose()
  })

  it.each(['departed', 'account', 'hidden', 'local-write', 'failure'] as const)(
    'keeps the snapshot when a second page is superseded by %s', async (change) => {
      const f = setup()
      await prime(f)
      const persisted = [row('old', 'OLD'), ...Array.from({ length: 100 }, (_, i) => row(`remote-${String(i).padStart(3, '0')}`, `REMOTE_${i}`))]
      let finish!: () => void
      f.execute.mockImplementationOnce(async () => persisted)
        .mockImplementationOnce(async () => {
          await new Promise<void>((resolve) => { finish = resolve })
          if (change === 'failure') throw new Error('second page failed')
          return persisted
        })
      if (change === 'failure') f.execute.mockRejectedValue(new Error('second page failed'))
      else f.execute.mockImplementation(async () => persisted)
      const hook = f.mount()
      let result!: Promise<unknown>
      await act(async () => { result = hook.result.current.conversation.load(thread).catch((error) => error) })
      expect(finish).toBeTypeOf('function')
      // Even the successful first page must not become visible before commit.
      expect(f.cache.threadItemsByThreadId.get(thread)).toHaveLength(1)
      if (change === 'departed') hook.unmount()
      if (change === 'account') {
        f.session.info.webId = `${root}profile/card#other`
        hook.rerender()
      }
      if (change === 'hidden') { visibility('hidden'); visibility('visible') }
      if (change === 'local-write') {
        const old = f.cache.threadItemsByThreadId.get(thread)![0]
        f.cache.threadItemsByThreadId.set(thread, [old, { ...old, id: 'new-local-write' }])
        f.cache.locallyMutatedThreadIds.add(thread)
      }
      const snapshot = JSON.stringify(f.cache.threadItemsByThreadId.get(thread))
      await act(async () => { finish(); await result })
      expect(await result).toMatchObject(change === 'failure' ? { message: 'second page failed' } : { name: 'AbortError' })
      expect(JSON.stringify(f.cache.threadItemsByThreadId.get(thread))).toBe(snapshot)
      expect(f.cache.completeThreadItemCaches.has(thread)).toBe(true)
    },
  )

  it('reads changed persisted history without local acceptance on every new attachment', async () => {
    const f = setup()
    await prime(f)
    expect(f.network).toHaveBeenCalledTimes(1)
    expect(f.network.mock.calls[0][0]).toContain(`/api/host-sessions/${thread}/messages`)
    for (const count of [2, 3]) {
      const hook = f.mount()
      expect((await load(hook)).items.some((entry) => entry.uri === receipt)).toBe(true)
      expect(f.execute).toHaveBeenCalledTimes(count)
      hook.rerender()
      await load(hook)
      expect(f.execute).toHaveBeenCalledTimes(count)
      hook.unmount()
    }
    expect(f.network.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('does not add a read to a cold attachment or later ordinary loads', async () => {
    const f = setup()
    const hook = f.mount()
    await load(hook)
    hook.rerender()
    await load(hook)
    expect(f.execute).toHaveBeenCalledTimes(1)
    expect(f.network.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('does not refresh a warm non-host attachment', async () => {
    const f = setup(false)
    await prime(f)
    await load(f.mount())
    expect(f.execute).toHaveBeenCalledTimes(1)
    expect(f.network.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('shares a delayed read across StrictMode and concurrent loads', async () => {
    const f = setup()
    await prime(f)
    let finish!: () => void
    f.execute.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { finish = resolve }); return rows() })
    const hook = f.mount(true)
    let first!: ReturnType<typeof hook.result.current.conversation.load>
    let second!: typeof first
    await act(async () => {
      first = hook.result.current.conversation.load(thread)
      second = hook.result.current.conversation.load(thread)
    })
    expect(f.execute).toHaveBeenCalledTimes(2)
    await act(async () => { finish(); await Promise.all([first, second]) })
    expect((await first).items.some((entry) => entry.uri === receipt)).toBe(true)
    expect(f.execute).toHaveBeenCalledTimes(2)
  })

  it.each([401, 403, 500])('keeps good cache after %s and suppresses repeat mounts while allowing explicit refresh', async (status) => {
    const f = setup()
    await prime(f)
    const snapshot = JSON.stringify(f.cache.threadItemsByThreadId.get(thread))
    f.execute.mockRejectedValue(Object.assign(new Error(`HTTP ${status}`), { status }))
    const hook = f.mount()
    await expect(load(hook)).rejects.toThrow()
    const failedCalls = f.execute.mock.calls.length
    expect(JSON.stringify(f.cache.threadItemsByThreadId.get(thread))).toBe(snapshot)
    hook.unmount()
    for (let index = 0; index < 3; index += 1) {
      const reopened = f.mount()
      await load(reopened)
      reopened.unmount()
    }
    expect(f.execute).toHaveBeenCalledTimes(failedCalls)
    const reopened = f.mount()
    await load(reopened)
    f.execute.mockImplementation(async () => rows())
    await act(async () => { await reopened.result.current.refreshHostHistory() })
    expect((await load(reopened)).items.some((entry) => entry.uri === receipt)).toBe(true)
    expect(f.execute).toHaveBeenCalledTimes(failedCalls + 1)
    reopened.unmount()
    await load(f.mount())
    expect(f.execute).toHaveBeenCalledTimes(failedCalls + 2)
    expect(f.network.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('defers warm refresh while hidden until a foreground load', async () => {
    const f = setup()
    await prime(f)
    visibility('hidden')
    const hook = f.mount()
    await load(hook)
    expect(f.execute).toHaveBeenCalledTimes(1)
    visibility('visible')
    expect((await load(hook)).items.some((entry) => entry.uri === receipt)).toBe(true)
    expect(f.execute).toHaveBeenCalledTimes(2)
  })

  it('preserves local unsaved items while merging the new persisted answer', async () => {
    const f = setup()
    await prime(f)
    const old = f.cache.threadItemsByThreadId.get(thread)![0]
    const unsaved = { ...old, id: 'local-unsaved' }
    const edited = { ...old, ...(old.type === 'assistant_message' ? { content: [{ type: 'output_text' as const, text: 'LOCAL_EDIT', annotations: [] }] } : {}) }
    f.cache.threadItemsByThreadId.set(thread, [edited, unsaved])
    f.cache.locallyMutatedThreadIds.add(thread)
    await load(f.mount())
    expect(f.cache.threadItemsByThreadId.get(thread)).toContainEqual(unsaved)
    expect(f.cache.threadItemsByThreadId.get(thread)).toContainEqual(edited)
    expect(f.cache.threadItemsByThreadId.get(thread)).toHaveLength(3)
    expect(f.cache.locallyMutatedThreadIds.has(thread)).toBe(true)
  })

  it('rejects a departed read without changing the good cache or retrying on remount', async () => {
    const f = setup()
    await prime(f)
    const snapshot = JSON.stringify(f.cache.threadItemsByThreadId.get(thread))
    let finish!: () => void
    f.execute.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { finish = resolve }); return rows() })
    const hook = f.mount()
    let result!: Promise<unknown>
    await act(async () => { result = hook.result.current.conversation.load(thread).catch((error) => error) })
    hook.unmount()
    await act(async () => { finish(); await result })
    expect(await result).toMatchObject({ name: 'AbortError' })
    expect(JSON.stringify(f.cache.threadItemsByThreadId.get(thread))).toBe(snapshot)
    await load(f.mount())
    expect(f.execute).toHaveBeenCalledTimes(2)
  })

  it('does not carry a failed automatic read into another account or database', async () => {
    const f = setup()
    await prime(f)
    f.execute.mockRejectedValue(Object.assign(new Error('HTTP 403'), { status: 403 }))
    const failed = f.mount()
    await expect(load(failed)).rejects.toThrow()
    failed.unmount()
    const count = f.execute.mock.calls.length
    f.session.info.webId = `${root}profile/card#other`
    f.execute.mockImplementation(async () => rows())
    const cold = f.mount()
    await load(cold)
    cold.unmount()
    await load(f.mount())
    expect(f.execute).toHaveBeenCalledTimes(count + 2)
    cleanup()
    const other = setup()
    await prime(other)
    await load(other.mount())
    expect(other.execute).toHaveBeenCalledTimes(2)
  })


  it('leaves direct live host reads in charge even when an old Pod cache exists', async () => {
    const f = setup()
    await prime(f)
    f.network.mockImplementation(async () => new Response(JSON.stringify({
      messages: [{ key: 'live', role: 'assistant', content: 'LIVE', createdAt: '2026-12-30T00:00:00Z' }],
      nextCursor: null, deviceOnline: true,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const hook = f.mount()
    expect(JSON.stringify(await load(hook))).toContain('LIVE')
    await act(async () => { await hook.result.current.refreshHostHistory() })
    expect(f.execute).toHaveBeenCalledTimes(1)
    expect(f.network).toHaveBeenCalledTimes(2)
  })


  it.each(['account', 'local-write', 'hidden'] as const)('rejects a delayed read superseded by %s', async (change) => {
    const f = setup()
    await prime(f)
    let finish!: () => void
    f.execute.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { finish = resolve }); return rows() })
    const hook = f.mount()
    let result!: Promise<unknown>
    await act(async () => { result = hook.result.current.conversation.load(thread).catch((error) => error) })
    if (change === 'account') {
      f.session.info.webId = `${root}profile/card#other`
      hook.rerender()
    } else if (change === 'hidden') {
      visibility('hidden')
      visibility('visible')
    } else {
      const old = f.cache.threadItemsByThreadId.get(thread)![0]
      f.cache.threadItemsByThreadId.set(thread, [old, { ...old, id: 'new-local-write' }])
      f.cache.locallyMutatedThreadIds.add(thread)
    }
    const snapshot = JSON.stringify(f.cache.threadItemsByThreadId.get(thread))
    await act(async () => { finish(); await result })
    expect(await result).toMatchObject({ name: 'AbortError' })
    expect(JSON.stringify(f.cache.threadItemsByThreadId.get(thread))).toBe(snapshot)
  })

})
