import { describe, expect, it, vi } from 'vitest'
import { LeftConversation } from '../server-assistant'
import { LocalChatKitService } from '../service'

const POD = 'https://id.undefineds.cn/alice/'
const MESSAGES = `${POD}.data/chat/__secretary__/2027/01/02/messages.ttl`
const META = '<https://id.undefineds.cn/alice/agents/__secretary__/> <https://undefineds.co/ns#provider> <https://undefineds.co/ns#undefineds> ; <https://undefineds.co/ns#model> <https://undefineds.co/ns#linx-lite> .'

const sse = (events: unknown[]) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } })
const answer = (text: string) => [
  { type: 'thread.item.added', item: { id: 'chat/__secretary__/2027/01/02/messages.ttl#server-1', type: 'assistant_message', content: [] } },
  { type: 'thread.item.updated', item_id: 'x', update: { type: 'assistant_message.content_part.text_delta', part_index: 0, delta: text } },
  { type: 'thread.item.done', item: { id: 'chat/__secretary__/2027/01/02/messages.ttl#server-1', type: 'assistant_message', content: [{ type: 'output_text', text }] } },
]

function setup(chatkit: (init: RequestInit) => Response | Promise<Response>, chatId = '__secretary__') {
  // The owner has bound the chat to a computer: that used to keep every turn in the page.
  const thread: any = { id: '__default__', status: { type: 'active' }, created_at: 1, updated_at: 1, title: 't', metadata: { chat_id: chatId, execution_device: { kind: 'pod-worker', deviceId: 'mini' } } }
  const items: any[] = []
  let seq = 0
  const store = {
    loadThread: async () => thread, saveThread: async () => undefined, loadThreads: async () => ({ data: [thread], has_more: false }),
    loadThreadItems: async () => ({ data: [...items], has_more: false }),
    addThreadItem: vi.fn(async (_thread: string, item: any) => { items.push(item) }), saveItem: vi.fn(async () => undefined),
    loadItem: async () => undefined, generateItemId: (kind: string) => `${kind}-${++seq}`, generateThreadId: () => 'new',
    resolveItemUri: (id: string) => `${MESSAGES}#${id}`, resolveThreadUri: async () => `${POD}.data/chat/__secretary__/index.ttl#__default__`,
  }
  const db = {
    findById: async () => null, findByIri: async () => null, select: () => ({ from: () => ({ execute: async () => [] }) }),
    getDialect: () => ({ getPodUrl: () => POD }),
  }
  const calls: Array<{ method: string; url: string; body?: any; stored: number }> = []
  const authFetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    if (url.endsWith('/agents/__secretary__/.meta')) return new Response(META, { headers: { 'Content-Type': 'text/turtle' } })
    if (!/\/v1\/(chatkit|runs|chat\/completions)/u.test(url)) return new Response('', { status: 404 })
    calls.push({ method: init.method ?? 'GET', url, stored: items.length, ...(typeof init.body === 'string' ? { body: JSON.parse(init.body) } : {}) })
    if (url.endsWith('/v1/chatkit')) return chatkit(init)
    if (url.includes('/v1/runs?')) return Response.json({ runs: [{ id: 'chat/run-1' }] })
    if (url.includes('/cancel')) return Response.json({})
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: '网页回答' } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
  })
  const service = new LocalChatKitService({ store: store as any, db: db as any, webId: `${POD}profile/card#me`, authFetch: authFetch as any })
  const send = async (signal?: AbortSignal) => {
    const result = await service.process(JSON.stringify({ type: 'threads.add_user_message', params: { thread_id: thread.id, input: { content: [{ type: 'input_text', text: '你好' }], attachments: [] } } }), { signal })
    if (result.type !== 'streaming') throw new Error('expected a stream')
    const decoder = new TextDecoder()
    let text = ''
    for await (const chunk of result.stream()) text += decoder.decode(chunk)
    return text.split('\n\n').filter(Boolean).map((part) => JSON.parse(part.replace(/^data: /u, '')))
  }
  return { send, items, calls, store }
}

describe('the private chat with the assistant', () => {
  it('is answered by xpod in the same thread, and the page writes no second copy', async () => {
    const { send, items, calls } = setup(() => sse(answer('服务端回答')))
    const events = await send()

    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/v1/chatkit'])
    expect(calls[0].body).toEqual({
      type: 'threads.retry_after_item',
      params: { thread_id: 'chat/__secretary__/index.ttl#__default__', item_id: `chat/__secretary__/2027/01/02/messages.ttl#${items[0].id}`, inference_options: expect.objectContaining({ model: 'linx-lite' }) },
    })
    expect(calls[0].stored).toBe(1)
    expect(items.map(({ type }) => type)).toEqual(['user_message'])
    const done = events.filter((event) => event.type === 'thread.item.done' && event.item.type === 'assistant_message')
    expect(done).toHaveLength(1)
    expect(done[0].item).toMatchObject({ id: 'chat/__secretary__/2027/01/02/messages.ttl#server-1', status: 'completed', content: [{ text: '服务端回答' }] })
    expect(events.filter((event) => event.type === 'thread.item.added' && event.item.type === 'assistant_message').map((event) => event.item.id)).toEqual([done[0].item.id])
  })

  it('is answered in the page only when xpod did not take the request', async () => {
    const { send, calls } = setup(() => new Response('', { status: 404 }))
    const events = await send()
    expect(calls.at(-1)!.url).toContain('/v1/chat/completions')
    expect(events.find((event) => event.type === 'thread.item.done' && event.item.type === 'assistant_message').item.content[0].text).toBe('网页回答')
  })

  it('shows a failure of xpod instead of answering a second time', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { send, items, calls } = setup(() => sse([answer('')[0], { type: 'error', error: { code: 'runtime_error', message: 'boom' } }]))
    const events = await send()
    expect(calls.some(({ url }) => url.includes('/v1/chat/completions'))).toBe(false)
    expect(items.map(({ type }) => type)).toEqual(['user_message'])
    expect(events.find((event) => event.type === 'thread.item.done' && event.item.type === 'assistant_message').item.status).toBe('failed')
  })

  it.each([
    ['stops it', () => new DOMException('Generation stopped by user', 'AbortError'), true],
    ['opens another chat', () => new LeftConversation(), false],
  ])('ends the answer on the server only when the person wants it: %s', async (_name, reason, cancelled) => {
    const stop = new AbortController()
    const { send, items, calls } = setup((init) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(answer('一半')[0])}\n\n`))
        init.signal?.addEventListener('abort', () => controller.error(new DOMException('stopped', 'AbortError')))
        setTimeout(() => stop.abort(reason()), 5)
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } }))
    await send(stop.signal)
    if (cancelled) await vi.waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'POST', url: 'https://api.undefineds.cn/v1/runs/chat%2Frun-1/cancel' }))
    else {
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/v1/chatkit'])
    }
    expect(items.map(({ type }) => type)).toEqual(['user_message'])
  })
})
