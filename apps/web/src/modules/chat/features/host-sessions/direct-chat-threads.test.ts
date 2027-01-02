import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DCTerms, SIOC, UDFS, chatResource, type SolidDatabase } from '@undefineds.co/models'

const POD_URL = 'https://node.example/alice/'
const CHAT_ID = 'hch_worker/index.ttl#this'
const CHAT_DOC_URL = `${POD_URL}.data/chat/hch_worker/index.ttl`
const CHAT_IRI = `${CHAT_DOC_URL}#this`

const mockSolidDb = {
  db: null as SolidDatabase | null,
  status: 'ready' as const,
  error: null,
  scopeKey: 'scope-alice',
  retry: vi.fn(),
}

const mockFavoriteRows = { current: [] as Array<{ sourceModule?: string; sourceId?: string; snapshotMeta?: unknown }> }

vi.mock('@/modules/favorites/collections', () => ({
  useFavoriteList: () => ({ data: mockFavoriteRows.current }),
}))

const mockHostCatalog = vi.fn((_options?: unknown) => ({
  entries: [] as any[],
  isLoading: false,
  isError: false,
  isFetching: false,
  hasResolved: true,
  refetch: vi.fn(),
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => mockSolidDb,
}))

vi.mock('./host-harness-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./host-harness-catalog')>()
  return {
    ...actual,
    useHostSessionsCatalog: (options?: unknown) => mockHostCatalog(options),
  }
})

import {
  clearCatalogStarredThreadsCache,
  clearHostSessionThreadsCache,
  patchCachedHostSessionThreadStar,
  readCachedHostSessionThreads,
  readDirectChatThreads,
  useCatalogStarState,
  useHostSessionThreads,
  writeCachedCatalogStarredId,
  writeCachedHostSessionThreads,
} from './direct-chat-threads'

function makeThreadTurtle(): string {
  return `
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

<${CHAT_IRI}>
  a <http://www.w3.org/ns/pim/meeting#LongChat> ;
  <${DCTerms.title}> "Worker Surface" .

<${CHAT_DOC_URL}#hs_1>
  a <${SIOC.Thread}> ;
  <${SIOC.has_parent}> <${CHAT_IRI}> ;
  <${DCTerms.title}> "排查性能" ;
  <${UDFS.status}> "active" ;
  <${UDFS.favorite}> "true"^^xsd:boolean ;
  <${DCTerms.modified}> "2026-12-29T08:00:00.000Z"^^xsd:dateTime ;
  <${UDFS.metadata}> <${CHAT_DOC_URL}#hs_1/metadata-1> .

<${CHAT_DOC_URL}#hs_1/metadata-1>
  <${UDFS.term('protocols')}> """{"hostHarness":{"source":"host-harness","status":"waiting_input","cwd":"/repo/xpod","gitBranch":"staging","lastMessagePreview":"等待确认"}}""" .

<${CHAT_DOC_URL}#hs_2>
  a <${SIOC.Thread}> ;
  <${SIOC.has_parent}> <${CHAT_IRI}> ;
  <${DCTerms.title}> "文档整理" ;
  <${UDFS.favorite}> "false" ;
  <${DCTerms.modified}> "2026-12-28T08:00:00.000Z"^^xsd:dateTime .
`
}

function makeDb(fetchImpl: typeof fetch): SolidDatabase {
  return {
    getDialect: () => ({
      getAuthenticatedFetch: () => fetchImpl,
    }),
    resolveRowIri: (resource: unknown, row: { id: string }) => (
      resource === chatResource ? `${POD_URL}.data/chat/${row.id}` : null
    ),
  } as unknown as SolidDatabase
}

describe('direct-chat-threads', () => {
  beforeEach(() => {
    window.localStorage.clear()
    clearHostSessionThreadsCache()
    clearCatalogStarredThreadsCache()
    mockFavoriteRows.current = []
    mockSolidDb.db = null
    mockHostCatalog.mockReturnValue({
      entries: [],
      isLoading: false,
      isError: false,
      isFetching: false,
      hasResolved: true,
      refetch: vi.fn(),
    })
  })

  it('reads threads and inline hostHarness metadata directly from chat index.ttl with exact thread IDs', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === CHAT_DOC_URL) {
        return new Response(makeThreadTurtle(), {
          status: 200,
          headers: { 'Content-Type': 'text/turtle' },
        })
      }
      return new Response('', { status: 404 })
    })

    const rows = await readDirectChatThreads(makeDb(fetchMock as typeof fetch), CHAT_ID)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(rows).toHaveLength(2)

    const first = rows.find((row) => row.id === 'chat/hch_worker/index.ttl#hs_1')
    expect(first).toBeDefined()
    expect(first?.title).toBe('排查性能')
    expect(first?.starred).toBe(true)
    expect(first?.metadata).toEqual({
      protocols: {
        hostHarness: {
          source: 'host-harness',
          status: 'waiting_input',
          cwd: '/repo/xpod',
          gitBranch: 'staging',
          lastMessagePreview: '等待确认',
        },
      },
    })

    const second = rows.find((row) => row.id === 'chat/hch_worker/index.ttl#hs_2')
    expect(second?.starred).toBe(false)
  })

  it('caches snapshots, patches starred flag, and supports optimistic apply/clear/commit in hook', async () => {
    const fetchMock = vi.fn(async () => new Response(makeThreadTurtle(), {
      status: 200,
      headers: { 'Content-Type': 'text/turtle' },
    }))
    mockSolidDb.db = makeDb(fetchMock as typeof fetch)

    writeCachedHostSessionThreads('scope-alice', CHAT_ID, [{
      id: 'chat/hch_worker/index.ttl#hs_2',
      parent: CHAT_IRI,
      title: '缓存会话',
      status: 'active',
      starred: false,
      updatedAt: new Date('2026-12-27T00:00:00.000Z'),
    } as any])

    patchCachedHostSessionThreadStar('scope-alice', CHAT_ID, 'chat/hch_worker/index.ttl#hs_2', true)
    expect(readCachedHostSessionThreads('scope-alice', CHAT_ID)?.[0]?.starred).toBe(true)

    const { result } = renderHook(() => useHostSessionThreads({
      chatId: CHAT_ID,
      fallbackThreads: [],
      enabled: true,
    }))

    // Cached snapshot is returned immediately before direct fetch resolves.
    expect(result.current.threads[0]?.title).toBe('缓存会话')

    await waitFor(() => {
      expect(result.current.threads).toHaveLength(2)
      expect(result.current.threads.find((row) => row.id === 'chat/hch_worker/index.ttl#hs_1')?.title).toBe('排查性能')
    })

    // Optimistic apply + rollback on error does not corrupt committed state.
    act(() => result.current.applyLocalStar('chat/hch_worker/index.ttl#hs_2', true))
    expect(result.current.threads.find((row) => row.id === 'chat/hch_worker/index.ttl#hs_2')?.starred).toBe(true)
    act(() => result.current.clearLocalStar('chat/hch_worker/index.ttl#hs_2'))
    expect(result.current.threads.find((row) => row.id === 'chat/hch_worker/index.ttl#hs_2')?.starred).toBe(false)

    // Commit persists into both live state and cache.
    act(() => result.current.commitLocalStar('chat/hch_worker/index.ttl#hs_2', true))
    expect(result.current.threads.find((row) => row.id === 'chat/hch_worker/index.ttl#hs_2')?.starred).toBe(true)
    expect(readCachedHostSessionThreads('scope-alice', CHAT_ID)?.find((row) => row.id === 'chat/hch_worker/index.ttl#hs_2')?.starred).toBe(true)
  })

  it('keeps catalog-only unstar false without snapping back while favoriteThreadIds is stale and notifies shared subscribers', async () => {
    const sessionKey = 'codex:dev-1:star-1'
    mockFavoriteRows.current = [{ sourceModule: 'thread', sourceId: sessionKey }]
    writeCachedCatalogStarredId('scope-alice', sessionKey, true)
    mockHostCatalog.mockReturnValue({
      entries: [{
        sessionKey,
        harnessId: 'codex',
        harnessName: 'Codex',
        nativeSessionId: 'star-1',
        title: 'Starred catalog session',
        deviceId: 'dev-1',
        status: 'idle',
        resumable: true,
        updatedAt: '2026-12-30T10:00:00.000Z',
        deviceOnline: true,
      }],
      isLoading: false,
      isError: false,
      isFetching: false,
      hasResolved: true,
      refetch: vi.fn(),
    })

    const catalogChat = {
      id: 'host-harness:codex',
      title: 'Codex',
      metadata: {
        source: 'host-harness',
        harnessId: 'codex',
        catalogOnly: true,
        protocols: { hostHarness: { source: 'host-harness', harnessId: 'codex', catalogOnly: true } },
      },
    } as any

    const { result: listResult, rerender } = renderHook(() => useHostSessionThreads({
      chatId: 'host-harness:codex',
      activeChat: catalogChat,
      fallbackThreads: [],
      enabled: true,
    }))
    const { result: headerStarResult } = renderHook(() => useCatalogStarState('scope-alice'))

    expect(listResult.current.threads[0]?.starred).toBe(true)
    expect(headerStarResult.current.cachedIds.has(sessionKey)).toBe(true)

    act(() => {
      listResult.current.applyLocalStar(sessionKey, false)
      listResult.current.commitLocalStar(sessionKey, false)
    })

    // Even while favoriteThreadIds still holds the stale row, UI must stay unstarred (no snap-back!).
    expect(listResult.current.threads[0]?.starred).toBe(false)
    expect(headerStarResult.current.cachedIds.has(sessionKey)).toBe(false)
    expect(headerStarResult.current.overrides.get(sessionKey)).toBe(false)

    // Once favoriteThreadIds catches up, the shared override releases cleanly.
    mockFavoriteRows.current = []
    rerender()
    await waitFor(() => {
      expect(headerStarResult.current.overrides.has(sessionKey)).toBe(false)
    })
    expect(listResult.current.threads[0]?.starred).toBe(false)
  })

  it('overlays GET /api/host-sessions catalog entries onto direct threads without duplicating legacy rows', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === CHAT_DOC_URL) {
        return new Response(makeThreadTurtle(), {
          status: 200,
          headers: { 'Content-Type': 'text/turtle' },
        })
      }
      if (url.includes('/api/host-sessions')) {
        const parsed = new URL(url)
        expect(parsed.searchParams.get('harness')).toBe('codex')
        expect(parsed.searchParams.get('limit')).toBe('200')
        return new Response(JSON.stringify({
          podUrl: POD_URL,
          storage: 'catalog',
          sessions: [{
            sessionKey: 'codex:dev-1:zero-1',
            harnessId: 'codex',
            harnessName: 'Codex',
            nativeSessionId: 'zero-1',
            title: '零 Pod 实时会话',
            deviceId: 'dev-1',
            status: 'active',
            sessionStatus: 'active',
            resumable: true,
            updatedAt: '2026-12-30T02:00:00.000Z',
            deviceOnline: false,
            surfaceRole: 'worker',
            hideableAsWorker: true,
            source: 'host-harness',
          }],
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('', { status: 404 })
    })

    const db = makeDb(fetchMock as typeof fetch) as SolidDatabase & {
      getPodUrl?: () => string
      getSession?: () => { info: { webId: string }; fetch: typeof fetch }
    }
    db.getPodUrl = () => POD_URL
    db.getSession = () => ({ info: { webId: `${POD_URL}profile/card#me` }, fetch: fetchMock as typeof fetch })
    mockSolidDb.db = db

    const { result } = renderHook(() => useHostSessionThreads({
      chatId: CHAT_ID,
      activeChat: {
        '@id': CHAT_IRI,
        metadata: { protocols: { hostHarness: { source: 'host-harness', harnessId: 'codex' } } },
      },
      fallbackThreads: [],
      enabled: true,
    }))

    await waitFor(() => {
      expect(result.current.threads.find((row) => row.id === 'codex:dev-1:zero-1')).toBeDefined()
    })
    const zeroPod = result.current.threads.find((row) => row.id === 'codex:dev-1:zero-1') as {
      title?: string
      metadata?: { protocols?: { hostHarness?: { deviceOnline?: boolean } } }
    }
    expect(zeroPod.title).toBe('零 Pod 实时会话')
    expect(zeroPod.metadata?.protocols?.hostHarness?.deviceOnline).toBe(false)
    expect(result.current.threads).toHaveLength(3)
  })

  it('skips Pod index.ttl fetch and returns catalog sessions directly for catalogOnly virtual harness chats', async () => {
    const fetchMock = vi.fn()
    mockSolidDb.db = makeDb(fetchMock as typeof fetch)
    mockHostCatalog.mockReturnValue({
      entries: [
        {
          sessionKey: 'codex:dev-1:zero-only',
          harnessId: 'codex',
          harnessName: 'Codex',
          nativeSessionId: 'zero-only',
          title: 'Virtual Harness Session',
          deviceId: 'dev-1',
          status: 'active',
          sessionStatus: 'active',
          resumable: true,
          updatedAt: '2026-12-30T05:00:00.000Z',
          deviceOnline: true,
        },
        {
          sessionKey: 'ag:dev-1:other',
          harnessId: 'antigravity',
          harnessName: 'Antigravity',
          nativeSessionId: 'other',
          title: 'Other Harness Session',
          deviceId: 'dev-1',
          status: 'completed',
          resumable: false,
          updatedAt: '2026-12-30T04:00:00.000Z',
          deviceOnline: true,
        },
      ],
      isLoading: false,
      isError: false,
      isFetching: false,
      hasResolved: true,
      refetch: vi.fn(),
    })

    const { result } = renderHook(() => useHostSessionThreads({
      chatId: 'host-harness:codex',
      activeChat: {
        '@id': '',
        metadata: { source: 'host-harness', harnessId: 'codex', catalogOnly: true },
      },
      fallbackThreads: [],
      enabled: true,
    }))

    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.current.threads.map((row) => row.id)).toEqual(['codex:dev-1:zero-only'])
    expect(result.current.isLoading).toBe(false)
  })

  it('prefers per-harness catalog entries for catalogOnly chats even when global catalog is truncated', async () => {
    const globalRefetch = vi.fn()
    const harnessRefetch = vi.fn()
    mockHostCatalog.mockImplementation((options?: unknown) => {
      const opts = options as { harness?: string | null; enabled?: boolean } | undefined
      if (opts?.harness === 'antigravity' && opts.enabled) {
        return {
          entries: [
            {
              sessionKey: 'ag:dev-1:s1',
              harnessId: 'antigravity',
              harnessName: 'Antigravity',
              nativeSessionId: 's1',
              title: 'Session 1',
              deviceId: 'dev-1',
              status: 'active',
              resumable: true,
              updatedAt: '2026-12-30T06:00:00.000Z',
              deviceOnline: true,
            },
            {
              sessionKey: 'ag:dev-1:s2',
              harnessId: 'antigravity',
              harnessName: 'Antigravity',
              nativeSessionId: 's2',
              title: 'Session 2 beyond global slice',
              deviceId: 'dev-1',
              status: 'completed',
              resumable: true,
              updatedAt: '2026-12-29T06:00:00.000Z',
              deviceOnline: true,
            },
          ],
          isLoading: false,
          isError: false,
          isFetching: false,
          hasResolved: true,
          refetch: harnessRefetch,
        }
      }
      return {
        entries: [
          {
            sessionKey: 'ag:dev-1:s1',
            harnessId: 'antigravity',
            harnessName: 'Antigravity',
            nativeSessionId: 's1',
            title: 'Session 1',
            deviceId: 'dev-1',
            status: 'active',
            resumable: true,
            updatedAt: '2026-12-30T06:00:00.000Z',
            deviceOnline: true,
          },
        ],
        isLoading: false,
        isError: false,
        isFetching: false,
        hasResolved: true,
        refetch: globalRefetch,
      }
    })

    const { result } = renderHook(() => useHostSessionThreads({
      chatId: 'host-harness:antigravity',
      activeChat: {
        '@id': '',
        metadata: { source: 'host-harness', harnessId: 'antigravity', catalogOnly: true },
      },
      fallbackThreads: [],
      enabled: true,
    }))

    expect(mockHostCatalog).toHaveBeenCalledWith({ harness: 'antigravity', enabled: true })
    expect(result.current.threads.map((row) => row.id)).toEqual(['ag:dev-1:s1', 'ag:dev-1:s2'])

    await act(async () => {
      await result.current.refetch()
    })
    expect(harnessRefetch).toHaveBeenCalledTimes(1)
    expect(globalRefetch).toHaveBeenCalledTimes(1)
  })
})
