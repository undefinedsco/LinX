import { describe, expect, it, vi } from 'vitest'
import { LocalChatKitService } from '../service'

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
})
