import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearHostSessionMessagesCacheForTests, readCachedHostSessionMessages, writeCachedHostSessionMessages } from '../../data/host-session-api'
import { createHostHarnessConversation } from './host-harness-conversation'

const messages = (from: number, count: number) => Array.from({ length: count }, (_, n) => ({ key: `id-${from+n}`, role: 'assistant', content: `message-${from+n}`, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, from+n)).toISOString() }))
const response = (rows: ReturnType<typeof messages>, info: object) => ({ response: { status: 200, ok: true, body: { messages: rows, pageInfo: { version: 1, ...info }, deviceOnline: true } }, mode: 'relay', transportId: 'fixture' })
const latest = response(messages(71, 50), { oldestCursor: 'old-71', newestCursor: 'tail-120', hasOlder: true, hasNewer: false })
const older = response(messages(21, 50), { oldestCursor: 'old-21', newestCursor: 'old-70', hasOlder: true, hasNewer: false })
const base = { load: vi.fn(async (id: string) => ({ thread: { id, status: { type: 'active' as const }, created_at: 0, updated_at: 0 }, threadUri: id, items: [] })), resolveItemUri: vi.fn(), uploadAttachment: vi.fn(), async *run() {} }
function setup(request: ReturnType<typeof vi.fn>, extra = {}) {
  return createHostHarnessConversation({ baseConversation: base as never, session: { info: { webId: 'https://fixture.invalid/profile#me' }, fetch: vi.fn() } as never,
    threadId: 'fixture-session', sessionKey: 'fixture-session', deviceId: 'device-a', harnessId: 'codex', nativeSessionId: 'native-a', podBaseUrl: 'https://fixture.invalid/', gatewayOrigin: 'https://fixture.invalid',
    transportRouter: { request } as never, messagesPollIntervalMs: 0, ...extra })
}
beforeEach(() => { clearHostSessionMessagesCacheForTests(); base.load.mockClear() })
describe('newest-first host timeline', () => {
  it('loads only the latest page and prepends older only when requested', async () => {
    const request = vi.fn().mockResolvedValueOnce(latest).mockResolvedValueOnce(older)
    const conversation = setup(request)
    const initial = await conversation.load('fixture-session', 'chat')
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][1].query.page).toBe('latest')
    expect(initial.items.map(v => v.item.id)).toEqual(messages(71, 50).map(v => v.key))
    expect(conversation.getHistoryPageState().hasOlder).toBe(true)
    await conversation.loadOlder()
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[1][1].query).toMatchObject({ page: 'before', cursor: 'old-71' })
    const loaded = await conversation.load('fixture-session', 'chat')
    expect(request).toHaveBeenCalledTimes(2)
    expect(loaded.items.map(v => v.item.id)).toEqual([...messages(21, 50), ...messages(71, 50)].map(v => v.key))
  })
  it('deduplicates overlapping earlier pages while keeping the realtime cursor independent', async () => {
    const request = vi.fn().mockResolvedValueOnce(latest).mockResolvedValueOnce(response(messages(70, 2), { oldestCursor: 'old-70', newestCursor: 'old-71', hasOlder: false, hasNewer: false }))
    const conversation = setup(request)
    await conversation.load('fixture-session', 'chat')
    await conversation.loadOlder()
    const loaded = await conversation.load('fixture-session', 'chat')
    expect(loaded.items.map(v => v.item.id)).toEqual(messages(70, 51).map(v => v.key))
    expect(conversation.getHistoryPageState().hasOlder).toBe(false)
  })
  it('does not present an old worker response as the newest page', async () => {
    const notice = vi.fn()
    const request = vi.fn().mockResolvedValue({ response: { status: 200, ok: true, body: { messages: messages(1, 50), nextCursor: 'c', hasMore: true } }, mode: 'relay', transportId: 'fixture' })
    const conversation = setup(request, { onOfflineNotice: notice })
    const loaded = await conversation.load('fixture-session', 'chat')
    expect(loaded.items).toHaveLength(50)
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('不支持'))
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('polls after the tail cursor independently of older navigation', async () => {
    vi.useFakeTimers()
    try {
      const request = vi.fn().mockResolvedValueOnce(latest).mockResolvedValueOnce(older)
        .mockResolvedValueOnce(response(messages(121, 1), { oldestCursor: 'tail-121', newestCursor: 'tail-121', hasOlder: true, hasNewer: false }))
      const conversation = setup(request, { messagesPollIntervalMs: 3000 })
      await conversation.load('fixture-session', 'chat')
      const unsubscribe = conversation.subscribe!(() => undefined)
      await conversation.loadOlder()
      await vi.advanceTimersByTimeAsync(3000)
      expect(request.mock.calls[2][1].query).toMatchObject({ page: 'after', cursor: 'tail-120' })
      const loaded = await conversation.load('fixture-session', 'chat')
      expect(loaded.items.map(v => v.item.id)).toEqual([...messages(21, 100), ...messages(121, 1)].map(v => v.key))
      unsubscribe()
    } finally { vi.useRealTimers() }
  })
  it('discovers the first message after opening an empty session without spurious notifications', async () => {
    vi.useFakeTimers()
    try {
      const empty = response([], { oldestCursor: null, newestCursor: null, hasOlder: false, hasNewer: false })
      const first = response(messages(1, 1), { oldestCursor: 'c1', newestCursor: 'c1', hasOlder: false, hasNewer: false })
      const request = vi.fn().mockResolvedValueOnce(empty).mockResolvedValueOnce(empty).mockResolvedValueOnce(first)
      const conversation = setup(request, { messagesPollIntervalMs: 3000 })
      await conversation.load('fixture-session', 'chat')
      const changed = vi.fn(); const unsubscribe = conversation.subscribe!(changed)
      await vi.advanceTimersByTimeAsync(3000)
      expect(changed).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(3000)
      expect(changed).toHaveBeenCalledTimes(1)
      expect((await conversation.load('fixture-session', 'chat')).items[0].item.id).toBe('id-1')
      unsubscribe()
    } finally { vi.useRealTimers() }
  })
  it('keeps the old cursor and messages on an older-page error, then retries that page', async () => {
    const failure = { response: { status: 503, ok: false, body: { error: 'device_offline' } }, mode: 'relay', transportId: 'fixture' }
    const request = vi.fn().mockResolvedValueOnce(latest).mockResolvedValueOnce(failure).mockResolvedValueOnce(older)
    const conversation = setup(request)
    await conversation.load('fixture-session', 'chat')
    await conversation.loadOlder()
    expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(50)
    expect(conversation.getHistoryPageState().error).toBe('读取更早消息失败，已显示的消息仍保留，请重试。')
    await conversation.loadOlder()
    expect(request.mock.calls[2][1].query.cursor).toBe('old-71')
    expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(100)
  })
  it('does not describe a transient tail error as offline cache', async () => {
    vi.useFakeTimers()
    try {
      const notice = vi.fn()
      const request = vi.fn().mockResolvedValueOnce(latest).mockResolvedValueOnce({ response: { status: 503, ok: false, body: {} }, mode: 'relay', transportId: 'fixture' })
      const conversation = setup(request, { messagesPollIntervalMs: 3000, onOfflineNotice: notice })
      await conversation.load('fixture-session', 'chat')
      const unsubscribe = conversation.subscribe!(() => undefined)
      await vi.advanceTimersByTimeAsync(3000)
      expect(notice).toHaveBeenLastCalledWith('读取新消息失败，已显示的消息仍保留，稍后将重试。')
      expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(50)
      unsubscribe()
    } finally { vi.useRealTimers() }
  })

  it('shares in-flight older reads and ignores a late result after unsubscribe', async () => {
    let release!: (value: ReturnType<typeof response>) => void
    const request = vi.fn().mockResolvedValueOnce(latest).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const conversation = setup(request)
    await conversation.load('fixture-session', 'chat')
    const unsubscribe = conversation.subscribe!(() => undefined)
    const first = conversation.loadOlder(); const second = conversation.loadOlder()
    expect(request).toHaveBeenCalledTimes(2)
    unsubscribe()
    release(older)
    await Promise.all([first, second])
    expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(50)
  })

  it('keeps explicitly loaded older messages visible while persistence stays at 200', async () => {
    const request = vi.fn().mockResolvedValueOnce(response(messages(201, 50), { oldestCursor: '201', newestCursor: '250', hasOlder: true, hasNewer: false }))
    for (let index = 3; index >= 0; index--) {
      const first = index * 50 + 1
      request.mockResolvedValueOnce(response(messages(first, 50), { oldestCursor: String(first), newestCursor: String(first + 49), hasOlder: index > 0, hasNewer: false }))
    }
    const conversation = setup(request)
    await conversation.load('fixture-session', 'chat')
    for (let i = 0; i < 4; i++) await conversation.loadOlder()
    expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(250)
    const key = JSON.stringify(['https://fixture.invalid/profile#me', 'https://fixture.invalid/', 'device-a', 'codex', 'native-a', 'fixture-session'])
    expect(readCachedHostSessionMessages(key)?.messages).toHaveLength(200)
    expect(readCachedHostSessionMessages(key)?.messages[0].key).toBe('id-51')
  })
  it('stops an ABA loop in live cursors and resumes only after explicit retry', async () => {
    vi.useFakeTimers()
    try {
      const after = (cursor: string) => response([], { oldestCursor: null, newestCursor: cursor, hasOlder: true, hasNewer: true })
      const request = vi.fn().mockResolvedValueOnce(latest).mockResolvedValueOnce(after('tail-b')).mockResolvedValueOnce(after('tail-c')).mockResolvedValueOnce(after('tail-b'))
        .mockResolvedValueOnce(response(messages(121, 1), { oldestCursor: 'tail-121', newestCursor: 'tail-121', hasOlder: true, hasNewer: false }))
      const conversation = setup(request, { messagesPollIntervalMs: 3000 })
      await conversation.load('fixture-session', 'chat')
      const unsubscribe = conversation.subscribe!(() => undefined)
      await vi.advanceTimersByTimeAsync(9000)
      expect(request).toHaveBeenCalledTimes(4)
      expect(conversation.getHistoryPageState().error).toBeTruthy()
      await vi.advanceTimersByTimeAsync(12000)
      expect(request).toHaveBeenCalledTimes(4)
      await conversation.retryHistory()
      expect(request).toHaveBeenCalledTimes(5)
      expect(request.mock.calls[4][1].query.cursor).toBe('tail-c')
      unsubscribe()
    } finally { vi.useRealTimers() }
  })

  it('uses cache only as preview and starts from the authoritative latest page', async () => {
    const key = JSON.stringify(['https://fixture.invalid/profile#me', 'https://fixture.invalid/', 'device-a', 'codex', 'native-a', 'fixture-session'])
    writeCachedHostSessionMessages(key, messages(1, 30) as never, 'stale-tail')
    const request = vi.fn().mockResolvedValueOnce(latest).mockResolvedValueOnce(older)
    const conversation = setup(request)
    expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(30)
    await vi.waitFor(() => expect(conversation.getHistoryPageState().isLatestVerified).toBe(true))
    expect((await conversation.load('fixture-session', 'chat')).items.map(v => v.item.id)).toEqual(messages(71, 50).map(v => v.key))
    await conversation.loadOlder()
    expect((await conversation.load('fixture-session', 'chat')).items.map(v => v.item.id)).toEqual(messages(21, 100).map(v => v.key))
  })

  it('labels a matching local preview without claiming the host is offline', async () => {
    const key = JSON.stringify(['https://fixture.invalid/profile#me', 'https://fixture.invalid/', 'device-a', 'codex', 'native-a', 'fixture-session'])
    writeCachedHostSessionMessages(key, messages(1, 2) as never, 'tail')
    let release!: (value: ReturnType<typeof response>) => void
    const notice = vi.fn()
    const request = vi.fn(() => new Promise<ReturnType<typeof response>>(resolve => { release = resolve }))
    const conversation = setup(request, { harnessId: 'codex', nativeSessionId: 'native-a', onOfflineNotice: notice })
    expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(2)
    expect(notice).toHaveBeenCalledWith('正在确认最新消息，当前显示本机缓存。')
    release(latest)
  })

  it('does not expose the same session key cache across devices or accounts', async () => {
    const first = setup(vi.fn().mockResolvedValue(latest))
    await first.load('fixture-session', 'chat')
    let finish!: (value: ReturnType<typeof response>) => void
    const request = vi.fn(() => new Promise<ReturnType<typeof response>>(resolve => { finish = resolve }))
    const second = setup(request, { deviceId: 'device-b', session: { info: { webId: 'https://other.invalid/profile#me' }, fetch: vi.fn() } })
    let resolved = false
    const loading = second.load('fixture-session', 'chat').then(value => { resolved = true; return value })
    await Promise.resolve()
    expect(resolved).toBe(false)
    finish(response(messages(1, 1), { oldestCursor: 'b1', newestCursor: 'b1', hasOlder: false, hasNewer: false }))
    expect((await loading).items.map(v => v.item.id)).toEqual(['id-1'])
  })
  it('does not read or write a preview when the host identity is incomplete', async () => {
    const key = JSON.stringify(['https://fixture.invalid/profile#me', 'https://fixture.invalid/', 'device-a', '', '', 'fixture-session'])
    writeCachedHostSessionMessages(key, messages(1, 2) as never, 'old')
    let finish!: (value: ReturnType<typeof response>) => void
    const request = vi.fn(() => new Promise<ReturnType<typeof response>>(resolve => { finish = resolve }))
    const conversation = setup(request, { harnessId: undefined, nativeSessionId: undefined })
    let done = false
    const loading = conversation.load('fixture-session', 'chat').then(result => { done = true; return result })
    await Promise.resolve()
    expect(done).toBe(false)
    finish(latest)
    expect((await loading).items).toHaveLength(50)
    expect(readCachedHostSessionMessages(key)?.messages).toHaveLength(2)
  })

  it('does not treat a compatibility native identifier as a verified cache identity', async () => {
    const key = JSON.stringify(['https://fixture.invalid/profile#me', 'https://fixture.invalid/', 'device-a', 'codex', 'fixture-session', 'fixture-session'])
    writeCachedHostSessionMessages(key, messages(1, 2) as never, 'old')
    let finish!: (value: ReturnType<typeof response>) => void
    const request = vi.fn(() => new Promise<ReturnType<typeof response>>(resolve => { finish = resolve }))
    const conversation = setup(request, { nativeSessionId: 'fixture-session', cacheIdentityVerified: false })
    let done = false
    const loading = conversation.load('fixture-session', 'chat').then(result => { done = true; return result })
    await Promise.resolve()
    expect(done).toBe(false)
    finish(latest)
    expect((await loading).items).toHaveLength(50)
    expect(readCachedHostSessionMessages(key)?.messages).toHaveLength(2)
  })

  it('does not persist a cache for an anonymous session', async () => {
    const request = vi.fn().mockResolvedValue(latest)
    const anonymous = setup(request, { session: { info: {}, fetch: vi.fn() } })
    await anonymous.load('fixture-session', 'chat')
    expect(readCachedHostSessionMessages(JSON.stringify(['', 'https://fixture.invalid/', 'device-a', 'codex', 'native-a', 'fixture-session']))).toBeNull()
  })

  it('does not poll or start a new host session for an unsent draft', async () => {
    vi.useFakeTimers()
    try {
      const request = vi.fn()
      const conversation = setup(request, { messagesPollIntervalMs: 3000, draftSession: {
        draftId: 'draft', harnessId: 'codex', harnessName: 'Codex', deviceId: 'device-a', cwd: '/synthetic',
      } })
      expect((await conversation.load('draft', 'chat')).items).toHaveLength(0)
      const unsubscribe = conversation.subscribe!(() => undefined)
      await vi.advanceTimersByTimeAsync(12000)
      expect(request).not.toHaveBeenCalled()
      unsubscribe()
    } finally { vi.useRealTimers() }
  })

  it('can explicitly recover after an initial session-not-found response', async () => {
    const request = vi.fn().mockResolvedValueOnce({ response: { status: 404, ok: false, body: { error: 'session_not_found' } }, mode: 'relay', transportId: 'fixture' }).mockResolvedValueOnce(latest)
    const conversation = setup(request)
    expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(0)
    await conversation.retryHistory()
    expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(50)
  })

  it('keeps distinct uncertain mirrors and retains the warning across later pages', async () => {
    const first = response(messages(71, 50), { oldestCursor: 'old-71', newestCursor: 'tail-120', hasOlder: true, hasNewer: false, uncertainMirrors: true })
    const request = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(older)
    const conversation = setup(request)
    await conversation.load('fixture-session', 'chat')
    expect(conversation.getHistoryPageState().uncertainMirrors).toBe(true)
    await conversation.loadOlder()
    expect(conversation.getHistoryPageState().uncertainMirrors).toBe(true)
    expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(100)
  })

  it('does not carry uncertain-mirror status into a different session', async () => {
    const first = response(messages(71, 2), { oldestCursor: 'a', newestCursor: 'b', hasOlder: false, hasNewer: false, uncertainMirrors: true })
    const sessionA = setup(vi.fn().mockResolvedValueOnce(first))
    await sessionA.load('fixture-session', 'chat')
    expect(sessionA.getHistoryPageState().uncertainMirrors).toBe(true)
    const sessionB = setup(vi.fn().mockResolvedValueOnce(latest), { sessionKey: 'other-session', threadId: 'other-session' })
    await sessionB.load('other-session', 'chat')
    expect(sessionB.getHistoryPageState().uncertainMirrors).toBe(false)
  })
  it('does not mix legacy keys into a previously cached v1 preview', async () => {
    const key = JSON.stringify(['https://fixture.invalid/profile#me', 'https://fixture.invalid/', 'device-a', 'codex', 'native-a', 'fixture-session'])
    writeCachedHostSessionMessages(key, messages(71, 2) as never, 'v1-tail')
    const request = vi.fn().mockResolvedValue({ response: { status: 200, ok: true, body: { messages: messages(1, 50), nextCursor: 'legacy', hasMore: true } }, mode: 'relay', transportId: 'fixture' })
    const conversation = setup(request)
    expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(2)
    await vi.waitFor(() => expect(conversation.getHistoryPageState().error).toContain('不支持'))
    expect((await conversation.load('fixture-session', 'chat')).items.map(v => v.item.id)).toEqual(['id-71', 'id-72'])
  })

  it('keeps concurrent earlier and live pages ordered when replies arrive out of order', async () => {
    vi.useFakeTimers()
    try {
      let releaseOlder!: (value: ReturnType<typeof response>) => void
      const request = vi.fn().mockResolvedValueOnce(latest)
        .mockImplementationOnce(() => new Promise(resolve => { releaseOlder = resolve }))
        .mockResolvedValueOnce(response(messages(121, 1), { oldestCursor: '121', newestCursor: '121', hasOlder: true, hasNewer: false }))
      const conversation = setup(request, { messagesPollIntervalMs: 3000 })
      await conversation.load('fixture-session', 'chat')
      const unsubscribe = conversation.subscribe!(() => undefined)
      const pending = conversation.loadOlder()
      await vi.advanceTimersByTimeAsync(3000)
      releaseOlder(older)
      await pending
      expect((await conversation.load('fixture-session', 'chat')).items.map(v => v.item.id)).toEqual(messages(21, 101).map(v => v.key))
      expect(request.mock.calls[1][1].query.page).toBe('before')
      expect(request.mock.calls[2][1].query).toMatchObject({ page: 'after', cursor: 'tail-120' })
      unsubscribe()
    } finally { vi.useRealTimers() }
  })
  it.each([0, 1, 49, 50])('renders a latest page with %s messages without requesting before', async (count) => {
    const request = vi.fn().mockResolvedValue(response(messages(1, count), { oldestCursor: count ? 'first' : null, newestCursor: count ? 'last' : null, hasOlder: false, hasNewer: false }))
    const conversation = setup(request)
    expect((await conversation.load('fixture-session', 'chat')).items).toHaveLength(count)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][1].query.page).toBe('latest')
  })

  it('does not replace a newer message with an older overlapping page version', async () => {
    const oldVersion = { ...messages(71, 1)[0], content: 'stale version' }
    const request = vi.fn().mockResolvedValueOnce(latest).mockResolvedValueOnce(response([oldVersion], { oldestCursor: 'old-70', newestCursor: 'old-70', hasOlder: false, hasNewer: false }))
    const conversation = setup(request)
    await conversation.load('fixture-session', 'chat')
    await conversation.loadOlder()
    const first = (await conversation.load('fixture-session', 'chat')).items[0].item
    expect(JSON.stringify(first)).toContain('message-71')
    expect(JSON.stringify(first)).not.toContain('stale version')
  })

  it('retains uncertainty for the cached preview and clears it after an unambiguous latest page', async () => {
    const uncertain = response(messages(71, 2), { oldestCursor: 'a', newestCursor: 'b', hasOlder: false, hasNewer: false, uncertainMirrors: true })
    await setup(vi.fn().mockResolvedValueOnce(uncertain)).load('fixture-session', 'chat')
    let release!: (value: ReturnType<typeof response>) => void
    const request = vi.fn(() => new Promise<ReturnType<typeof response>>(resolve => { release = resolve }))
    const reopened = setup(request)
    expect((await reopened.load('fixture-session', 'chat')).items).toHaveLength(2)
    expect(reopened.getHistoryPageState().uncertainMirrors).toBe(true)
    release(response(messages(100, 1), { oldestCursor: 'x', newestCursor: 'x', hasOlder: false, hasNewer: false }))
    await vi.waitFor(() => expect(reopened.getHistoryPageState().isLatestVerified).toBe(true))
    expect(reopened.getHistoryPageState().uncertainMirrors).toBe(false)
  })

  it('isolates cache for colliding session keys on the same device across harness identities', async () => {
    await setup(vi.fn().mockResolvedValue(latest), { harnessId: 'codex', nativeSessionId: 'native-a' }).load('fixture-session', 'chat')
    let release!: (value: ReturnType<typeof response>) => void
    const request = vi.fn(() => new Promise<ReturnType<typeof response>>(resolve => { release = resolve }))
    const second = setup(request, { harnessId: 'other-harness', nativeSessionId: 'native-b' })
    let resolved = false
    const loading = second.load('fixture-session', 'chat').then(value => { resolved = true; return value })
    await Promise.resolve()
    expect(resolved).toBe(false)
    release(response(messages(1, 1), { oldestCursor: 'b1', newestCursor: 'b1', hasOlder: false, hasNewer: false }))
    expect((await loading).items.map(v => v.item.id)).toEqual(['id-1'])
  })

})
