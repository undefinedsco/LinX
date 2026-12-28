import { describe, expect, it, vi } from 'vitest'
import { LocalChatKitService } from '../service'
import { LocalChatKitStore } from '../store'

function createSseResponse(text: string): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

async function drainStreamingResult(service: LocalChatKitService, body: Record<string, unknown>) {
  const result = await service.process(JSON.stringify(body), {})
  expect(result.type).toBe('streaming')
  if (result.type !== 'streaming') return ''
  const decoder = new TextDecoder()
  let raw = ''
  for await (const chunk of result.stream()) {
    raw += decoder.decode(chunk, { stream: true })
  }
  return raw
}

describe('LocalChatKitService pre-flight latency optimization', () => {
  it('fetches withdrawn-cards once per turn and skips /v1/models on plain-text platform-model turns', async () => {
    const requestedUrls: string[] = []
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url.endsWith('/settings/linx/withdrawn-cards.ttl')) {
        return new Response('', { status: 404 })
      }
      if (url.endsWith('/agents/__secretary__/.meta')) {
        return new Response(
          '<https://id.undefineds.cn/alice/agents/__secretary__/> <https://undefineds.co/ns#provider> <https://undefineds.co/ns#undefineds> ; <https://undefineds.co/ns#model> <https://undefineds.co/ns#linx-lite> .',
          { status: 200, headers: { 'Content-Type': 'text/turtle' } },
        )
      }
      if (url.endsWith('/v1/chat/completions')) {
        return createSseResponse('你好！我在。')
      }
      return new Response('', { status: 404 })
    })

    const thread = {
      id: 'thread-1',
      status: { type: 'active' as const },
      created_at: 1,
      updated_at: 1,
      metadata: { chat_id: '__secretary__' },
    }
    const items: any[] = []
    const store = {
      loadThread: vi.fn(async () => thread),
      saveThread: vi.fn(async () => undefined),
      loadThreads: vi.fn(async () => ({ data: [thread], has_more: false })),
      deleteThread: vi.fn(async () => undefined),
      loadThreadItems: vi.fn(async () => ({ data: [...items], has_more: false })),
      addThreadItem: vi.fn(async (_threadId: string, item: any) => { items.push(item) }),
      saveItem: vi.fn(async () => undefined),
      loadItem: vi.fn(async (_threadId: string, itemId: string) => items.find((item) => item.id === itemId)),
      deleteThreadItem: vi.fn(async () => undefined),
      generateThreadId: () => 'thread-gen',
      generateItemId: (kind: string) => `${kind}-${items.length + 1}`,
      saveAttachment: vi.fn(async () => undefined),
      loadAttachment: vi.fn(async () => { throw new Error('no attachment') }),
      deleteAttachment: vi.fn(async () => undefined),
    }
    const db = {
      findById: vi.fn(async () => null),
      findByIri: vi.fn(async () => null),
      select: () => ({ from: () => ({ execute: async () => [] }) }),
      getDialect: () => ({ getPodUrl: () => 'https://id.undefineds.cn/alice/' }),
    }

    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: authFetch as any,
    })

    const sse = await drainStreamingResult(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: 'thread-1',
        input: {
          content: [{ type: 'input_text', text: '你好' }],
          attachments: [],
        },
      },
    })

    expect(sse).toContain('你好！我在。')
    expect(requestedUrls.filter((u) => u.endsWith('/settings/linx/withdrawn-cards.ttl'))).toHaveLength(1)
    expect(requestedUrls.filter((u) => u.endsWith('/v1/models'))).toHaveLength(0)
    expect(requestedUrls.filter((u) => u.endsWith('/v1/chat/completions'))).toHaveLength(1)
  })

  it('deduplicates /v1/models within a single turn when resolving configured provider and capabilities', async () => {
    const requestedUrls: string[] = []
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url.endsWith('/settings/linx/withdrawn-cards.ttl')) {
        return new Response('', { status: 404 })
      }
      if (url.endsWith('/agents/__secretary__/.meta')) {
        return new Response('', { status: 404 })
      }
      if (url.endsWith('/v1/models')) {
        return new Response(JSON.stringify({
          data: [{ id: 'bailian/qwen-plus', provider: 'bailian', capabilities: ['chat_completions'] }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/v1/chat/completions')) {
        return createSseResponse('你好，我是通义千问。')
      }
      return new Response('', { status: 404 })
    })

    const thread = {
      id: 'thread-2',
      status: { type: 'active' as const },
      created_at: 1,
      updated_at: 1,
      metadata: { chat_id: '__secretary__' },
    }
    const items: any[] = []
    const store = {
      loadThread: vi.fn(async () => thread),
      saveThread: vi.fn(async () => undefined),
      loadThreads: vi.fn(async () => ({ data: [thread], has_more: false })),
      deleteThread: vi.fn(async () => undefined),
      loadThreadItems: vi.fn(async () => ({ data: [...items], has_more: false })),
      addThreadItem: vi.fn(async (_threadId: string, item: any) => { items.push(item) }),
      saveItem: vi.fn(async () => undefined),
      loadItem: vi.fn(async (_threadId: string, itemId: string) => items.find((item) => item.id === itemId)),
      deleteThreadItem: vi.fn(async () => undefined),
      generateThreadId: () => 'thread-gen',
      generateItemId: (kind: string) => `${kind}-${items.length + 1}`,
      saveAttachment: vi.fn(async () => undefined),
      loadAttachment: vi.fn(async () => { throw new Error('no attachment') }),
      deleteAttachment: vi.fn(async () => undefined),
    }
    const db = {
      findById: vi.fn(async () => null),
      findByIri: vi.fn(async () => null),
      select: () => ({ from: () => ({ execute: async () => [] }) }),
      getDialect: () => ({ getPodUrl: () => 'https://id.undefineds.cn/alice/' }),
    }

    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: authFetch as any,
    })

    const sse = await drainStreamingResult(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: 'thread-2',
        input: {
          content: [{ type: 'input_text', text: '你好' }],
          attachments: [],
        },
      },
    })

    expect(sse).toContain('你好，我是通义千问。')
    expect(requestedUrls.filter((u) => u.endsWith('/settings/linx/withdrawn-cards.ttl'))).toHaveLength(1)
    expect(requestedUrls.filter((u) => u.endsWith('/v1/models'))).toHaveLength(1)
    expect(requestedUrls.filter((u) => u.endsWith('/v1/chat/completions'))).toHaveLength(1)
  })

  it('merges all historical threads when loadChatConversation receives a resource-relative chatId', async () => {
    const t1 = { id: 'chat/__secretary__/index.ttl#__default__', status: { type: 'active' as const }, created_at: 1, updated_at: 1, metadata: { chat_id: '__secretary__' } }
    const t2 = { id: 'chat/__secretary__/index.ttl#thread-2', status: { type: 'active' as const }, created_at: 2, updated_at: 2, metadata: { chat_id: '__secretary__' } }
    const itemsByThread: Record<string, any[]> = {
      [t1.id]: [
        { id: 'u1', thread_id: t1.id, type: 'user_message', content: [{ type: 'input_text', text: '昨天的消息' }], attachments: [], created_at: 10 },
      ],
      [t2.id]: [
        { id: 'u2', thread_id: t2.id, type: 'user_message', content: [{ type: 'input_text', text: '今天的消息' }], attachments: [], created_at: 20 },
      ],
    }
    const store = {
      loadThread: vi.fn(async (id: string) => (id === t1.id ? t1 : t2)),
      saveThread: vi.fn(async () => undefined),
      loadThreads: vi.fn(async () => ({ data: [t1, t2], has_more: false })),
      deleteThread: vi.fn(async () => undefined),
      loadThreadItems: vi.fn(async (id: string) => ({ data: itemsByThread[id] ?? [], has_more: false })),
      addThreadItem: vi.fn(async () => undefined),
      saveItem: vi.fn(async () => undefined),
      loadItem: vi.fn(async () => { throw new Error('unused') }),
      deleteThreadItem: vi.fn(async () => undefined),
      generateThreadId: () => 'thread-gen',
      generateItemId: () => 'item-gen',
      saveAttachment: vi.fn(async () => undefined),
      loadAttachment: vi.fn(async () => { throw new Error('unused') }),
      deleteAttachment: vi.fn(async () => undefined),
    }
    const db = {
      findById: vi.fn(async () => null),
      findByIri: vi.fn(async () => null),
      select: () => ({ from: () => ({ execute: async () => [] }) }),
      getDialect: () => ({ getPodUrl: () => 'https://id.undefineds.cn/alice/' }),
    }
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: vi.fn() as any,
    })

    // ChatContentPane passes resource-relative chatId (`__secretary__/index.ttl#this`),
    // while store thread metadata stores the short chat key (`__secretary__`).
    const loaded = await service.loadChatConversation('chat/__secretary__/index.ttl#this', t2.id, {})
    expect(loaded.items.map((entry) => entry.item.id)).toEqual(['u1', 'u2'])
  })

  it('loads a 25-thread chat with one coalesced batch query across loadChatConversation and loadChatAttachments', async () => {
    const root = 'https://id.undefineds.cn/alice/'
    const chatId = 'hch_many_threads'
    const threadRecords = Array.from({ length: 25 }, (_, i) => ({
      id: `chat/${chatId}/index.ttl#t-${i + 1}`,
      title: `Session ${i + 1}`,
      status: 'active',
      metadata: i === 0 ? { active_branch_by_parent: { root: 'b1' } } : undefined,
      createdAt: new Date(1_700_000_000_000 + i * 1000),
      updatedAt: new Date(1_700_000_000_000 + i * 1000),
    }))
    const pdf = { id: 'att-pdf-1', type: 'file', name: 'spec.pdf', mime_type: 'application/pdf' }
    const rows = [
      {
        id: `chat/${chatId}/2026/12/01/messages.ttl#a1`,
        thread: `${root}.data/${threadRecords[0]!.id}`,
        role: 'user',
        content: 'old draft',
        richContent: JSON.stringify({
          id: 'a1',
          thread_id: threadRecords[0]!.id,
          type: 'user_message',
          parent_item_id: 'root',
          content: [{ type: 'input_text', text: 'old draft' }],
          attachments: [pdf],
          created_at: 100,
        }),
        metadata: { chatkitItemId: 'a1' },
        status: 'completed',
        createdAt: new Date(100_000),
      },
      {
        id: `chat/${chatId}/2026/12/01/messages.ttl#b1`,
        thread: `${root}.data/${threadRecords[0]!.id}`,
        role: 'user',
        content: 'active draft',
        richContent: JSON.stringify({
          id: 'b1',
          thread_id: threadRecords[0]!.id,
          type: 'user_message',
          parent_item_id: 'root',
          content: [{ type: 'input_text', text: 'active draft' }],
          attachments: [],
          created_at: 200,
        }),
        metadata: { chatkitItemId: 'b1' },
        status: 'completed',
        createdAt: new Date(200_000),
      },
      {
        id: `chat/${chatId}/2026/12/01/messages.ttl#c1`,
        thread: `${root}.data/${threadRecords[24]!.id}`,
        role: 'assistant',
        content: 'latest reply',
        richContent: null,
        metadata: { chatkitItemId: 'c1' },
        status: 'completed',
        createdAt: new Date(300_000),
      },
    ]

    const messageExecute = vi.fn(async () => {
      await Promise.resolve()
      return rows
    })
    const findById = vi.fn(async () => {
      throw new Error('should not issue per-thread findById when threads are seeded')
    })
    const db = {
      getDialect: () => ({ getPodUrl: () => root }),
      resolveRowIri: (_resource: unknown, row: { id: string }) => `${root}.data/${row.id}`,
      findById,
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          whereCursor: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          execute: messageExecute,
        })),
      })),
    }
    const store = new LocalChatKitStore(
      db as any,
      `${root}profile/card#me`,
      vi.fn() as any,
    )
    store.seedKnownThreads(chatId, threadRecords)
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: `${root}profile/card#me`,
      authFetch: vi.fn() as any,
    })

    const [conversation, attachments] = await Promise.all([
      service.loadChatConversation(chatId, threadRecords[24]!.id, {}),
      service.loadChatAttachments(chatId, threadRecords[24]!.id, {}),
    ])

    expect(messageExecute).toHaveBeenCalledTimes(1)
    expect(findById).not.toHaveBeenCalled()
    expect(conversation.items.map((entry) => entry.item.id)).toEqual(['b1', 'c1'])
    expect(conversation.alternates.map((entry) => [entry.item.id, entry.threadId])).toEqual([
      ['a1', threadRecords[0]!.id],
    ])
    expect(attachments.map((att) => att.id)).toEqual(['att-pdf-1'])
  })

  it('bounds concurrency to 4 on fallback stores without prefetchChatThreadItems', async () => {
    const threads = Array.from({ length: 25 }, (_, i) => ({
      id: `chat/c_fb/index.ttl#t-${i + 1}`,
      status: { type: 'active' as const },
      created_at: i + 1,
      updated_at: i + 1,
      metadata: { chat_id: 'c_fb' },
    }))
    let activeLoads = 0
    let maxConcurrency = 0
    const store = {
      loadThread: vi.fn(async (id: string) => threads.find((t) => t.id === id)!),
      saveThread: vi.fn(async () => undefined),
      loadThreads: vi.fn(async () => ({ data: threads, has_more: false })),
      deleteThread: vi.fn(async () => undefined),
      loadThreadItems: vi.fn(async () => {
        activeLoads += 1
        maxConcurrency = Math.max(maxConcurrency, activeLoads)
        await new Promise((resolve) => setTimeout(resolve, 5))
        activeLoads -= 1
        return { data: [], has_more: false }
      }),
      addThreadItem: vi.fn(async () => undefined),
      saveItem: vi.fn(async () => undefined),
      loadItem: vi.fn(async () => { throw new Error('unused') }),
      deleteThreadItem: vi.fn(async () => undefined),
      generateThreadId: () => 'thread-gen',
      generateItemId: () => 'item-gen',
      saveAttachment: vi.fn(async () => undefined),
      loadAttachment: vi.fn(async () => { throw new Error('unused') }),
      deleteAttachment: vi.fn(async () => undefined),
    }
    const db = {
      findById: vi.fn(async () => null),
      findByIri: vi.fn(async () => null),
      select: () => ({ from: () => ({ execute: async () => [] }) }),
      getDialect: () => ({ getPodUrl: () => 'https://id.undefineds.cn/alice/' }),
    }
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: vi.fn() as any,
    })

    await service.loadChatConversation('c_fb', threads[24]!.id, {})
    expect(maxConcurrency).toBeGreaterThan(0)
    expect(maxConcurrency).toBeLessThanOrEqual(4)

    maxConcurrency = 0
    await service.loadChatAttachments('c_fb', threads[24]!.id, {})
    expect(maxConcurrency).toBeGreaterThan(0)
    expect(maxConcurrency).toBeLessThanOrEqual(4)
  })

  it('reuses warmed pre-flight caches across turns and starts LLM before assistant placeholder write finishes', async () => {
    const requestedUrls: string[] = []
    let llmStartedBeforePlaceholderResolved = false
    let resolveAssistantPlaceholder!: () => void
    const assistantPlaceholderGate = new Promise<void>((resolve) => {
      resolveAssistantPlaceholder = resolve
    })
    let placeholderResolved = false

    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url.endsWith('/settings/linx/withdrawn-cards.ttl')) {
        return new Response('', { status: 404 })
      }
      if (url.endsWith('/agents/__secretary__/.meta')) {
        return new Response(
          '<https://id.undefineds.cn/alice/agents/__secretary__/> <https://undefineds.co/ns#provider> <https://undefineds.co/ns#undefineds> ; <https://undefineds.co/ns#model> <https://undefineds.co/ns#linx-lite> .',
          { status: 200, headers: { 'Content-Type': 'text/turtle' } },
        )
      }
      if (url.endsWith('/v1/chat/completions')) {
        llmStartedBeforePlaceholderResolved = !placeholderResolved
        resolveAssistantPlaceholder()
        placeholderResolved = true
        return createSseResponse('收到')
      }
      return new Response('', { status: 404 })
    })

    const thread = {
      id: 'thread-3',
      status: { type: 'active' as const },
      created_at: 1,
      updated_at: 1,
      metadata: { chat_id: '__secretary__' },
    }
    const items: any[] = []
    const store = {
      loadThread: vi.fn(async () => thread),
      saveThread: vi.fn(async () => undefined),
      loadThreads: vi.fn(async () => ({ data: [thread], has_more: false })),
      deleteThread: vi.fn(async () => undefined),
      loadThreadItems: vi.fn(async () => ({ data: [...items], has_more: false })),
      addThreadItem: vi.fn(async (_threadId: string, item: any) => {
        if (item.type === 'assistant_message') {
          await assistantPlaceholderGate
        }
        items.push(item)
      }),
      saveItem: vi.fn(async () => undefined),
      loadItem: vi.fn(async (_threadId: string, itemId: string) => items.find((item) => item.id === itemId)),
      deleteThreadItem: vi.fn(async () => undefined),
      generateThreadId: () => 'thread-gen',
      generateItemId: (kind: string) => `${kind}-${items.length + 1}`,
      saveAttachment: vi.fn(async () => undefined),
      loadAttachment: vi.fn(async () => { throw new Error('no attachment') }),
      deleteAttachment: vi.fn(async () => undefined),
    }
    const db = {
      findById: vi.fn(async () => null),
      findByIri: vi.fn(async () => null),
      select: () => ({ from: () => ({ execute: async () => [] }) }),
      getDialect: () => ({ getPodUrl: () => 'https://id.undefineds.cn/alice/' }),
    }

    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: authFetch as any,
    })

    // Warm up on chat open before the user sends anything.
    await service.warmup('thread-3')
    expect(requestedUrls.filter((u) => u.endsWith('/settings/linx/withdrawn-cards.ttl'))).toHaveLength(1)
    expect(requestedUrls.filter((u) => u.endsWith('/agents/__secretary__/.meta'))).toHaveLength(1)

    const sse = await drainStreamingResult(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: 'thread-3',
        input: {
          content: [{ type: 'input_text', text: '你好' }],
          attachments: [],
        },
      },
    })

    expect(sse).toContain('收到')
    expect(llmStartedBeforePlaceholderResolved).toBe(true)
    // Pre-flight lookups were served from the warmed 60s cache (no duplicate Pod calls on send).
    expect(requestedUrls.filter((u) => u.endsWith('/settings/linx/withdrawn-cards.ttl'))).toHaveLength(1)
    expect(requestedUrls.filter((u) => u.endsWith('/agents/__secretary__/.meta'))).toHaveLength(1)
  })

  it('executes mounted Pod disk tools during Cloud chat completions and falls back if tools are rejected', async () => {
    const completionBodies: any[] = []
    let completionCall = 0
    const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/settings/linx/withdrawn-cards.ttl')) {
        return new Response('', { status: 404 })
      }
      if (url.endsWith('/agents/__secretary__/.meta')) {
        return new Response(
          '<https://id.undefineds.cn/alice/agents/__secretary__/> <https://undefineds.co/ns#provider> <https://undefineds.co/ns#undefineds> ; <https://undefineds.co/ns#model> <https://undefineds.co/ns#linx-lite> .',
          { status: 200, headers: { 'Content-Type': 'text/turtle' } },
        )
      }
      if (url === 'https://id.undefineds.cn/alice/') {
        return new Response(
          '@prefix ldp: <http://www.w3.org/ns/ldp#>.\n<> ldp:contains <readme.md>.',
          { status: 200, headers: { 'Content-Type': 'text/turtle' } },
        )
      }
      if (url === 'https://id.undefineds.cn/alice/readme.md') {
        return new Response('欢迎来到我的个人空间', {
          status: 200,
          headers: { 'Content-Type': 'text/markdown' },
        })
      }
      if (url.endsWith('/v1/chat/completions')) {
        const parsed = JSON.parse(String(init?.body ?? '{}'))
        completionBodies.push(parsed)
        completionCall += 1
        if (completionCall === 1) {
          const encoder = new TextEncoder()
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({
                choices: [{
                  delta: {
                    tool_calls: [{
                      index: 0,
                      id: 'call_list_1',
                      type: 'function',
                      function: { name: 'pod_list_files', arguments: '{"path":"/"}' },
                    }],
                  },
                }],
              })}\n\n`))
              controller.enqueue(encoder.encode('data: [DONE]\n\n'))
              controller.close()
            },
          })
          return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        }
        return createSseResponse('你的个人空间根目录里有 readme.md。')
      }
      return new Response('', { status: 404 })
    })

    const thread = {
      id: 'thread-disk',
      status: { type: 'active' as const },
      created_at: 1,
      updated_at: 1,
      metadata: { chat_id: '__secretary__' },
    }
    const items: any[] = []
    const store = {
      loadThread: vi.fn(async () => thread),
      saveThread: vi.fn(async () => undefined),
      loadThreads: vi.fn(async () => ({ data: [thread], has_more: false })),
      deleteThread: vi.fn(async () => undefined),
      loadThreadItems: vi.fn(async () => ({ data: [...items], has_more: false })),
      addThreadItem: vi.fn(async (_threadId: string, item: any) => { items.push(item) }),
      saveItem: vi.fn(async () => undefined),
      loadItem: vi.fn(async (_threadId: string, itemId: string) => items.find((item) => item.id === itemId)),
      deleteThreadItem: vi.fn(async () => undefined),
      generateThreadId: () => 'thread-gen',
      generateItemId: (kind: string) => `${kind}-${items.length + 1}`,
      saveAttachment: vi.fn(async () => undefined),
      loadAttachment: vi.fn(async () => { throw new Error('unused') }),
      deleteAttachment: vi.fn(async () => undefined),
    }
    const db = {
      findById: vi.fn(async () => null),
      findByIri: vi.fn(async () => null),
      select: () => ({ from: () => ({ execute: async () => [] }) }),
      getDialect: () => ({ getPodUrl: () => 'https://id.undefineds.cn/alice/' }),
    }
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: authFetch as any,
    })

    const sse = await drainStreamingResult(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: 'thread-disk',
        input: {
          content: [{ type: 'input_text', text: '看看我的空间根目录有什么文件' }],
          attachments: [],
        },
      },
    })

    expect(completionBodies).toHaveLength(2)
    expect(completionBodies[0].tools.map((t: any) => t.function.name)).toContain('pod_list_files')
    expect(completionBodies[0].messages[0].content).toContain('https://id.undefineds.cn/alice/')
    expect(completionBodies[1].messages.some((m: any) => m.role === 'tool' && String(m.content).includes('/readme.md'))).toBe(true)
    expect(sse).toContain('readme.md')
  })
})

it('keeps the order of secretary relay messages sent in the same second', async () => {
  const thread = { id: 't', metadata: { chat_id: '__secretary__' }, status: { type: 'active' }, created_at: 1 }
  const addThreadItem = vi.fn().mockResolvedValue(undefined)
  const store = {
    loadThread: async () => thread, saveThread: vi.fn(), addThreadItem,
    loadThreadItems: async () => ({ data: [], has_more: false }),
    generateItemId: () => String(addThreadItem.mock.calls.length),
  }
  const service = new LocalChatKitService({
    store: store as any, db: { getDialect: () => ({ getPodUrl: () => 'https://example.org/alice/' }) } as any,    webId: 'https://example.org/alice/profile/card#me', authFetch: vi.fn(),
  })
  const clock = vi.spyOn(Date, 'now')
  try {
    for (const [i, text] of ['手机联调 123456', '/codex 查看当前进度'].entries()) {
      clock.mockReturnValue(1700000000100 + i * 100)
      await drainStreamingResult(service, {
        type: 'threads.add_user_message',
        params: { thread_id: 't', input: { content: [{ type: 'input_text', text }], attachments: [] } },
      })
    }
    expect(addThreadItem.mock.calls.map(([, item]) => item.created_at)).toEqual([1700000000.1, 1700000000.2])
    clock.mockReturnValue(1700000000350)
    const reply = (service as any).createAssistantItem(thread, {}, addThreadItem.mock.calls[1][1])
    expect(reply.created_at).toBe(1700000000.35)
    expect(store.saveThread).toHaveBeenCalledTimes(1)
  } finally {
    clock.mockRestore()
  }
})
