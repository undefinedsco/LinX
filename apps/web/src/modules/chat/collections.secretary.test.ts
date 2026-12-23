import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentResource, chatResource, contactResource, threadResource } from '@undefineds.co/models'
import { agentResourceId } from '@/lib/data/resource-identity'
import { favoriteHooks } from '@/modules/favorites/collections'

const {
  collectionOptions,
  collectionStates,
  createCollectionMock,
  invalidateQueriesMock,
} = vi.hoisted(() => {
  const collectionOptions = new Map<string, any>()
  const collectionStates = new Map<string, Map<string, Record<string, unknown>>>()
  const invalidateQueriesMock = vi.fn()

  function createCollectionMock(options: {
    queryKey?: string[]
    resource?: unknown
    getDb?: () => {
      insert?: (resource: unknown) => {
        values: (row: Record<string, unknown>) => {
          execute: () => Promise<unknown>
        }
      }
    } | null
  }) {
    const key = options.queryKey?.join('/') || `collection-${collectionStates.size}`
    collectionOptions.set(key, options)
    const state = new Map<string, Record<string, unknown>>()
    collectionStates.set(key, state)

    return {
      state,
      _state: {
        syncedData: state,
        syncedKeys: new Set<string>(),
        optimisticDeletes: new Set<string>(),
        optimisticUpserts: new Map<string, unknown>(),
        size: 0,
      },
      get: vi.fn((id: string) => state.get(id)),
      keys: vi.fn(() => state.keys()),
      isReady: vi.fn(() => true),
      preload: vi.fn(async () => undefined),
      insert: vi.fn((row: Record<string, unknown>) => {
        const id = typeof row.id === 'string' ? row.id : crypto.randomUUID()
        if (state.has(id)) {
          const error = new Error(`Cannot insert document with ID "${id}" because it already exists in the collection`)
          error.name = 'CollectionOperationError'
          throw error
        }
        const next = { ...row, id }
        state.set(id, next)
        const persistence = Promise.resolve().then(async () => {
          const db = options.getDb?.()
          const resource = options.resource
          if (!db?.insert || !resource) {
            return
          }
          await db.insert(resource).values(next).execute()
        })
        return { isPersisted: { promise: persistence } }
      }),
      update: vi.fn((id: string, updater: (draft: Record<string, unknown>) => void) => {
        const next = { ...(state.get(id) ?? { id }) }
        updater(next)
        state.set(id, next)
        return { isPersisted: { promise: Promise.resolve() } }
      }),
      delete: vi.fn((id: string) => {
        state.delete(id)
        return { isPersisted: { promise: Promise.resolve() } }
      }),
      fetch: vi.fn(async () => Array.from(state.values())),
      subscribeToPod: vi.fn(async () => () => undefined),
      utils: {
        refetch: vi.fn(async () => Array.from(state.values())),
        writeDelete: vi.fn((ids: string | string[]) => {
          const keys = Array.isArray(ids) ? ids : [ids]
          keys.forEach((id) => state.delete(id))
        }),
        writeUpsert: vi.fn((row: Record<string, unknown>) => {
          if (typeof row.id === 'string') {
            state.set(row.id, row)
          }
        }),
      },
    }
  }

  return { collectionOptions, collectionStates, createCollectionMock, invalidateQueriesMock }
})

vi.mock('@/lib/data/pod-collection', () => ({
  createPodCollection: vi.fn(createCollectionMock),
}))

vi.mock('@/modules/favorites/collections', () => ({
  favoriteHooks: { onStarredChange: vi.fn(async () => undefined) },
}))

vi.mock('@/providers/query-provider', () => ({
  queryClient: {
    cancelQueries: vi.fn(async () => undefined),
    invalidateQueries: invalidateQueriesMock,
  },
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({ db: null }),
}))

import {
  chatCollection,
  chatOps,
  projectChatSummary,
  configureChatContactsPort,
  initializeChatCollections,
  isLinxDefaultSecretaryBootstrapSettling,
  LINX_DEFAULT_SECRETARY,
  messageCollection,
  SECRETARY_BOOTSTRAP_TIMEOUT_MS,
  SecretaryBootstrapSupersededError,
  SecretaryBootstrapTimeoutError,
  threadCollection,
} from './collections'

configureChatContactsPort({
  agentCollection: createCollectionMock({ queryKey: ['agents'] }) as any,
  contactCollection: createCollectionMock({ queryKey: ['contacts'] }) as any,
})

describe('chatOps collection subscriptions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    collectionStates.forEach((state) => state.clear())
  })

  afterEach(() => {
    initializeChatCollections(null)
  })

  it('returns a no-op subscription when no database is available', async () => {
    initializeChatCollections(null)

    const unsubscribe = await chatOps.subscribeToPod()

    expect(unsubscribe).toBeTypeOf('function')
    expect(chatCollection.subscribeToPod).not.toHaveBeenCalled()
    expect(threadCollection.subscribeToPod).not.toHaveBeenCalled()
    expect(messageCollection.subscribeToPod).not.toHaveBeenCalled()
  })

  it('subscribes to chat, thread, and message collections and disposes all subscriptions', async () => {
    const db = { name: 'chat-db' }
    const unsubscribeChat = vi.fn()
    const unsubscribeThread = vi.fn()
    const unsubscribeMessage = vi.fn()
    vi.mocked(chatCollection.subscribeToPod).mockResolvedValueOnce(unsubscribeChat)
    vi.mocked(threadCollection.subscribeToPod).mockResolvedValueOnce(unsubscribeThread)
    vi.mocked(messageCollection.subscribeToPod).mockResolvedValueOnce(unsubscribeMessage)
    await initializeChatCollections(db as any)

    const unsubscribe = await chatOps.subscribeToPod()
    unsubscribe()

    expect(chatCollection.subscribeToPod).toHaveBeenCalledWith(db)
    expect(threadCollection.subscribeToPod).toHaveBeenCalledWith(db)
    expect(messageCollection.subscribeToPod).toHaveBeenCalledWith(db)
    expect(unsubscribeChat).toHaveBeenCalledTimes(1)
    expect(unsubscribeThread).toHaveBeenCalledTimes(1)
    expect(unsubscribeMessage).toHaveBeenCalledTimes(1)
  })
})

describe('legacy thread metadata repair', () => {
  it('keeps the latest updatedAt value for each loaded thread subject', async () => {
    const resourceUrl = 'https://node-0000.undefineds.co/alice/.data/chat/chat-1/index.ttl'
    const threadIri = `${resourceUrl}#thread-1`
    const authenticatedFetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return new Response(`
          @prefix dcterms: <http://purl.org/dc/terms/> .
          @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
          @prefix sioc: <http://rdfs.org/sioc/ns#> .
          <${threadIri}> rdf:type sioc:Thread ; dcterms:modified
            "2026-06-02T01:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime>,
            "2026-06-02T03:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
        `, { status: 200, headers: { 'Content-Type': 'text/turtle' } })
      }
      return new Response(null, { status: 205 })
    })
    const transformRows = collectionOptions.get('threads')?.transformRows

    await expect(transformRows?.([
      { id: 'thread-1', parent: `${resourceUrl}#this` },
    ], {
      getDialect: () => ({ getAuthenticatedFetch: () => authenticatedFetchMock }),
      resolveRowIri: () => threadIri,
    })).resolves.toEqual([{ id: 'thread-1', parent: `${resourceUrl}#this` }])

    const patchCall = authenticatedFetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(patchCall).toBeDefined()
    expect(String(patchCall?.[1]?.body)).toContain(
      `<${threadIri}> <http://purl.org/dc/terms/modified> "2026-06-02T03:00:00.000Z"`,
    )
    expect(String(patchCall?.[1]?.body)).not.toContain('sioc/ns#has_parent')
  })

  it('discovers orphaned thread subjects inside a chat resource', async () => {
    const resourceUrl = 'https://node-0000.undefineds.co/alice/.data/chat/chat-1/index.ttl'
    const chatIri = `${resourceUrl}#this`
    const orphanThreadIri = `${resourceUrl}#orphan-thread`
    const authenticatedFetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return new Response(`
          @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
          @prefix sioc: <http://rdfs.org/sioc/ns#> .
          <${chatIri}> rdf:type <http://www.w3.org/ns/pim/meeting#LongChat> .
          <${orphanThreadIri}> rdf:type sioc:Thread .
        `, { status: 200, headers: { 'Content-Type': 'text/turtle' } })
      }
      return new Response(null, { status: 205 })
    })
    const transformRows = collectionOptions.get('chats')?.transformRows

    await transformRows?.([{ id: 'chat-1', participants: [] }], {
      getDialect: () => ({ getAuthenticatedFetch: () => authenticatedFetchMock }),
      resolveRowIri: () => chatIri,
    })

    const patchCall = authenticatedFetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(String(patchCall?.[1]?.body)).toContain(
      `<${orphanThreadIri}> <http://rdfs.org/sioc/ns#has_parent> <${chatIri}>`,
    )
  })
})

describe('AI Secretary bootstrap', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    collectionStates.forEach((state) => state.clear())
  })

  afterEach(() => {
    vi.useRealTimers()
    initializeChatCollections(null)
  })

  function createSecretaryRows(options: {
    podBase?: string
    webId?: string
  } = {}) {
    const podBase = options.podBase ?? 'https://node-0000.undefineds.co/alice/'
    const webId = options.webId ?? 'https://id.undefineds.co/alice/profile/card#me'
    const chatIri = `${podBase}.data/chat/__secretary__/index.ttl#this`
    const contactIri = `${podBase}.data/contacts/__secretary__.ttl`
    const agentIri = `${podBase}agents/__secretary__/`
    const contactRow = {
      id: LINX_DEFAULT_SECRETARY.contactId,
      '@id': contactIri,
      name: LINX_DEFAULT_SECRETARY.title,
      about: agentIri,
      about: agentIri,
      contactType: 'agent',
    }
    const agentRow = {
      id: agentResourceId('__secretary__'),
      '@id': agentIri,
      name: LINX_DEFAULT_SECRETARY.title,
      provider: LINX_DEFAULT_SECRETARY.provider,
      model: LINX_DEFAULT_SECRETARY.model,
    }
    const chatRow = {
      id: LINX_DEFAULT_SECRETARY.chatId,
      '@id': chatIri,
      title: LINX_DEFAULT_SECRETARY.title,
      participants: [contactIri],
      createdAt: new Date('2026-06-02T00:00:00.000Z'),
      updatedAt: new Date('2026-06-02T00:00:00.000Z'),
    }

    return {
      podBase,
      webId,
      chatIri,
      contactIri,
      agentIri,
      contactRow,
      agentRow,
      chatRow,
    }
  }

  function createSecretaryDb(options: {
    rows?: ReturnType<typeof createSecretaryRows>
    chatSelectError?: Error
    existingResources?: boolean
    hangExactReads?: boolean
    existingPodDocuments?: boolean
    podDocumentError?: Error
    legacySingletonTurtle?: string
  } = {}) {
    const rows = options.rows ?? createSecretaryRows()
    const insertedRows: Array<{ resource: unknown; row: Record<string, unknown> }> = []
    const findByIdMock = vi.fn(async (resource: unknown, id: string) => {
      if (options.hangExactReads) {
        return await new Promise(() => {})
      }
      if (!options.existingResources) {
        return null
      }
      if (/^https?:\/\//.test(id)) {
        throw new Error('findById requires a base-relative resource id. Use findByIri(resource, iri) for full IRIs.')
      }
      if (resource === agentResource && id === LINX_DEFAULT_SECRETARY.agentId) {
        return rows.agentRow
      }
      if (resource === contactResource && id === LINX_DEFAULT_SECRETARY.contactResourceId) {
        return rows.contactRow
      }
      if (resource === chatResource && id === LINX_DEFAULT_SECRETARY.chatResourceId) {
        return rows.chatRow
      }
      return null
    })
    const insertMock = vi.fn((resource: unknown) => ({
      values(row: Record<string, unknown>) {
        insertedRows.push({ resource, row })
        return {
          execute: vi.fn(async () => [{ ...row }]),
        }
      },
    }))
    const authenticatedFetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        if (options.podDocumentError) {
          throw options.podDocumentError
        }
        if (options.legacySingletonTurtle) {
          return new Response(options.legacySingletonTurtle, {
            status: 200,
            headers: { 'Content-Type': 'text/turtle' },
          })
        }
        return new Response('', { status: options.existingPodDocuments ? 200 : 404 })
      }
      return new Response('', { status: 201 })
    })
    const db = {
      getDialect: () => ({
        getPodUrl: () => rows.podBase,
        getWebId: () => rows.webId,
        getAuthenticatedFetch: () => authenticatedFetchMock,
      }),
      findById: findByIdMock,
      resolveRowIri: vi.fn((resource: unknown, row: Record<string, unknown>) => {
        if (typeof row['@id'] === 'string') return row['@id']
        if (resource === chatResource) return rows.chatIri
        if (resource === contactResource) return rows.contactIri
        if (resource === agentResource) return rows.agentIri
        return null
      }),
      insert: insertMock,
      select: vi.fn(() => ({
        from(resource: unknown) {
          const query = {
            where: vi.fn(() => query),
            orderBy: vi.fn(() => query),
            execute: vi.fn(async () => {
              if (resource === chatResource) {
                if (options.chatSelectError) throw options.chatSelectError
                return [rows.chatRow]
              }
              return []
            }),
          }
          return query
        },
      })),
      updateByIri: vi.fn(async (_resource: unknown, iri: string, updates: Record<string, unknown>) => ({
        ...(iri === rows.chatIri ? rows.chatRow : {}),
        ...updates,
      })),
      updateById: vi.fn(async (_resource: unknown, id: string, updates: Record<string, unknown>) => ({
        ...(id === LINX_DEFAULT_SECRETARY.chatId ? rows.chatRow : {}),
        ...updates,
      })),
    }

    return { db, findByIdMock, insertMock, insertedRows, rows, authenticatedFetchMock }
  }

  it('writes Secretary contact and chat resources after bounded exact misses', async () => {
    const { db, findByIdMock, insertedRows, rows } = createSecretaryDb()

    await initializeChatCollections(db as any)

    await expect(chatOps.ensureLinxWelcome({ force: true })).resolves.toEqual({
      chatId: LINX_DEFAULT_SECRETARY.chatId,
      created: true,
    })
    expect(findByIdMock.mock.calls.map(([, id]) => id)).toEqual([
      LINX_DEFAULT_SECRETARY.contactResourceId,
      LINX_DEFAULT_SECRETARY.chatResourceId,
    ])
    expect(db.select).not.toHaveBeenCalled()
    expect(insertedRows).toHaveLength(2)
    expect(insertedRows.some(({ resource }) => resource === contactResource)).toBe(true)
    expect(insertedRows.some(({ resource }) => resource === chatResource)).toBe(true)
    expect(insertedRows.find(({ resource }) => resource === contactResource)?.row).toMatchObject({
      id: LINX_DEFAULT_SECRETARY.contactId,
      '@id': rows.contactIri,
      about: rows.agentIri,
    })
    expect(insertedRows.find(({ resource }) => resource === chatResource)?.row).toMatchObject({
      id: LINX_DEFAULT_SECRETARY.chatId,
      '@id': rows.chatIri,
      participants: [rows.contactIri],
    })
    expect(collectionStates.get('agents')?.get(LINX_DEFAULT_SECRETARY.agentId)).toMatchObject({
      id: LINX_DEFAULT_SECRETARY.agentId,
      '@id': rows.agentIri,
      name: LINX_DEFAULT_SECRETARY.title,
    })
  })

  it('defers a phone summary until the optimistic Secretary has been persisted', async () => {
    const { db, insertedRows } = createSecretaryDb()
    initializeChatCollections(db as any)
    const welcome = chatOps.ensureLinxWelcome()
    const id = LINX_DEFAULT_SECRETARY.chatId
    expect(chatCollection.get(id)).toBeDefined()
    const now = new Date()
    const summary = projectChatSummary(id, {
      lastMessageId: 'second', lastMessagePreview: '第二句', lastActiveAt: now, updatedAt: now,
    })
    const earlyWrites = vi.mocked(chatCollection.update).mock.calls.length
    await Promise.all([welcome, summary])
    expect(earlyWrites).toBe(0)
    expect(insertedRows.some(({ resource }) => resource === chatResource)).toBe(true)
    expect(chatCollection.get(id)?.lastMessagePreview).toBe('第二句')
  })

  it('persists Secretary rows when an optimistic row is already staged locally', async () => {
    const { db, findByIdMock, insertedRows, rows } = createSecretaryDb()
    initializeChatCollections(db as any)
    collectionStates.get('chats')?.set(LINX_DEFAULT_SECRETARY.chatId, rows.chatRow)

    await expect(chatOps.ensureLinxWelcome({ force: true })).resolves.toEqual({
      chatId: LINX_DEFAULT_SECRETARY.chatId,
      created: true,
    })
    expect(findByIdMock.mock.calls.map(([, id]) => id)).toEqual([
      LINX_DEFAULT_SECRETARY.contactResourceId,
      LINX_DEFAULT_SECRETARY.chatResourceId,
    ])
    expect(insertedRows).toHaveLength(2)
    expect(insertedRows.some(({ resource }) => resource === contactResource)).toBe(true)
    expect(insertedRows.some(({ resource }) => resource === chatResource)).toBe(true)
    expect(insertedRows.find(({ resource }) => resource === chatResource)?.row).toMatchObject({
      id: LINX_DEFAULT_SECRETARY.chatId,
      '@id': rows.chatIri,
    })
  })

  it('normalizes legacy Secretary labels in the local projection', () => {
    const { db, rows } = createSecretaryDb()
    initializeChatCollections(db as any)
    collectionStates.get('chats')?.set(LINX_DEFAULT_SECRETARY.chatId, {
      ...rows.chatRow,
      title: 'AI Secretary',
    })
    collectionStates.get('contacts')?.set(LINX_DEFAULT_SECRETARY.contactId, {
      ...rows.contactRow,
      name: 'AI Secretary',
    })

    chatOps.stageLinxDefaultSecretary(db as any)

    expect(collectionStates.get('chats')?.get(LINX_DEFAULT_SECRETARY.chatId)).toMatchObject({
      title: LINX_DEFAULT_SECRETARY.title,
    })
    expect(collectionStates.get('contacts')?.get(LINX_DEFAULT_SECRETARY.contactId)).toMatchObject({
      name: LINX_DEFAULT_SECRETARY.title,
    })
  })

  it('stages the Secretary contact when a persisted chat exists before contacts sync', () => {
    const { db, rows } = createSecretaryDb()
    initializeChatCollections(db as any)
    collectionStates.get('chats')?.set(LINX_DEFAULT_SECRETARY.chatId, rows.chatRow)

    chatOps.stageLinxDefaultSecretary(db as any)

    expect(collectionStates.get('contacts')?.get(LINX_DEFAULT_SECRETARY.contactId)).toMatchObject({
      id: LINX_DEFAULT_SECRETARY.contactId,
      name: LINX_DEFAULT_SECRETARY.title,
      '@id': rows.contactIri,
    })
  })

  it('does not require full chat collection queries when Secretary resources already exist', async () => {
    const { db, insertedRows } = createSecretaryDb({
      chatSelectError: new Error('SPARQL unavailable'),
      existingResources: true,
    })
    initializeChatCollections(db as any)

    await expect(chatOps.ensureLinxWelcome({ force: true })).resolves.toEqual({
      chatId: LINX_DEFAULT_SECRETARY.chatId,
      created: false,
    })
    expect(db.select).not.toHaveBeenCalled()
    expect(insertedRows).toEqual([])
  })

  it('keeps previews writable after verifying an existing Secretary without a new insert', async () => {
    const { db, insertedRows } = createSecretaryDb({ existingResources: true })
    await initializeChatCollections(db as any)
    await chatOps.ensureLinxWelcome()
    const id = LINX_DEFAULT_SECRETARY.chatId
    const now = new Date()
    await projectChatSummary(id, {
      lastMessageId: 'existing', lastMessagePreview: '已有会话', lastActiveAt: now, updatedAt: now,
    })
    expect(chatCollection.get(id)?.lastMessagePreview).toBe('已有会话')
    expect(chatCollection.update).toHaveBeenCalledTimes(1)
    expect(insertedRows).toEqual([])
  })

  it('repairs legacy duplicate Secretary timestamps with canonical values', async () => {
    const rows = createSecretaryRows()
    const { db, authenticatedFetchMock } = createSecretaryDb({
      rows,
      existingResources: true,
      legacySingletonTurtle: `
        @prefix dcterms: <http://purl.org/dc/terms/> .
        @prefix udfs: <https://undefineds.co/ns#> .
        <${rows.chatIri}>
          dcterms:title "LinX 主理人" ;
          dcterms:created "2026-06-02T00:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> ;
          dcterms:modified "2026-06-02T01:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime>,
            "2026-06-02T03:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> ;
          udfs:lastActiveAt "2026-06-02T02:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime>,
            "2026-06-02T04:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
      `,
    })
    initializeChatCollections(db as any)

    await expect(chatOps.ensureLinxWelcome({ force: true })).resolves.toMatchObject({
      chatId: LINX_DEFAULT_SECRETARY.chatId,
      created: false,
    })

    const patchCall = authenticatedFetchMock.mock.calls.find(([, init]) => (
      init?.method === 'PATCH' && String(init.body).includes(rows.chatIri)
    ))
    expect(patchCall).toBeDefined()
    expect(String(patchCall?.[1]?.body)).toContain(
      `<${rows.chatIri}> <http://purl.org/dc/terms/modified> "2026-06-02T03:00:00.000Z"`,
    )
    expect(String(patchCall?.[1]?.body)).toContain(
      `<${rows.chatIri}> <https://undefineds.co/ns#lastActiveAt> "2026-06-02T04:00:00.000Z"`,
    )
  })

  it('continues bootstrap when missing exact reads hang', async () => {
    vi.useFakeTimers()
    const { db, insertedRows } = createSecretaryDb({
      hangExactReads: true,
    })
    initializeChatCollections(db as any)

    const resultPromise = chatOps.ensureLinxWelcome({ force: true })
    await vi.advanceTimersByTimeAsync(6_000)

    await expect(resultPromise).resolves.toEqual({
      chatId: LINX_DEFAULT_SECRETARY.chatId,
      created: true,
    })
    expect(insertedRows.map(({ resource }) => resource)).toEqual([
      contactResource,
      chatResource,
    ])
    vi.useRealTimers()
  })

  it('does not repeat inserts when exact reads hang but Pod documents already exist', async () => {
    vi.useFakeTimers()
    const { db, insertedRows, authenticatedFetchMock } = createSecretaryDb({
      hangExactReads: true,
      existingPodDocuments: true,
    })
    initializeChatCollections(db as any)

    const resultPromise = chatOps.ensureLinxWelcome({ force: true })
    await vi.advanceTimersByTimeAsync(6_000)

    await expect(resultPromise).resolves.toEqual({
      chatId: LINX_DEFAULT_SECRETARY.chatId,
      created: false,
    })
    expect(authenticatedFetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/.data/contacts/__secretary__.ttl'),
      expect.objectContaining({ method: 'GET' }),
    )
    expect(authenticatedFetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/.data/chat/__secretary__/index.ttl'),
      expect.objectContaining({ method: 'GET' }),
    )
    expect(insertedRows).toEqual([])
  })

  it('does not create duplicate Secretary rows when both existence reads are indeterminate', async () => {
    vi.useFakeTimers()
    const { db, insertedRows } = createSecretaryDb({
      hangExactReads: true,
      podDocumentError: new Error('temporary network failure'),
    })
    initializeChatCollections(db as any)

    const resultPromise = chatOps.ensureLinxWelcome({ force: true })
    await vi.advanceTimersByTimeAsync(6_000)

    await expect(resultPromise).resolves.toEqual({
      chatId: LINX_DEFAULT_SECRETARY.chatId,
      created: false,
    })
    const now = new Date()
    await projectChatSummary(LINX_DEFAULT_SECRETARY.chatId, {
      lastMessageId: 'followup', lastMessagePreview: '第二句', lastActiveAt: now, updatedAt: now,
    })
    expect(chatCollection.update).not.toHaveBeenCalled()
    expect(insertedRows).toEqual([])
  })

  it('times out never-settling persistence without dropping the local Secretary projection', async () => {
    vi.useFakeTimers()
    const { db, rows } = createSecretaryDb({
      chatSelectError: new Error('Collection queries over plain LDP are not supported'),
    })
    db.insert = vi.fn(() => ({
      values() {
        return {
          execute: vi.fn(async () => new Promise(() => {})),
        }
      },
    }))
    await initializeChatCollections(db as any)

    const resultPromise = chatOps.ensureLinxWelcome({ force: true })
    const timeoutResult = expect(resultPromise).rejects.toMatchObject({
      kind: 'timeout',
      name: 'SecretaryBootstrapTimeoutError',
      recoverable: true,
    })

    expect(isLinxDefaultSecretaryBootstrapSettling()).toBe(true)
    await expect(chatCollection.fetch()).resolves.toEqual([
      expect.objectContaining({
        id: LINX_DEFAULT_SECRETARY.chatId,
        '@id': rows.chatIri,
        title: LINX_DEFAULT_SECRETARY.title,
      }),
    ])

    const now = new Date()
    const pendingSummary = expect(projectChatSummary(LINX_DEFAULT_SECRETARY.chatId, {
      lastMessageId: 'pending', lastMessagePreview: 'pending', lastActiveAt: now, updatedAt: now,
    })).rejects.toMatchObject({ kind: 'timeout' })
    await vi.advanceTimersByTimeAsync(SECRETARY_BOOTSTRAP_TIMEOUT_MS)

    await pendingSummary
    expect(chatCollection.update).not.toHaveBeenCalled()
    await timeoutResult
    expect(isLinxDefaultSecretaryBootstrapSettling()).toBe(false)
    await expect(chatCollection.fetch()).resolves.toEqual([
      expect.objectContaining({
        id: LINX_DEFAULT_SECRETARY.chatId,
        '@id': rows.chatIri,
        title: LINX_DEFAULT_SECRETARY.title,
      }),
    ])
  })

  it('returns the staged Secretary after timeout when the Pod chat query succeeds empty', async () => {
    vi.useFakeTimers()
    const { db, rows } = createSecretaryDb()
    db.insert = vi.fn(() => ({
      values() {
        return {
          execute: vi.fn(async () => new Promise(() => {})),
        }
      },
    }))
    db.select = vi.fn(() => ({
      from() {
        const query = {
          orderBy: vi.fn(() => query),
          execute: vi.fn(async () => []),
        }
        return query
      },
    }))
    await initializeChatCollections(db as any)

    const resultPromise = chatOps.ensureLinxWelcome({ force: true })
    const timeoutResult = expect(resultPromise).rejects.toMatchObject({
      kind: 'timeout',
      recoverable: true,
    })
    await vi.advanceTimersByTimeAsync(SECRETARY_BOOTSTRAP_TIMEOUT_MS)
    await timeoutResult

    expect(isLinxDefaultSecretaryBootstrapSettling()).toBe(false)
    await expect(chatCollection.fetch()).resolves.toEqual([
      expect.objectContaining({
        id: LINX_DEFAULT_SECRETARY.chatId,
        '@id': rows.chatIri,
        title: LINX_DEFAULT_SECRETARY.title,
      }),
    ])
    expect(db.select).not.toHaveBeenCalled()
  })

  it('lets a multi-step cold bootstrap run past the 10s aggregate while it keeps progressing', async () => {
    vi.useFakeTimers()
    const { db, findByIdMock, authenticatedFetchMock } = createSecretaryDb()
    await initializeChatCollections(db as any)

    // Existence, metadata hydration and thread reads make progress every 4s.
    // Their total exceeds 10s, but no individual step is stalled.
    const inner = findByIdMock.getMockImplementation()!
    findByIdMock.mockImplementation(async (resource: unknown, id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 4_000))
      return inner(resource, id)
    })
    const fetchInner = authenticatedFetchMock.getMockImplementation()!
    authenticatedFetchMock.mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 4_000))
      return fetchInner(...args)
    })

    const resultPromise = chatOps.ensureLinxWelcome({ force: true })
    await vi.advanceTimersByTimeAsync(20_000)

    await expect(resultPromise).resolves.toMatchObject({
      chatId: LINX_DEFAULT_SECRETARY.chatId,
      created: true,
    })
    expect(isLinxDefaultSecretaryBootstrapSettling()).toBe(false)
  })

  it('still fails a genuine stall where no operation ever completes', async () => {
    vi.useFakeTimers()
    const { db } = createSecretaryDb()
    // An exact-read timeout has a separate, verified LDP existence path.
    // Stall the actual persistence rather than mistaking that recovery for a hang.
    db.insert = vi.fn(() => ({ values: () => ({ execute: () => new Promise(() => {}) }) }))
    await initializeChatCollections(db as any)

    const resultPromise = chatOps.ensureLinxWelcome({ force: true })
    const stallResult = expect(resultPromise).rejects.toMatchObject({
      kind: 'timeout',
      name: 'SecretaryBootstrapTimeoutError',
      recoverable: true,
    })
    await vi.advanceTimersByTimeAsync(SECRETARY_BOOTSTRAP_TIMEOUT_MS)
    await stallResult
  })

  it('shares one in-flight bootstrap between a second caller and a forced retry', async () => {
    vi.useFakeTimers()
    const { db, insertedRows } = createSecretaryDb()
    const insertSpy = db.insert as unknown as ReturnType<typeof vi.fn>
    await initializeChatCollections(db as any)

    const first = chatOps.ensureLinxWelcome({ force: true })
    const second = chatOps.ensureLinxWelcome({ force: true })
    await vi.advanceTimersByTimeAsync(7_000)

    await expect(Promise.all([first, second])).resolves.toHaveLength(2)
    // One shared run must not double-insert the Secretary rows.
    const insertedChatRows = insertedRows.filter(({ resource }) => resource === contactResource
      || resource === chatResource)
    expect(insertSpy).toHaveBeenCalledTimes(2)
    expect(insertedChatRows).toHaveLength(2)
  })

  function pendingSecretaryWrites(contactFailure?: Error) {
    const { db } = createSecretaryDb()
    const persisted = new Map<unknown, Record<string, unknown>>()
    const completions: Array<() => void> = []
    db.findById.mockImplementation(async (resource: unknown) => persisted.get(resource) ?? null)
    db.insert = vi.fn((resource: unknown) => ({
      values(row: Record<string, unknown>) {
        return {
          execute: vi.fn(async () => {
            if (resource === contactResource && contactFailure) throw contactFailure
            return new Promise((resolve) => completions.push(() => {
              persisted.set(resource, row)
              resolve([{ ...row }])
            }))
          }),
        }
      },
    }))
    return { db, complete: () => completions.splice(0).forEach((finish) => finish()) }
  }

  it('keeps timed-out writes singleflight across retry and an A -> B -> A switch', async () => {
    vi.useFakeTimers()
    const first = pendingSecretaryWrites()
    const second = createSecretaryDb()
    await initializeChatCollections(first.db as any)
    const stalled = chatOps.ensureLinxWelcome()
    const outcome = expect(stalled).rejects.toBeInstanceOf(SecretaryBootstrapTimeoutError)
    await vi.advanceTimersByTimeAsync(SECRETARY_BOOTSTRAP_TIMEOUT_MS)
    await outcome
    await expect(chatOps.ensureLinxWelcome({ force: true })).rejects.toBeInstanceOf(SecretaryBootstrapTimeoutError)
    expect(first.db.insert).toHaveBeenCalledTimes(2)

    await initializeChatCollections(second.db as any)
    await expect(chatOps.ensureLinxWelcome()).resolves.toMatchObject({ created: true })
    await initializeChatCollections(first.db as any)
    await expect(chatOps.ensureLinxWelcome()).rejects.toBeInstanceOf(SecretaryBootstrapTimeoutError)
    expect(first.db.insert).toHaveBeenCalledTimes(2)

    first.complete()
    await vi.advanceTimersByTimeAsync(0)
    await expect(chatOps.ensureLinxWelcome()).resolves.toMatchObject({ created: false })
    expect(first.db.insert).toHaveBeenCalledTimes(2)
  })

  it('reports a real failure immediately while retaining the other write drain barrier', async () => {
    vi.useFakeTimers()
    const denied = new Error('HTTP 403 Forbidden')
    const pending = pendingSecretaryWrites(denied)
    await initializeChatCollections(pending.db as any)
    await expect(chatOps.ensureLinxWelcome()).rejects.toBe(denied)
    expect(isLinxDefaultSecretaryBootstrapSettling()).toBe(false)
    await expect(chatOps.ensureLinxWelcome({ force: true })).rejects.toBe(denied)
    expect(pending.db.insert).toHaveBeenCalledTimes(2)
    pending.complete()
    await vi.advanceTimersByTimeAsync(0)
  })

  it('stops a superseded account from starting new writes after a context switch', async () => {
    vi.useFakeTimers()
    const { db, insertedRows } = createSecretaryDb()
    // The first existence read never resolves, so the run is still inside its
    // first step when the account changes.
    const inner = (db.findById as any).getMockImplementation()
    let first = true
    ;(db.findById as any).mockImplementation(async (...args: unknown[]) => {
      if (first) {
        first = false
        await new Promise(() => {})
      }
      return inner?.(...args)
    })
    await initializeChatCollections(db as any)

    const staleRun = chatOps.ensureLinxWelcome()
    const staleResult = expect(staleRun).rejects.toBeInstanceOf(SecretaryBootstrapSupersededError)

    // A different account becomes current while the old run is still in flight.
    await initializeChatCollections({ id: 'second-db' } as any)

    await vi.advanceTimersByTimeAsync(0)
    await staleResult
    // The stale generation must not have created Secretary rows for the old
    // account once it stops being current.
    expect(insertedRows.filter(({ resource }) => resource === contactResource
      || resource === chatResource)).toHaveLength(0)
  })

  it('does not publish an older account bootstrap after a new database is active', async () => {
    const firstRows = createSecretaryRows({
      podBase: 'https://node-0000.undefineds.co/alice/',
      webId: 'https://id.undefineds.co/alice/profile/card#me',
    })
    const secondRows = createSecretaryRows({
      podBase: 'https://node-0000.undefineds.co/bob/',
      webId: 'https://id.undefineds.co/bob/profile/card#me',
    })
    const { db: firstDb } = createSecretaryDb({ rows: firstRows })
    const { db: secondDb } = createSecretaryDb({ rows: secondRows })
    let resolveFirstContact: (() => void) | undefined
    let resolveFirstChat: (() => void) | undefined
    firstDb.insert = vi.fn((resource: unknown) => ({
      values(row: Record<string, unknown>) {
        return {
          execute: vi.fn(async () => new Promise((resolve) => {
            const complete = () => resolve([{ ...row }])
            if (resource === contactResource) {
              resolveFirstContact = complete
            } else if (resource === chatResource) {
              resolveFirstChat = complete
            }
          })),
        }
      },
    }))

    initializeChatCollections(firstDb as any)
    const firstBootstrap = chatOps.ensureLinxWelcome({ force: true })
    const firstOutcome = expect(firstBootstrap).rejects.toBeInstanceOf(SecretaryBootstrapSupersededError)
    await vi.waitFor(() => {
      expect(resolveFirstContact).toBeTypeOf('function')
      expect(resolveFirstChat).toBeTypeOf('function')
    })

    initializeChatCollections(secondDb as any)
    await expect(chatOps.ensureLinxWelcome({ force: true })).resolves.toEqual({
      chatId: LINX_DEFAULT_SECRETARY.chatId,
      created: true,
    })
    expect(collectionStates.get('chats')?.get(LINX_DEFAULT_SECRETARY.chatId)).toMatchObject({
      '@id': secondRows.chatIri,
    })

    resolveFirstContact?.()
    resolveFirstChat?.()
    await firstOutcome
    expect(collectionStates.get('chats')?.get(LINX_DEFAULT_SECRETARY.chatId)).toMatchObject({
      '@id': secondRows.chatIri,
    })
  })

  it('evicts a completed account Secretary cache before staging the next account', async () => {
    vi.useFakeTimers()
    const firstRows = createSecretaryRows({
      podBase: 'https://node-0000.undefineds.co/alice/',
      webId: 'https://id.undefineds.co/alice/profile/card#me',
    })
    const secondRows = createSecretaryRows({
      podBase: 'https://node-0000.undefineds.co/bob/',
      webId: 'https://id.undefineds.co/bob/profile/card#me',
    })
    const { db: firstDb } = createSecretaryDb({ rows: firstRows })
    const { db: secondDb } = createSecretaryDb({ rows: secondRows })

    initializeChatCollections(firstDb as any)
    await expect(chatOps.ensureLinxWelcome({ force: true })).resolves.toEqual({
      chatId: LINX_DEFAULT_SECRETARY.chatId,
      created: true,
    })
    expect(collectionStates.get('chats')?.get(LINX_DEFAULT_SECRETARY.chatId)).toMatchObject({
      '@id': firstRows.chatIri,
    })

    secondDb.insert = vi.fn(() => ({
      values() {
        return {
          execute: vi.fn(async () => new Promise(() => {})),
        }
      },
    }))
    initializeChatCollections(secondDb as any)
    const secondBootstrap = chatOps.ensureLinxWelcome({ force: true })
    void secondBootstrap.catch(() => undefined)

    await expect(chatCollection.fetch()).resolves.toEqual([
      expect.objectContaining({
        id: LINX_DEFAULT_SECRETARY.chatId,
        '@id': secondRows.chatIri,
        title: LINX_DEFAULT_SECRETARY.title,
      }),
    ])
  })

  it('returns the staged Secretary chat while remote persistence is in flight', async () => {
    const { db, insertedRows, rows } = createSecretaryDb()
    const executeResolvers: Array<() => void> = []

    db.insert = vi.fn((resource: unknown) => ({
      values(row: Record<string, unknown>) {
        insertedRows.push({ resource, row })
        return {
          execute: vi.fn(async () => new Promise((resolve) => {
            executeResolvers.push(() => resolve([{ ...row }]))
          })),
        }
      },
    }))
    db.select = vi.fn(() => ({
      from() {
        const query = {
          orderBy: vi.fn(() => query),
          where: vi.fn(() => query),
          execute: vi.fn(async () => new Promise(() => {})),
        }
        return query
      },
    }))

    initializeChatCollections(db as any)
    const bootstrapPromise = chatOps.ensureLinxWelcome({ force: true })

    await expect(chatCollection.fetch()).resolves.toEqual([
      expect.objectContaining({
        id: LINX_DEFAULT_SECRETARY.chatId,
        '@id': rows.chatIri,
        title: LINX_DEFAULT_SECRETARY.title,
      }),
    ])
    expect(db.select).not.toHaveBeenCalled()
    expect(insertedRows).toEqual([])
    expect(bootstrapPromise).toBeInstanceOf(Promise)
    await vi.waitFor(() => expect(executeResolvers).toHaveLength(2))
    executeResolvers.forEach((finish) => finish())
    await bootstrapPromise
  })

  it('reads the staged Secretary without starting a parallel remote chat query', async () => {
    const { db, rows } = createSecretaryDb()
    let resolveContactInsert: (() => void) | null = null
    let resolveChatInsert: (() => void) | null = null

    db.insert = vi.fn((resource: unknown) => ({
      values(row: Record<string, unknown>) {
        return {
          execute: vi.fn(async () => new Promise((resolve) => {
            const complete = () => resolve([{ ...row }])
            if (resource === contactResource) {
              resolveContactInsert = complete
            } else if (resource === chatResource) {
              resolveChatInsert = complete
            } else {
              complete()
            }
          })),
        }
      },
    }))
    initializeChatCollections(db as any)
    const bootstrapPromise = chatOps.ensureLinxWelcome({ force: true })
    const initialFetch = chatCollection.fetch()

    await expect(initialFetch).resolves.toEqual([
      expect.objectContaining({
        id: LINX_DEFAULT_SECRETARY.chatId,
        '@id': rows.chatIri,
        title: LINX_DEFAULT_SECRETARY.title,
      }),
    ])
    expect(db.select).not.toHaveBeenCalled()

    await vi.waitFor(() => {
      expect(resolveContactInsert).toBeTypeOf('function')
      expect(resolveChatInsert).toBeTypeOf('function')
    })
    resolveContactInsert?.()
    resolveChatInsert?.()
    await expect(bootstrapPromise).resolves.toEqual({
      chatId: LINX_DEFAULT_SECRETARY.chatId,
      created: true,
    })
  })
})

describe('chat workspace persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    collectionStates.forEach((state) => state.clear())
  })

  afterEach(() => {
    initializeChatCollections(null)
  })

  function createWorkspaceDb(options: {
    threadWorkspace?: string
  } = {}) {
    const podBase = 'https://node-0000.undefineds.co/alice/'
    const threadRow = {
      id: 'thread-1/index.ttl#this',
      chat: `${podBase}.data/chat/__secretary__/index.ttl#this`,
      title: 'Default thread',
      workspace: options.threadWorkspace ?? null,
      createdAt: new Date('2026-06-02T00:00:00.000Z'),
      updatedAt: new Date('2026-06-02T00:00:00.000Z'),
    }
    const insertedRows: Array<{ resource: unknown; row: Record<string, unknown> }> = []
    const findById = vi.fn(async (resource: unknown, id: string) => {
      if (resource === threadResource && id === threadRow.id) {
        return threadRow
      }
      return null
    })
    const updateById = vi.fn(async (resource: unknown, id: string, updates: Record<string, unknown>) => {
      if (resource === threadResource && id === threadRow.id) {
        Object.assign(threadRow, updates)
        return threadRow
      }
      throw new Error(`unexpected updateById target ${id}`)
    })
    const db = {
      getDialect: () => ({
        getPodUrl: () => podBase,
        getWebId: () => `${podBase}profile/card#me`,
      }),
      findById,
      updateById,
      insert: vi.fn((resource: unknown) => ({
        values(row: Record<string, unknown>) {
          insertedRows.push({ resource, row })
          return {
            execute: vi.fn(async () => [{ ...row }]),
          }
        },
      })),
    }

    return { db, findById, updateById, insertedRows, threadRow }
  }

  it('binds the thread to the requested workspace URI without persisting a separate workspace resource', async () => {
    const { db, threadRow, updateById } = createWorkspaceDb()
    initializeChatCollections(db as any)

    const workspaceUri = 'linx://device-123/repo/linx'
    await expect(chatOps.ensureThreadWorkspace({
      threadId: threadRow.id,
      workspaceUri,
      title: 'LinX repo root',
      repoPath: '/repo/linx',
      folderPath: '/repo/linx',
      branch: 'main',
      baseRef: 'origin/main',
    })).resolves.toBe(workspaceUri)

    expect(collectionStates.get('workspaces')).toBeUndefined()
    expect(collectionStates.get('threads')?.get(threadRow.id)).toMatchObject({
      id: threadRow.id,
      workspace: workspaceUri,
    })
    expect(updateById).toHaveBeenCalledWith(
      threadResource,
      threadRow.id,
      expect.objectContaining({ workspace: workspaceUri }),
    )
  })
})

describe('chat star syncs to favorites', () => {
  it('reports starred chats to the favorites hub (聊天信息 and list menu share this path)', () => {
    chatCollection.state.set('chat-star', { id: 'chat-star', title: '小王', lastMessagePreview: '你好' } as any)

    chatOps.syncStarFavorite('chat-star', true)
    expect(favoriteHooks.onStarredChange).toHaveBeenCalledWith('chat', 'chat-star', true, expect.objectContaining({ title: '小王' }))

    chatOps.syncStarFavorite('chat-star', false)
    expect(favoriteHooks.onStarredChange).toHaveBeenLastCalledWith('chat', 'chat-star', false, expect.anything())
  })
})
