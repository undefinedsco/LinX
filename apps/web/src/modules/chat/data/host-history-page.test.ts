import { describe, expect, it, vi } from 'vitest'
import { readHostSessionMessages } from './host-session-api'
const session = { fetch: vi.fn() }
const pageInfo = { version: 1, oldestCursor: 'old-1', newestCursor: 'new-1', hasOlder: true, hasNewer: false }
function router(body: unknown) {
  const request = vi.fn(async () => ({ response: { status: 200, ok: true, body }, mode: 'relay', transportId: 'mock' }))
  return { request }
}
describe('PHONE-TIP-1 host message pages', () => {
  it.each([
    ['latest', undefined], ['before', 'old-1'], ['after', 'new-1'],
  ] as const)('sends %s over HTTP and typed RPC with separate cursor', async (mode, cursor) => {
    const transportRouter = router({ messages: [], nextCursor: null, pageInfo })
    const result = await readHostSessionMessages('https://api.invalid', session, 'https://pod.invalid/', 'fixture', {
      deviceId: 'device', harnessId: 'codex', nativeSessionId: 'native', limit: 50,
      page: { mode, ...(cursor ? { cursor } : {}) }, transportRouter,
    } as never)
    const request = transportRouter.request.mock.calls[0][1] as any
    expect(request.query).toMatchObject({ page: mode, cursor, limit: '50' })
    expect(request.query.after).toBeUndefined()
    expect(request.payload.page).toEqual({ mode, ...(cursor ? { cursor } : {}) })
    expect(result.pageInfo).toEqual(pageInfo)
  })
  it('fails explicitly when a legacy worker omits versioned pageInfo', async () => {
    const transportRouter = router({ messages: [], nextCursor: null, hasMore: false })
    await expect(readHostSessionMessages('https://api.invalid', session, 'https://pod.invalid/', 'fixture', {
      page: { mode: 'latest' }, transportRouter,
    } as never)).rejects.toMatchObject({ code: 'unsupported_pagination' })
  })
  it('rejects invalid page combinations without dispatch', async () => {
    const transportRouter = router({ messages: [], pageInfo })
    await expect(readHostSessionMessages('https://api.invalid', session, 'https://pod.invalid/', 'fixture', {
      page: { mode: 'before' }, transportRouter,
    } as never)).rejects.toThrow()
    await expect(readHostSessionMessages('https://api.invalid', session, 'https://pod.invalid/', 'fixture', {
      page: { mode: 'latest', cursor: 'bad' }, transportRouter,
    } as never)).rejects.toThrow()
    expect(transportRouter.request).not.toHaveBeenCalled()
  })
  it('enforces a client deadline even if the transport never settles', async () => {
    vi.useFakeTimers()
    try {
      let signal!: AbortSignal
      const request = vi.fn((_target, input) => { signal = input.signal; return new Promise(() => undefined) })
      const pending = readHostSessionMessages('https://api.invalid', session, 'https://pod.invalid/', 'fixture', {
        page: { mode: 'latest' }, transportRouter: { request },
      } as never)
      const assertion = expect(pending).rejects.toThrow('超时')
      await vi.advanceTimersByTimeAsync(30_000)
      await assertion
      expect(signal.aborted).toBe(true)
    } finally { vi.useRealTimers() }
  })
  it.each(['invalid_request', 'cursor_invalid', 'history_unavailable', 'scan_limit_exceeded'])('preserves server error code %s', async (code) => {
    const request = vi.fn().mockResolvedValue({ response: { status: 400, ok: false, body: { error: code, message: 'fixture error' } }, mode: 'relay', transportId: 'fixture' })
    await expect(readHostSessionMessages('https://api.invalid', session, 'https://pod.invalid/', 'fixture', {
      page: { mode: 'after', cursor: 'c' }, transportRouter: { request },
    } as never)).rejects.toMatchObject({ code })
  })

  it('rejects conflicting records with the same identity instead of overwriting text', async () => {
    const first = { key: 'same', role: 'assistant', content: 'one', createdAt: '2026-01-01T00:00:00Z' }
    const transportRouter = router({ messages: [first, { ...first, content: 'two' }], pageInfo })
    await expect(readHostSessionMessages('https://api.invalid', session, 'https://pod.invalid/', 'fixture', {
      page: { mode: 'latest' }, transportRouter,
    } as never)).rejects.toMatchObject({ code: 'history_invalid_response' })
  })

  it('rejects an oversized page rather than silently truncating it', async () => {
    const messages = Array.from({ length: 51 }, (_, n) => ({ key: `id-${n}`, role: 'assistant', content: 'synthetic', createdAt: '2026-01-01T00:00:00Z' }))
    const transportRouter = router({ messages, pageInfo })
    await expect(readHostSessionMessages('https://api.invalid', session, 'https://pod.invalid/', 'fixture', {
      page: { mode: 'latest' }, limit: 50, transportRouter,
    } as never)).rejects.toMatchObject({ code: 'history_invalid_response' })
  })

})
