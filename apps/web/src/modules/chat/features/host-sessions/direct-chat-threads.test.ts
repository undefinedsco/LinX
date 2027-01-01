import { useSyncExternalStore } from 'react'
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

const mockCatalogListeners = new Set<() => void>()
let mockCatalogRevision = 0

function subscribeMockCatalog(listener: () => void): () => void {
  mockCatalogListeners.add(listener)
  return () => { mockCatalogListeners.delete(listener) }
}

function getMockCatalogRevision(): number {
  return mockCatalogRevision
}

function notifyMockCatalog(): void {
  mockCatalogRevision += 1
  for (const listener of mockCatalogListeners) listener()
}

const mockHostCatalog = vi.fn(() => ({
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
  let cachedEntries: any[] | null = null
  let cachedEntriesForChat: ((chatId: string | null | undefined) => any[]) | null = null
  const entriesForChatFor = (entries: any[]) => {
    if (cachedEntries !== entries || !cachedEntriesForChat) {
      cachedEntries = entries
      cachedEntriesForChat = () => entries
    }
    return cachedEntriesForChat
  }
  const addDiscovered = (entries: any[]) => {
    const current = mockHostCatalog()
    const incomingKeys = new Set(entries.map((entry) => entry.sessionKey))
    const nextEntries = [
      ...current.entries.filter((entry) => !incomingKeys.has(entry.sessionKey)),
      ...entries,
    ]
    mockHostCatalog.mockReturnValue({ ...current, entries: nextEntries })
    notifyMockCatalog()
    return true
  }
  return {
    ...actual,
    useHostSessionsCatalog: () => {
      useSyncExternalStore(subscribeMockCatalog, getMockCatalogRevision, getMockCatalogRevision)
      const catalog = mockHostCatalog()
      return {
        ...catalog,
        entriesForChat: entriesForChatFor(catalog.entries),
        addDiscovered,
      }
    },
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

function makeCatalogDb(fetchImpl: typeof fetch, webId = `${POD_URL}profile/card#me`): SolidDatabase {
  const db = makeDb(fetchImpl) as SolidDatabase & {
    getPodUrl?: () => string
    getSession?: () => { info: { webId: string }; fetch: typeof fetch }
  }
  db.getPodUrl = () => POD_URL
  db.getSession = () => ({ info: { webId }, fetch: fetchImpl })
  return db
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeCatalogEntry(index: number, overrides: Record<string, unknown> = {}) {
  return {
    sessionKey: `codex:device:${index}`,
    harnessId: 'codex',
    harnessName: 'Codex',
    nativeSessionId: `native-${index}`,
    title: `会话 ${index}`,
    deviceId: 'device',
    status: 'idle',
    sessionStatus: 'idle',
    resumable: true,
    updatedAt: '2027-01-01T00:00:00Z',
    deviceOnline: true,
    ...overrides,
  }
}

const CATALOG_ONLY_CHAT = {
  '@id': '',
  metadata: { source: 'host-harness', harnessId: 'codex', catalogOnly: true },
} as any

function renderCatalogOnlyHook(chatId = 'host-harness:codex', activeChat: any = CATALOG_ONLY_CHAT) {
  return renderHook(() => useHostSessionThreads({
    chatId,
    activeChat,
    fallbackThreads: [],
    enabled: true,
  }))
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
  it('baseline: full direct index exposes an old row beyond the catalog window', async () => {
    const turtle = Array.from({length: 251}, (_, i) => `<${CHAT_DOC_URL}#row${i}> a <${SIOC.Thread}> ; <${SIOC.has_parent}> <${CHAT_IRI}> ; <${DCTerms.title}> "same name" .`).join('\n')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === CHAT_DOC_URL) return new Response(turtle, {status: 200, headers: {'Content-Type':'text/turtle'}})
      return new Response(JSON.stringify({sessions: []}), {status: 200, headers: {'Content-Type':'application/json'}})
    })
    const db = makeDb(fetchMock as typeof fetch) as any
    db.getPodUrl = () => POD_URL
    db.getSession = () => ({info:{webId:`${POD_URL}profile/card#me`},fetch:fetchMock})
    mockSolidDb.db = db
    const {result} = renderHook(() => useHostSessionThreads({chatId:CHAT_ID, activeChat:{'@id':CHAT_IRI,metadata:{harnessId:'codex'}} as any, fallbackThreads:[],enabled:true}))
    await waitFor(() => expect(result.current.threads).toHaveLength(251))
    expect(result.current.threads.some(row => row.id?.endsWith('#row250'))).toBe(true)
  })

  it('baseline: failing direct index preserves scoped cached rows', async () => {
    const fetchMock = vi.fn(async () => new Response('', {status:503}))
    mockSolidDb.db = makeDb(fetchMock as typeof fetch)
    writeCachedHostSessionThreads('scope-alice', CHAT_ID, [{id:'cached-old',parent:CHAT_IRI,title:'same name',status:'active',starred:true} as any])
    const {result} = renderHook(() => useHostSessionThreads({chatId:CHAT_ID, fallbackThreads:[],enabled:true}))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(result.current.threads.map(row => row.id)).toContain('cached-old')
    expect(readCachedHostSessionThreads('other-account', CHAT_ID)).toBeNull()
  })

  it('baseline: catalog-only renders only supplied shared snapshot and never reads index', () => {
    const fetchMock = vi.fn()
    mockSolidDb.db = makeDb(fetchMock as typeof fetch)
    const entries = Array.from({length: 200}, (_, i) => ({sessionKey:`codex:device:${i}`,harnessId:'codex',harnessName:'Codex',nativeSessionId:`${i}`,title:'same name',deviceId:'device',status:'idle',resumable:true,updatedAt:'2027-01-01T00:00:00Z',deviceOnline:true}))
    mockHostCatalog.mockReturnValue({entries,isLoading:false,isError:false,isFetching:false,hasResolved:true,refetch:vi.fn()})
    const {result} = renderHook(() => useHostSessionThreads({chatId:'host-harness:codex',activeChat:{'@id':'',metadata:{source:'host-harness',harnessId:'codex',catalogOnly:true}} as any,fallbackThreads:[],enabled:true}))
    expect(result.current.threads).toHaveLength(200)
    expect(result.current.threads.some(row => row.id === 'codex:device:200')).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('on-demand bounded harness lookup finds a row outside the shared window without reading messages', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      expect(url.pathname).toBe('/api/host-sessions')
      expect(url.searchParams.get('harness')).toBe('codex')
      expect(url.searchParams.get('limit')).toBe('200')
      expect(url.searchParams.get('page')).toBe('latest')
      expect([...url.searchParams.keys()].sort()).toEqual(['harness','limit','page'])
      return new Response(JSON.stringify({sessions:[{sessionKey:'codex:device:old',harnessId:'codex',harnessName:'Codex',nativeSessionId:'old',title:'same name',deviceId:'device',status:'idle',resumable:true,updatedAt:'2027-01-01T00:00:00Z',deviceOnline:true}]}),{status:200,headers:{'Content-Type':'application/json'}})
    })
    const db = makeDb(fetchMock as typeof fetch) as any
    db.getPodUrl = () => POD_URL
    db.getSession = () => ({info:{webId:`${POD_URL}profile/card#me`},fetch:fetchMock})
    mockSolidDb.db = db
    const {result} = renderHook(() => useHostSessionThreads({chatId:'host-harness:codex',activeChat:{'@id':'',metadata:{source:'host-harness',harnessId:'codex',catalogOnly:true}} as any,fallbackThreads:[],enabled:true}))
    expect(fetchMock).not.toHaveBeenCalled()
    await act(async () => { await (result.current as any).findMoreSessions() })
    expect(result.current.threads.map(row => row.id)).toContain('codex:device:old')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('ignores a delayed lookup after switching account and allows retry after failure', async () => {
    let release!: (value: Response) => void
    const delayed = new Promise<Response>(resolve => { release = resolve })
    const fetchOld = vi.fn(() => delayed)
    const dbOld = makeDb(fetchOld as any) as any
    dbOld.getPodUrl = () => POD_URL
    dbOld.getSession = () => ({info:{webId:`${POD_URL}profile/card#me`},fetch:fetchOld})
    mockSolidDb.db = dbOld
    const chat = {'@id':'',metadata:{source:'host-harness',harnessId:'codex',catalogOnly:true}} as any
    const {result,rerender} = renderHook(() => useHostSessionThreads({chatId:'host-harness:codex',activeChat:chat,fallbackThreads:[],enabled:true}))
    let pending!: Promise<void>
    act(() => { pending = (result.current as any).findMoreSessions() })
    const fetchNew = vi.fn(async () => new Response('',{status:503}))
    const dbNew = makeDb(fetchNew as any) as any
    dbNew.getPodUrl = () => POD_URL
    dbNew.getSession = () => ({info:{webId:`${POD_URL}other#me`},fetch:fetchNew})
    mockSolidDb.db = dbNew
    mockSolidDb.scopeKey = 'scope-other'
    rerender()
    release(new Response(JSON.stringify({sessions:[{sessionKey:'old-private',harnessId:'codex',title:'same name'}]}),{status:200,headers:{'Content-Type':'application/json'}}))
    await act(async () => { await pending })
    expect(result.current.threads.some(row => row.id === 'old-private')).toBe(false)
    await act(async () => { await (result.current as any).findMoreSessions() })
    expect((result.current as any).lookupStatus).toBe('error')
    await act(async () => { await (result.current as any).findMoreSessions() })
    expect(fetchNew).toHaveBeenCalledTimes(2)
    fetchNew.mockResolvedValueOnce(new Response('',{status:404}))
    await act(async () => { await (result.current as any).findMoreSessions() })
    expect((result.current as any).lookupStatus).toBe('error')
    mockSolidDb.scopeKey = 'scope-alice'
  })

  it('does not infer a harness when neither chat metadata nor direct rows provide one', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === CHAT_DOC_URL) return new Response(makeThreadTurtle(), {status:200,headers:{'Content-Type':'text/turtle'}})
      return new Response(JSON.stringify({sessions:[]}),{status:200,headers:{'Content-Type':'application/json'}})
    })
    const db = makeDb(fetchMock as typeof fetch) as any
    db.getPodUrl = () => POD_URL
    db.getSession = () => ({info:{webId:`${POD_URL}profile/card#me`},fetch:fetchMock})
    mockSolidDb.db = db
    const {result} = renderHook(() => useHostSessionThreads({chatId:CHAT_ID,activeChat:{'@id':CHAT_IRI,metadata:{}} as any,fallbackThreads:[],enabled:true}))
    await waitFor(()=>expect(result.current.threads).toHaveLength(2))
    expect(result.current.canFindMoreSessions).toBe(false)
    await act(async()=>{await result.current.findMoreSessions()})
    expect(fetchMock.mock.calls.some(call=>String(call[0]).includes('/api/host-sessions'))).toBe(false)
  })

  it('uses one derived harness for lookup and merge when chat metadata omits it', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === CHAT_DOC_URL) return new Response(makeThreadTurtle().replace('"source":"host-harness"','"source":"host-harness","harnessId":"codex"'),{status:200,headers:{'Content-Type':'text/turtle'}})
      return new Response(JSON.stringify({sessions:[{sessionKey:'codex:device:found',harnessId:'codex',harnessName:'Codex',nativeSessionId:'found',title:'found',deviceId:'device',status:'idle',resumable:true,updatedAt:'2027-01-01T00:00:00Z',deviceOnline:true}]}),{status:200,headers:{'Content-Type':'application/json'}})
    })
    const db = makeDb(fetchMock as typeof fetch) as any
    db.getPodUrl = () => POD_URL
    db.getSession = () => ({info:{webId:`${POD_URL}profile/card#me`},fetch:fetchMock})
    mockSolidDb.db = db
    const {result} = renderHook(() => useHostSessionThreads({chatId:CHAT_ID,activeChat:{'@id':CHAT_IRI,metadata:{}} as any,fallbackThreads:[],enabled:true}))
    await waitFor(()=>expect(result.current.threads.some(row=>row.id === 'codex:device:found')).toBe(true))
    expect(result.current.canFindMoreSessions).toBe(true)
    await act(async()=>{await result.current.findMoreSessions()})
    expect(fetchMock.mock.calls.some(call=>new URL(String(call[0])).searchParams.get('limit') === '200')).toBe(true)
  })

  it('starts at initial, fetches explicit latest, then before cursor, and stops at end', async () => {
    const entries = Array.from({ length: 201 }, (_, index) => makeCatalogEntry(index))
    const urls: URL[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      urls.push(url)
      if (url.pathname !== '/api/host-sessions') return new Response('', { status: 404 })
      if (url.searchParams.get('page') === 'latest') {
        return jsonResponse({ sessions: entries.slice(0, 200), catalogPage: { version: 1, nextCursor: 'cursor-1', hasOlder: true } })
      }
      if (url.searchParams.get('page') === 'before' && url.searchParams.get('cursor') === 'cursor-1') {
        return jsonResponse({ sessions: entries.slice(200), catalogPage: { version: 1, nextCursor: null, hasOlder: false } })
      }
      return jsonResponse({ error: 'cursor_invalid' }, 400)
    })
    mockSolidDb.db = makeCatalogDb(fetchMock as typeof fetch)
    const { result } = renderCatalogOnlyHook()
    expect(result.current.lookupPageState).toBe('initial')
    expect(result.current.lookupStatus).toBe('idle')

    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupPageState).toBe('more')
    expect(result.current.lookupStatus).toBe('done')
    expect(result.current.threads).toHaveLength(200)
    expect(result.current.threads.some((row) => row.id === entries[200].sessionKey)).toBe(false)

    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupPageState).toBe('end')
    expect(result.current.lookupStatus).toBe('done')
    expect(result.current.threads).toHaveLength(201)
    expect(result.current.threads.some((row) => row.id === entries[200].sessionKey)).toBe(true)

    await act(async () => { await result.current.findMoreSessions() })
    expect(urls).toHaveLength(2)
    expect(urls[0].searchParams.get('page')).toBe('latest')
    expect(urls[0].searchParams.get('limit')).toBe('200')
    expect(urls[0].searchParams.get('harness')).toBe('codex')
    expect([...urls[0].searchParams.keys()].sort()).toEqual(['harness', 'limit', 'page'])
    expect(urls[1].searchParams.get('page')).toBe('before')
    expect(urls[1].searchParams.get('cursor')).toBe('cursor-1')
    expect([...urls[1].searchParams.keys()].sort()).toEqual(['cursor', 'harness', 'limit', 'page'])
    expect(urls.some((url) => /search|query|content|message/iu.test([...url.searchParams.keys()].join(',')))).toBe(false)
  })

  it('pages through 401 entries, keeps cross-device same-native rows, ignores unknown entries, and ends', async () => {
    const entries = Array.from({ length: 401 }, (_, index) => makeCatalogEntry(index))
    entries[200] = makeCatalogEntry(200, {
      sessionKey: 'codex:device-a:shared',
      deviceId: 'device-a',
      nativeSessionId: 'shared-native',
    })
    entries[201] = makeCatalogEntry(201, {
      sessionKey: 'codex:device-b:shared',
      deviceId: 'device-b',
      nativeSessionId: 'shared-native',
    })
    const unknownEntries = [
      { sessionKey: 'codex:unknown:missing-device', harnessId: 'codex', nativeSessionId: 'missing-device', title: 'unknown' },
      { sessionKey: 'other:device:foreign', harnessId: 'other', harnessName: 'Other', nativeSessionId: 'foreign', deviceId: 'device', title: 'foreign', status: 'idle', resumable: true, updatedAt: '2027-01-01T00:00:00Z', deviceOnline: true },
    ]
    const urls: URL[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      urls.push(url)
      if (url.pathname !== '/api/host-sessions') return new Response('', { status: 404 })
      if (url.searchParams.get('page') === 'latest') {
        return jsonResponse({ sessions: entries.slice(0, 200), catalogPage: { version: 1, nextCursor: 'cursor-1', hasOlder: true } })
      }
      if (url.searchParams.get('cursor') === 'cursor-1') {
        return jsonResponse({ sessions: [...entries.slice(200, 400), ...unknownEntries], catalogPage: { version: 1, nextCursor: 'cursor-2', hasOlder: true } })
      }
      if (url.searchParams.get('cursor') === 'cursor-2') {
        return jsonResponse({ sessions: entries.slice(400), catalogPage: { version: 1, nextCursor: null, hasOlder: false } })
      }
      return jsonResponse({ error: 'cursor_invalid' }, 400)
    })
    mockSolidDb.db = makeCatalogDb(fetchMock as typeof fetch)
    const { result } = renderCatalogOnlyHook()

    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupPageState).toBe('more')
    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupPageState).toBe('more')
    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupPageState).toBe('end')
    expect(result.current.lookupStatus).toBe('done')
    expect(result.current.threads).toHaveLength(401)
    const ids = result.current.threads.map((row) => row.id)
    expect(ids).toContain('codex:device-a:shared')
    expect(ids).toContain('codex:device-b:shared')
    expect(ids).toContain(entries[400].sessionKey)
    expect(ids).not.toContain('codex:unknown:missing-device')
    expect(ids).not.toContain('other:device:foreign')
    expect(urls.map((url) => url.searchParams.get('page'))).toEqual(['latest', 'before', 'before'])
    expect(urls.map((url) => url.searchParams.get('cursor'))).toEqual([null, 'cursor-1', 'cursor-2'])
    await act(async () => { await result.current.findMoreSessions() })
    expect(urls).toHaveLength(3)
  })

  it('reports legacy bounded range when the old service omits catalogPage and never requests again', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ sessions: [makeCatalogEntry(1)] }))
    mockSolidDb.db = makeCatalogDb(fetchMock as typeof fetch)
    const { result } = renderCatalogOnlyHook()

    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupPageState).toBe('legacy')
    expect(result.current.lookupStatus).toBe('done')
    expect(result.current.threads.map((row) => row.id)).toEqual(['codex:device:1'])
    await act(async () => { await result.current.findMoreSessions() })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.current.lookupPageState).toBe('legacy')
  })

  it('marks unsupported on explicit unsupported_pagination or 404 and stops further requests', async () => {
    for (const [status, body] of [
      [400, { error: { code: 'unsupported_pagination' } }],
      [404, { error: 'not_found' }],
    ] as const) {
      const fetchMock = vi.fn(async () => jsonResponse(body, status))
      mockSolidDb.db = makeCatalogDb(fetchMock as typeof fetch)
      const { result, unmount } = renderCatalogOnlyHook()
      await act(async () => { await result.current.findMoreSessions() })
      expect(result.current.lookupPageState).toBe('unsupported')
      expect(result.current.lookupStatus).toBe('error')
      await act(async () => { await result.current.findMoreSessions() })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(result.current.lookupPageState).toBe('unsupported')
      unmount()
    }
  })

  it('keeps the original page state on transient errors and retries the same page', async () => {
    const entries = [makeCatalogEntry(0), makeCatalogEntry(1)]
    const responses = [
      () => new Response('', { status: 503 }),
      () => jsonResponse({ sessions: [entries[0]], catalogPage: { version: 1, nextCursor: 'cursor-1', hasOlder: true } }),
      () => new Response('', { status: 503 }),
      () => jsonResponse({ sessions: [entries[1]], catalogPage: { version: 1, nextCursor: null, hasOlder: false } }),
    ]
    const urls: URL[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      urls.push(new URL(String(input)))
      const next = responses.shift()
      return next ? next() : new Response('', { status: 500 })
    })
    mockSolidDb.db = makeCatalogDb(fetchMock as typeof fetch)
    const { result } = renderCatalogOnlyHook()

    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupStatus).toBe('error')
    expect(result.current.lookupPageState).toBe('initial')
    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupStatus).toBe('done')
    expect(result.current.lookupPageState).toBe('more')
    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupStatus).toBe('error')
    expect(result.current.lookupPageState).toBe('more')
    expect(result.current.threads.map((row) => row.id)).toEqual(['codex:device:0'])
    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupStatus).toBe('done')
    expect(result.current.lookupPageState).toBe('end')
    expect(result.current.threads.map((row) => row.id)).toEqual(['codex:device:0', 'codex:device:1'])
    expect(urls).toHaveLength(4)
    expect(urls[0].searchParams.get('page')).toBe('latest')
    expect(urls[1].searchParams.get('page')).toBe('latest')
    expect(urls[2].searchParams.get('page')).toBe('before')
    expect(urls[2].searchParams.get('cursor')).toBe('cursor-1')
    expect(urls[3].searchParams.get('page')).toBe('before')
    expect(urls[3].searchParams.get('cursor')).toBe('cursor-1')
  })

  it('enters restart on cursor_invalid and restarts manually from latest', async () => {
    const entries = [makeCatalogEntry(0), makeCatalogEntry(1)]
    const urls: URL[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      urls.push(url)
      if (url.searchParams.get('page') === 'latest') {
        return jsonResponse({ sessions: [entries[0]], catalogPage: { version: 1, nextCursor: 'stale-cursor', hasOlder: true } })
      }
      if (url.searchParams.get('cursor') === 'stale-cursor') {
        return jsonResponse({ error: 'cursor_invalid' }, 400)
      }
      return jsonResponse({ sessions: [], catalogPage: { version: 1, nextCursor: null, hasOlder: false } })
    })
    mockSolidDb.db = makeCatalogDb(fetchMock as typeof fetch)
    const { result } = renderCatalogOnlyHook()

    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupPageState).toBe('more')
    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupPageState).toBe('restart')
    expect(result.current.lookupStatus).toBe('error')
    expect(result.current.threads.map((row) => row.id)).toEqual(['codex:device:0'])

    await act(async () => { await result.current.findMoreSessions() })
    expect(urls).toHaveLength(3)
    expect(urls[2].searchParams.get('page')).toBe('latest')
    expect(urls[2].searchParams.get('cursor')).toBeNull()
    expect(result.current.lookupPageState).toBe('more')
    expect(result.current.lookupStatus).toBe('done')
  })

  it('does not loop on duplicate cursors and asks for a manual restart', async () => {
    const entries = [makeCatalogEntry(0), makeCatalogEntry(1), makeCatalogEntry(2)]
    const urls: URL[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      urls.push(url)
      if (url.searchParams.get('page') === 'latest') {
        if (urls.length === 1) {
          return jsonResponse({ sessions: [entries[0]], catalogPage: { version: 1, nextCursor: 'same-cursor', hasOlder: true } })
        }
        return jsonResponse({ sessions: [entries[2]], catalogPage: { version: 1, nextCursor: null, hasOlder: false } })
      }
      if (url.searchParams.get('cursor') === 'same-cursor') {
        return jsonResponse({ sessions: [entries[1]], catalogPage: { version: 1, nextCursor: 'same-cursor', hasOlder: true } })
      }
      return jsonResponse({ sessions: [], catalogPage: { version: 1, nextCursor: null, hasOlder: false } })
    })
    mockSolidDb.db = makeCatalogDb(fetchMock as typeof fetch)
    const { result } = renderCatalogOnlyHook()

    await act(async () => { await result.current.findMoreSessions() })
    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupPageState).toBe('restart')
    expect(result.current.lookupStatus).toBe('error')
    expect(urls).toHaveLength(2)

    await act(async () => { await result.current.findMoreSessions() })
    expect(urls).toHaveLength(3)
    expect(urls[2].searchParams.get('page')).toBe('latest')
    expect(result.current.lookupPageState).toBe('end')
  })

  it('coalesces synchronous double clicks into a single request', async () => {
    let release!: (response: Response) => void
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { release = resolve }))
    mockSolidDb.db = makeCatalogDb(fetchMock as typeof fetch)
    const { result } = renderCatalogOnlyHook()

    let first!: Promise<void>
    let second!: Promise<void>
    act(() => {
      first = result.current.findMoreSessions()
      second = result.current.findMoreSessions()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.current.lookupStatus).toBe('loading')
    expect(result.current.lookupPageState).toBe('initial')
    release(jsonResponse({ sessions: [makeCatalogEntry(0)], catalogPage: { version: 1, nextCursor: null, hasOlder: false } }))
    await act(async () => { await Promise.all([first, second]) })
    expect(result.current.lookupStatus).toBe('done')
    expect(result.current.lookupPageState).toBe('end')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('drops a late older-page result after account and Pod switch and restarts the new binding at initial', async () => {
    let releaseBefore!: (response: Response) => void
    const oldUrls: URL[] = []
    const fetchOld = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      oldUrls.push(url)
      if (url.searchParams.get('page') === 'latest') {
        return jsonResponse({ sessions: [makeCatalogEntry(0)], catalogPage: { version: 1, nextCursor: 'old-cursor', hasOlder: true } })
      }
      return new Promise<Response>((resolve) => { releaseBefore = resolve })
    })
    mockSolidDb.db = makeCatalogDb(fetchOld as typeof fetch)
    mockSolidDb.scopeKey = 'scope-alice'
    const { result, rerender } = renderCatalogOnlyHook()

    await act(async () => { await result.current.findMoreSessions() })
    expect(result.current.lookupPageState).toBe('more')
    let pending!: Promise<void>
    act(() => { pending = result.current.findMoreSessions() })
    expect(fetchOld).toHaveBeenCalledTimes(2)
    expect(oldUrls[1].searchParams.get('page')).toBe('before')
    expect(oldUrls[1].searchParams.get('cursor')).toBe('old-cursor')

    const bobPod = 'https://bob.example/bob/'
    const newUrls: URL[] = []
    const fetchNew = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      newUrls.push(url)
      return jsonResponse({ sessions: [makeCatalogEntry(9, { sessionKey: 'codex:bob:9', title: 'new-account' })], catalogPage: { version: 1, nextCursor: null, hasOlder: false } })
    })
    const dbNew = makeCatalogDb(fetchNew as typeof fetch, `${bobPod}profile/card#me`) as any
    dbNew.getPodUrl = () => bobPod
    mockSolidDb.db = dbNew
    mockSolidDb.scopeKey = 'scope-bob'
    rerender()
    releaseBefore(jsonResponse({
      sessions: [makeCatalogEntry(1, { sessionKey: 'codex:old:secret', title: 'old-secret' })],
      catalogPage: { version: 1, nextCursor: null, hasOlder: false },
    }))
    await act(async () => { await pending })

    expect(result.current.lookupPageState).toBe('initial')
    expect(result.current.lookupStatus).toBe('idle')
    expect(result.current.threads.some((row) => row.id === 'codex:old:secret')).toBe(false)

    await act(async () => { await result.current.findMoreSessions() })
    expect(newUrls).toHaveLength(1)
    expect(newUrls[0].searchParams.get('page')).toBe('latest')
    expect(newUrls[0].searchParams.get('cursor')).toBeNull()
    expect(result.current.threads.some((row) => row.id === 'codex:bob:9')).toBe(true)
    expect(result.current.threads.some((row) => row.id === 'codex:old:secret')).toBe(false)
    expect(result.current.lookupPageState).toBe('end')
    mockSolidDb.scopeKey = 'scope-alice'
  })

})
