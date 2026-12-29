// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { NotificationsClient } from '@undefineds.co/drizzle-solid'

it('the installed SSE client resolves subscribe only after the response reader is ready', async () => {
  let complete!: (response: Response) => void
  const response = new Promise<Response>(resolve => { complete = resolve })
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(value) { controller = value } })
  const fetch = vi.fn(async (_url: unknown, options?: RequestInit) => {
    if (options?.method === 'HEAD') return new Response(null, { headers: {
      Link: '<https://fixture.example/.notifications/StreamingHTTPChannel2023/topic>; rel="http://www.w3.org/ns/solid/terms#updatesViaStreamingHttp2023"',
    } })
    if (options?.method === 'GET') return response
    throw new Error('Unexpected synthetic transport operation')
  })
  const client = new NotificationsClient(fetch as typeof globalThis.fetch, { preferredChannels: ['streaming-http'] })
  const receive = vi.fn()
  let settled = false
  const pending = client.subscribe('https://fixture.example/topic/', { onNotification: receive })
    .then(value => { settled = true; return value })
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  expect(settled).toBe(false)
  complete(new Response(body, { headers: { 'content-type': 'text/event-stream' } }))
  const subscription = await pending
  expect(subscription.active).toBe(true)
  controller.enqueue(new TextEncoder().encode('data: {"type":"Create","object":"https://fixture.example/topic/row"}\n\n'))
  await vi.waitFor(() => expect(receive).toHaveBeenCalledOnce())
  subscription.unsubscribe()
})
