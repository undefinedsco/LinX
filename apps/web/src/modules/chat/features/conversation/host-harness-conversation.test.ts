import { beforeEach, describe, expect, it, vi } from 'vitest'
import harnessAntigravityIconUrl from '@/assets/icons/harness-antigravity.svg'
import harnessClaudeCodeIconUrl from '@/assets/icons/harness-claude-code.svg'
import harnessCodexIconUrl from '@/assets/icons/harness-codex.svg'
import type { Session } from '@inrupt/solid-client-authn-browser'
import type { StreamingReq, ThreadStreamEvent } from '@/lib/vendor/xpod-chatkit'
import type { LocalConversationApi } from '../../services/chatkit-local/fetch-handler'
import {
  clearHostSessionMessagesCacheForTests,
} from '../../data/host-session-api'
import {
  HOST_HARNESS_IDENTITY_CONFLICT_MESSAGE,
  HOST_HARNESS_PENDING_HANDOFF_MESSAGE,
  HOST_HARNESS_READONLY_SEND_MESSAGE,
  HOST_HARNESS_SESSION_BUSY_MESSAGE,
  HostHarnessContinuationError,
  createHostHarnessConversation,
  describeHostSessionReadOnlyReason,
  getHostHarnessControlCapabilities,
  getHostHarnessStatusBadgeKind,
  isHideableWorkerChat,
  isHostHarnessThread,
  isHostHarnessThreadReadOnly,
  resolveHostHarnessIconUrl,
} from './host-harness-conversation'

const POD_URL = 'https://id.undefineds.cn/alice/'
const THREAD_ID = 'host-thread/abc#1'

function createBaseConversation(): LocalConversationApi {
  return {
    load: vi.fn(async (threadId: string) => ({
      thread: { id: threadId, status: { type: 'active' as const }, created_at: 0, updated_at: 0 },
      threadUri: `https://id.undefineds.cn/alice/.data/chat/c1/index.ttl#${threadId}`,
      items: [],
    })),
    resolveItemUri: vi.fn((itemId: string) => `https://id.undefineds.cn/alice/items/${itemId}`),
    uploadAttachment: vi.fn(async () => {
      throw new Error('should not be called')
    }),
    async *run() {
      // Unused by host-harness conversation.
    },
  }
}

function makeRequest(prompt = '继续刚才的工作'): StreamingReq {
  return {
    type: 'threads.add_user_message',
    params: {
      thread_id: THREAD_ID,
      input: {
        content: [{ type: 'input_text', text: prompt }],
      },
    },
  }
}

async function collectEvents(stream: AsyncIterable<ThreadStreamEvent>): Promise<ThreadStreamEvent[]> {
  const events: ThreadStreamEvent[] = []
  for await (const event of stream) {
    events.push(event)
  }
  return events
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('host-harness metadata helpers', () => {
  it('detects hideable workers from object, JSON string, and nested protocol metadata only', () => {
    expect(isHideableWorkerChat({ metadata: { hideableAsWorker: true } })).toBe(true)
    expect(isHideableWorkerChat({ metadata: { hideableAsWorker: 'true' } })).toBe(true)
    expect(isHideableWorkerChat({ metadata: { surfaceRole: 'worker' } })).toBe(true)
    expect(isHideableWorkerChat({ metadata: JSON.stringify({ hideableAsWorker: true }) })).toBe(true)
    expect(isHideableWorkerChat({ metadata: JSON.stringify({ hideableAsWorker: 'true' }) })).toBe(true)
    expect(isHideableWorkerChat({ metadata: JSON.stringify({ surfaceRole: 'worker' }) })).toBe(true)
    expect(isHideableWorkerChat({
      metadata: { protocols: { hostHarness: { hideableAsWorker: true } } },
    })).toBe(true)
    expect(isHideableWorkerChat({
      metadata: { protocols: { hostHarness: { hideableAsWorker: 'true' } } },
    })).toBe(true)
    expect(isHideableWorkerChat({
      metadata: { protocols: JSON.stringify({ hostHarness: JSON.stringify({ surfaceRole: 'worker' }) }) },
    })).toBe(true)

    expect(isHideableWorkerChat({ metadata: { surfaceRole: 'primary', hideableAsWorker: false } })).toBe(false)
    expect(isHideableWorkerChat({ metadata: { surfaceRole: 'primary', hideableAsWorker: 'false' } })).toBe(false)
    expect(isHideableWorkerChat({ metadata: 'not-json' })).toBe(false)
    expect(isHideableWorkerChat({ metadata: null })).toBe(false)
    expect(isHideableWorkerChat(undefined)).toBe(false)
    // Never infer from IDs or filenames.
    expect(isHideableWorkerChat({ id: 'worker-chat-1', metadata: {} } as never)).toBe(false)
  })

  it('detects host-harness threads from structured thread or chat metadata only', () => {
    expect(isHostHarnessThread({
      metadata: { protocols: { hostHarness: { source: 'host-harness' } } },
    })).toBe(true)
    expect(isHostHarnessThread({
      metadata: JSON.stringify({ protocols: { hostHarness: { source: 'host-harness' } } }),
    })).toBe(true)
    expect(isHostHarnessThread(
      { metadata: null },
      { metadata: { protocols: { hostHarness: { source: 'host-harness' } } } },
    )).toBe(true)
    expect(isHostHarnessThread(
      undefined,
      { metadata: JSON.stringify({ source: 'host-harness' }) },
    )).toBe(true)

    expect(isHostHarnessThread({ metadata: {} }, { metadata: { source: 'linx' } })).toBe(false)
    expect(isHostHarnessThread({ metadata: '{bad json' }, { metadata: null })).toBe(false)
    expect(isHostHarnessThread({ id: 'host-harness-thread-1', metadata: {} } as never)).toBe(false)
  })

  it('treats only explicit resumable: false as read-only and leaves omitted resumable enabled', () => {
    expect(isHostHarnessThreadReadOnly({ metadata: { protocols: { hostHarness: { resumable: false } } } })).toBe(true)
    expect(isHostHarnessThreadReadOnly({ metadata: JSON.stringify({ protocols: { hostHarness: { resumable: 'false' } } }) })).toBe(true)
    expect(isHostHarnessThreadReadOnly({ metadata: { resumable: false } })).toBe(true)
    expect(isHostHarnessThreadReadOnly({ metadata: { protocols: { hostHarness: { resumable: true } } } })).toBe(false)
    expect(isHostHarnessThreadReadOnly({ metadata: { protocols: { hostHarness: { source: 'host-harness' } } } })).toBe(false)
    expect(isHostHarnessThreadReadOnly({ metadata: {} })).toBe(false)
    expect(isHostHarnessThreadReadOnly(null)).toBe(false)
  })

  it('derives control capabilities declaratively with graceful fallbacks for older metadata', () => {
    expect(getHostHarnessControlCapabilities({
      metadata: {
        protocols: {
          hostHarness: { resumable: false, canTakeover: false, canFork: true, sessionStatus: 'completed' },
        },
      },
    })).toEqual({
      isReadOnly: true,
      resumable: false,
      canContinueWhileActive: false,
      canTakeover: false,
      canFork: true,
      sessionStatus: 'completed',
      readonlyReason: '该工具暂未开放原地续聊接口，当前仅支持查看历史记录',
    })

    // Older metadata omitting canTakeover/canFork falls back safely.
    expect(getHostHarnessControlCapabilities({
      metadata: { protocols: { hostHarness: { resumable: false } } },
    })).toEqual({
      isReadOnly: true,
      resumable: false,
      canContinueWhileActive: false,
      canTakeover: false,
      canFork: true,
      sessionStatus: null,
      readonlyReason: '该工具暂未开放原地续聊接口，当前仅支持查看历史记录',
    })

    expect(getHostHarnessControlCapabilities({
      metadata: { protocols: { hostHarness: { source: 'host-harness', sessionStatus: 'active' } } },
    })).toEqual({
      isReadOnly: false,
      resumable: true,
      canContinueWhileActive: false,
      canTakeover: true,
      canFork: true,
      sessionStatus: 'active',
    })
    expect(getHostHarnessControlCapabilities({
      metadata: { protocols: { hostHarness: { source: 'host-harness', sessionStatus: 'active' } } },
    })).not.toHaveProperty('readonlyReason')

    // Explicit canFork: false and chat-level fallback are honored.
    expect(getHostHarnessControlCapabilities(
      { metadata: { protocols: { hostHarness: { resumable: true } } } },
      { metadata: { protocols: { hostHarness: { canTakeover: false, canFork: false } } } },
    )).toEqual({
      isReadOnly: false,
      resumable: true,
      canContinueWhileActive: false,
      canTakeover: false,
      canFork: false,
      sessionStatus: null,
    })

    // Active sessions declaring canContinueWhileActive: true remain writable even when resumable: false.
    const nonCompetingActive = getHostHarnessControlCapabilities({
      metadata: {
        protocols: {
          hostHarness: { status: 'active', resumable: false, canContinueWhileActive: true },
        },
      },
    })
    expect(nonCompetingActive).toEqual({
      isReadOnly: false,
      resumable: true,
      canContinueWhileActive: true,
      canTakeover: true,
      canFork: true,
      sessionStatus: 'active',
    })
    expect(isHostHarnessThreadReadOnly({
      metadata: {
        protocols: {
          hostHarness: { status: 'active', resumable: false, canContinueWhileActive: true },
        },
      },
    })).toBe(false)
    expect(getHostHarnessStatusBadgeKind(nonCompetingActive)).toBe('active')

    // Chat-level canContinueWhileActive: true also unlocks active sessions.
    expect(isHostHarnessThreadReadOnly(
      { metadata: { protocols: { hostHarness: { status: 'active', resumable: false } } } },
      { metadata: { protocols: { hostHarness: { canContinueWhileActive: true } } } },
    )).toBe(false)

    // Without canContinueWhileActive: true, active + resumable: false stays read-only.
    expect(isHostHarnessThreadReadOnly({
      metadata: { protocols: { hostHarness: { status: 'active', resumable: false } } },
    })).toBe(true)
    expect(isHostHarnessThreadReadOnly({
      metadata: { protocols: { hostHarness: { status: 'active', resumable: false, canContinueWhileActive: false } } },
    })).toBe(true)

    // Non-active sessions with resumable: false stay read-only even if canContinueWhileActive is true.
    expect(isHostHarnessThreadReadOnly({
      metadata: { protocols: { hostHarness: { status: 'completed', resumable: false, canContinueWhileActive: true } } },
    })).toBe(true)

    expect(getHostHarnessStatusBadgeKind({ isReadOnly: true, resumable: false, canTakeover: false, canFork: true, sessionStatus: 'active' })).toBe('readonly')
    expect(getHostHarnessStatusBadgeKind({ isReadOnly: false, resumable: true, canTakeover: true, canFork: true, sessionStatus: 'active' })).toBe('active')
    expect(getHostHarnessStatusBadgeKind({ isReadOnly: false, resumable: true, canTakeover: true, canFork: true, sessionStatus: 'completed' })).toBeNull()
  })

  it('describes read-only reasons declaratively from readonlyReason, harnessName, chat title, or fallback', () => {
    expect(describeHostSessionReadOnlyReason({
      metadata: { protocols: { hostHarness: { readonlyReason: '原会话已完成归档，不支持原地续聊', harnessName: 'Antigravity' } } },
    })).toBe('原会话已完成归档，不支持原地续聊')

    expect(describeHostSessionReadOnlyReason(
      { metadata: { protocols: { hostHarness: { resumable: false } } } },
      { metadata: { protocols: { hostHarness: { readonlyReason: '远端设备仅同步日志副本' } } } },
    )).toBe('远端设备仅同步日志副本')

    expect(describeHostSessionReadOnlyReason({
      metadata: { protocols: { hostHarness: { harnessName: 'Antigravity' } } },
    })).toBe('Antigravity 暂未开放原地续聊接口，当前仅同步历史记录')

    expect(describeHostSessionReadOnlyReason(
      { metadata: { protocols: { hostHarness: { resumable: false } } } },
      { title: 'My Tool', metadata: {} },
    )).toBe('My Tool 暂未开放原地续聊接口，当前仅同步历史记录')

    expect(describeHostSessionReadOnlyReason({ metadata: {} })).toBe(
      '该工具暂未开放原地续聊接口，当前仅支持查看历史记录',
    )
  })

  it('resolves declarative harness SVG icons from structured metadata first, then exact normalized title', () => {
    expect(resolveHostHarnessIconUrl({
      metadata: { protocols: { hostHarness: { harnessId: 'codex' } } },
      title: 'Custom Title',
    })).toBe(harnessCodexIconUrl)
    expect(resolveHostHarnessIconUrl({
      metadata: JSON.stringify({ harnessName: 'Claude Code' }),
      title: 'Other',
    })).toBe(harnessClaudeCodeIconUrl)
    expect(resolveHostHarnessIconUrl({
      metadata: { hostHarness: { harness: 'ANTIGRAVITY' } },
      title: 'Worker',
    })).toBe(harnessAntigravityIconUrl)
    expect(resolveHostHarnessIconUrl({ metadata: null, title: 'Codex' })).toBe(harnessCodexIconUrl)
    expect(resolveHostHarnessIconUrl({ metadata: null, title: 'Claude Code' })).toBe(harnessClaudeCodeIconUrl)
    expect(resolveHostHarnessIconUrl({ metadata: null, title: 'Antigravity' })).toBe(harnessAntigravityIconUrl)
    expect(resolveHostHarnessIconUrl({ metadata: null, title: 'My Codex Notes' })).toBeNull()
    expect(resolveHostHarnessIconUrl({ metadata: {}, title: 'Unknown Tool' })).toBeNull()
    expect(resolveHostHarnessIconUrl(null)).toBeNull()
  })
})

describe('createHostHarnessConversation', () => {
  beforeEach(() => {
    window.localStorage.clear()
    clearHostSessionMessagesCacheForTests()
  })

  it('delegates load to baseConversation on 404 session_not_found, delegates resolveItemUri, and rejects attachment uploads', async () => {
    const base = createBaseConversation()
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'session_not_found' }, 404))
    const conversation = createHostHarnessConversation({
      baseConversation: base,
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
    })

    const loaded = await conversation.load(THREAD_ID, 'chat-1')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(base.load).toHaveBeenCalledWith(THREAD_ID, 'chat-1')
    expect(loaded.thread.id).toBe(THREAD_ID)
    // Subsequent loads stay on legacy Pod path without re-hitting /messages.
    await conversation.load(THREAD_ID, 'chat-1')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(conversation.resolveItemUri('m1')).toBe('https://id.undefineds.cn/alice/items/m1')
    await expect(
      conversation.uploadAttachment({ name: 'a.txt', mimeType: 'text/plain', blob: new Blob(['x']) }),
    ).rejects.toThrow('附件')
  })

  it('loads zero-Pod messages live, serves cached messages with offline notice on 503, and stops polling on 404', async () => {
    const onOfflineNotice = vi.fn()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        sessionKey: 'codex:dev-1:s1',
        harnessId: 'codex',
        harnessName: 'Codex',
        nativeSessionId: 's1',
        deviceId: 'dev-1',
        messages: [
          { key: 'm1', role: 'user', content: '查下日志', createdAt: '2026-12-30T01:00:00.000Z' },
          { key: 'm2', role: 'assistant', content: '正在查看', createdAt: '2026-12-30T01:00:02.000Z' },
        ],
        nextCursor: 'cur-2',
        hasMore: false,
        pageInfo: { version: 1, oldestCursor: 'cur-1', newestCursor: 'cur-2', hasOlder: false, hasNewer: false },
        deviceOnline: true,
        transportId: 't1',
      }, 200))
      .mockResolvedValueOnce(jsonResponse({ error: 'device_offline' }, 503))

    const base = createBaseConversation()
    const conversation = createHostHarnessConversation({
      baseConversation: base,
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      sessionKey: 'codex:dev-1:s1',
      podBaseUrl: POD_URL,
      onOfflineNotice,
    })

    const liveLoaded = await conversation.load(THREAD_ID, 'chat-1')
    expect(base.load).not.toHaveBeenCalled()
    expect(liveLoaded.items).toHaveLength(2)
    expect(onOfflineNotice).toHaveBeenLastCalledWith(null)

    const unsubscribe = conversation.subscribe?.(() => undefined)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(onOfflineNotice).toHaveBeenLastCalledWith('读取新消息失败，已显示的消息仍保留，稍后将重试。'))
    const offlineLoaded = await conversation.load(THREAD_ID, 'chat-1')
    expect(offlineLoaded.items).toHaveLength(2)
    expect(base.load).not.toHaveBeenCalled()
    unsubscribe?.()
  })

  it('polls incrementally every 3s with cursor dedupe, pauses when hidden, refreshes on visible, and aborts on unsubscribe', async () => {
    vi.useFakeTimers()
    const origDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    let visibilityState: DocumentVisibilityState = 'visible'
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    })

    try {
      const listener = vi.fn()
      let capturedSignal: AbortSignal | undefined
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(jsonResponse({
          sessionKey: 'codex:dev-1:poll',
          harnessId: 'codex',
          harnessName: 'Codex',
          nativeSessionId: 'poll',
          deviceId: 'dev-1',
          messages: [{ key: 'm1', role: 'user', content: 'start', createdAt: '2026-12-30T01:00:00.000Z' }],
          nextCursor: 'c1',
          hasMore: false,
          pageInfo: { version: 1, oldestCursor: 'c1', newestCursor: 'c1', hasOlder: false, hasNewer: false },
          deviceOnline: true,
          transportId: 't1',
        }, 200))
        .mockResolvedValueOnce(jsonResponse({
          sessionKey: 'codex:dev-1:poll',
          harnessId: 'codex',
          harnessName: 'Codex',
          nativeSessionId: 'poll',
          deviceId: 'dev-1',
          messages: [
            { key: 'm1', role: 'user', content: 'start', createdAt: '2026-12-30T01:00:00.000Z' },
            { key: 'm2', role: 'assistant', content: 'delta', createdAt: '2026-12-30T01:00:03.000Z' },
          ],
          nextCursor: 'c2',
          hasMore: false,
          pageInfo: { version: 1, oldestCursor: 'c1', newestCursor: 'c2', hasOlder: false, hasNewer: false },
          deviceOnline: true,
          transportId: 't1',
        }, 200))
        .mockImplementationOnce((_url: string, init?: RequestInit) => {
          capturedSignal = init?.signal ?? undefined
          return new Promise<Response>(() => undefined)
        })

      const conversation = createHostHarnessConversation({
        baseConversation: createBaseConversation(),
        session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
        threadId: THREAD_ID,
        sessionKey: 'codex:dev-1:poll',
        podBaseUrl: POD_URL,
      })

      await conversation.load(THREAD_ID, 'chat-1')
      const unsubscribe = conversation.subscribe?.(listener)

      // Hidden tab pauses polling.
      visibilityState = 'hidden'
      await vi.advanceTimersByTimeAsync(6_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)

      // Becoming visible triggers incremental poll using cursor c1.
      visibilityState = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1))
      expect(String(fetchMock.mock.calls[1]?.[0])).toContain('page=after&cursor=c1')

      // Next 3s interval fires and gets aborted cleanly on unsubscribe.
      await vi.advanceTimersByTimeAsync(3_000)
      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect(capturedSignal?.aborted).toBe(false)
      unsubscribe?.()
      expect(capturedSignal?.aborted).toBe(true)
    } finally {
      if (origDescriptor) {
        Object.defineProperty(document, 'visibilityState', origDescriptor)
      }
      vi.useRealTimers()
    }
  })

  it('handles 200 OK fast continuation using resolved Xpod API origin and X-Xpod-Pod-Url', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ status: 'completed', replyText: '已经帮你继续执行完成。' }, 200))
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
    })

    const events = await collectEvents(conversation.run(makeRequest('再跑一遍测试')))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`https://api.undefineds.cn/api/host-sessions/${encodeURIComponent(THREAD_ID)}/continue`)
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({
      'Content-Type': 'application/json',
      'X-Xpod-Pod-Url': POD_URL,
    })
    expect(JSON.parse(String(init.body))).toEqual({
      prompt: '再跑一遍测试',
      mode: 'resume',
      waitMs: 25_000,
    })

    expect(events.map((event) => event.type)).toEqual([
      'thread.item.added',
      'thread.item.updated',
      'thread.item.done',
    ])
    const done = events[2] as { item: { type: string; status: string; content: Array<{ text: string }> } }
    expect(done.item.type).toBe('assistant_message')
    expect(done.item.status).toBe('completed')
    expect(done.item.content).toEqual([{ type: 'output_text', text: '已经帮你继续执行完成。' }])
  })

  it.each([
    { queued: true },
    { delivery: 'queued' },
  ])('handles 200 OK queued continuation %j with progress_update and onContinuationSuccess', async (body) => {
    const onSuccess = vi.fn()
    const fetchMock = vi.fn(async () => jsonResponse(body, 200))
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      onContinuationSuccess: onSuccess,
    })

    const events = await collectEvents(conversation.run(makeRequest('顺便检查单测')))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onSuccess).toHaveBeenCalledTimes(1)
    expect(events).toEqual([
      { type: 'progress_update', text: '已排入宿主机队列，回复将自动同步…' },
    ])
  })

  it('polls 202 queued/running jobs until completed using Xpod { job } envelope', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        status: 'queued',
        jobId: 'job-42',
        pollPath: '/api/host-sessions/jobs/job-42',
      }, 202))
      .mockResolvedValueOnce(jsonResponse({ job: { status: 'running', jobId: 'job-42' } }, 200))
      .mockResolvedValueOnce(jsonResponse({
        job: {
          status: 'completed',
          jobId: 'job-42',
          result: { replyText: '异步任务已完成' },
        },
      }, 200))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
      pollTimeoutMs: 5_000,
    })

    const events = await collectEvents(conversation.run(makeRequest()))
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[0]).toBe(
      'https://api.undefineds.cn/api/host-sessions/jobs/job-42',
    )
    expect((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].method).toBe('GET')
    expect((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].headers).toMatchObject({
      'X-Xpod-Pod-Url': POD_URL,
    })

    expect(events.map((event) => event.type)).toEqual([
      'progress_update',
      'thread.item.added',
      'thread.item.updated',
      'thread.item.done',
    ])
    const done = events[3] as { item: { content: Array<{ text: string }> } }
    expect(done.item.content[0].text).toBe('异步任务已完成')
  })

  it.each(['resume', 'takeover', 'fork'] as const)(
    'keeps the accepted %s job after a short status transport failure without another dispatch',
    async (mode) => {
      const onContinuationFailure = vi.fn()
      const onContinuationSuccess = vi.fn()
      const onContinuationSettled = vi.fn()
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(jsonResponse({ status: 'queued', jobId: 'accepted-42' }, 202))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockRejectedValueOnce(new DOMException('Network interrupted', 'NetworkError'))
        .mockResolvedValueOnce(jsonResponse({ job: { status: 'running' } }))
        .mockResolvedValueOnce(jsonResponse({ job: { status: 'completed', result: { replyText: 'same job finished' } } }))
      const conversation = createHostHarnessConversation({
        baseConversation: createBaseConversation(),
        session: { fetch: fetchMock } as unknown as Session,
        threadId: THREAD_ID,
        podBaseUrl: POD_URL,
        pollIntervalMs: 1,
        pollTimeoutMs: 5_000,
        onContinuationFailure,
        onContinuationSuccess,
        onContinuationSettled,
      })

      const events = await collectEvents(conversation.continueWithMode('continue once', mode))
      const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>
      expect(calls.map(([, init]) => init.method)).toEqual(['POST', 'GET', 'GET', 'GET', 'GET'])
      expect(JSON.parse(String(calls[0][1].body))).toMatchObject({ prompt: 'continue once', mode })
      expect(calls.slice(1).map(([url]) => url)).toEqual(Array(4).fill(
        'https://api.undefineds.cn/api/host-sessions/jobs/accepted-42',
      ))
      expect(events.filter((event) => event.type === 'thread.item.done')).toHaveLength(1)
      expect(events.at(-1)).toMatchObject({ item: { content: [{ text: 'same job finished' }] } })
      expect(onContinuationFailure).not.toHaveBeenCalled()
      expect(onContinuationSuccess).toHaveBeenCalledTimes(1)
      expect(onContinuationSettled).toHaveBeenCalledTimes(1)
    },
  )

  it.each([
    ['TypeError', () => new TypeError('terminated')],
    ['NetworkError', () => new DOMException('Network interrupted', 'NetworkError')],
  ])('recovers the same accepted job after a successful status body breaks with %s', async (_name, makeError) => {
    const brokenBody = new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('{"job":'))
      controller.error(makeError())
    } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ status: 'queued', jobId: 'accepted-body' }, 202))
      .mockResolvedValueOnce(brokenBody)
      .mockResolvedValueOnce(jsonResponse({ job: { status: 'completed', result: { replyText: 'body recovered' } } }))
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(), session: { fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID, podBaseUrl: POD_URL, pollIntervalMs: 1, pollTimeoutMs: 1_000,
    })

    const events = await collectEvents(conversation.run(makeRequest()))
    expect(events.at(-1)).toMatchObject({ item: { content: [{ text: 'body recovered' }] } })
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>
    expect(calls.map(([, init]) => init.method)).toEqual(['POST', 'GET', 'GET'])
    expect(calls[1][0]).toBe(calls[2][0])
  })

  it.each([401, 403, 503])('keeps HTTP %s terminal even when its status body breaks', async (status) => {
    const brokenBody = new Response(new ReadableStream({ start(controller) {
      controller.error(new TypeError('terminated'))
    } }), { status })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ status: 'queued', jobId: 'accepted-body-denied' }, 202))
      .mockResolvedValueOnce(brokenBody)
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(), session: { fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID, podBaseUrl: POD_URL, pollIntervalMs: 1,
    })

    await expect(collectEvents(conversation.run(makeRequest()))).rejects.toMatchObject({ status })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not retry malformed JSON in a successful accepted status body', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ status: 'queued', jobId: 'accepted-malformed' }, 202))
      .mockResolvedValueOnce(new Response('{"job":', { status: 200 }))
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(), session: { fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID, podBaseUrl: POD_URL, pollIntervalMs: 1,
    })

    await expect(collectEvents(conversation.run(makeRequest()))).rejects.toThrow('缺少 job 字段')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not retry a status body transport failure after cancellation', async () => {
    const abort = new AbortController()
    const brokenBody = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"job":')) },
      pull(controller) {
        abort.abort()
        controller.error(new TypeError('terminated'))
      },
    }), { status: 200 })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ status: 'queued', jobId: 'accepted-body-abort' }, 202))
      .mockResolvedValueOnce(brokenBody)
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(), session: { fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID, podBaseUrl: POD_URL, pollIntervalMs: 1,
    })

    await expect(collectEvents(conversation.run(makeRequest(), abort.signal))).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([401, 403, 503])('does not retry an accepted status HTTP %s response', async (status) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ status: 'queued', jobId: 'accepted-denied' }, 202))
      .mockResolvedValueOnce(jsonResponse({ error: 'status read denied' }, status))
    const onContinuationFailure = vi.fn()
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
      onContinuationFailure,
    })

    await expect(collectEvents(conversation.run(makeRequest()))).rejects.toMatchObject({ status })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(onContinuationFailure).toHaveBeenCalledTimes(1)
  })

  it('does not treat an unexpected status-client error as a transport retry', async () => {
    const error = new Error('status client invariant failed')
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ status: 'queued', jobId: 'accepted-error' }, 202))
      .mockRejectedValueOnce(error)
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
    })

    await expect(collectEvents(conversation.run(makeRequest()))).rejects.toBe(error)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('stops the accepted status retry when cancellation coincides with a transport rejection', async () => {
    const controller = new AbortController()
    const onContinuationSettled = vi.fn()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ status: 'queued', jobId: 'accepted-abort' }, 202))
      .mockImplementationOnce(async () => {
        controller.abort()
        throw new TypeError('Failed to fetch')
      })
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
      onContinuationSettled,
    })

    await expect(collectEvents(conversation.run(makeRequest(), controller.signal))).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(onContinuationSettled).toHaveBeenCalledTimes(1)
  })

  it('keeps the original accepted-job deadline through repeated status transport failures', async () => {
    vi.useFakeTimers()
    try {
      const onContinuationFailure = vi.fn()
      const onContinuationSettled = vi.fn()
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(jsonResponse({ status: 'queued', jobId: 'accepted-deadline' }, 202))
        .mockRejectedValue(new TypeError('Failed to fetch'))
      const conversation = createHostHarnessConversation({
        baseConversation: createBaseConversation(),
        session: { fetch: fetchMock } as unknown as Session,
        threadId: THREAD_ID,
        podBaseUrl: POD_URL,
        pollIntervalMs: 10,
        pollTimeoutMs: 50,
        onContinuationFailure,
        onContinuationSettled,
      })

      const result = collectEvents(conversation.run(makeRequest())).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(100)
      expect(await result).toMatchObject({ code: 'expired', status: 504 })
      const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>
      expect(calls.map(([, init]) => init.method)).toEqual(['POST', 'GET', 'GET', 'GET', 'GET'])
      expect(onContinuationFailure).toHaveBeenCalledTimes(1)
      expect(onContinuationSettled).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back to /api/host-sessions/jobs/:jobId when pollPath is omitted', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        status: 'queued',
        jobId: 'job/with slash',
      }, 202))
      .mockResolvedValueOnce(jsonResponse({
        job: {
          status: 'completed',
          result: { replyText: 'fallback 完成' },
        },
      }, 200))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
      pollTimeoutMs: 5_000,
    })

    const events = await collectEvents(conversation.run(makeRequest()))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[0]).toBe(
      'https://api.undefineds.cn/api/host-sessions/jobs/job%2Fwith%20slash',
    )
    const done = events[3] as { item: { content: Array<{ text: string }> } }
    expect(done.item.content[0].text).toBe('fallback 完成')
  })

  it('surfaces clear Chinese errors for 409 session_busy and 202 pending_handoff', async () => {
    const busyFetch = vi.fn(async () => jsonResponse({ error: { code: 'session_busy' } }, 409))
    const busyConversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: busyFetch } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
    })
    await expect(collectEvents(busyConversation.run(makeRequest()))).rejects.toThrow(HOST_HARNESS_SESSION_BUSY_MESSAGE)

    const detailedBusyFetch = vi.fn(async () => jsonResponse({
      error: { code: 'session_busy', message: 'Claude 远程托管进程正占用此会话' },
    }, 409))
    const detailedBusy = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: detailedBusyFetch } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
    })
    await expect(collectEvents(detailedBusy.run(makeRequest()))).rejects.toMatchObject({
      code: 'session_busy',
      message: 'Claude 远程托管进程正占用此会话',
    })

    const handoffFetch = vi.fn(async () => jsonResponse({ status: 'pending_handoff' }, 202))
    const handoffConversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: handoffFetch } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
    })
    await expect(collectEvents(handoffConversation.run(makeRequest()))).rejects.toThrow(HOST_HARNESS_PENDING_HANDOFF_MESSAGE)
  })

  it('surfaces plain-string error field on non-2xx continue and poll responses', async () => {
    const continueErrFetch = vi.fn(async () => jsonResponse({ error: '上游宿主机连接中断' }, 502))
    const continueConversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: continueErrFetch } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
    })
    await expect(collectEvents(continueConversation.run(makeRequest()))).rejects.toThrow('上游宿主机连接中断')

    const pollErrFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        status: 'queued',
        jobId: 'job-poll-err',
        pollPath: '/api/host-sessions/jobs/job-poll-err',
      }, 202))
      .mockResolvedValueOnce(jsonResponse({ error: '任务不存在' }, 404))
    const pollConversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: pollErrFetch } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
      pollTimeoutMs: 5_000,
    })
    await expect(collectEvents(pollConversation.run(makeRequest()))).rejects.toThrow('任务不存在')
  })

  it('throws a clear error when poll response omits the { job } envelope', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        status: 'queued',
        jobId: 'job-bad',
        pollPath: '/api/host-sessions/jobs/job-bad',
      }, 202))
      .mockResolvedValueOnce(jsonResponse({ status: 'completed', result: { replyText: 'flat' } }, 200))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
      pollTimeoutMs: 5_000,
    })

    await expect(collectEvents(conversation.run(makeRequest()))).rejects.toThrow('缺少 job 字段')
  })

  it.each([
    ['busy', { job: { status: 'busy' } }, HOST_HARNESS_SESSION_BUSY_MESSAGE],
    ['failed (plain string error)', { job: { status: 'failed', error: '进程异常退出' } }, '宿主机续聊执行失败：进程异常退出'],
    ['failed (object error)', { job: { status: 'failed', error: { message: '模型超时' } } }, '宿主机续聊执行失败：模型超时'],
    ['expired', { job: { status: 'expired' } }, '宿主机续聊请求已超时过期，请重新发送。'],
  ])('handles poll terminal status %s cleanly', async (_label, terminalBody, expectedMessage) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        status: 'running',
        jobId: 'job-err',
        pollPath: '/api/host-sessions/jobs/job-err',
      }, 202))
      .mockResolvedValueOnce(jsonResponse(terminalBody, 200))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
      pollTimeoutMs: 5_000,
    })

    await expect(collectEvents(conversation.run(makeRequest()))).rejects.toThrow(expectedMessage)
  })

  it('rejects cross-origin pollPath responses', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      status: 'queued',
      jobId: 'job-evil',
      pollPath: 'https://evil.example/jobs/job-evil',
    }, 202))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
    })

    await expect(collectEvents(conversation.run(makeRequest()))).rejects.toThrow('越界')
  })

  it('stops polling immediately when AbortSignal fires', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn(async () => jsonResponse({
      status: 'queued',
      jobId: 'job-abort',
      pollPath: '/api/host-sessions/jobs/job-abort',
    }, 202))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 5_000,
      pollTimeoutMs: 60_000,
    })

    const promise = collectEvents(conversation.run(makeRequest(), controller.signal))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    controller.abort()

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('throws AbortError when AbortSignal fires while reading JSON response body', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn(async () => ({
      status: 200,
      ok: true,
      json: async () => {
        controller.abort()
        return { status: 'completed', replyText: 'should not emit' }
      },
    } as unknown as Response))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
    })

    await expect(collectEvents(conversation.run(makeRequest(), controller.signal))).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('rejects non-message streaming requests', async () => {
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: vi.fn() } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
    })

    await expect(collectEvents(conversation.run({
      type: 'threads.custom_action',
      params: { action: { type: 'message.regenerate' } },
    }))).rejects.toThrow('文本消息')
  })

  it('emits typed HostHarnessContinuationError with prompt and supports fork mode retry', async () => {
    const onFailure = vi.fn()
    const onSuccess = vi.fn()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'session_busy' } }, 409))
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'session_identity_conflict' } }, 422))
      .mockResolvedValueOnce(jsonResponse({ status: 'completed', replyText: '新分支回复完成' }, 200))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      onContinuationFailure: onFailure,
      onContinuationSuccess: onSuccess,
    })

    await expect(collectEvents(conversation.run(makeRequest('继续分析')))).rejects.toBeInstanceOf(HostHarnessContinuationError)
    expect(onFailure).toHaveBeenLastCalledWith(expect.objectContaining({
      code: 'session_busy',
      prompt: '继续分析',
      canFork: true,
      status: 409,
    }))

    await expect(collectEvents(conversation.continueWithMode('继续分析', 'resume'))).rejects.toMatchObject({
      code: 'session_identity_conflict',
      prompt: '继续分析',
      canFork: true,
      status: 422,
      message: HOST_HARNESS_IDENTITY_CONFLICT_MESSAGE,
    })

    const forkEvents = await collectEvents(conversation.continueWithMode('继续分析', 'fork'))
    const [, forkInit] = fetchMock.mock.calls[2] as unknown as [string, RequestInit]
    expect(JSON.parse(String(forkInit.body))).toEqual({
      prompt: '继续分析',
      mode: 'fork',
      waitMs: 25_000,
    })
    expect(onSuccess).toHaveBeenCalledTimes(1)
    const done = forkEvents[2] as { item: { content: Array<{ text: string }> } }
    expect(done.item.content[0].text).toBe('新分支回复完成')
  })

  it('maps 202 pending_handoff and 504 timeout to typed continuation errors', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ status: 'pending_handoff' }, 202))
      .mockResolvedValueOnce(jsonResponse({ error: { message: '网关超时' } }, 504))
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
    })

    await expect(collectEvents(conversation.run(makeRequest('检查日志')))).rejects.toMatchObject({
      code: 'device_offline',
      prompt: '检查日志',
      canFork: false,
      status: 202,
    })
    await expect(collectEvents(conversation.run(makeRequest('检查日志')))).rejects.toMatchObject({
      code: 'expired',
      prompt: '检查日志',
      canFork: false,
      status: 504,
      message: '网关超时',
    })
  })

  it('always invokes onContinuationSettled on AbortError and network rejection', async () => {
    const onSettled = vi.fn()
    const controller = new AbortController()
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => {
        controller.abort()
        throw new DOMException('aborted', 'AbortError')
      })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      onContinuationSettled: onSettled,
    })

    await expect(collectEvents(conversation.run(makeRequest('中断'), controller.signal))).rejects.toMatchObject({ name: 'AbortError' })
    expect(onSettled).toHaveBeenCalledTimes(1)

    await expect(collectEvents(conversation.run(makeRequest('断网')))).rejects.toThrow('Failed to fetch')
    expect(onSettled).toHaveBeenCalledTimes(2)
  })

  it('preserves session_busy and expired codes on polled jobStatus failed', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ status: 'queued', jobId: 'j1', pollPath: '/api/host-sessions/jobs/j1' }, 202))
      .mockResolvedValueOnce(jsonResponse({ job: { status: 'failed', error: { code: 'session_busy' } } }, 200))
      .mockResolvedValueOnce(jsonResponse({ status: 'queued', jobId: 'j2', pollPath: '/api/host-sessions/jobs/j2' }, 202))
      .mockResolvedValueOnce(jsonResponse({ job: { status: 'failed', error: { code: 'expired' } } }, 200))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
      pollTimeoutMs: 5_000,
    })

    await expect(collectEvents(conversation.run(makeRequest('测试 busy')))).rejects.toMatchObject({
      code: 'session_busy',
      canFork: true,
    })
    await expect(collectEvents(conversation.run(makeRequest('测试 expired')))).rejects.toMatchObject({
      code: 'expired',
      canFork: false,
    })
  })

  it('parses capabilities from 409 session_busy and supports takeover mode', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        error: { code: 'session_busy' },
        capabilities: { canTakeover: false, canFork: true },
      }, 409))
      .mockResolvedValueOnce(jsonResponse({
        error: { code: 'session_busy' },
        capabilities: { canTakeover: true, canFork: true },
      }, 409))
      .mockResolvedValueOnce(jsonResponse({ status: 'completed', replyText: '已接管并完成' }, 200))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
    })

    await expect(collectEvents(conversation.run(makeRequest('继续')))).rejects.toMatchObject({
      code: 'session_busy',
      canFork: true,
      canTakeover: false,
    })
    await expect(collectEvents(conversation.run(makeRequest('继续')))).rejects.toMatchObject({
      code: 'session_busy',
      canFork: true,
      canTakeover: true,
    })

    const events = await collectEvents(conversation.continueWithMode('继续', 'takeover'))
    const [, init] = fetchMock.mock.calls[2] as unknown as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toEqual({
      prompt: '继续',
      mode: 'takeover',
      waitMs: 25_000,
    })
    const done = events[2] as { item: { content: Array<{ text: string }> } }
    expect(done.item.content[0].text).toBe('已接管并完成')
  })

  it('invokes onForkedThreadCreated when 200 or polled job-completed returns forkedThreadId', async () => {
    const onForked = vi.fn()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        status: 'completed',
        replyText: '分支回复 1',
        forkedThreadId: 'hs_fork_1',
        forkedThreadIri: 'https://id.undefineds.cn/alice/.data/chat/c1/index.ttl#hs_fork_1',
      }, 200))
      .mockResolvedValueOnce(jsonResponse({
        status: 'queued',
        jobId: 'j-fork',
        pollPath: '/api/host-sessions/jobs/j-fork',
      }, 202))
      .mockResolvedValueOnce(jsonResponse({
        job: {
          status: 'completed',
          result: {
            replyText: '分支回复 2',
            forkedThreadId: 'hs_fork_2',
            forkedThreadIri: 'https://id.undefineds.cn/alice/.data/chat/c1/index.ttl#hs_fork_2',
          },
        },
      }, 200))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
      pollTimeoutMs: 5_000,
      onForkedThreadCreated: onForked,
    })

    await collectEvents(conversation.continueWithMode('分叉问题 1', 'fork'))
    expect(onForked).toHaveBeenNthCalledWith(
      1,
      'hs_fork_1',
      'https://id.undefineds.cn/alice/.data/chat/c1/index.ttl#hs_fork_1',
    )

    await collectEvents(conversation.continueWithMode('分叉问题 2', 'fork'))
    expect(onForked).toHaveBeenNthCalledWith(
      2,
      'hs_fork_2',
      'https://id.undefineds.cn/alice/.data/chat/c1/index.ttl#hs_fork_2',
    )
  })

  it('intercepts resume send on read-only sessions client-side with zero fetch calls while still allowing fork', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ status: 'completed', replyText: 'FORK 成功' }, 200))
    const onFailure = vi.fn()
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      isReadOnly: true,
      canFork: true,
      onContinuationFailure: onFailure,
    })

    await expect(collectEvents(conversation.run(makeRequest('尝试原地续聊')))).rejects.toMatchObject({
      code: 'session_readonly',
      prompt: '尝试原地续聊',
      canFork: true,
      canTakeover: false,
      message: HOST_HARNESS_READONLY_SEND_MESSAGE,
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({
      code: 'session_readonly',
      prompt: '尝试原地续聊',
      canFork: true,
      canTakeover: false,
    }))

    const events = await collectEvents(conversation.continueWithMode('尝试 FORK', 'fork'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const done = events[2] as { item: { content: Array<{ text: string }> } }
    expect(done.item.content[0].text).toBe('FORK 成功')

    // Explicit readonlyReason is forwarded into the session_readonly error message.
    const withReason = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: fetchMock } as unknown as Session,
      threadId: THREAD_ID,
      podBaseUrl: POD_URL,
      isReadOnly: true,
      readonlyReason: 'Antigravity 暂未开放原地续聊接口，当前仅同步历史记录',
      canFork: true,
    })
    await expect(collectEvents(withReason.run(makeRequest('再试')))).rejects.toMatchObject({
      code: 'session_readonly',
      message: 'Antigravity 暂未开放原地续聊接口，当前仅同步历史记录',
    })
  })

  it('routes load and continue through injected transportRouter, emits mode, and never retries relay on 409 session_busy', async () => {
    const { HostClientTransportRouter } = await import('../../data/host-session-transport')
    const webrtcRequest = vi.fn()
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        body: {
          sessionKey: 'codex:dev-1:rtc',
          harnessId: 'codex',
          harnessName: 'Codex',
          nativeSessionId: 'rtc',
          deviceId: 'dev-1',
          messages: [{ key: 'm1', role: 'assistant', content: 'from-webrtc', createdAt: '2026-12-30T00:00:00Z' }],
          nextCursor: 'c1',
          hasMore: false,
          deviceOnline: true,
          transportId: 'webrtc-direct',
        },
      })
      .mockResolvedValueOnce({
        status: 409,
        ok: false,
        body: { error: { code: 'session_busy' } },
      })
    const relayRequest = vi.fn()
    const router = new HostClientTransportRouter([
      {
        id: 'webrtc-direct',
        priority: 10,
        mode: 'webrtc',
        supports: (device) => device.webrtcSupported === true,
        request: webrtcRequest,
        dispose: vi.fn(),
      },
      {
        id: 'cloud-relay-http',
        priority: 90,
        mode: 'relay',
        supports: () => true,
        request: relayRequest,
        dispose: vi.fn(),
      },
    ])
    const onTransportModeChange = vi.fn()
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: vi.fn() } as unknown as Session,
      threadId: THREAD_ID,
      sessionKey: 'codex:dev-1:rtc',
      deviceId: 'dev-1',
      webrtcSupported: true,
      transportRouter: router,
      podBaseUrl: POD_URL,
      onTransportModeChange,
    })

    const loaded = await conversation.load(THREAD_ID, 'chat-1')
    expect(loaded.items).toHaveLength(1)
    expect(onTransportModeChange).toHaveBeenLastCalledWith('webrtc')

    await expect(collectEvents(conversation.run(makeRequest('继续')))).rejects.toMatchObject({
      code: 'session_busy',
      status: 409,
    })
    expect(webrtcRequest).toHaveBeenCalledTimes(2)
    expect(relayRequest).not.toHaveBeenCalled()
  })

  it('polls 202 cloud-broker job pollUrl directly via session.fetch and never routes it through WebRtcDirectTransport', async () => {
    const { HostClientTransportRouter } = await import('../../data/host-session-transport')
    const webrtcRequest = vi.fn().mockResolvedValueOnce({
      status: 202,
      ok: true,
      body: {
        status: 'queued',
        jobId: 'job-cloud-1',
        pollPath: '/api/host-sessions/jobs/job-cloud-1',
      },
    })
    const router = new HostClientTransportRouter([
      {
        id: 'webrtc-direct',
        priority: 10,
        mode: 'webrtc',
        supports: (device) => device.webrtcSupported === true,
        request: webrtcRequest,
        dispose: vi.fn(),
      },
    ])
    const sessionFetch = vi.fn(async () => jsonResponse({
      job: {
        status: 'completed',
        jobId: 'job-cloud-1',
        result: { replyText: '云端 broker 轮询完成' },
      },
    }, 200))

    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: sessionFetch } as unknown as Session,
      threadId: THREAD_ID,
      deviceId: 'dev-1',
      webrtcSupported: true,
      transportRouter: router,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
      pollTimeoutMs: 5_000,
    })

    const events = await collectEvents(conversation.run(makeRequest('走云端轮询')))
    // Only the initial POST /continue hits WebRTC; GET /jobs/:jobId hits session.fetch directly!
    expect(webrtcRequest).toHaveBeenCalledTimes(1)
    expect(sessionFetch).toHaveBeenCalledTimes(1)
    expect(String(sessionFetch.mock.calls[0]?.[0])).toBe('https://api.undefineds.cn/api/host-sessions/jobs/job-cloud-1')
    const done = events.find((e) => e.type === 'thread.item.done') as { item: { content: Array<{ text: string }> } }
    expect(done.item.content[0].text).toBe('云端 broker 轮询完成')
  })

  it('starts a draft host session via POST /start, skips /messages on load, caches initial reply, and invokes onDraftStarted', async () => {
    const { HostClientTransportRouter } = await import('../../data/host-session-transport')
    const startRequest = vi.fn().mockResolvedValueOnce({
      status: 202,
      ok: true,
      body: {
        status: 'queued',
        jobId: 'job-draft-1',
        pollPath: '/api/host-sessions/jobs/job-draft-1',
      },
    })
    const router = new HostClientTransportRouter([{
      id: 'cloud-relay-http',
      priority: 90,
      mode: 'relay',
      supports: () => true,
      request: startRequest,
      dispose: vi.fn(),
    }])
    const sessionFetch = vi.fn(async () => jsonResponse({
      job: {
        status: 'completed',
        result: {
          sessionKey: 'codex:dev-1:native-99',
          nativeSessionId: 'native-99',
          replyText: '新会话已启动回复',
        },
      },
    }, 200))
    const onDraftStarted = vi.fn()
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: sessionFetch } as unknown as Session,
      threadId: 'draft-host-session:1',
      deviceId: 'dev-1',
      harnessId: 'codex',
      cwd: '/repo/linx',
      transportRouter: router,
      podBaseUrl: POD_URL,
      pollIntervalMs: 1,
      pollTimeoutMs: 5_000,
      draftSession: {
        draftId: 'draft-host-session:1',
        harnessId: 'codex',
        harnessName: 'Codex',
        deviceId: 'dev-1',
        cwd: '/repo/linx',
      },
      onDraftStarted,
    })

    // Draft load returns empty without hitting /messages.
    const loaded = await conversation.load('draft-host-session:1', 'host-harness:codex')
    expect(loaded.items).toEqual([])
    expect(startRequest).not.toHaveBeenCalled()

    const events = await collectEvents(conversation.run(makeRequest('你好，帮我查一下 CI')))
    expect(startRequest).toHaveBeenCalledTimes(1)
    expect(startRequest.mock.calls[0]?.[1]).toMatchObject({ path: '/api/host-sessions/start', op: 'start' })
    const done = events.find((e) => e.type === 'thread.item.done') as { item: { content: Array<{ text: string }> } }
    expect(done.item.content[0].text).toBe('新会话已启动回复')
    expect(onDraftStarted).toHaveBeenCalledWith({
      sessionKey: 'codex:dev-1:native-99',
      nativeSessionId: 'native-99',
      prompt: '你好，帮我查一下 CI',
      replyText: '新会话已启动回复',
    })
  })

  it('surfaces actionable non-forkable errors when starting a draft fails with 404 or create_unsupported', async () => {
    const { HostClientTransportRouter } = await import('../../data/host-session-transport')
    const router = new HostClientTransportRouter([{
      id: 'cloud-relay-http',
      priority: 90,
      mode: 'relay',
      supports: () => true,
      request: vi.fn().mockResolvedValueOnce({ status: 501, ok: false, body: {} }),
      dispose: vi.fn(),
    }])
    const conversation = createHostHarnessConversation({
      baseConversation: createBaseConversation(),
      session: { info: { webId: 'https://id.undefineds.cn/alice/profile/card#me' }, fetch: vi.fn() } as unknown as Session,
      threadId: 'draft-host-session:2',
      transportRouter: router,
      podBaseUrl: POD_URL,
      draftSession: {
        draftId: 'draft-host-session:2',
        harnessId: 'codex',
        harnessName: 'Codex',
        deviceId: 'dev-1',
        cwd: '/repo/linx',
      },
    })

    await expect(collectEvents(conversation.run(makeRequest('测试')))).rejects.toMatchObject({
      code: 'execution_failed',
      canFork: false,
      canTakeover: false,
      message: '宿主机或服务端尚未升级支持新建会话',
    })
  })
})
