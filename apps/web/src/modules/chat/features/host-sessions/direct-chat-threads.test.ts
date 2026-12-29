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

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => mockSolidDb,
}))

import {
  clearHostSessionThreadsCache,
  patchCachedHostSessionThreadStar,
  readCachedHostSessionThreads,
  readDirectChatThreads,
  useHostSessionThreads,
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
    mockSolidDb.db = null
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
})
