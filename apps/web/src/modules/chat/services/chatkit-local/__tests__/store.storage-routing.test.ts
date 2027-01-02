import { describe, expect, it, vi } from 'vitest'
import { Parser } from 'sparqljs'
import { LocalChatKitStore } from '../store'

const successfulAuthFetch = () => vi.fn(async () => new Response(null, { status: 205 })) as any

describe('LocalChatKitStore storage routing', () => {
  it('inserts the staged secretary topic when the Pod has no matching Thread', async () => {
    const root = 'https://node-0000.undefineds.co/alice/'
    const values = vi.fn(() => ({ execute: vi.fn().mockResolvedValue(undefined) }))
    const db = {
      getDialect: () => ({ getPodUrl: () => root }),
      findById: vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce(null),
      insert: vi.fn(() => ({ values })),
    }
    const thread = {
      id: '__default__', title: '默认话题', status: { type: 'active' as const },
      created_at: 1, updated_at: 1, metadata: { chat_id: '__secretary__' },
    }
    const store = new LocalChatKitStore(db as any, root + 'profile/card#me', successfulAuthFetch(), thread, undefined, vi.fn())
    store.seedKnownThreads('__secretary__', [{ id: thread.id, createdAt: new Date(1000), status: 'active' }])
    await store.saveThread(thread, {} as any)
    expect(values).toHaveBeenCalledWith(expect.objectContaining({
      id: 'chat/__secretary__/index.ttl#__default__',
      parent: root + '.data/chat/__secretary__/index.ttl#this',
    }))
  })

  it('pushes message order, look-ahead limit and opaque cursors into Pod queries', async () => {
    const threadRef = 'https://node-0000.undefineds.co/alice/.data/index.ttl#thread-1'
    const chatRef = 'https://node-0000.undefineds.co/alice/.data/chat/default/index.ttl#this'
    const rows = [1, 2, 3].map((index) => ({
      id: `chat/default/1970/01/01/messages.ttl#row-${index}`,
      chat: chatRef,
      thread: threadRef,
      role: 'user',
      content: `message ${index}`,
      richContent: JSON.stringify({
        id: `user-${index}`,
        thread_id: 'thread-1',
        type: 'user_message',
        content: [{ type: 'input_text', text: `message ${index}` }],
        created_at: index,
      }),
      metadata: { chatkitItemId: `user-${index}` },
      status: 'completed',
      createdAt: new Date(index * 1000),
    }))
    const limit = vi.fn().mockReturnThis()
    const orderBy = vi.fn().mockReturnThis()
    const whereCursor = vi.fn().mockReturnThis()
    let executeCount = 0
    const execute = vi.fn(async () => {
      executeCount += 1
      return executeCount === 1 ? rows : rows.slice(2)
    })
    const query = { where: vi.fn().mockReturnThis(), orderBy, whereCursor, limit, execute }
    const db = {
      getDialect: () => ({ getPodUrl: () => 'https://node-0000.undefineds.co/alice/' }),
      select: vi.fn(() => ({ from: vi.fn(() => query) })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
      {
        id: 'thread-1',
        status: { type: 'active' },
        created_at: 1,
        updated_at: 1,
        metadata: { chat_id: 'default' },
      },
    )

    const first = await store.loadThreadItems('thread-1', undefined, 2, 'asc', {})
    const second = await store.loadThreadItems('thread-1', first.last_id, 2, 'asc', {})

    expect(first.data.map((item) => item.id)).toEqual(['user-1', 'user-2'])
    expect(first.has_more).toBe(true)
    expect(first.last_id).toMatch(/^linx-chat-cursor:/u)
    expect(second.data.map((item) => item.id)).toEqual(['user-3'])
    expect(second.has_more).toBe(false)
    expect(orderBy).toHaveBeenCalled()
    expect(whereCursor).toHaveBeenCalledOnce()
    expect(limit).toHaveBeenNthCalledWith(1, 32)
    expect(limit).not.toHaveBeenCalledWith(1000)
  })

  it('reuses a complete first page when ChatKit immediately requests the same thread again', async () => {
    const threadId = 'thread-shared-complete-cache'
    const threadRef = `https://node-0000.undefineds.co/alice/.data/index.ttl#${threadId}`
    const chatRef = 'https://node-0000.undefineds.co/alice/.data/chat/cache/index.ttl#this'
    const rows = [2, 1].map((index) => ({
      id: `chat/default/1970/01/01/messages.ttl#row-${index}`,
      chat: chatRef,
      thread: threadRef,
      role: 'user',
      content: `message ${index}`,
      richContent: JSON.stringify({
        id: `user-${index}`,
        thread_id: threadId,
        type: 'user_message',
        content: [{ type: 'input_text', text: `message ${index}` }],
        created_at: index,
      }),
      metadata: { chatkitItemId: `user-${index}` },
      status: 'completed',
      createdAt: new Date(index * 1000),
    }))
    const execute = vi.fn(async () => rows)
    const query = {
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      whereCursor: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      execute,
    }
    const db = {
      getDialect: () => ({ getPodUrl: () => 'https://node-0000.undefineds.co/alice/' }),
      select: vi.fn(() => ({ from: vi.fn(() => query) })),
    } as any
    const store = new LocalChatKitStore(
      db,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
      {
        id: threadId,
        status: { type: 'active' },
        created_at: 1,
        updated_at: 1,
        metadata: { chat_id: 'cache' },
      },
    )

    const [first, repeated] = await Promise.all([
      store.loadThreadItems(threadId, undefined, 50, 'desc', {}),
      store.loadThreadItems(threadId, undefined, 100, 'desc', {}),
    ])

    expect(first.data.map((item) => item.id)).toEqual(['user-2', 'user-1'])
    expect(repeated.data).toEqual(first.data)
    expect(repeated.has_more).toBe(false)
    expect(repeated.last_id).toMatch(/^linx-chat-cursor:/u)
    expect(execute).toHaveBeenCalledOnce()
  })

  it('keeps only a bounded recent message working set in memory', () => {
    const store = new LocalChatKitStore(
      { getDialect: () => ({ getPodUrl: () => 'https://node-0000.undefineds.co/alice/' }) } as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )
    const items = Array.from({ length: 620 }, (_, index) => ({
      id: `message-${index}`,
      thread_id: 'thread-1',
      type: 'user_message',
      content: [{ type: 'input_text', text: String(index) }],
      created_at: index,
    }))

    ;(store as any).mergeCachedThreadItems('thread-1', items)

    const cached = (store as any).threadItemsCache.get('thread-1')
    expect(cached).toHaveLength(500)
    expect(cached[0]?.id).toBe('message-120')
    expect(cached[499]?.id).toBe('message-619')
  })

  it('persists feedback without moving the conversation activity timestamp', async () => {
    const storedItem = {
      id: 'assistant-1',
      thread_id: 'thread-1',
      type: 'assistant_message',
      content: [{ type: 'output_text', text: 'answer', annotations: [] }],
      status: 'completed',
      created_at: 1,
    }
    const messageRow = {
      id: 'chat/default/1970/01/01/messages.ttl#assistant-1',
      chat: 'https://node-0000.undefineds.co/alice/.data/chat/default/index.ttl#this',
      thread: 'https://node-0000.undefineds.co/alice/.data/index.ttl#thread-1',
      role: 'assistant',
      content: 'answer',
      richContent: JSON.stringify(storedItem),
      metadata: { chatkitItemId: 'assistant-1' },
      status: 'completed',
      createdAt: '1970-01-01T00:00:01.000Z',
    }
    const authFetch = vi.fn(async () => new Response(null, { status: 205 }))
    const onChatSummaryChange = vi.fn()
    const db = {
      getDialect: () => ({ getPodUrl: () => 'https://node-0000.undefineds.co/alice/' }),
      resolveRowIri: vi.fn((_resource: unknown, row: { id: string }) => (
        new URL(`.data/${row.id}`, 'https://node-0000.undefineds.co/alice/').toString()
      )),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => [messageRow]),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      authFetch as any,
      {
        id: 'thread-1',
        title: 'Thread',
        status: { type: 'active' },
        created_at: 1,
        updated_at: 1,
        metadata: { chat_id: 'default' },
      },
      undefined,
      onChatSummaryChange,
    )

    await store.loadThreadItems('thread-1', undefined, 20, 'asc', {})
    await store.saveItem('thread-1', { ...storedItem, feedback: 'positive' } as any, {})

    expect(authFetch).toHaveBeenCalledWith(
      expect.stringContaining('messages.ttl'),
      expect.objectContaining({ method: 'PATCH' }),
    )
    expect(onChatSummaryChange).not.toHaveBeenCalled()
  })

  it('preserves the required status when editing a user message', async () => {
    const storedItem = {
      id: 'user-1',
      thread_id: 'thread-1',
      type: 'user_message',
      content: [{ type: 'input_text', text: 'original' }],
      created_at: 1,
    }
    const messageRow = {
      id: 'chat/default/1970/01/01/messages.ttl#user-1',
      chat: 'https://node-0000.undefineds.co/alice/.data/chat/default/index.ttl#this',
      thread: 'https://node-0000.undefineds.co/alice/.data/index.ttl#thread-1',
      role: 'user',
      content: 'original',
      richContent: JSON.stringify(storedItem),
      metadata: { chatkitItemId: 'user-1' },
      status: 'completed',
      createdAt: '1970-01-01T00:00:01.000Z',
    }
    const authFetch = vi.fn(async () => new Response(null, { status: 205 }))
    const db = {
      getDialect: () => ({ getPodUrl: () => 'https://node-0000.undefineds.co/alice/' }),
      resolveRowIri: vi.fn((_resource: unknown, row: { id: string }) => (
        new URL(`.data/${row.id}`, 'https://node-0000.undefineds.co/alice/').toString()
      )),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => [messageRow]),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      authFetch as any,
      {
        id: 'thread-1',
        title: 'Thread',
        status: { type: 'active' },
        created_at: 1,
        updated_at: 1,
        metadata: { chat_id: 'default' },
      },
    )

    await store.loadThreadItems('thread-1', undefined, 20, 'asc', {})
    await store.saveItem('thread-1', {
      ...storedItem,
      content: [{ type: 'input_text', text: 'edited' }],
    } as any, {})

    const patchCall = authFetch.mock.calls.find(([, init]) => (
      (init as RequestInit | undefined)?.headers as Record<string, string> | undefined
    )?.['Content-Type'] === 'application/sparql-update')
    const patch = String((patchCall?.[1] as RequestInit).body)
    expect(() => new Parser().parse(patch)).not.toThrow()
    expect(patch).not.toContain('messageStatus')
  })

  it('writes Markdown formulas and code as valid SPARQL string literals', async () => {
    const originalItem = {
      id: 'assistant-markdown',
      thread_id: 'thread-1',
      type: 'assistant_message',
      content: [{ type: 'output_text', text: 'streaming', annotations: [] }],
      status: 'in_progress',
      created_at: 1,
    }
    const messageRow = {
      id: 'chat/default/1970/01/01/messages.ttl#assistant-markdown',
      chat: 'https://node-0000.undefineds.co/alice/.data/chat/default/index.ttl#this',
      thread: 'https://node-0000.undefineds.co/alice/.data/index.ttl#thread-1',
      role: 'assistant',
      content: 'streaming',
      richContent: JSON.stringify(originalItem),
      metadata: { chatkitItemId: 'assistant-markdown' },
      status: 'in_progress',
      createdAt: '1970-01-01T00:00:01.000Z',
    }
    const authFetch = vi.fn(async () => new Response(null, { status: 205 }))
    const db = {
      getDialect: () => ({ getPodUrl: () => 'https://node-0000.undefineds.co/alice/' }),
      resolveRowIri: vi.fn((_resource: unknown, row: { id: string }) => (
        new URL(`.data/${row.id}`, 'https://node-0000.undefineds.co/alice/').toString()
      )),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => [messageRow]),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      authFetch as any,
      {
        id: 'thread-1',
        title: 'Thread',
        status: { type: 'active' },
        created_at: 1,
        updated_at: 1,
        metadata: { chat_id: 'default' },
      },
    )
    const markdown = [
      '## 扩展验收',
      String.raw`$$\int_0^1 x^2 dx = \frac{1}{3}$$`,
      '```ts',
      String.raw`const windowsPath = "C:\temp\report.md"`,
      'const triple = `"""`',
      '```',
    ].join('\n')

    await store.loadThreadItems('thread-1', undefined, 20, 'asc', {})
    await store.saveItem('thread-1', {
      ...originalItem,
      content: [{ type: 'output_text', text: markdown, annotations: [] }],
      status: 'completed" . <https://attacker.example/s> <https://attacker.example/p> "x',
    } as any, {})

    const patchCall = authFetch.mock.calls.find(([, init]) => (
      (init as RequestInit | undefined)?.headers as Record<string, string> | undefined
    )?.['Content-Type'] === 'application/sparql-update')
    const patch = String((patchCall?.[1] as RequestInit).body)
    expect(() => new Parser().parse(patch)).not.toThrow()
    expect(patch).toContain('\\\\int_0^1')
    expect(patch).toContain('C:\\\\temp\\\\report.md')
    expect(patch).toContain('\\n')
    expect(patch).toContain('completed\\" . <https://attacker.example/s>')
    expect(() => new Parser().parse(patch)).not.toThrow()
  })

  it('persists new multiline messages with LaTeX through a safe initial insert', async () => {
    const insertedValues = vi.fn((values: Record<string, unknown>) => ({
      execute: vi.fn(async () => [values]),
    }))
    const authFetch = vi.fn(async () => new Response(null, { status: 205 }))
    const db = {
      getDialect: () => ({ getPodUrl: () => 'https://node-0000.undefineds.co/alice/' }),
      resolveRowIri: vi.fn((_resource: unknown, row: { id: string }) => (
        new URL(`.data/${row.id}`, 'https://node-0000.undefineds.co/alice/').toString()
      )),
      insert: vi.fn(() => ({ values: insertedValues })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      authFetch as any,
      {
        id: 'thread-1',
        title: 'Thread',
        status: { type: 'active' },
        created_at: 1,
        updated_at: 1,
        metadata: { chat_id: 'default' },
      },
      undefined,
      vi.fn(),
    )
    const content = String.raw`第一行
第二行包含 \int 和 \frac`

    await store.addThreadItem('thread-1', {
      id: 'user-latex',
      thread_id: 'thread-1',
      type: 'user_message',
      content: [{ type: 'input_text', text: content }],
      created_at: 1,
    } as any, {})

    expect(insertedValues).toHaveBeenCalledWith(expect.objectContaining({
      content: content.replace(/\\/gu, '∖'),
      richContent: undefined,
    }))
    const patchCall = authFetch.mock.calls.find(([, init]) => (
      (init as RequestInit | undefined)?.headers as Record<string, string> | undefined
    )?.['Content-Type'] === 'application/sparql-update')
    const patch = String((patchCall?.[1] as RequestInit).body)
    expect(() => new Parser().parse(patch)).not.toThrow()
    expect(patch).toContain('\\\\int')
    expect(patch).toContain('\\n')
  })

  it('finds a historical item by richContent when shared RDF metadata is stale', async () => {
    const storedItem = {
      id: 'assistant-history',
      thread_id: 'thread-1',
      type: 'assistant_message',
      content: [{ type: 'output_text', text: 'history', annotations: [] }],
      status: 'completed',
      created_at: 1,
      feedback: 'positive',
    }
    const db = {
      getDialect: () => ({ getPodUrl: () => 'https://node-0000.undefineds.co/alice/' }),
      findById: vi.fn(async () => null),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => [{
            id: 'chat/default/1970/01/01/messages.ttl#row-1',
            chat: 'https://node-0000.undefineds.co/alice/.data/chat/default/index.ttl#this',
            thread: 'https://node-0000.undefineds.co/alice/.data/index.ttl#thread-1',
            role: 'assistant',
            content: 'history',
            richContent: JSON.stringify(storedItem),
            metadata: { chatkitItemId: 'another-item' },
            status: 'completed',
            createdAt: '1970-01-01T00:00:01.000Z',
          }]),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )

    await expect(store.loadItem('thread-1', 'assistant-history', {})).resolves.toMatchObject(storedItem)
  })

  it('stores message resource refs under the selected SP Pod, not the WebID origin', async () => {
    const inserts: Array<Record<string, unknown>> = []
    const db = {
      getDialect: () => ({
        getPodUrl: () => 'https://node-0000.undefineds.co/alice/',
      }),
      findById: vi.fn(async () => null),
      insert: vi.fn(() => ({
        values(values: Record<string, unknown>) {
          inserts.push(values)
          return { execute: vi.fn(async () => undefined) }
        },
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => []),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )

    await store.addThreadItem('thread-1', {
      id: 'msg-1',
      thread_id: 'thread-1',
      type: 'user_message',
      content: [{ type: 'input_text', text: 'hello' }],
      attachments: [],
      inference_options: { tool_choice: { id: 'web_search' }, model: 'linx-lite' },
      created_at: 0,
    } as any, {})

    const messageInsert = inserts.find((entry) => (
      typeof entry.id === 'string'
      && entry.id.endsWith('/messages.ttl#msg-1')
    ))
    expect(messageInsert?.id).toBe('chat/default/1970/01/01/messages.ttl#msg-1')
    expect(messageInsert?.chat).toBe('https://node-0000.undefineds.co/alice/.data/chat/default/index.ttl#this')
    expect(messageInsert?.thread).toMatch(/^https:\/\/node-0000\.undefineds\.co\/alice\/\.data\/.*#thread-1$/)
    expect(messageInsert?.maker).toBe('https://id.undefineds.co/alice/profile/card#me')
    expect((messageInsert?.metadata as any)?.chatkitItemId).toBe('msg-1')
    expect((messageInsert?.metadata as any)?.reconciler?.latest?.eventType).toBe('message.appended')
    expect((messageInsert?.metadata as any)?.reconciler?.latest?.wakeJobs?.[0]?.targetRole).toBe('primary-agent')
    expect(JSON.parse(String(messageInsert?.richContent))).toMatchObject({
      inference_options: { tool_choice: { id: 'web_search' }, model: 'linx-lite' },
    })
  })

  it('fails closed instead of deriving storage from a Cloud WebID when the selected SP Pod URL is missing', async () => {
    const db = {
      getDialect: () => ({
        getPodUrl: () => null,
      }),
      findById: vi.fn(async () => null),
      insert: vi.fn(() => ({
        values() {
          return { execute: vi.fn(async () => undefined) }
        },
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => []),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )

    await expect(store.addThreadItem('thread-1', {
      id: 'msg-1',
      thread_id: 'thread-1',
      type: 'user_message',
      content: [{ type: 'input_text', text: 'hello' }],
      attachments: [],
      created_at: 0,
    } as any, {})).rejects.toThrow('Unable to resolve current Pod URL')
  })

  it('does not hide message lookup failures after creating a Pod message row', async () => {
    const db = {
      getDialect: () => ({
        getPodUrl: () => 'https://node-0000.undefineds.co/alice/',
      }),
      findById: vi.fn(async () => {
        throw new Error('findById failed')
      }),
      insert: vi.fn(() => ({
        values() {
          return { execute: vi.fn(async () => undefined) }
        },
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => []),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )

    await expect(store.addThreadItem('thread-1', {
      id: 'msg-1',
      thread_id: 'thread-1',
      type: 'user_message',
      content: [{ type: 'input_text', text: 'hello' }],
      attachments: [],
      created_at: 0,
    } as any, {})).rejects.toThrow('findById failed')
  })

  it('resolves assistant maker from a contact IRI with findByIri instead of deriving a row id', async () => {
    const inserts: Array<Record<string, unknown>> = []
    const contactIri = 'https://node-0000.undefineds.co/alice/.data/contacts/contact-1.ttl'
    const agentIri = 'https://node-0000.undefineds.co/alice/agents/agent-1/'
    const db = {
      getDialect: () => ({
        getPodUrl: () => 'https://node-0000.undefineds.co/alice/',
      }),
      findById: vi.fn(async (_resource: unknown, id?: string) => {
        if (id === 'default/index.ttl#this') {
          return {
            id: 'default/index.ttl#this',
            participants: [contactIri],
          }
        }
        return null
      }),
      findByIri: vi.fn(async (_resource: unknown, iri?: string) => {
        if (iri === contactIri) {
          return {
            id: 'contact-1',
            about: agentIri,
          }
        }
        return null
      }),
      insert: vi.fn(() => ({
        values(values: Record<string, unknown>) {
          inserts.push(values)
          return { execute: vi.fn(async () => undefined) }
        },
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => []),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )

    await store.addThreadItem('thread-1', {
      id: 'msg-2',
      thread_id: 'thread-1',
      type: 'assistant_message',
      content: [{ type: 'output_text', text: 'hello' }],
      status: 'completed',
      created_at: 0,
    } as any, {})

    expect(db.findByIri).toHaveBeenCalledWith(expect.anything(), contactIri)
    expect(db.findById).not.toHaveBeenCalledWith(expect.anything(), expect.stringContaining('https://'))
    expect(inserts[0]?.maker).toBe(agentIri)
  })

  it('stores completed client tool calls as richContent with ChatKit replay data and file artifacts', async () => {
    const inserts: Array<Record<string, unknown>> = []
    const db = {
      getDialect: () => ({
        getPodUrl: () => 'https://node-0000.undefineds.co/alice/',
      }),
      findById: vi.fn(async () => null),
      insert: vi.fn(() => ({
        values(values: Record<string, unknown>) {
          inserts.push(values)
          return { execute: vi.fn(async () => undefined) }
        },
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => []),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )

    await store.addThreadItem('thread-1', {
      id: 'tool-1',
      thread_id: 'thread-1',
      type: 'client_tool_call',
      name: 'write_file',
      arguments: { path: 'summary.md' },
      call_id: 'call-1',
      status: 'completed',
      output: JSON.stringify({
        artifacts: [{
          type: 'artifact',
          name: 'summary.md',
          resourceUri: 'https://node-0000.undefineds.co/alice/.data/workspaces/thread-1/summary.md',
          contentType: 'text/markdown',
          size: 128,
        }],
      }),
      created_at: 0,
    } as any, {})

    const messageInsert = inserts.find((entry) => entry.id === 'chat/default/1970/01/01/messages.ttl#tool-1')
    expect(messageInsert?.content).toBe('write_file')
    const richContent = JSON.parse(String(messageInsert?.richContent))
    expect(richContent.chatkitItem).toMatchObject({
      type: 'client_tool_call',
      call_id: 'call-1',
      output: expect.stringContaining('summary.md'),
    })
    expect(richContent.items).toEqual([
      expect.objectContaining({
        type: 'tool',
        toolName: 'write_file',
        toolCallId: 'call-1',
        status: 'done',
        result: {
          artifacts: [expect.objectContaining({
            resourceUri: 'https://node-0000.undefineds.co/alice/.data/workspaces/thread-1/summary.md',
            contentType: 'text/markdown',
          })],
        },
      }),
    ])
  })

  it('persists assistant citation annotations for history replay after refresh', async () => {
    const inserts: Array<Record<string, unknown>> = []
    const db = {
      getDialect: () => ({
        getPodUrl: () => 'https://node-0000.undefineds.co/alice/',
      }),
      findById: vi.fn(async () => null),
      insert: vi.fn(() => ({
        values(values: Record<string, unknown>) {
          inserts.push(values)
          return { execute: vi.fn(async () => undefined) }
        },
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => []),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )

    await store.addThreadItem('thread-1', {
      id: 'assistant-with-source',
      thread_id: 'thread-1',
      type: 'assistant_message',
      content: [{
        type: 'output_text',
        text: '有来源的回答',
        annotations: [{
          index: 6,
          source: {
            type: 'url',
            url: 'https://example.com/report',
            title: 'Example report',
          },
        }],
      }],
      attachments: [],
      status: 'completed',
      created_at: 0,
    } as any, {})

    const messageInsert = inserts.find((entry) => (
      typeof entry.id === 'string'
      && entry.id.endsWith('/messages.ttl#assistant-with-source')
    ))
    expect(JSON.parse(String(messageInsert?.richContent))).toMatchObject({
      content: [{
        type: 'output_text',
        annotations: [{
          index: 6,
          source: {
            type: 'url',
            url: 'https://example.com/report',
          },
        }],
      }],
    })
  })

  it('replays Markdown and fenced code without rewriting ChatKit content', async () => {
    const markdown = [
      '## Result',
      '',
      '| name | value |',
      '| --- | ---: |',
      '| answer | 42 |',
      '',
      '```ts',
      'const answer: number = 42',
      '```',
      '',
      '$$E = mc^2$$',
    ].join('\n')
    const db = {
      getDialect: () => ({
        getPodUrl: () => 'https://node-0000.undefineds.co/alice/',
      }),
      findById: vi.fn(async () => null),
      insert: vi.fn(() => ({
        values() {
          return { execute: vi.fn(async () => undefined) }
        },
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => [{
            id: 'chat/default/2026/08/09/messages.ttl#markdown-1',
            // `chat` is a virtual routing field and is not persisted in the
            // message document. Recovery derives it from the thread IRI.
            thread: 'https://node-0000.undefineds.co/alice/.data/chat/default/index.ttl#thread-1',
            role: 'assistant',
            content: markdown,
            richContent: null,
            metadata: { chatkitItemId: 'markdown-1' },
            status: 'completed',
            createdAt: '2026-08-09T00:00:00.000Z',
          }]),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )

    const result = await store.loadThreadItems('thread-1', undefined, 20, 'asc', {})

    expect(result.data).toEqual([
      expect.objectContaining({
        id: 'markdown-1',
        type: 'assistant_message',
        content: [{ type: 'output_text', text: markdown, annotations: [] }],
      }),
    ])
  })

  it('replays client tool calls from richContent envelopes', async () => {
    const db = {
      getDialect: () => ({
        getPodUrl: () => 'https://node-0000.undefineds.co/alice/',
      }),
      findById: vi.fn(async () => null),
      insert: vi.fn(() => ({
        values() {
          return { execute: vi.fn(async () => undefined) }
        },
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => [{
            id: 'chat/default/1970/01/01/messages.ttl#tool-1',
            chat: 'https://node-0000.undefineds.co/alice/.data/chat/default/index.ttl#this',
            thread: 'https://node-0000.undefineds.co/alice/.data/index.ttl#thread-1',
            role: 'system',
            content: 'write_file',
            richContent: JSON.stringify({
              chatkitItem: {
                id: 'tool-1',
                thread_id: 'thread-1',
                type: 'client_tool_call',
                name: 'write_file',
                arguments: { path: 'summary.md' },
                call_id: 'call-1',
                status: 'completed',
                output: '{"artifacts":[]}',
                created_at: 0,
              },
              items: [{
                type: 'tool',
                toolName: 'write_file',
                result: { artifacts: [] },
              }],
            }),
            createdAt: '1970-01-01T00:00:00.000Z',
          }]),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )

    const result = await store.loadThreadItems('thread-1', undefined, 20, 'asc', {})

    expect(result.data).toEqual([
      expect.objectContaining({
        id: 'tool-1',
        type: 'client_tool_call',
        call_id: 'call-1',
        output: '{"artifacts":[]}',
      }),
    ])
  })

  it('never updates chat summary for failed, in_progress, or empty assistant items and persists error via richContent', async () => {
    const authFetch = successfulAuthFetch()
    const onChatSummaryChange = vi.fn()
    const insertValues = vi.fn(() => ({ execute: vi.fn(async () => undefined) }))
    const db = {
      getDialect: () => ({ getPodUrl: () => 'https://node-0000.undefineds.co/alice/' }),
      resolveRowIri: vi.fn((_resource: unknown, row: { id: string }) => (
        new URL(`.data/${row.id}`, 'https://node-0000.undefineds.co/alice/').toString()
      )),
      findById: vi.fn(async () => ({})),
      insert: vi.fn(() => ({ values: insertValues })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      authFetch,
      {
        id: 'thread-1',
        title: 'Thread',
        status: { type: 'active' },
        created_at: 1,
        updated_at: 1,
        metadata: { chat_id: 'default' },
      },
      undefined,
      onChatSummaryChange,
    )

    const placeholder = {
      id: 'assistant-fail-1',
      thread_id: 'thread-1',
      type: 'assistant_message' as const,
      content: [],
      status: 'in_progress',
      created_at: 10,
    }
    await store.addThreadItem('thread-1', placeholder, {})
    expect(onChatSummaryChange).not.toHaveBeenCalled()

    await store.saveItem('thread-1', {
      ...placeholder,
      status: 'failed',
      content: [],
      error: { code: 'generation_error', message: '网络暂不可用', retryable: true },
    }, {})
    expect(onChatSummaryChange).not.toHaveBeenCalled()

    const patchCall = authFetch.mock.calls.find(([, init]: [unknown, RequestInit | undefined]) => (
      (init?.headers as Record<string, string> | undefined)?.['Content-Type'] === 'application/sparql-update'
    ))
    expect(String((patchCall?.[1] as RequestInit).body)).toContain('网络暂不可用')

    await store.addThreadItem('thread-1', {
      id: 'assistant-fail-direct',
      thread_id: 'thread-1',
      type: 'assistant_message',
      content: [{ type: 'output_text', text: '部分内容', annotations: [] }],
      status: 'failed',
      error: { code: 'generation_error', message: '连接中断' },
      created_at: 11,
    }, {})
    expect(onChatSummaryChange).not.toHaveBeenCalled()
  })

  it('maps plain system role Pod rows to system_notice instead of assistant_message', async () => {
    const db = {
      getDialect: () => ({ getPodUrl: () => 'https://node-0000.undefineds.co/alice/' }),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => [{
            id: 'chat/default/1970/01/01/messages.ttl#sys-1',
            chat: 'https://node-0000.undefineds.co/alice/.data/chat/default/index.ttl#this',
            thread: 'https://node-0000.undefineds.co/alice/.data/index.ttl#thread-1',
            role: 'system',
            content: '已切换到远程设备',
            richContent: null,
            metadata: { chatkitItemId: 'sys-1' },
            createdAt: '1970-01-01T00:00:00.000Z',
          }]),
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )

    const result = await store.loadThreadItems('thread-1', undefined, 20, 'asc', {})
    expect(result.data).toEqual([
      expect.objectContaining({
        id: 'sys-1',
        type: 'system_notice',
        content: '已切换到远程设备',
      }),
    ])
  })

  it('batch-loads a multi-thread chat in one chat-scoped query and marks empty threads complete', async () => {
    const root = 'https://node-0000.undefineds.co/alice/'
    const chatId = 'hch_batch_25'
    const threadIds = Array.from({ length: 25 }, (_, i) => `chat/${chatId}/index.ttl#t-${i + 1}`)
    const rows = [
      // Message with `chat` omitted (only `thread` IRI carries chat id)
      {
        id: `chat/${chatId}/2026/12/01/messages.ttl#m-1`,
        thread: `${root}.data/${threadIds[0]}`,
        role: 'user',
        content: 'first',
        richContent: null,
        metadata: { chatkitItemId: 'item-1' },
        status: 'completed',
        createdAt: new Date('2026-12-01T00:00:01.000Z'),
      },
      // Message with legacy thread IRI and only `parent` carrying chat id
      {
        id: `chat/${chatId}/2026/12/01/messages.ttl#m-2`,
        parent: `${root}.data/chat/${chatId}/index.ttl#this`,
        thread: `${root}.data/index.ttl#t-2`,
        role: 'assistant',
        content: 'second',
        richContent: null,
        metadata: { chatkitItemId: 'item-2' },
        status: 'completed',
        createdAt: new Date('2026-12-01T00:00:02.000Z'),
      },
      // Hidden Matrix protocol event must be filtered out
      {
        id: `chat/${chatId}/2026/12/01/messages.ttl#m-hidden`,
        parent: `${root}.data/chat/${chatId}/index.ttl#this`,
        thread: `${root}.data/${threadIds[2]}`,
        role: 'system',
        content: 'typing',
        richContent: null,
        metadata: { protocol: 'matrix', eventType: 'm.typing' },
        status: 'completed',
        createdAt: new Date('2026-12-01T00:00:03.000Z'),
      },
      // Row belonging to another chat must be excluded
      {
        id: `chat/other_chat/2026/12/01/messages.ttl#m-other`,
        chat: `${root}.data/chat/other_chat/index.ttl#this`,
        thread: `${root}.data/chat/other_chat/index.ttl#t-1`,
        role: 'user',
        content: 'wrong chat',
        richContent: null,
        metadata: { chatkitItemId: 'item-other' },
        status: 'completed',
        createdAt: new Date('2026-12-01T00:00:04.000Z'),
      },
    ]

    const endpoints: string[] = []
    const whereCalls: unknown[] = []
    const selectedColumns: Array<Record<string, unknown>> = []
    const execute = vi.fn(async () => rows)
    const db = {
      getDialect: () => ({ getPodUrl: () => root }),
      select: vi.fn((cols: Record<string, unknown>) => {
        selectedColumns.push(cols)
        return {
          from: vi.fn((table: any) => {
            endpoints.push(typeof table?.getSparqlEndpoint === 'function' ? table.getSparqlEndpoint() : 'unknown')
            const query = {
              where: vi.fn((condition: unknown) => {
                whereCalls.push(condition)
                return query
              }),
              orderBy: vi.fn().mockReturnThis(),
              whereCursor: vi.fn().mockReturnThis(),
              limit: vi.fn().mockReturnThis(),
              execute,
            }
            return query
          }),
        }
      }),
    }
    const onThreadItemsChange = vi.fn()
    const store = new LocalChatKitStore(
      db as any,
      `${root}profile/card#me`,
      successfulAuthFetch(),
      undefined,
      undefined,
      undefined,
      onThreadItemsChange,
    )
    store.seedKnownThreads(chatId, threadIds.map((id, i) => ({
      id,
      title: `Thread ${i + 1}`,
      status: 'active',
      createdAt: new Date(1000 + i * 1000),
      updatedAt: new Date(1000 + i * 1000),
    })))

    // Concurrent calls coalesce onto one single query.
    await Promise.all([
      store.prefetchChatThreadItems(chatId, threadIds, {}),
      store.prefetchChatThreadItems(chatId, threadIds, {}),
    ])

    expect(execute).toHaveBeenCalledTimes(1)
    expect(endpoints).toEqual([`/.data/chat/${chatId}/-/sparql`])
    // Never filter by optional inverse `chat` or per-thread `thread` on the scoped endpoint.
    expect(whereCalls).toEqual([])
    expect(selectedColumns[0]).toHaveProperty('parent')
    expect(onThreadItemsChange).not.toHaveBeenCalled()

    // Every thread (including empty ones) is now served from memory with 0 extra queries.
    const pages = await Promise.all(threadIds.map((id) => store.loadThreadItems(id, undefined, 250, 'asc', {})))
    expect(execute).toHaveBeenCalledTimes(1)
    expect(pages[0]?.data.map((item) => item.id)).toEqual(['item-1'])
    expect(pages[1]?.data.map((item) => item.id)).toEqual(['item-2'])
    expect(pages[2]?.data).toEqual([])
    for (let i = 3; i < 25; i += 1) {
      expect(pages[i]?.data).toEqual([])
      expect(pages[i]?.has_more).toBe(false)
    }
  })

  it('skips batch prefetch when at most one uncached thread remains', async () => {
    const root = 'https://node-0000.undefineds.co/alice/'
    const select = vi.fn()
    const store = new LocalChatKitStore(
      { getDialect: () => ({ getPodUrl: () => root }), select } as any,
      `${root}profile/card#me`,
      successfulAuthFetch(),
    )

    await store.prefetchChatThreadItems('single_chat', ['chat/single_chat/index.ttl#t-1'], {})
    expect(select).not.toHaveBeenCalled()
  })

  it('paginates chat batch prefetch across multiple 250-row pages and avoids marking truncated fetches complete', async () => {
    const root = 'https://node-0000.undefineds.co/alice/'
    const chatId = 'hch_paged'
    const threadIds = [`chat/${chatId}/index.ttl#t-1`, `chat/${chatId}/index.ttl#t-2`]
    const allRows = Array.from({ length: 260 }, (_, idx) => ({
      id: `chat/${chatId}/2026/12/01/messages.ttl#row-${String(idx + 1).padStart(4, '0')}`,
      thread: `${root}.data/${threadIds[idx % 2]}`,
      role: 'user',
      content: `msg ${idx + 1}`,
      richContent: null,
      metadata: { chatkitItemId: `item-${idx + 1}` },
      status: 'completed',
      createdAt: new Date(1_700_000_000_000 + idx * 1000),
    }))
    let call = 0
    const execute = vi.fn(async () => {
      call += 1
      if (call === 1) return allRows.slice(0, 250)
      if (call === 2) return [] // tie-break query at row 250
      return allRows.slice(250) // range query > row 250
    })
    const db = {
      getDialect: () => ({ getPodUrl: () => root }),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          whereCursor: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute,
        })),
      })),
    }
    const store = new LocalChatKitStore(db as any, `${root}profile/card#me`, successfulAuthFetch())

    await store.prefetchChatThreadItems(chatId, threadIds, {})
    expect(execute).toHaveBeenCalledTimes(3)

    const p1 = await store.loadThreadItems(threadIds[0]!, undefined, 250, 'asc', {})
    const p2 = await store.loadThreadItems(threadIds[1]!, undefined, 250, 'asc', {})
    expect(p1.data).toHaveLength(130)
    expect(p2.data).toHaveLength(130)
    // Served from cache after batch prefetch completed.
    expect(execute).toHaveBeenCalledTimes(3)
  })

  it('scopes Pod-wide fallback batch queries by required parent when container endpoint fails', async () => {
    const root = 'https://node-0000.undefineds.co/alice/'
    const chatId = 'hch_fallback'
    const threadIds = [`chat/${chatId}/index.ttl#t-1`, `chat/${chatId}/index.ttl#t-2`]
    const endpoints: string[] = []
    const whereCalls: unknown[] = []
    const db = {
      getDialect: () => ({ getPodUrl: () => root }),
      select: vi.fn(() => ({
        from: vi.fn((table: any) => {
          const endpoint = typeof table?.getSparqlEndpoint === 'function' ? table.getSparqlEndpoint() : 'unknown'
          endpoints.push(endpoint)
          const query = {
            where: vi.fn((condition: unknown) => {
              whereCalls.push(condition)
              return query
            }),
            orderBy: vi.fn().mockReturnThis(),
            whereCursor: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            execute: vi.fn(async () => {
              if (endpoint !== '/.data/-/sparql') throw new Error('404 container sparql unavailable')
              return [{
                id: `chat/${chatId}/2026/12/01/messages.ttl#row-1`,
                parent: `${root}.data/chat/${chatId}/index.ttl#this`,
                thread: `${root}.data/${threadIds[0]}`,
                role: 'user',
                content: 'fallback ok',
                richContent: null,
                metadata: { chatkitItemId: 'fb-1' },
                status: 'completed',
                createdAt: new Date('2026-12-01T00:00:01.000Z'),
              }]
            }),
          }
          return query
        }),
      })),
    }
    const store = new LocalChatKitStore(db as any, `${root}profile/card#me`, successfulAuthFetch())

    await store.prefetchChatThreadItems(chatId, threadIds, {})
    expect(endpoints).toEqual([`/.data/chat/${chatId}/-/sparql`, '/.data/-/sparql'])
    expect(whereCalls).toEqual([{ parent: `${root}.data/chat/${chatId}/index.ttl#this` }])

    const p1 = await store.loadThreadItems(threadIds[0]!, undefined, 250, 'asc', {})
    const p2 = await store.loadThreadItems(threadIds[1]!, undefined, 250, 'asc', {})
    expect(p1.data.map((i) => i.id)).toEqual(['fb-1'])
    expect(p2.data).toEqual([])
  })

  it('preserves required parent filter across tie-break and range cursor pages on Pod-wide fallback', async () => {
    const root = 'https://node-0000.undefineds.co/alice/'
    const chatId = 'hch_fallback_paged'
    const expectedParent = `${root}.data/chat/${chatId}/index.ttl#this`
    const threadIds = [`chat/${chatId}/index.ttl#t-1`, `chat/${chatId}/index.ttl#t-2`]
    const allRows = Array.from({ length: 260 }, (_, idx) => ({
      id: `chat/${chatId}/2026/12/01/messages.ttl#row-${String(idx + 1).padStart(4, '0')}`,
      parent: expectedParent,
      thread: `${root}.data/${threadIds[idx % 2]}`,
      role: 'user',
      content: `msg ${idx + 1}`,
      richContent: null,
      metadata: { chatkitItemId: `fbp-${idx + 1}` },
      status: 'completed',
      createdAt: new Date(1_700_000_000_000 + idx * 1000),
    }))
    const fallbackWhereCalls: unknown[] = []
    const fallbackWhereCursorCalls: unknown[] = []
    let fallbackCall = 0
    const db = {
      getDialect: () => ({ getPodUrl: () => root }),
      select: vi.fn(() => ({
        from: vi.fn((table: any) => {
          const endpoint = typeof table?.getSparqlEndpoint === 'function' ? table.getSparqlEndpoint() : 'unknown'
          const isFallback = endpoint === '/.data/-/sparql'
          const query = {
            where: vi.fn((condition: unknown) => {
              if (isFallback) fallbackWhereCalls.push(condition)
              return query
            }),
            whereCursor: vi.fn((condition: unknown) => {
              if (isFallback) fallbackWhereCursorCalls.push(condition)
              return query
            }),
            orderBy: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            execute: vi.fn(async () => {
              if (!isFallback) throw new Error('404 container sparql unavailable')
              fallbackCall += 1
              if (fallbackCall === 1) return allRows.slice(0, 250)
              if (fallbackCall === 2) return [] // tie-break query
              return allRows.slice(250) // range query
            }),
          }
          return query
        }),
      })),
    }
    const store = new LocalChatKitStore(db as any, `${root}profile/card#me`, successfulAuthFetch())

    await store.prefetchChatThreadItems(chatId, threadIds, {})

    const containsParentEq = (node: any): boolean => {
      if (!node || typeof node !== 'object') return false
      if (node.type === 'binary_expr' && node.operator === '=' && node.left?.name === 'parent' && node.right === expectedParent) {
        return true
      }
      return Array.isArray(node.expressions) && node.expressions.some(containsParentEq)
    }

    // Fallback page 1 calls where({ parent }); page 2 tie-break calls where({ parent })
    // then whereCursor(and(eq(parent), eq(createdAt), gt(id))); page 2 range calls
    // where({ parent }) then where(and(eq(parent), gt(createdAt))).
    expect(fallbackWhereCalls).toHaveLength(4)
    expect(fallbackWhereCalls[0]).toEqual({ parent: expectedParent })
    expect(fallbackWhereCalls[1]).toEqual({ parent: expectedParent })
    expect(fallbackWhereCalls[2]).toEqual({ parent: expectedParent })
    expect(containsParentEq(fallbackWhereCalls[3])).toBe(true)
    expect(fallbackWhereCursorCalls).toHaveLength(1)
    expect(containsParentEq(fallbackWhereCursorCalls[0])).toBe(true)

    const p1 = await store.loadThreadItems(threadIds[0]!, undefined, 250, 'asc', {})
    const p2 = await store.loadThreadItems(threadIds[1]!, undefined, 250, 'asc', {})
    expect(p1.data).toHaveLength(130)
    expect(p2.data).toHaveLength(130)
  })

  it('refuses unfiltered Pod-wide batch prefetch when Pod base URL cannot be resolved', async () => {
    const select = vi.fn()
    const store = new LocalChatKitStore(
      { getDialect: () => ({ getPodUrl: () => undefined }), select } as any,
      'https://id.undefineds.co/alice/profile/card#me',
      successfulAuthFetch(),
    )
    const threadIds = ['chat/hch_no_pod/index.ttl#t-1', 'chat/hch_no_pod/index.ttl#t-2']

    await store.prefetchChatThreadItems('hch_no_pod', threadIds, {})
    expect(select).not.toHaveBeenCalled()
    expect((store as any).completeThreadItemCaches.has(threadIds[0])).toBe(false)
    expect((store as any).completeThreadItemCaches.has(threadIds[1])).toBe(false)
  })

  it('does not mark threads complete when batch pagination hits the safety cap', async () => {
    const root = 'https://node-0000.undefineds.co/alice/'
    const chatId = 'hch_capped'
    const threadIds = [`chat/${chatId}/index.ttl#t-1`, `chat/${chatId}/index.ttl#t-2`]
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      let nextSeq = 0
      const makePage = (size: number) => Array.from({ length: size }, () => {
        const seq = nextSeq++
        return {
          id: `chat/${chatId}/2026/12/01/messages.ttl#row-${String(seq).padStart(6, '0')}`,
          thread: `${root}.data/${threadIds[seq % 2]}`,
          role: 'user',
          content: `msg ${seq}`,
          richContent: null,
          metadata: { chatkitItemId: `cap-${seq}` },
          status: 'completed',
          createdAt: new Date(1_700_000_000_000 + seq * 1000),
        }
      })
      let call = 0
      const db = {
        getDialect: () => ({ getPodUrl: () => root }),
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn().mockReturnThis(),
            orderBy: vi.fn().mockReturnThis(),
            whereCursor: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            // Alternate empty tie-break query and full 250-row range page.
            execute: vi.fn(async () => {
              call += 1
              return call > 1 && call % 2 === 0 ? [] : makePage(250)
            }),
          })),
        })),
      }
      const store = new LocalChatKitStore(db as any, `${root}profile/card#me`, successfulAuthFetch())

      await store.prefetchChatThreadItems(chatId, threadIds, {})
      expect((store as any).completeThreadItemCaches.has(threadIds[0])).toBe(false)
      expect((store as any).completeThreadItemCaches.has(threadIds[1])).toBe(false)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('safety cap'))
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('hides canonical PodMatrixStore state events while keeping real m.room.message rows and force-refreshing', async () => {
    const root = 'https://node-0000.undefineds.co/alice/'
    const chatId = 'matrix_group_1'
    const threadId = `chat/${chatId}/index.ttl#thread`
    const baseRows = [
      {
        id: `chat/${chatId}/2026/12/30/messages.ttl#ev-create`,
        parent: `${root}.data/chat/${chatId}/index.ttl#this`,
        chat: `${root}.data/chat/${chatId}/index.ttl#this`,
        thread: `${root}.data/${threadId}`,
        role: 'system',
        content: '{"creator":"@alice:localhost","room_version":"11"}',
        richContent: null,
        metadata: {
          protocol: 'matrix',
          protocols: { matrix: { eventType: 'm.room.create', roomId: '!r1:localhost' } },
        },
        status: 'sent',
        createdAt: new Date('2026-12-30T10:00:01.000Z'),
      },
      {
        id: `chat/${chatId}/2026/12/30/messages.ttl#ev-member`,
        parent: `${root}.data/chat/${chatId}/index.ttl#this`,
        chat: `${root}.data/chat/${chatId}/index.ttl#this`,
        thread: `${root}.data/${threadId}`,
        role: 'system',
        content: '{"membership":"join"}',
        richContent: null,
        metadata: {
          protocol: 'matrix',
          protocols: { matrix: { eventType: 'm.room.member', roomId: '!r1:localhost' } },
        },
        status: 'sent',
        createdAt: new Date('2026-12-30T10:00:02.000Z'),
      },
      {
        id: `chat/${chatId}/2026/12/30/messages.ttl#ev-name`,
        parent: `${root}.data/chat/${chatId}/index.ttl#this`,
        chat: `${root}.data/chat/${chatId}/index.ttl#this`,
        thread: `${root}.data/${threadId}`,
        role: 'system',
        content: '{"name":"群聊验收"}',
        richContent: null,
        metadata: {
          protocol: 'matrix',
          protocols: { matrix: { eventType: 'm.room.name', roomId: '!r1:localhost' } },
        },
        status: 'sent',
        createdAt: new Date('2026-12-30T10:00:03.000Z'),
      },
      {
        id: `chat/${chatId}/2026/12/30/messages.ttl#ev-msg-1`,
        parent: `${root}.data/chat/${chatId}/index.ttl#this`,
        chat: `${root}.data/chat/${chatId}/index.ttl#this`,
        thread: `${root}.data/${threadId}`,
        role: 'user',
        content: 'Alice M1',
        richContent: null,
        metadata: {
          chatkitItemId: 'item-m1',
          protocol: 'matrix',
          protocols: { matrix: { eventType: 'm.room.message', roomId: '!r1:localhost' } },
        },
        status: 'sent',
        createdAt: new Date('2026-12-30T10:00:04.000Z'),
      },
    ]
    let rows = baseRows
    const execute = vi.fn(async () => rows)
    const db = {
      getDialect: () => ({ getPodUrl: () => root }),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          whereCursor: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute,
        })),
      })),
    }
    const store = new LocalChatKitStore(db as any, `${root}profile/card#me`, successfulAuthFetch())
    store.seedKnownThreads(chatId, [{
      id: threadId,
      title: '群聊验收',
      status: 'active',
      createdAt: new Date('2026-12-30T10:00:00.000Z'),
      updatedAt: new Date('2026-12-30T10:00:00.000Z'),
    }])

    const initial = await store.loadThreadItems(threadId, undefined, 100, 'asc', {})
    expect(initial.data.map((item) => item.id)).toEqual(['item-m1'])

    // Simulate Bob's incoming reply arriving immediately inside the 5s dedup window.
    rows = [
      ...baseRows,
      {
        id: `chat/${chatId}/2026/12/30/messages.ttl#ev-msg-2`,
        parent: `${root}.data/chat/${chatId}/index.ttl#this`,
        chat: `${root}.data/chat/${chatId}/index.ttl#this`,
        thread: `${root}.data/${threadId}`,
        role: 'user',
        content: 'Bob M2',
        richContent: null,
        metadata: {
          chatkitItemId: 'item-m2',
          protocol: 'matrix',
          protocols: { matrix: { eventType: 'm.room.message', roomId: '!r1:localhost' } },
        },
        status: 'sent',
        createdAt: new Date('2026-12-30T10:00:05.000Z'),
      },
    ]

    // Non-forced refresh hits the 5s dedup window.
    await store.refreshThreadItems(threadId, {})
    expect(execute).toHaveBeenCalledTimes(1)

    // Forced refresh (used by owner Matrix group polling) bypasses cache + dedup window.
    await store.refreshThreadItems(threadId, {}, { force: true })
    expect(execute).toHaveBeenCalledTimes(2)
    const afterPoll = await store.loadThreadItems(threadId, undefined, 100, 'asc', {})
    expect(afterPoll.data.map((item) => item.id)).toEqual(['item-m1', 'item-m2'])
  })

  it('hides raw Matrix state events when xpod SPARQL returns metadata as an unexpanded /metadata URI', async () => {
    const root = 'https://node-0000.undefineds.co/alice/'
    const chatId = 'matrix_group_uri_meta'
    const threadId = `chat/${chatId}/index.ttl#thread`
    const rows = [
      {
        id: `chat/${chatId}/2026/12/30/messages.ttl#ev-member-uri`,
        parent: `${root}.data/chat/${chatId}/index.ttl#this`,
        chat: `${root}.data/chat/${chatId}/index.ttl#this`,
        thread: `${root}.data/${threadId}`,
        role: 'system',
        content: '{"membership":"join","displayname":"u_bob"}',
        richContent: null,
        metadata: `${root}.data/chat/${chatId}/2026/12/30/messages.ttl#ev-member-uri/metadata`,
        status: 'sent',
        createdAt: new Date('2026-12-30T10:00:01.000Z'),
      },
      {
        id: `chat/${chatId}/2026/12/30/messages.ttl#ev-invite-uri`,
        parent: `${root}.data/chat/${chatId}/index.ttl#this`,
        chat: `${root}.data/chat/${chatId}/index.ttl#this`,
        thread: `${root}.data/${threadId}`,
        role: 'system',
        content: '{"membership":"invite","displayname":"u_bob"}',
        richContent: null,
        metadata: {
          '@id': `${root}.data/chat/${chatId}/2026/12/30/messages.ttl#ev-invite-uri/metadata`,
          protocol: 'matrix',
          protocols: `${root}.data/chat/${chatId}/2026/12/30/messages.ttl#ev-invite-uri/metadata/protocols`,
        },
        status: 'sent',
        createdAt: new Date('2026-12-30T10:00:02.000Z'),
      },
      {
        id: `chat/${chatId}/2026/12/30/messages.ttl#ev-notice`,
        parent: `${root}.data/chat/${chatId}/index.ttl#this`,
        chat: `${root}.data/chat/${chatId}/index.ttl#this`,
        thread: `${root}.data/${threadId}`,
        role: 'system',
        content: '已切换到远程设备',
        richContent: null,
        metadata: `${root}.data/chat/${chatId}/2026/12/30/messages.ttl#ev-notice/metadata`,
        status: 'completed',
        createdAt: new Date('2026-12-30T10:00:03.000Z'),
      },
      {
        id: `chat/${chatId}/2026/12/30/messages.ttl#ev-msg-uri`,
        parent: `${root}.data/chat/${chatId}/index.ttl#this`,
        chat: `${root}.data/chat/${chatId}/index.ttl#this`,
        thread: `${root}.data/${threadId}`,
        role: 'user',
        content: 'Hello from Alice',
        richContent: null,
        metadata: `${root}.data/chat/${chatId}/2026/12/30/messages.ttl#ev-msg-uri/metadata`,
        status: 'sent',
        createdAt: new Date('2026-12-30T10:00:04.000Z'),
      },
    ]
    const db = {
      getDialect: () => ({ getPodUrl: () => root }),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          whereCursor: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: vi.fn(async () => rows),
        })),
      })),
    }
    const store = new LocalChatKitStore(db as any, `${root}profile/card#me`, successfulAuthFetch())
    store.seedKnownThreads(chatId, [{
      id: threadId,
      title: '群聊验收',
      status: 'active',
      createdAt: new Date('2026-12-30T10:00:00.000Z'),
      updatedAt: new Date('2026-12-30T10:00:00.000Z'),
    }])

    const page = await store.loadThreadItems(threadId, undefined, 100, 'asc', {})
    expect(page.data.map((item) => item.type)).toEqual(['system_notice', 'user_message'])
    expect((page.data[0] as any).content).toBe('已切换到远程设备')
    expect((page.data[1] as any).content[0].text).toBe('Hello from Alice')
  })
})
