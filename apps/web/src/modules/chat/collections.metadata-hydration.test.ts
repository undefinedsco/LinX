import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatResource, UDFS } from '@undefineds.co/models'

const getSolidDatasetSpy = vi.hoisted(() => vi.fn())
vi.mock('@inrupt/solid-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@inrupt/solid-client')>()
  return {
    ...actual,
    getSolidDataset: (...args: Parameters<typeof actual.getSolidDataset>) => {
      getSolidDatasetSpy(...args)
      return actual.getSolidDataset(...args)
    },
  }
})

import { chatCollection, chatOps, initializeChatCollections, threadCollection } from './collections'

const POD_URL = 'https://node.example/alice/'
const WEB_ID = 'https://id.example/alice/profile/card#me'
const OTHER_ID = 'https://id.example/bob/profile/card#me'

function createHydrationDb(rows: Record<string, unknown>[], authenticatedFetch: typeof fetch) {
  return {
    getDialect: () => ({
      getPodUrl: () => POD_URL,
      getWebId: () => WEB_ID,
      getAuthenticatedFetch: () => authenticatedFetch,
    }),
    getSession: () => ({
      info: { webId: WEB_ID },
      fetch: authenticatedFetch,
    }),
    resolveRowIri: vi.fn((resource: unknown, row: Record<string, unknown>) => {
      if (resource === chatResource) {
        return `${POD_URL}.data/chat/${row.id}`
      }
      return null
    }),
    select: () => ({
      from: () => ({
        orderBy: () => ({
          execute: async () => rows,
        }),
        execute: async () => rows,
      }),
    }),
    findById: vi.fn(async () => null),
  }
}

describe('chat metadata hydration', () => {
  afterEach(() => {
    initializeChatCollections(null)
    getSolidDatasetSpy.mockReset()
    vi.restoreAllMocks()
  })

  it('hydrates structured UDFS properties from #this/metadata-1 without overwriting existing fields', async () => {
    const resourceUrl = `${POD_URL}.data/chat/c-host/index.ttl`
    const chatIri = `${resourceUrl}#this`
    const metadataIri = `${chatIri}/metadata-1`
    const turtle = `
@prefix wf: <http://www.w3.org/2005/01/wf/flow#> .
@prefix schema: <http://schema.org/> .

<${chatIri}>
  schema:text "最近预览" ;
  wf:participant <${WEB_ID}>, <${OTHER_ID}> ;
  <${UDFS.metadata}> <${metadataIri}> .

<${metadataIri}>
  <${UDFS.term('source')}> "host-harness" ;
  <${UDFS.term('surfaceRole')}> "worker" ;
  <${UDFS.term('hideableAsWorker')}> "true" ;
  <${UDFS.term('harnessId')}> "harness-1" ;
  <${UDFS.term('harnessName')}> "Host Tool" ;
  <${UDFS.term('protocols')}> """{"hostHarness":{"source":"host-harness"}}""" ;
  <${UDFS.term('hostHarness')}> """{"surfaceRole":"worker"}""" ;
  <${UDFS.term('memberRoles')}> """{"${WEB_ID}":"owner"}""" .
`
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === resourceUrl) {
        return new Response(turtle, {
          status: 200,
          headers: { 'Content-Type': 'text/turtle' },
        })
      }
      return new Response('', { status: 404 })
    })

    const db = createHydrationDb([
      {
        id: 'c-host/index.ttl#this',
        '@id': chatIri,
        title: 'Worker Surface',
        metadata: { source: 'existing-source' },
      },
    ], fetchMock as typeof fetch)

    await initializeChatCollections(db as any)
    getSolidDatasetSpy.mockClear()
    const rows = await chatCollection.fetch({ refetch: true })
    const hydrated = rows.find((row) => row.id === 'c-host/index.ttl#this')

    expect(hydrated?.lastMessagePreview).toBe('最近预览')
    expect(hydrated?.metadata).toEqual({
      source: 'existing-source',
      surfaceRole: 'worker',
      hideableAsWorker: true,
      harnessId: 'harness-1',
      harnessName: 'Host Tool',
      protocols: { hostHarness: { source: 'host-harness' } },
      hostHarness: { surfaceRole: 'worker' },
      memberRoles: { [WEB_ID]: 'owner' },
    })
    // normalizeUpdatedAtSingletons (1) + hydrateChatRows (1)
    expect(getSolidDatasetSpy).toHaveBeenCalledTimes(2)
  })

  it('skips fetching index.ttl via hydrateChatRows when host-harness metadata, participants, and preview are already hydrated', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 404 }))

    const db = createHydrationDb([
      {
        id: 'c-source/index.ttl#this',
        '@id': `${POD_URL}.data/chat/c-source/index.ttl#this`,
        title: 'Source Chat',
        participants: [WEB_ID, OTHER_ID],
        lastMessagePreview: 'preview 1',
        metadata: { source: 'host-harness' },
      },
      {
        id: 'c-role/index.ttl#this',
        '@id': `${POD_URL}.data/chat/c-role/index.ttl#this`,
        title: 'Role Chat',
        participants: [WEB_ID, OTHER_ID],
        lastMessagePreview: 'preview 2',
        metadata: { surfaceRole: 'worker' },
      },
      {
        id: 'c-harness/index.ttl#this',
        '@id': `${POD_URL}.data/chat/c-harness/index.ttl#this`,
        title: 'Harness Chat',
        participants: [WEB_ID, OTHER_ID],
        lastMessagePreview: 'preview 3',
        metadata: { harnessId: 'h-1' },
      },
      {
        id: 'c-hh/index.ttl#this',
        '@id': `${POD_URL}.data/chat/c-hh/index.ttl#this`,
        title: 'HostHarness Chat',
        participants: [WEB_ID, OTHER_ID],
        lastMessagePreview: 'preview 4',
        metadata: { hostHarness: { source: 'host-harness' } },
      },
      {
        id: 'c-protocols/index.ttl#this',
        '@id': `${POD_URL}.data/chat/c-protocols/index.ttl#this`,
        title: 'Protocols Chat',
        participants: [WEB_ID, OTHER_ID],
        lastMessagePreview: 'preview 5',
        metadata: { protocols: { hostHarness: { source: 'host-harness' } } },
      },
    ], fetchMock as typeof fetch)

    await initializeChatCollections(db as any)
    getSolidDatasetSpy.mockClear()
    const rows = await chatCollection.fetch({ refetch: true })

    expect(rows).toHaveLength(5)
    // Only normalizeUpdatedAtSingletons fetches each row once; hydrateChatRows skips all 5.
    expect(getSolidDatasetSpy).toHaveBeenCalledTimes(5)
  })

  it('parses hideableAsWorker typed as xsd:boolean literal from #this/metadata-1', async () => {
    const resourceUrl = `${POD_URL}.data/chat/c-bool/index.ttl`
    const chatIri = `${resourceUrl}#this`
    const metadataIri = `${chatIri}/metadata-1`
    const turtle = `
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix wf: <http://www.w3.org/2005/01/wf/flow#> .
@prefix schema: <http://schema.org/> .

<${chatIri}>
  schema:text "布尔测试" ;
  wf:participant <${WEB_ID}>, <${OTHER_ID}> ;
  <${UDFS.metadata}> <${metadataIri}> .

<${metadataIri}>
  <${UDFS.term('hideableAsWorker')}> "true"^^xsd:boolean .
`
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === resourceUrl) {
        return new Response(turtle, {
          status: 200,
          headers: { 'Content-Type': 'text/turtle' },
        })
      }
      return new Response('', { status: 404 })
    })

    const db = createHydrationDb([
      {
        id: 'c-bool/index.ttl#this',
        '@id': chatIri,
        title: 'Bool Worker',
      },
    ], fetchMock as typeof fetch)

    await initializeChatCollections(db as any)
    getSolidDatasetSpy.mockClear()
    const rows = await chatCollection.fetch({ refetch: true })
    const hydrated = rows.find((row) => row.id === 'c-bool/index.ttl#this')

    expect(hydrated?.metadata).toEqual({ hideableAsWorker: true })
    expect(getSolidDatasetSpy).toHaveBeenCalledTimes(2)
  })

  it('persists SuperAgent mark in metadata.linx while preserving protocols.hostHarness and updatedAt', async () => {
    const originalUpdatedAt = new Date('2026-12-20T08:00:00.000Z')
    const threadId = 'c-host/index.ttl#hs_1'
    const updateById = vi.fn(async () => null)
    const db = {
      ...createHydrationDb([], (async () => new Response('', { status: 404 })) as typeof fetch),
      updateById,
      findById: vi.fn(async () => null),
    }

    await initializeChatCollections(db as any)
    await threadCollection.preload()
    ;(threadCollection.utils as { writeUpsert?: (row: Record<string, unknown>) => void }).writeUpsert?.({
      id: threadId,
      parent: `${POD_URL}.data/chat/c-host/index.ttl#this`,
      title: '调度会话',
      status: 'active',
      updatedAt: originalUpdatedAt,
      metadata: {
        protocols: { hostHarness: { source: 'host-harness', cwd: '/repo/xpod', gitBranch: 'staging' } },
        linx: { keepMe: 'yes' },
      },
    })

    await chatOps.setThreadSuperAgent(threadId, 'c-host/index.ttl#this', true)

    expect(updateById).toHaveBeenCalledTimes(1)
    const updatePayload = (updateById.mock.calls[0] as unknown[])[2] as Record<string, unknown>
    expect(updatePayload).toEqual({
      metadata: {
        protocols: { hostHarness: { source: 'host-harness', cwd: '/repo/xpod', gitBranch: 'staging' } },
        linx: { keepMe: 'yes', role: 'superagent' },
      },
    })
    expect('updatedAt' in updatePayload).toBe(false)
    expect(threadCollection.get(threadId)?.updatedAt).toEqual(originalUpdatedAt)
    expect(threadCollection.get(threadId)?.metadata).toEqual({
      protocols: { hostHarness: { source: 'host-harness', cwd: '/repo/xpod', gitBranch: 'staging' } },
      linx: { keepMe: 'yes', role: 'superagent' },
    })
  })
})
