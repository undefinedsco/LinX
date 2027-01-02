import { describe, expect, it, vi } from 'vitest'
import { LocalChatKitService } from '../service'

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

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

async function readStreamEvents(service: LocalChatKitService, body: Record<string, unknown>) {
  const result = await service.process(JSON.stringify(body), {})
  expect(result.type).toBe('streaming')
  if (result.type !== 'streaming') return []
  const decoder = new TextDecoder()
  let buffer = ''
  const events: Array<Record<string, any>> = []
  for await (const chunk of result.stream()) {
    buffer += decoder.decode(chunk, { stream: true })
    let boundary = buffer.indexOf('\n\n')
    while (boundary !== -1) {
      const raw = buffer.slice(0, boundary).trim()
      buffer = buffer.slice(boundary + 2)
      boundary = buffer.indexOf('\n\n')
      if (raw.startsWith('data: ')) {
        events.push(JSON.parse(raw.slice(6)))
      }
    }
  }
  return events
}

function createDb() {
  return {
    findById: vi.fn(async () => null),
    findByIri: vi.fn(async () => null),
    select: () => ({ from: () => ({ execute: async () => [] }) }),
    getDialect: () => ({ getPodUrl: () => 'https://id.undefineds.cn/alice/' }),
  }
}

function createPlatformAuthFetch(reply: string, onChatRequest?: (body: any) => void) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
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
    if (url.endsWith('/v1/chat/completions')) {
      onChatRequest?.(init?.body ? JSON.parse(String(init.body)) : null)
      return createSseResponse(reply)
    }
    return new Response('', { status: 404 })
  })
}

function createInMemoryStore(threadId = 'thread-async') {
  const threads = new Map<string, any>([
    [threadId, {
      id: threadId,
      title: 'Existing Thread',
      status: { type: 'active' as const },
      created_at: 1,
      updated_at: 1,
      metadata: { chat_id: '__secretary__' },
    }],
  ])
  const itemsByThread = new Map<string, any[]>([[threadId, []]])
  let seq = 0
  return {
    threads,
    itemsByThread,
    store: {
      loadThread: vi.fn(async (id: string) => threads.get(id)),
      saveThread: vi.fn(async (next: any) => { threads.set(next.id, next) }),
      loadThreads: vi.fn(async () => ({ data: [...threads.values()], has_more: false })),
      deleteThread: vi.fn(async (id: string) => {
        threads.delete(id)
        itemsByThread.delete(id)
      }),
      loadThreadItems: vi.fn(async (id: string) => ({ data: [...(itemsByThread.get(id) ?? [])], has_more: false })),
      addThreadItem: vi.fn(async (id: string, item: any) => {
        const list = itemsByThread.get(id) ?? []
        list.push(item)
        itemsByThread.set(id, list)
      }),
      saveItem: vi.fn(async (id: string, item: any) => {
        const list = itemsByThread.get(id) ?? []
        const idx = list.findIndex((entry) => entry.id === item.id)
        if (idx >= 0) list[idx] = item
        else list.push(item)
        itemsByThread.set(id, list)
      }),
      loadItem: vi.fn(async (id: string, itemId: string) => {
        const found = (itemsByThread.get(id) ?? []).find((entry) => entry.id === itemId)
        if (!found) throw new Error(`Item not found: ${itemId}`)
        return found
      }),
      deleteThreadItem: vi.fn(async (id: string, itemId: string) => {
        const list = itemsByThread.get(id) ?? []
        itemsByThread.set(id, list.filter((entry) => entry.id !== itemId))
      }),
      generateThreadId: () => `thread-${++seq}`,
      generateItemId: (kind: string) => `${kind}-${++seq}`,
      saveAttachment: vi.fn(async () => undefined),
      loadAttachment: vi.fn(async () => { throw new Error('no attachment') }),
      deleteAttachment: vi.fn(async () => undefined),
    },
  }
}

describe('LocalChatKitService async per-thread Pod persistence', () => {
  it('streams LLM output without waiting for hung addThreadItem and writes assistant once after userMessage', async () => {
    const userWriteGate = createDeferred()
    const writeOrder: string[] = []
    let llmCalledWhileUserWriteHung = false
    let userWriteResolved = false

    const { store, itemsByThread } = createInMemoryStore('thread-1')
    store.addThreadItem.mockImplementation(async (threadId: string, item: any) => {
      writeOrder.push(`start:${item.type}:${item.status ?? 'none'}`)
      if (item.type === 'user_message') {
        await userWriteGate.promise
        userWriteResolved = true
      }
      const list = itemsByThread.get(threadId) ?? []
      list.push(item)
      itemsByThread.set(threadId, list)
      writeOrder.push(`done:${item.type}:${item.status ?? 'none'}`)
    })

    const authFetch = createPlatformAuthFetch('你好，我是异步落盘测试回复。', () => {
      llmCalledWhileUserWriteHung = !userWriteResolved
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: createDb() as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: authFetch as any,
    })

    const events = await readStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: 'thread-1',
        input: {
          content: [{ type: 'input_text', text: '测试不阻塞首字' }],
          attachments: [],
        },
      },
    })

    // User message rendered optimistically AND LLM completed while user write is still hung.
    expect(llmCalledWhileUserWriteHung).toBe(true)
    expect(events.some((e) => e.type === 'thread.item.added' && e.item?.type === 'user_message')).toBe(true)
    expect(events.some((e) => e.type === 'thread.item.done' && e.item?.type === 'user_message')).toBe(true)
    expect(events.some((e) => e.type === 'thread.item.done' && e.item?.type === 'assistant_message' && e.item?.content?.[0]?.text === '你好，我是异步落盘测试回复。')).toBe(true)

    // Before releasing userWriteGate, only user_message addThreadItem has started — assistant is strictly queued behind it.
    expect(store.addThreadItem).toHaveBeenCalledTimes(1)
    expect(writeOrder).toEqual(['start:user_message:none'])
    expect(store.saveItem).not.toHaveBeenCalled()

    userWriteGate.resolve()
    await service.flushThreadPersistence('thread-1')

    expect(writeOrder).toEqual([
      'start:user_message:none',
      'done:user_message:none',
      'start:assistant_message:completed',
      'done:assistant_message:completed',
    ])
    expect(store.addThreadItem).toHaveBeenCalledTimes(2)
    expect(store.addThreadItem.mock.calls[1]?.[1]).toMatchObject({
      type: 'assistant_message',
      status: 'completed',
      content: [{ type: 'output_text', text: '你好，我是异步落盘测试回复。', annotations: [] }],
    })
    expect(store.saveItem).not.toHaveBeenCalled()
  })

  it('waits for queued user and failed assistant persistence before emitting terminal no-model error', async () => {
    const userWriteGate = createDeferred()
    const writeOrder: string[] = []
    const seenEvents: Array<Record<string, any>> = []
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const { store, itemsByThread } = createInMemoryStore('thread-fast-fail')
      store.addThreadItem.mockImplementation(async (threadId: string, item: any) => {
        writeOrder.push(`start:${item.type}:${item.status ?? 'none'}`)
        if (item.type === 'user_message') {
          await userWriteGate.promise
        }
        const list = itemsByThread.get(threadId) ?? []
        list.push(item)
        itemsByThread.set(threadId, list)
        writeOrder.push(`done:${item.type}:${item.status ?? 'none'}`)
      })

      const authFetch = vi.fn(async (input: RequestInfo | URL) => {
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
        if (url.endsWith('/v1/chat/completions')) {
          return new Response(JSON.stringify({
            error: { code: 'model_not_configured', message: 'No AI provider configured.' },
          }), { status: 400, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response('', { status: 404 })
      })

      const service = new LocalChatKitService({
        store: store as any,
        db: createDb() as any,
        webId: 'https://id.undefineds.cn/alice/profile/card#me',
        authFetch: authFetch as any,
      })

      const result = await service.process(JSON.stringify({
        type: 'threads.add_user_message',
        params: {
          thread_id: 'thread-fast-fail',
          input: {
            content: [{ type: 'input_text', text: '帮我整理一份这周的待办清单' }],
            attachments: [],
          },
        },
      }), {})
      expect(result.type).toBe('streaming')
      if (result.type !== 'streaming') return

      const decoder = new TextDecoder()
      let buffer = ''
      let terminalSeenBeforeWriteDone = false
      const consumePromise = (async () => {
        for await (const chunk of result.stream()) {
          buffer += decoder.decode(chunk, { stream: true })
          let boundary = buffer.indexOf('\n\n')
          while (boundary !== -1) {
            const raw = buffer.slice(0, boundary).trim()
            buffer = buffer.slice(boundary + 2)
            boundary = buffer.indexOf('\n\n')
            if (raw.startsWith('data: ')) {
              const event = JSON.parse(raw.slice(6))
              seenEvents.push(event)
              if (
                (event.type === 'thread.item.done' && event.item?.type === 'assistant_message')
                || event.type === 'error'
              ) {
                if (!writeOrder.includes('done:user_message:none') || !writeOrder.includes('done:assistant_message:failed')) {
                  terminalSeenBeforeWriteDone = true
                }
              }
            }
          }
        }
      })()

      // Give the fast 400 response plenty of ticks to finish while user write is still gated.
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(seenEvents.some((e) => e.type === 'thread.item.done' && e.item?.type === 'user_message')).toBe(true)
      expect(seenEvents.some((e) => e.type === 'thread.item.done' && e.item?.type === 'assistant_message')).toBe(false)
      expect(seenEvents.some((e) => e.type === 'error')).toBe(false)

      userWriteGate.resolve()
      await consumePromise

      expect(terminalSeenBeforeWriteDone).toBe(false)
      expect(writeOrder).toEqual([
        'start:user_message:none',
        'done:user_message:none',
        'start:assistant_message:failed',
        'done:assistant_message:failed',
      ])
      const assistantDone = seenEvents.find((e) => e.type === 'thread.item.done' && e.item?.type === 'assistant_message')
      expect(assistantDone?.item?.status).toBe('failed')
      expect(assistantDone?.item?.error?.message).toBe('还没有连接 AI 模型。请到 设置 → 模型连接 添加一个模型后再试。')
      expect(itemsByThread.get('thread-fast-fail')?.map((item) => item.type)).toEqual(['user_message', 'assistant_message'])
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('reports background persistence errors through onRequestError and keeps queue alive', async () => {
    const onRequestError = vi.fn()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const { store, itemsByThread } = createInMemoryStore('thread-err')
      store.addThreadItem.mockImplementation(async (threadId: string, item: any) => {
        if (item.type === 'user_message') {
          throw new Error('Pod write 503')
        }
        const list = itemsByThread.get(threadId) ?? []
        list.push(item)
        itemsByThread.set(threadId, list)
      })

      const service = new LocalChatKitService({
        store: store as any,
        db: createDb() as any,
        webId: 'https://id.undefineds.cn/alice/profile/card#me',
        authFetch: createPlatformAuthFetch('依然成功回复') as any,
        onRequestError,
      })

      const events = await readStreamEvents(service, {
        type: 'threads.add_user_message',
        params: {
          thread_id: 'thread-err',
          input: {
            content: [{ type: 'input_text', text: '写失败的消息' }],
            attachments: [],
          },
        },
      })
      await service.flushThreadPersistence('thread-err')

      expect(events.some((e) => e.type === 'thread.item.done' && e.item?.content?.[0]?.text === '依然成功回复')).toBe(true)
      expect(onRequestError).toHaveBeenCalledTimes(1)
      expect(onRequestError.mock.calls[0]?.[0]).toBeTruthy()
      // Queue stayed healthy and persisted the assistant message afterwards.
      expect(itemsByThread.get('thread-err')).toHaveLength(1)
      expect(itemsByThread.get('thread-err')?.[0]).toMatchObject({
        type: 'assistant_message',
        status: 'completed',
      })

      // Follow-up conversation history still sees the pending failed user message in memory.
      const history = await (service as any).buildConversationHistory('thread-err', {})
      expect(history.some((m: any) => m.role === 'user' && m.content === '写失败的消息')).toBe(true)
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('waits for pending queue flush before regenerate, edit, and delete', async () => {
    const ops: string[] = []
    const writeGate = createDeferred()
    const { store, itemsByThread } = createInMemoryStore('thread-ops')
    store.addThreadItem.mockImplementation(async (threadId: string, item: any) => {
      ops.push(`add:start:${item.type}`)
      if (item.type === 'user_message') await writeGate.promise
      const list = itemsByThread.get(threadId) ?? []
      list.push(item)
      itemsByThread.set(threadId, list)
      ops.push(`add:done:${item.type}`)
    })
    store.loadItem.mockImplementation(async (threadId: string, itemId: string) => {
      ops.push(`loadItem:${itemId}`)
      const found = (itemsByThread.get(threadId) ?? []).find((entry) => entry.id === itemId)
      if (!found) throw new Error(`Item not found: ${itemId}`)
      return found
    })
    store.deleteThreadItem.mockImplementation(async (threadId: string, itemId: string) => {
      ops.push(`deleteItem:${itemId}`)
      const list = itemsByThread.get(threadId) ?? []
      itemsByThread.set(threadId, list.filter((entry) => entry.id !== itemId))
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: createDb() as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: createPlatformAuthFetch('第一轮回答') as any,
    })

    const sendEvents = await readStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: 'thread-ops',
        input: {
          content: [{ type: 'input_text', text: '原始问题' }],
          attachments: [],
        },
      },
    })
    const userId = sendEvents.find((e) => e.type === 'thread.item.done' && e.item?.type === 'user_message')?.item?.id
    expect(userId).toBeTruthy()

    // Start edit, regenerate, and delete while initial persistence is still hung.
    const editPromise = readStreamEvents(service, {
      type: 'threads.custom_action',
      params: { action: { type: 'message.edit', payload: { thread_id: 'thread-ops', item_id: userId, text: '编辑后的问题' } } },
    })
    await Promise.resolve()
    expect(ops.filter((op) => op.startsWith('loadItem:'))).toHaveLength(0)

    writeGate.resolve()
    await editPromise
    await service.flushThreadPersistence('thread-ops')

    const firstDoneAssistant = ops.indexOf('add:done:assistant_message')
    const firstLoadItem = ops.indexOf(`loadItem:${userId}`)
    expect(firstDoneAssistant).toBeGreaterThan(-1)
    expect(firstLoadItem).toBeGreaterThan(firstDoneAssistant)

    // Now test regenerate waits for a pending write queue and saves branch metadata asynchronously.
    const regenGate = createDeferred()
    const origSaveThread = store.saveThread.getMockImplementation()!
    store.saveThread.mockImplementation(async (next: any) => {
      ops.push('saveThread:branch')
      await regenGate.promise
      await origSaveThread(next)
    })
    const regenEvents = await readStreamEvents(service, {
      type: 'threads.custom_action',
      params: { action: { type: 'message.regenerate', payload: { thread_id: 'thread-ops', item_id: userId } } },
    })
    // LLM completed even though branch metadata saveThread is still hung!
    expect(regenEvents.some((e) => e.type === 'thread.item.done' && e.item?.type === 'assistant_message')).toBe(true)

    const deletePromise = readStreamEvents(service, {
      type: 'threads.custom_action',
      params: { action: { type: 'message.delete', payload: { thread_id: 'thread-ops', item_id: userId } } },
    })
    await Promise.resolve()
    expect(ops.filter((op) => op.startsWith('deleteItem:'))).toHaveLength(0)

    regenGate.resolve()
    await deletePromise
    await service.flushThreadPersistence('thread-ops')
    expect(ops.some((op) => op === `deleteItem:${userId}`)).toBe(true)
  })

  it('persists different threads concurrently without cross-thread head-of-line blocking', async () => {
    const threadAGate = createDeferred()
    const { store, threads, itemsByThread } = createInMemoryStore('thread-a')
    threads.set('thread-b', {
      id: 'thread-b',
      title: 'Thread B',
      status: { type: 'active' as const },
      created_at: 1,
      updated_at: 1,
      metadata: { chat_id: '__secretary__' },
    })
    itemsByThread.set('thread-b', [])

    store.addThreadItem.mockImplementation(async (threadId: string, item: any) => {
      if (threadId === 'thread-a' && item.type === 'user_message') {
        await threadAGate.promise
      }
      const list = itemsByThread.get(threadId) ?? []
      list.push(item)
      itemsByThread.set(threadId, list)
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: createDb() as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: createPlatformAuthFetch('并发回复') as any,
    })

    await readStreamEvents(service, {
      type: 'threads.add_user_message',
      params: { thread_id: 'thread-a', input: { content: [{ type: 'input_text', text: 'A' }], attachments: [] } },
    })
    await readStreamEvents(service, {
      type: 'threads.add_user_message',
      params: { thread_id: 'thread-b', input: { content: [{ type: 'input_text', text: 'B' }], attachments: [] } },
    })

    await service.flushThreadPersistence('thread-b')
    expect(itemsByThread.get('thread-b')).toHaveLength(2)
    expect(itemsByThread.get('thread-a')).toHaveLength(0)

    threadAGate.resolve()
    await service.flushThreadPersistence('thread-a')
    expect(itemsByThread.get('thread-a')).toHaveLength(2)
  })

  it('includes pending unpersisted items in buildConversationHistory for immediate follow-up turns', async () => {
    const firstTurnGate = createDeferred()
    const capturedMessages: any[] = []
    const { store, itemsByThread } = createInMemoryStore('thread-hist')
    store.addThreadItem.mockImplementation(async (threadId: string, item: any) => {
      await firstTurnGate.promise
      const list = itemsByThread.get(threadId) ?? []
      list.push(item)
      itemsByThread.set(threadId, list)
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: createDb() as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: createPlatformAuthFetch('第一句回复', (body) => {
        capturedMessages.push(body.messages)
      }) as any,
    })

    await readStreamEvents(service, {
      type: 'threads.add_user_message',
      params: { thread_id: 'thread-hist', input: { content: [{ type: 'input_text', text: '第一句提问' }], attachments: [] } },
    })
    await readStreamEvents(service, {
      type: 'threads.add_user_message',
      params: { thread_id: 'thread-hist', input: { content: [{ type: 'input_text', text: '第二句追问' }], attachments: [] } },
    })

    expect(itemsByThread.get('thread-hist')).toHaveLength(0)
    expect(capturedMessages[1].some((m: any) => m.role === 'user' && m.content === '第一句提问')).toBe(true)
    expect(capturedMessages[1].some((m: any) => m.role === 'assistant' && m.content === '第一句回复')).toBe(true)
    expect(capturedMessages[1].some((m: any) => m.role === 'user' && m.content === '第二句追问')).toBe(true)

    firstTurnGate.resolve()
    await service.flushThreadPersistence('thread-hist')
    expect(itemsByThread.get('thread-hist')).toHaveLength(4)
  })

  it('does not block runtimeThread start on empty assistant placeholder write and persists assistant once', async () => {
    const prevServiceFlag = (window as Window & { __LINX_SERVICE__?: boolean }).__LINX_SERVICE__
    ;(window as Window & { __LINX_SERVICE__?: boolean }).__LINX_SERVICE__ = true
    const writeGate = createDeferred()
    let runtimeStartedBeforeUserWriteDone = false
    let userWriteDone = false

    const { store, itemsByThread } = createInMemoryStore('thread-rt')
    store.addThreadItem.mockImplementation(async (threadId: string, item: any) => {
      if (item.type === 'user_message') {
        await writeGate.promise
        userWriteDone = true
      }
      const list = itemsByThread.get(threadId) ?? []
      list.push(item)
      itemsByThread.set(threadId, list)
    })

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/runtime/threads?threadId=thread-rt') {
        return new Response(JSON.stringify({
          items: [{ id: 'rt-1', threadId: 'thread-rt', title: 'RT', tool: 'codex', status: 'active', tokenUsage: 0 }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === '/api/runtime/threads/rt-1/events') {
        const encoder = new TextEncoder()
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'assistant_done', ts: 2, threadId: 'rt-1', text: '运行时回复' })}\n\n`))
            controller.close()
          },
        }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }
      if (url === '/api/runtime/threads/rt-1/message') {
        runtimeStartedBeforeUserWriteDone = !userWriteDone
        return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response('', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    try {
      const service = new LocalChatKitService({
        store: store as any,
        db: createDb() as any,
        webId: 'https://id.undefineds.cn/alice/profile/card#me',
        authFetch: createPlatformAuthFetch('unused') as any,
      })
      ;(service as any).runtimeSidecar = { persistRuntimeEvent: vi.fn().mockResolvedValue(undefined) }

      const events = await readStreamEvents(service, {
        type: 'threads.add_user_message',
        params: { thread_id: 'thread-rt', input: { content: [{ type: 'input_text', text: 'hi runtime' }], attachments: [] } },
      })

      expect(runtimeStartedBeforeUserWriteDone).toBe(true)
      expect(events.some((e) => e.type === 'thread.item.done' && e.item?.content?.[0]?.text === '运行时回复')).toBe(true)
      expect(store.addThreadItem).toHaveBeenCalledTimes(1)
      expect(store.saveItem).not.toHaveBeenCalled()

      writeGate.resolve()
      await service.flushThreadPersistence('thread-rt')
      expect(store.addThreadItem).toHaveBeenCalledTimes(2)
      expect(store.addThreadItem.mock.calls[1]?.[1]).toMatchObject({
        type: 'assistant_message',
        status: 'completed',
        content: [{ type: 'output_text', text: '运行时回复', annotations: [] }],
      })
      expect(store.saveItem).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      ;(window as Window & { __LINX_SERVICE__?: boolean }).__LINX_SERVICE__ = prevServiceFlag
    }
  })

  it('waits for hung addThreadItem before invoking onRelaySaved so secretary relay receives real Pod IRI', async () => {
    const writeGate = createDeferred()
    const itemUris = new Map<string, string>()
    const onRelaySaved = vi.fn()
    const { store, itemsByThread } = createInMemoryStore('thread-relay')
    ;(store as any).resolveItemUri = (itemId: string) => itemUris.get(itemId) ?? null
    store.addThreadItem.mockImplementation(async (threadId: string, item: any) => {
      await writeGate.promise
      const list = itemsByThread.get(threadId) ?? []
      list.push(item)
      itemsByThread.set(threadId, list)
      itemUris.set(item.id, `https://id.undefineds.cn/alice/.data/chat/__secretary__/2026/12/28/messages.ttl#${item.id}`)
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: createDb() as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: createPlatformAuthFetch('unused') as any,
      onRelaySaved,
    })

    const streamPromise = readStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: 'thread-relay',
        input: {
          content: [{ type: 'input_text', text: '/codex 查看当前进度' }],
          attachments: [],
        },
      },
    })

    await Promise.resolve()
    await Promise.resolve()
    expect(onRelaySaved).not.toHaveBeenCalled()

    writeGate.resolve()
    const events = await streamPromise
    expect(events.some((e) => e.type === 'progress_update')).toBe(true)
    expect(onRelaySaved).toHaveBeenCalledTimes(1)
    expect(onRelaySaved.mock.calls[0]?.[1]).toMatch(
      /^https:\/\/id\.undefineds\.cn\/alice\/\.data\/chat\/__secretary__\/2026\/12\/28\/messages\.ttl#user_message-\d+$/u,
    )
  })

  it('does not invoke onRelaySaved when background userMessage persistence fails', async () => {
    const onRelaySaved = vi.fn()
    const onRequestError = vi.fn()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const { store } = createInMemoryStore('thread-relay-fail')
      ;(store as any).resolveItemUri = () => null
      store.addThreadItem.mockRejectedValue(new Error('Pod unavailable'))

      const service = new LocalChatKitService({
        store: store as any,
        db: createDb() as any,
        webId: 'https://id.undefineds.cn/alice/profile/card#me',
        authFetch: createPlatformAuthFetch('unused') as any,
        onRelaySaved,
        onRequestError,
      })

      await readStreamEvents(service, {
        type: 'threads.add_user_message',
        params: {
          thread_id: 'thread-relay-fail',
          input: {
            content: [{ type: 'input_text', text: '/codex 查看当前进度' }],
            attachments: [],
          },
        },
      })

      expect(onRelaySaved).not.toHaveBeenCalled()
      expect(onRequestError).toHaveBeenCalledTimes(1)
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('preserves newer pending snapshot when an older snapshot finishes and keeps same-second desc order in items.list', async () => {
    const { store, itemsByThread } = createInMemoryStore('thread-order')
    itemsByThread.set('thread-order', [
      { id: 'u1', thread_id: 'thread-order', type: 'user_message', content: [{ type: 'input_text', text: 'first' }], created_at: 100 },
      { id: 'u2', thread_id: 'thread-order', type: 'user_message', content: [{ type: 'input_text', text: 'second' }], created_at: 100 },
    ])
    store.loadThreadItems.mockImplementation(async (id: string, _after: any, _limit: any, order: string) => {
      const base = [...(itemsByThread.get(id) ?? [])]
      return { data: order === 'desc' ? base.reverse() : base, has_more: false }
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: createDb() as any,
      webId: 'https://id.undefineds.cn/alice/profile/card#me',
      authFetch: createPlatformAuthFetch('unused') as any,
    })

    const snap1 = { id: 'a1', thread_id: 'thread-order', type: 'assistant_message', content: [{ type: 'output_text', text: 'v1' }], created_at: 100 } as any
    const snap2 = { id: 'a1', thread_id: 'thread-order', type: 'assistant_message', content: [{ type: 'output_text', text: 'v2' }], created_at: 100 } as any
    ;(service as any).trackPendingThreadItem('thread-order', snap1)
    ;(service as any).trackPendingThreadItem('thread-order', snap2)
    ;(service as any).clearPendingThreadItem('thread-order', 'a1', snap1)

    const result = await service.process(JSON.stringify({
      type: 'items.list',
      params: { thread_id: 'thread-order', order: 'desc' },
    }), {})
    expect(result.type).toBe('non_streaming')
    if (result.type !== 'non_streaming') return
    const payload = JSON.parse(result.json) as { data: any[] }
    expect(payload.data.map((item) => item.id)).toEqual(['a1', 'u2', 'u1'])
    expect(payload.data[0].content[0].text).toBe('v2')

    ;(service as any).clearPendingThreadItem('thread-order', 'a1', snap2)
    expect((service as any).pendingThreadItems.has('thread-order')).toBe(false)
  })
})
