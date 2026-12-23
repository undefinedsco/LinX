import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalChatKitService } from '../service'

function createHostedChatKitSse(events: Array<Record<string, unknown>>): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

function createOpenAiSse(text: string): Response {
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

async function collectStreamEvents(service: LocalChatKitService, body: Record<string, unknown>) {
  const result = await service.process(JSON.stringify(body), {})
  expect(result.type).toBe('streaming')
  if (result.type !== 'streaming') {
    throw new Error('Expected streaming result')
  }
  const decoder = new TextDecoder()
  let buffer = ''
  const events: Array<Record<string, any>> = []
  for await (const chunk of result.stream()) {
    buffer += decoder.decode(chunk, { stream: true })
    let boundary = buffer.indexOf('\n\n')
    while (boundary !== -1) {
      const rawEvent = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      boundary = buffer.indexOf('\n\n')
      const payload = rawEvent
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data: '))
        .map((line) => line.slice(6))
        .join('\n')
      if (payload) {
        events.push(JSON.parse(payload))
      }
    }
  }
  return events
}

function createHarness(options: {
  podUrl?: string
  webId?: string
  agentMetaTurtle?: string
  threadMetadata?: Record<string, unknown>
} = {}) {
  const podUrl = options.podUrl ?? 'https://id.undefineds.cn/alice/'
  const webId = options.webId ?? 'https://id.undefineds.cn/alice/profile/card#me'
  const thread: any = {
    id: 'thread-cloud-1',
    status: { type: 'active' as const },
    created_at: 1,
    updated_at: 1,
    metadata: { chat_id: '__secretary__', ...(options.threadMetadata ?? {}) },
  }
  const items: any[] = []
  let seq = 0
  const store = {
    loadThread: vi.fn(async () => thread),
    saveThread: vi.fn(async (next: any) => {
      Object.assign(thread, next)
    }),
    loadThreads: vi.fn(async () => ({ data: [thread], has_more: false })),
    deleteThread: vi.fn(async () => undefined),
    loadThreadItems: vi.fn(async () => ({ data: [...items], has_more: false })),
    addThreadItem: vi.fn(async (_threadId: string, item: any) => {
      items.push(item)
    }),
    saveItem: vi.fn(async (_threadId: string, item: any) => {
      const idx = items.findIndex((entry) => entry.id === item.id)
      if (idx >= 0) items[idx] = item
      else items.push(item)
    }),
    loadItem: vi.fn(async (_threadId: string, itemId: string) => items.find((item) => item.id === itemId)),
    deleteThreadItem: vi.fn(async () => undefined),
    generateThreadId: () => 'thread-gen',
    generateItemId: (kind: string) => `${kind}-${++seq}`,
    saveAttachment: vi.fn(async () => undefined),
    loadAttachment: vi.fn(async (id: string) => ({
      id,
      type: 'file' as const,
      name: 'notes.txt',
      mime_type: 'text/plain',
    })),
    readAttachmentBytes: vi.fn(async () => new TextEncoder().encode('attachment text')),
    deleteAttachment: vi.fn(async () => undefined),
  }
  const db = {
    findById: vi.fn(async () => null),
    findByIri: vi.fn(async () => null),
    select: () => ({ from: () => ({ execute: async () => [] }) }),
    getDialect: () => ({ getPodUrl: () => podUrl }),
  }
  const agentMetaTurtle = options.agentMetaTurtle
    ?? '<https://id.undefineds.cn/alice/agents/__secretary__/> <https://undefineds.co/ns#provider> <https://undefineds.co/ns#undefineds> ; <https://undefineds.co/ns#model> <https://undefineds.co/ns#linx-lite> .'

  return { podUrl, webId, thread, items, store, db, agentMetaTurtle }
}

function findAssistantDone(events: Array<Record<string, any>>) {
  return events.find((event) => event.type === 'thread.item.done' && event.item?.type === 'assistant_message')
}

describe('LocalChatKitService hosted Xpod /v1/chatkit thin-client routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(window as Window & { __LINX_SERVICE__?: boolean }).__LINX_SERVICE__ = false
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('routes Cloud builtin turns through /v1/chatkit, persists chatKitThreadId on turn 1, and reuses it on turn 2 without calling /v1/chat/completions', async () => {
    const { webId, thread, store, db, agentMetaTurtle } = createHarness()
    const chatKitCalls: Array<{ url: string; headers: Headers; body: Record<string, any> }> = []
    const completionCalls: string[] = []

    const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/settings/linx/withdrawn-cards.ttl')) {
        return new Response('', { status: 404 })
      }
      if (url.endsWith('/agents/__secretary__/.meta')) {
        return new Response(agentMetaTurtle, { status: 200, headers: { 'Content-Type': 'text/turtle' } })
      }
      if (url === 'https://api.undefineds.cn/v1/chatkit') {
        const body = JSON.parse(String(init?.body ?? '{}'))
        chatKitCalls.push({ url, headers: new Headers(init?.headers), body })
        if (chatKitCalls.length === 1) {
          return createHostedChatKitSse([
            { type: 'thread.created', thread: { id: 'ck-hosted-1' } },
            { type: 'thread.item.added', item: { id: 'tool-1', type: 'client_tool_call', name: 'pod_list_files' } },
            { type: 'progress_update', icon: 'folder', text: '正在读取云端空间…' },
            {
              type: 'thread.item.updated',
              item_id: 'remote-a1',
              update: { type: 'assistant_message.content_part.text_delta', delta: '你好，' },
            },
            {
              type: 'thread.item.updated',
              item_id: 'remote-a1',
              update: { type: 'assistant_message.content_part.text_delta', delta: '云端已就绪。' },
            },
            {
              type: 'thread.item.done',
              item: {
                id: 'remote-a1',
                type: 'assistant_message',
                content: [{ type: 'output_text', text: '你好，云端已就绪。', annotations: [] }],
              },
            },
          ])
        }
        return createHostedChatKitSse([
          {
            type: 'thread.item.updated',
            item_id: 'remote-a2',
            update: { type: 'assistant_message.content_part.text_delta', delta: '已收到第二轮消息。' },
          },
          {
            type: 'thread.item.done',
            item: {
              id: 'remote-a2',
              type: 'assistant_message',
              content: [{ type: 'output_text', text: '已收到第二轮消息。', annotations: [] }],
            },
          },
        ])
      }
      if (url.endsWith('/v1/chat/completions')) {
        completionCalls.push(url)
        return createOpenAiSse('browser fallback should not run')
      }
      return new Response('', { status: 404 })
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId,
      authFetch: authFetch as any,
    })

    const turn1Events = await collectStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: thread.id,
        input: {
          content: [{ type: 'input_text', text: '帮我看一下空间' }],
          attachments: [],
        },
      },
    })

    expect(chatKitCalls).toHaveLength(1)
    expect(chatKitCalls[0]?.headers.get('X-Xpod-Pod-Url')).toBe('https://id.undefineds.cn/alice/')
    expect(chatKitCalls[0]?.body).toEqual({
      type: 'threads.create',
      params: {
        workspace: 'https://id.undefineds.cn/alice/',
        input: {
          content: [{ type: 'input_text', text: '帮我看一下空间' }],
          inference_options: {
            model: 'linx-lite',
          },
        },
      },
    })
    expect(chatKitCalls[0]?.body).not.toHaveProperty('metadata.runtime')
    expect(completionCalls).toHaveLength(0)
    expect(store.saveThread).toHaveBeenCalledTimes(1)
    expect(thread.metadata.chatKitThreadId).toBe('ck-hosted-1')
    expect(thread.metadata.hostedChatKit).toEqual({
      origin: 'https://api.undefineds.cn',
      threadId: 'ck-hosted-1',
    })
    expect(
      turn1Events
        .filter((e) => e.type === 'thread.item.updated' && e.update?.type === 'assistant_message.content_part.text_delta')
        .map((e) => e.update.delta),
    ).toEqual(['你好，', '云端已就绪。'])
    expect(findAssistantDone(turn1Events)?.item).toEqual(expect.objectContaining({
      status: 'completed',
      content: [expect.objectContaining({ text: '你好，云端已就绪。' })],
    }))

    // Turn 2: reuses persisted chatKitThreadId and passes updated model + reasoning_effort
    const turn2Events = await collectStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: thread.id,
        input: {
          content: [{ type: 'input_text', text: '继续深入分析' }],
          attachments: [],
          inference_options: { model: 'linx', reasoning_effort: 'high' },
        },
      },
    })

    expect(chatKitCalls).toHaveLength(2)
    expect(chatKitCalls[1]?.body).toEqual({
      type: 'threads.add_user_message',
      params: {
        thread_id: 'ck-hosted-1',
        input: {
          content: [{ type: 'input_text', text: '继续深入分析' }],
          inference_options: {
            model: 'linx',
            reasoning_effort: 'high',
          },
        },
      },
    })
    expect(completionCalls).toHaveLength(0)
    // Reusing the same remote thread id must not trigger a redundant saveThread write.
    expect(store.saveThread).toHaveBeenCalledTimes(1)
    expect(findAssistantDone(turn2Events)?.item?.content?.[0]?.text).toBe('已收到第二轮消息。')
  })

  it.each([
    {
      label: 'HTTP 404 endpoint missing',
      response: () => new Response(JSON.stringify({ error: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    },
    {
      label: 'HTTP 501 not implemented',
      response: () => new Response(JSON.stringify({ error: 'Not Implemented' }), {
        status: 501,
        headers: { 'Content-Type': 'application/json' },
      }),
    },
    {
      label: 'HTTP 400 runtime_required',
      response: () => new Response(JSON.stringify({ error: { code: 'runtime_required', message: 'No hosted Pi runtime' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    },
    {
      label: 'SSE error waiting_runner before any text delta',
      response: () => createHostedChatKitSse([
        { type: 'thread.created', thread: { id: 'ck-wait-1' } },
        { type: 'error', error: { code: 'waiting_runner', message: 'Waiting for runner' } },
      ]),
    },
    {
      label: 'HTTP 403 CALLER_DPOP_REPLAY_UNSUPPORTED',
      response: () => new Response(JSON.stringify({
        error: { code: 'CALLER_DPOP_REPLAY_UNSUPPORTED', message: 'Caller DPoP cannot be replayed' },
      }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    },
  ])('gracefully falls back to browser-local completions on $label and caches unsupported origin for turn 2', async ({ response }) => {
    const { webId, thread, store, db, agentMetaTurtle } = createHarness()
    let chatKitCount = 0
    let completionCount = 0

    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/settings/linx/withdrawn-cards.ttl')) {
        return new Response('', { status: 404 })
      }
      if (url.endsWith('/agents/__secretary__/.meta')) {
        return new Response(agentMetaTurtle, { status: 200, headers: { 'Content-Type': 'text/turtle' } })
      }
      if (url === 'https://api.undefineds.cn/v1/chatkit') {
        chatKitCount += 1
        return response()
      }
      if (url.endsWith('/v1/chat/completions')) {
        completionCount += 1
        return createOpenAiSse(`浏览器回退回复-${completionCount}`)
      }
      return new Response('', { status: 404 })
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId,
      authFetch: authFetch as any,
    })

    const turn1 = await collectStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: thread.id,
        input: { content: [{ type: 'input_text', text: '第一轮' }], attachments: [] },
      },
    })
    expect(findAssistantDone(turn1)?.item?.content?.[0]?.text).toBe('浏览器回退回复-1')
    expect(chatKitCount).toBe(1)
    expect(completionCount).toBe(1)
    expect(store.saveThread).not.toHaveBeenCalled()
    expect(thread.metadata.chatKitThreadId).toBeUndefined()

    // Turn 2 must skip /v1/chatkit immediately thanks to session capability cache
    const turn2 = await collectStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: thread.id,
        input: { content: [{ type: 'input_text', text: '第二轮' }], attachments: [] },
      },
    })
    expect(findAssistantDone(turn2)?.item?.content?.[0]?.text).toBe('浏览器回退回复-2')
    expect(chatKitCount).toBe(1)
    expect(completionCount).toBe(2)
    expect(store.saveThread).not.toHaveBeenCalled()
  })

  it.each([
    {
      label: 'HTTP 400 generic bad request',
      response: () => new Response(JSON.stringify({ error: { code: 'bad_request', message: 'Invalid request' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    },
    {
      label: 'HTTP 500 internal error',
      response: () => new Response(JSON.stringify({ error: { code: 'internal_error', message: 'Upstream failure' } }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }),
    },
    {
      label: 'SSE internal_error before any text delta',
      response: () => createHostedChatKitSse([
        { type: 'thread.created', thread: { id: 'ck-err-1' } },
        { type: 'error', error: { code: 'internal_error', message: 'Upstream 400 Bad Request' } },
      ]),
    },
  ])('falls back to browser-local completions on $label without caching unsupported origin', async ({ response }) => {
    const { webId, thread, store, db, agentMetaTurtle } = createHarness()
    let chatKitCount = 0
    let completionCount = 0

    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/settings/linx/withdrawn-cards.ttl')) return new Response('', { status: 404 })
      if (url.endsWith('/agents/__secretary__/.meta')) {
        return new Response(agentMetaTurtle, { status: 200, headers: { 'Content-Type': 'text/turtle' } })
      }
      if (url === 'https://api.undefineds.cn/v1/chatkit') {
        chatKitCount += 1
        return response()
      }
      if (url.endsWith('/v1/chat/completions')) {
        completionCount += 1
        return createOpenAiSse(`临时回退回复-${completionCount}`)
      }
      return new Response('', { status: 404 })
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId,
      authFetch: authFetch as any,
    })

    const turn1 = await collectStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: thread.id,
        input: { content: [{ type: 'input_text', text: '第一轮' }], attachments: [] },
      },
    })
    expect(findAssistantDone(turn1)?.item?.content?.[0]?.text).toBe('临时回退回复-1')
    expect(chatKitCount).toBe(1)
    expect(completionCount).toBe(1)
    expect(store.saveThread).not.toHaveBeenCalled()

    // Turn 2 should try /v1/chatkit again because transient 400/500 errors are not cached as unsupported
    const turn2 = await collectStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: thread.id,
        input: { content: [{ type: 'input_text', text: '第二轮' }], attachments: [] },
      },
    })
    expect(findAssistantDone(turn2)?.item?.content?.[0]?.text).toBe('临时回退回复-2')
    expect(chatKitCount).toBe(2)
    expect(completionCount).toBe(2)
  })

  it('does NOT fall back after an assistant text delta has already been emitted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { webId, thread, store, db, agentMetaTurtle } = createHarness()
    let completionCount = 0

    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/settings/linx/withdrawn-cards.ttl')) return new Response('', { status: 404 })
      if (url.endsWith('/agents/__secretary__/.meta')) {
        return new Response(agentMetaTurtle, { status: 200, headers: { 'Content-Type': 'text/turtle' } })
      }
      if (url === 'https://api.undefineds.cn/v1/chatkit') {
        return createHostedChatKitSse([
          {
            type: 'thread.item.updated',
            item_id: 'remote-a1',
            update: { type: 'assistant_message.content_part.text_delta', delta: '已输出前半段' },
          },
          { type: 'error', error: { code: 'runtime_required', message: 'mid-stream error' } },
        ])
      }
      if (url.endsWith('/v1/chat/completions')) {
        completionCount += 1
        return createOpenAiSse('should not run')
      }
      return new Response('', { status: 404 })
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId,
      authFetch: authFetch as any,
    })

    const events = await collectStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: thread.id,
        input: { content: [{ type: 'input_text', text: '你好' }], attachments: [] },
      },
    })

    expect(completionCount).toBe(0)
    expect(findAssistantDone(events)?.item).toEqual(expect.objectContaining({
      status: 'failed',
      content: [expect.objectContaining({ text: '已输出前半段' })],
    }))
  })

  it('skips hosted /v1/chatkit when the user attaches local files that require browser-side extraction', async () => {
    const { webId, thread, store, db, agentMetaTurtle } = createHarness()
    let chatKitCount = 0
    let completionCount = 0

    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/settings/linx/withdrawn-cards.ttl')) return new Response('', { status: 404 })
      if (url.endsWith('/agents/__secretary__/.meta')) {
        return new Response(agentMetaTurtle, { status: 200, headers: { 'Content-Type': 'text/turtle' } })
      }
      if (url === 'https://api.undefineds.cn/v1/chatkit') {
        chatKitCount += 1
        return createHostedChatKitSse([])
      }
      if (url.endsWith('/v1/chat/completions')) {
        completionCount += 1
        return createOpenAiSse('已解析附件')
      }
      return new Response('', { status: 404 })
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId,
      authFetch: authFetch as any,
    })

    const events = await collectStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: thread.id,
        input: {
          content: [{ type: 'input_text', text: '总结这个附件' }],
          attachments: ['att-1'],
        },
      },
    })

    expect(chatKitCount).toBe(0)
    expect(completionCount).toBe(1)
    expect(findAssistantDone(events)?.item?.content?.[0]?.text).toBe('已解析附件')
  })

  it('skips hosted /v1/chatkit when running in desktop service mode (__LINX_SERVICE__)', async () => {
    ;(window as Window & { __LINX_SERVICE__?: boolean }).__LINX_SERVICE__ = true
    const { webId, thread, store, db, agentMetaTurtle } = createHarness()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith('/api/runtime/threads')) {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response('', { status: 404 })
    }))

    let chatKitCount = 0
    let completionCount = 0
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/settings/linx/withdrawn-cards.ttl')) return new Response('', { status: 404 })
      if (url.endsWith('/agents/__secretary__/.meta')) {
        return new Response(agentMetaTurtle, { status: 200, headers: { 'Content-Type': 'text/turtle' } })
      }
      if (url === 'https://api.undefineds.cn/v1/chatkit') {
        chatKitCount += 1
        return createHostedChatKitSse([])
      }
      if (url.endsWith('/v1/chat/completions')) {
        completionCount += 1
        return createOpenAiSse('桌面本地路径')
      }
      return new Response('', { status: 404 })
    })

    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId,
      authFetch: authFetch as any,
    })

    const events = await collectStreamEvents(service, {
      type: 'threads.add_user_message',
      params: {
        thread_id: thread.id,
        input: { content: [{ type: 'input_text', text: '你好' }], attachments: [] },
      },
    })

    expect(chatKitCount).toBe(0)
    expect(completionCount).toBe(1)
    expect(findAssistantDone(events)?.item?.content?.[0]?.text).toBe('桌面本地路径')
  })

  const workerRow = {
    target: { value: 'https://id.undefineds.cn/alice/data/worker/worker-1.ttl#target-1' },
    device: { value: 'worker-1' },
    workspace: { value: 'https://id.undefineds.cn/alice/workspaces/repo/' },
    runner: { value: 'acp:claude' },
    modified: { value: '2026-12-23T00:00:00.000Z' },
  }
  it.each([
    ['keeps dispatch tools for a Pod whose owner has a worker', () => Response.json({ results: { bindings: [workerRow] } }), true],
    ['stays local when the Pod cannot say whether it has a worker', () => new Response('', { status: 503 }), true],
    ['uses hosted chat for a Pod without a worker', () => Response.json({ results: { bindings: [] } }), false],
  ])('%s', async (_name, answerWorkers, local) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { webId, thread, store, db, agentMetaTurtle } = createHarness()
    let chatKitCount = 0
    let workerLookups = 0
    const offeredTools: string[][] = []
    const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/agents/__secretary__/.meta')) {
        return new Response(agentMetaTurtle, { status: 200, headers: { 'Content-Type': 'text/turtle' } })
      }
      if (url.endsWith('/worker/-/sparql')) {
        workerLookups += 1
        return answerWorkers()
      }
      if (url === 'https://api.undefineds.cn/v1/chatkit') {
        chatKitCount += 1
        return createHostedChatKitSse([{
          type: 'thread.item.done',
          item: { id: 'remote-a1', type: 'assistant_message', content: [{ type: 'output_text', text: '云端', annotations: [] }] },
        }])
      }
      if (url.endsWith('/v1/chat/completions')) {
        const { tools = [] } = JSON.parse(String(init?.body))
        offeredTools.push(tools.map((tool: any) => tool.function.name))
        return createOpenAiSse('本地')
      }
      return new Response('', { status: 404 })
    })
    const service = new LocalChatKitService({ store: store as any, db: db as any, webId, authFetch: authFetch as any })
    const send = () => collectStreamEvents(service, {
      type: 'threads.add_user_message',
      params: { thread_id: thread.id, input: { content: [{ type: 'input_text', text: '让 mini 跑一下测试' }], attachments: [] } },
    })

    expect(findAssistantDone(await send())?.item?.content?.[0]?.text).toBe(local ? '本地' : '云端')
    expect(chatKitCount).toBe(local ? 0 : 1)
    if (local) expect(offeredTools[0]).toEqual(expect.arrayContaining(['list_devices', 'dispatch_task']))

    if (_name.startsWith('stays local')) return
    await send()
    expect(workerLookups).toBe(1)
  })
})
