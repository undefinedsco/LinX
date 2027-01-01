import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadRow } from '@undefineds.co/models'
import {
  HOST_SESSION_CACHE_MAX_MESSAGES_PER_SESSION,
  HOST_SESSION_CACHE_MAX_SESSIONS,
  HOST_SESSION_OFFLINE_CACHE_NOTICE,
  HostCatalogPageError,
  HostSessionNotFoundError,
  HostSessionOfflineError,
  HostSessionStartError,
  clearHostSessionMessagesCacheForTests,
  demoteHostSession,
  deriveHostHarnessCapabilities,
  listHostSessions,
  listHostSessionsCatalog,
  mergeHostSessionCatalogWithThreads,
  mergeHostSessionMessages,
  promoteHostSession,
  readCachedHostSessionMessages,
  readHostSessionMessages,
  startHostSession,
  writeCachedHostSessionMessages,
  type HostSessionCatalogEntry,
} from './host-session-api'
import { HostClientTransportRouter } from './host-session-transport'

const GATEWAY = 'https://api.undefineds.cn'
const POD_URL = 'https://id.undefineds.cn/alice/'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeCatalogEntry(overrides: Partial<HostSessionCatalogEntry> = {}): HostSessionCatalogEntry {
  return {
    sessionKey: 'codex:dev-1:sess-1',
    harnessId: 'codex',
    harnessName: 'Codex',
    nativeSessionId: 'sess-1',
    title: '重构同步层',
    deviceId: 'dev-1',
    cwd: '/repo/xpod',
    gitBranch: 'staging',
    status: 'completed',
    sessionStatus: 'completed',
    resumable: true,
    canTakeover: true,
    canFork: true,
    messageCount: 8,
    lastMessagePreview: '已完成',
    updatedAt: '2026-12-30T02:00:00.000Z',
    deviceOnline: true,
    surfaceRole: 'worker',
    hideableAsWorker: true,
    source: 'host-harness',
    ...overrides,
  }
}

describe('host-session-api', () => {
  beforeEach(() => {
    window.localStorage.clear()
    clearHostSessionMessagesCacheForTests()
  })

  it('lists host sessions with filter params and X-Xpod-Pod-Url, returning [] on 404', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        podUrl: POD_URL,
        storage: 'catalog',
        sessions: [makeCatalogEntry()],
      }, 200))
      .mockResolvedValueOnce(jsonResponse({ error: 'not_found' }, 404))

    const sessions = await listHostSessions(
      `${GATEWAY}/`,
      { fetch: fetchMock },
      POD_URL,
      { harness: 'codex', device: 'dev-1', limit: 20 },
    )
    expect(sessions).toHaveLength(1)
    expect(sessions[0].sessionKey).toBe('codex:dev-1:sess-1')
    expect(sessions[0].deviceOnline).toBe(true)

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.undefineds.cn/api/host-sessions?harness=codex&device=dev-1&limit=20')
    expect(init.headers).toMatchObject({ 'X-Xpod-Pod-Url': POD_URL })

    expect(await listHostSessions(GATEWAY, { fetch: fetchMock }, POD_URL)).toEqual([])
  })

  it('parses live messages response and throws typed 503 offline / 404 not-found errors', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        sessionKey: 'codex:dev-1:sess-1',
        harnessId: 'codex',
        harnessName: 'Codex',
        nativeSessionId: 'sess-1',
        deviceId: 'dev-1',
        messages: [
          { key: 'm1', role: 'user', content: '你好', createdAt: '2026-12-30T01:00:00.000Z' },
          { key: 'm2', role: 'assistant', content: '收到', createdAt: '2026-12-30T01:00:05.000Z', senderName: 'Codex' },
          { key: '', role: 'assistant', content: 'ignored', createdAt: '2026-12-30T01:00:06.000Z' },
        ],
        nextCursor: 'cur-2',
        hasMore: false,
        deviceOnline: true,
        transportId: 't-1',
      }, 200))
      .mockResolvedValueOnce(jsonResponse({ error: 'device_offline' }, 503))
      .mockResolvedValueOnce(jsonResponse({ error: 'session_not_found' }, 404))

    const res = await readHostSessionMessages(GATEWAY, { fetch: fetchMock }, POD_URL, 'codex:dev-1:sess-1', { after: 'cur-1', limit: 50 })
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.undefineds.cn/api/host-sessions/codex%3Adev-1%3Asess-1/messages?after=cur-1&limit=50',
    )
    expect(res.messages).toHaveLength(2)
    expect(res.messages[1].senderName).toBe('Codex')
    expect(res.nextCursor).toBe('cur-2')
    expect(res.deviceOnline).toBe(true)

    await expect(
      readHostSessionMessages(GATEWAY, { fetch: fetchMock }, POD_URL, 'codex:dev-1:sess-1'),
    ).rejects.toMatchObject({
      name: 'HostSessionOfflineError',
      status: 503,
      code: 'device_offline',
      message: HOST_SESSION_OFFLINE_CACHE_NOTICE,
    })
    await expect(
      readHostSessionMessages(GATEWAY, { fetch: fetchMock }, POD_URL, 'codex:dev-1:sess-1'),
    ).rejects.toBeInstanceOf(HostSessionNotFoundError)
  })

  it('bounds local display cache by max sessions and max messages per session and falls back gracefully when localStorage throws', () => {
    for (let i = 0; i < HOST_SESSION_CACHE_MAX_SESSIONS + 5; i += 1) {
      writeCachedHostSessionMessages(`sess-${i}`, [{
        key: `k-${i}`,
        role: 'assistant',
        content: `msg-${i}`,
        createdAt: '2026-12-30T00:00:00.000Z',
      }], `c-${i}`, 1000 + i)
    }
    // Oldest 5 evicted.
    expect(readCachedHostSessionMessages('sess-0')).toBeNull()
    expect(readCachedHostSessionMessages('sess-4')).toBeNull()
    expect(readCachedHostSessionMessages('sess-5')?.nextCursor).toBe('c-5')

    const tooMany = Array.from({ length: HOST_SESSION_CACHE_MAX_MESSAGES_PER_SESSION + 10 }, (_, idx) => ({
      key: `m-${idx}`,
      role: 'user' as const,
      content: `content-${idx}`,
      createdAt: '2026-12-30T00:00:00.000Z',
    }))
    writeCachedHostSessionMessages('big-sess', tooMany, 'big-cur', 9999)
    const cachedBig = readCachedHostSessionMessages('big-sess')
    expect(cachedBig?.messages).toHaveLength(HOST_SESSION_CACHE_MAX_MESSAGES_PER_SESSION)
    expect(cachedBig?.messages[0].key).toBe('m-10')

    // Dedupe & update existing key cleanly.
    const merged = mergeHostSessionMessages(
      [{ key: 'm1', role: 'user', content: 'old', createdAt: '2026-12-30T00:00:00.000Z' }],
      [
        { key: 'm1', role: 'user', content: 'old', createdAt: '2026-12-30T00:00:00.000Z' },
        { key: 'm2', role: 'assistant', content: 'new', createdAt: '2026-12-30T00:00:01.000Z' },
      ],
    )
    expect(merged.changed).toBe(true)
    expect(merged.messages.map((m) => m.key)).toEqual(['m1', 'm2'])

    const unchanged = mergeHostSessionMessages(merged.messages, [
      { key: 'm1', role: 'user', content: 'old', createdAt: '2026-12-30T00:00:00.000Z' },
    ])
    expect(unchanged.changed).toBe(false)

    // In-memory fallback survives localStorage exceptions.
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      writeCachedHostSessionMessages('mem-only', [{ key: 'x', role: 'user', content: 'hi', createdAt: '2026-12-30T00:00:00.000Z' }], 'cx', 10000)
      expect(readCachedHostSessionMessages('mem-only')?.messages[0].key).toBe('x')
    } finally {
      setItemSpy.mockRestore()
    }
  })

  it('merges catalog entries with legacy Pod threads without duplicates and preserves starred while enriching deviceOnline', () => {
    const podThreads: ThreadRow[] = [
      {
        id: 'chat/hch_codex/index.ttl#hs_legacy',
        title: '旧线程标题',
        status: 'active',
        starred: true,
        updatedAt: new Date('2026-12-30T01:00:00.000Z'),
        metadata: {
          protocols: {
            hostHarness: {
              source: 'host-harness',
              harnessId: 'codex',
              nativeSessionId: 'sess-1',
              deviceId: 'dev-1',
            },
          },
        },
      } as unknown as ThreadRow,
    ]
    const catalog = [
      makeCatalogEntry({
        sessionKey: 'codex:dev-1:sess-1',
        harnessId: 'codex',
        nativeSessionId: 'sess-1',
        deviceOnline: false,
        updatedAt: '2026-12-30T03:00:00.000Z',
      }),
      makeCatalogEntry({
        sessionKey: 'codex:dev-1:sess-2',
        harnessId: 'codex',
        nativeSessionId: 'sess-2',
        title: '全新零 Pod 会话',
        canContinueWhileActive: true,
        deviceOnline: true,
      }),
    ]

    const merged = mergeHostSessionCatalogWithThreads(catalog, podThreads, 'hch_codex')
    expect(merged).toHaveLength(2)

    const legacy = merged[0] as ThreadRow & { metadata: { protocols: { hostHarness: Record<string, unknown> } } }
    expect(legacy.id).toBe('chat/hch_codex/index.ttl#hs_legacy')
    expect(legacy.starred).toBe(true)
    expect(legacy.metadata.protocols.hostHarness.sessionKey).toBe('codex:dev-1:sess-1')
    expect(legacy.metadata.protocols.hostHarness.deviceOnline).toBe(false)
    expect(legacy.metadata.protocols.hostHarness.canContinueWhileActive).toBeUndefined()
    expect(legacy.updatedAt).toEqual(new Date('2026-12-30T03:00:00.000Z'))

    const zeroPod = merged[1] as ThreadRow & { metadata: { protocols: { hostHarness: Record<string, unknown> } } }
    expect(zeroPod.id).toBe('codex:dev-1:sess-2')
    expect(zeroPod.title).toBe('全新零 Pod 会话')
    expect(zeroPod.metadata.protocols.hostHarness.deviceOnline).toBe(true)
    expect(zeroPod.metadata.protocols.hostHarness.canContinueWhileActive).toBe(true)
    expect(new HostSessionOfflineError().status).toBe(503)
  })

  it('parses additive harnesses capabilities and defaults omitted harnesses to supportsCreate: false', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        sessions: [makeCatalogEntry()],
        harnesses: [
          { harnessId: 'Codex', harnessName: 'Codex', supportsCreate: true },
          { harnessId: 'antigravity', harnessName: 'Antigravity', supportsCreate: false },
        ],
      }))
      .mockResolvedValueOnce(jsonResponse({ sessions: [makeCatalogEntry()] }))

    const withDeclared = await listHostSessionsCatalog(GATEWAY, { fetch: fetchMock }, POD_URL)
    expect(withDeclared.harnesses).toEqual([
      { harnessId: 'codex', harnessName: 'Codex', supportsCreate: true },
      { harnessId: 'antigravity', harnessName: 'Antigravity', supportsCreate: false },
    ])
    expect(deriveHostHarnessCapabilities(withDeclared.sessions, withDeclared.harnesses)).toEqual([
      { harnessId: 'codex', harnessName: 'Codex', supportsCreate: true },
      { harnessId: 'antigravity', harnessName: 'Antigravity', supportsCreate: false },
    ])

    const withoutDeclared = await listHostSessionsCatalog(GATEWAY, { fetch: fetchMock }, POD_URL)
    expect(withoutDeclared.harnesses).toBeUndefined()
    expect(deriveHostHarnessCapabilities(withoutDeclared.sessions, withoutDeclared.harnesses)).toEqual([
      { harnessId: 'codex', harnessName: 'Codex', supportsCreate: false },
    ])
  })

  it('routes startHostSession op: "start" through HostClientTransportRouter and maps typed errors', async () => {
    const transportReq = vi.fn()
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        body: {
          sessionKey: 'codex:dev-1:new-1',
          nativeSessionId: 'new-1',
          replyText: '已创建会话',
        },
      })
      .mockResolvedValueOnce({
        status: 202,
        ok: true,
        body: {
          status: 'queued',
          jobId: 'job-start-1',
          pollPath: '/api/host-sessions/jobs/job-start-1',
        },
      })
      .mockResolvedValueOnce({ status: 404, ok: false, body: { error: 'not_found' } })
      .mockResolvedValueOnce({ status: 503, ok: false, body: { error: { code: 'device_offline' } } })
      .mockResolvedValueOnce({ status: 400, ok: false, body: { error: { code: 'create_unsupported' } } })
      .mockResolvedValueOnce({ status: 400, ok: false, body: { error: { code: 'invalid_request', message: 'cwd 无效' } } })

    const router = new HostClientTransportRouter([{
      id: 'webrtc-direct',
      priority: 10,
      mode: 'webrtc',
      supports: () => true,
      request: transportReq,
      dispose: vi.fn(),
    }])

    const baseReq = {
      deviceId: 'dev-1',
      harnessId: 'codex',
      cwd: '/repo/linx',
      prompt: '你好',
      transportRouter: router,
    }
    const okResult = await startHostSession(GATEWAY, { fetch: vi.fn() }, POD_URL, baseReq)
    expect(okResult).toMatchObject({
      status: 'completed',
      sessionKey: 'codex:dev-1:new-1',
      nativeSessionId: 'new-1',
      replyText: '已创建会话',
      transportMode: 'webrtc',
    })
    expect(transportReq.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      path: '/api/host-sessions/start',
      op: 'start',
      payload: { deviceId: 'dev-1', harnessId: 'codex', cwd: '/repo/linx', prompt: '你好' },
    })

    const queuedResult = await startHostSession(GATEWAY, { fetch: vi.fn() }, POD_URL, baseReq)
    expect(queuedResult).toMatchObject({
      status: 'queued',
      jobId: 'job-start-1',
      pollPath: '/api/host-sessions/jobs/job-start-1',
    })

    await expect(startHostSession(GATEWAY, { fetch: vi.fn() }, POD_URL, baseReq)).rejects.toMatchObject({
      name: 'HostSessionStartError',
      code: 'endpoint_unsupported',
      status: 404,
      message: '宿主机或服务端尚未升级支持新建会话',
    })
    await expect(startHostSession(GATEWAY, { fetch: vi.fn() }, POD_URL, baseReq)).rejects.toBeInstanceOf(HostSessionStartError)
    await expect(startHostSession(GATEWAY, { fetch: vi.fn() }, POD_URL, baseReq)).rejects.toMatchObject({
      code: 'create_unsupported',
    })
    await expect(startHostSession(GATEWAY, { fetch: vi.fn() }, POD_URL, baseReq)).rejects.toMatchObject({
      code: 'invalid_request',
      message: 'cwd 无效',
    })
  })

  it('calls promoteHostSession and demoteHostSession with Pod header and parses superagent state', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        superagent: {
          resourceId: 'sa_1234.ttl',
          sessionKey: 'hs_codex_1',
          role: 'superagent',
          status: 'promoted',
          alignmentStatus: 'aligned',
          authorityRoot: POD_URL,
          promotedAt: '2027-01-01T10:00:00.000Z',
        },
        alignment: { status: 'aligned', replyText: 'OK' },
      }))
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        superagent: {
          resourceId: 'sa_1234.ttl',
          sessionKey: 'hs_codex_1',
          role: 'superagent',
          status: 'demoted',
          alignmentStatus: 'aligned',
          authorityRoot: POD_URL,
        },
      }))
      .mockResolvedValueOnce(jsonResponse({
        error: 'session_not_promotable',
        message: 'readonly session',
      }, 400))

    const promoted = await promoteHostSession(GATEWAY, { fetch: fetchMock }, POD_URL, 'hs_codex_1', { model: 'gpt-6-luna' })
    expect(promoted.ok).toBe(true)
    expect(promoted.superagent?.status).toBe('promoted')
    expect(promoted.superagent?.alignmentStatus).toBe('aligned')
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `${GATEWAY}/api/host-sessions/hs_codex_1/promote`,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'X-Xpod-Pod-Url': POD_URL }),
        body: JSON.stringify({ model: 'gpt-6-luna' }),
      }),
    )

    const demoted = await demoteHostSession(GATEWAY, { fetch: fetchMock }, POD_URL, 'hs_codex_1')
    expect(demoted.ok).toBe(true)
    expect(demoted.superagent?.status).toBe('demoted')
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `${GATEWAY}/api/host-sessions/hs_codex_1/demote`,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'X-Xpod-Pod-Url': POD_URL }),
      }),
    )

    await expect(promoteHostSession(GATEWAY, { fetch: fetchMock }, POD_URL, 'hs_ro')).rejects.toThrow('readonly session')
  })
  it('does not merge same native id across devices or with an unbound legacy row', () => {
    const a = makeCatalogEntry({sessionKey:'key-a',deviceId:'a',nativeSessionId:'same'})
    const b = makeCatalogEntry({sessionKey:'key-b',deviceId:'b',nativeSessionId:'same'})
    const legacy = {id:'legacy',metadata:{protocols:{hostHarness:{harnessId:'codex',nativeSessionId:'same'}}}} as unknown as ThreadRow
    const rows = mergeHostSessionCatalogWithThreads([a,b],[legacy],'chat')
    expect(rows.map(row => row.id)).toEqual(['legacy','key-a','key-b'])
  })

  it('hides a shared session key if its Pod row and catalog disagree about the device', () => {
    const existing = {id:'same-key',metadata:{protocols:{hostHarness:{sessionKey:'same-key',harnessId:'codex',deviceId:'a',nativeSessionId:'same'}}}} as unknown as ThreadRow
    const entry = makeCatalogEntry({sessionKey:'same-key',harnessId:'codex',deviceId:'b',nativeSessionId:'same'})
    expect(mergeHostSessionCatalogWithThreads([entry],[existing],'chat')).toEqual([])
  })

  it('requests explicit latest catalog page and preserves catalogPage window', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      podUrl: POD_URL,
      storage: 'catalog',
      sessions: [makeCatalogEntry()],
      catalogPage: { version: 1, nextCursor: 'opaque-next', hasOlder: true },
    }))

    const payload = await listHostSessionsCatalog(
      GATEWAY,
      { fetch: fetchMock },
      POD_URL,
      { page: 'latest', limit: 200 },
    )
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.undefineds.cn/api/host-sessions?page=latest&limit=200')
    expect(payload.sessions).toHaveLength(1)
    expect(payload.catalogPage).toEqual({ version: 1, nextCursor: 'opaque-next', hasOlder: true })
  })

  it('requests older catalog page with cursor and preserves final page metadata', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      sessions: [],
      catalogPage: { version: 1, nextCursor: null, hasOlder: false },
    }))

    const payload = await listHostSessionsCatalog(
      GATEWAY,
      { fetch: fetchMock },
      POD_URL,
      { page: 'before', cursor: 'opaque-anchor', limit: 200 },
    )
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.undefineds.cn/api/host-sessions?page=before&cursor=opaque-anchor&limit=200',
    )
    expect(payload.catalogPage).toEqual({ version: 1, nextCursor: null, hasOlder: false })
  })

  it('rejects invalid catalog pagination filters before any network access', async () => {
    const fetchMock = vi.fn()
    const cases = [
      { page: 'before' as const },
      { page: 'before' as const, cursor: '   ' },
      { page: 'latest' as const, cursor: 'opaque' },
      { page: 'latest' as const, cursor: '' },
      { cursor: 'opaque' },
    ]

    for (const filter of cases) {
      await expect(
        listHostSessionsCatalog(GATEWAY, { fetch: fetchMock }, POD_URL, filter),
      ).rejects.toMatchObject({
        name: 'HostCatalogPageError',
        code: 'invalid_pagination',
      })
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns legacy catalog info without catalogPage when an old service ignores explicit pagination', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      sessions: [makeCatalogEntry()],
      harnesses: [{ harnessId: 'codex', harnessName: 'Codex', supportsCreate: true }],
    }))

    const payload = await listHostSessionsCatalog(
      GATEWAY,
      { fetch: fetchMock },
      POD_URL,
      { page: 'latest', limit: 200 },
    )
    expect(payload.sessions).toHaveLength(1)
    expect(payload.harnesses).toEqual([{ harnessId: 'codex', harnessName: 'Codex', supportsCreate: true }])
    expect('catalogPage' in payload).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('fails explicitly when declared catalogPage metadata has invalid shape', async () => {
    const invalidPages: unknown[] = [
      null,
      { version: 2, nextCursor: 'x', hasOlder: true },
      { version: 1, nextCursor: null, hasOlder: true },
      { version: 1, nextCursor: 'x', hasOlder: false },
      { version: 1, nextCursor: '', hasOlder: true },
      { version: 1, nextCursor: 'x', hasOlder: 'yes' },
    ]

    for (const catalogPage of invalidPages) {
      const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ sessions: [], catalogPage }))
      await expect(
        listHostSessionsCatalog(GATEWAY, { fetch: fetchMock }, POD_URL, { page: 'latest' }),
      ).rejects.toMatchObject({
        name: 'HostCatalogPageError',
        code: 'invalid_response',
      })
    }
  })

  it('maps explicit pagination HTTP errors to typed codes without retry or echoing sensitive values', async () => {
    const cases = [
      [404, { error: 'not_found' }, 'not_found'],
      [400, { error: 'cursor_invalid', message: 'cursor-secret native-secret search-secret' }, 'cursor_invalid'],
      [400, { error: { code: 'unsupported_pagination', message: 'cursor-secret' } }, 'unsupported_pagination'],
      [400, { code: 'invalid_pagination' }, 'invalid_pagination'],
    ] as const

    for (const [status, body, code] of cases) {
      const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(body, status))
      const error = await listHostSessionsCatalog(
        GATEWAY,
        { fetch: fetchMock },
        POD_URL,
        { page: 'before', cursor: 'opaque-secret-anchor' },
      ).catch((err) => err)
      expect(error).toBeInstanceOf(HostCatalogPageError)
      expect(error).toMatchObject({ name: 'HostCatalogPageError', code })
      expect(String(error.message)).not.toContain('opaque-secret-anchor')
      expect(String(error.message)).not.toContain('cursor-secret')
      expect(String(error.message)).not.toContain('native-secret')
      expect(String(error.message)).not.toContain('search-secret')
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('page=before')
    }
  })

})
