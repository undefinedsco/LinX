import { describe, expect, it, vi } from 'vitest'
import type { ThreadItem, ThreadMetadata, ThreadStreamEvent } from '@/lib/vendor/xpod-chatkit'
import { LocalChatKitService } from '../service'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function collectEvents(stream: AsyncIterable<ThreadStreamEvent>): Promise<ThreadStreamEvent[]> {
  const events: ThreadStreamEvent[] = []
  for await (const event of stream) {
    events.push(event)
  }
  return events
}

function makeHarness(overrides: {
  threadMetadata: Record<string, unknown>
  priorItems?: ThreadItem[]
  authFetch: typeof fetch
  systemPrompt?: string
}) {
  let savedThread: ThreadMetadata | null = null
  const addedItems: ThreadItem[] = []
  const store = {
    loadThread: vi.fn(async (threadId: string) => ({
      id: threadId,
      status: { type: 'active' as const },
      created_at: 1,
      updated_at: 1,
      metadata: overrides.threadMetadata,
    })),
    loadThreadItems: vi.fn(async () => ({
      data: overrides.priorItems ?? [],
      has_more: false,
    })),
    saveThread: vi.fn(async (thread: ThreadMetadata) => {
      savedThread = structuredClone(thread)
    }),
    addThreadItem: vi.fn(async (_threadId: string, item: ThreadItem) => {
      addedItems.push(structuredClone(item))
    }),
    saveItem: vi.fn(async () => undefined),
    generateItemId: vi.fn((type: string) => `${type}-${addedItems.length + 1}`),
    readAttachmentBytes: undefined,
  }
  const db = {
    getDialect: () => ({
      getPodUrl: () => 'https://id.undefineds.cn/alice/',
      getAuthenticatedFetch: () => overrides.authFetch,
    }),
  }
  const service = new LocalChatKitService({
    store: store as never,
    db: db as never,
    webId: 'https://id.undefineds.cn/alice/profile/card#me',
    authFetch: overrides.authFetch,
    systemPrompt: overrides.systemPrompt ?? '你是 LinX 助手。',
  })
  vi.spyOn(service as any, 'resolveThreadAgentConfig').mockResolvedValue(null)
  return {
    service,
    store,
    addedItems,
    getSavedThread: () => savedThread,
  }
}

function makeUserMessage(id: string, text: string): ThreadItem {
  return {
    id,
    thread_id: 't-1',
    type: 'user_message',
    content: [{ type: 'input_text', text }],
    created_at: 100,
  } as ThreadItem
}

function makeHostSessionFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  const hostSessionCalls: Array<{ url: string; init?: RequestInit }> = []
  const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/withdrawn-cards.ttl')) {
      return new Response(null, { status: 404 })
    }
    if (url.includes('/api/host-sessions/')) {
      hostSessionCalls.push({ url, init })
      return handler(url, init)
    }
    throw new Error(`Unexpected fetch URL in test: ${url}`)
  }) as unknown as typeof fetch
  return { authFetch, hostSessionCalls }
}

describe('LocalChatKitService assistant_harness routing', () => {
  it('starts a host session on first turn with Secretary prompt, skills, prior summary, and model (omitting cwd) and persists returned cwd', async () => {
    const { authFetch, hostSessionCalls } = makeHostSessionFetch(() => jsonResponse({
      sessionKey: 'runner-x:dev-1:sess-new',
      nativeSessionId: 'sess-new',
      cwd: '/Users/dev/default-workspace',
      replyText: '你好，我已通过本机 CLI 接管回复。',
    }))

    const priorItems: ThreadItem[] = [
      {
        id: 'u-prev',
        thread_id: 't-1',
        type: 'user_message',
        content: [{ type: 'input_text', text: '之前用 Pi 聊了什么？' }],
        created_at: 10,
      } as ThreadItem,
      {
        id: 'a-prev',
        thread_id: 't-1',
        type: 'assistant_message',
        content: [{ type: 'output_text', text: '讨论了部署计划。' }],
        status: 'completed',
        created_at: 11,
      } as ThreadItem,
    ]
    const currentMsg = makeUserMessage('u-now', '帮我查看状态')
    const { service, store, addedItems, getSavedThread } = makeHarness({
      threadMetadata: {
        chat_id: '__secretary__/index.ttl#this',
        assistant_harness: {
          harnessId: 'runner-x',
          harnessName: 'Runner X',
          deviceId: 'dev-1',
          model: 'model-orch-1',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      },
      priorItems,
      authFetch,
    })

    const thread = await store.loadThread('t-1')
    const events = await collectEvents(
      (service as any).generateResponse(thread, currentMsg, {}, undefined, {
        preloadedItems: [...priorItems, currentMsg],
      }),
    )
    await service.flushThreadPersistence('t-1')

    expect(hostSessionCalls).toHaveLength(1)
    const { url, init } = hostSessionCalls[0]!
    expect(url).toBe('https://api.undefineds.cn/api/host-sessions/start')
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    expect(body.deviceId).toBe('dev-1')
    expect(body.harnessId).toBe('runner-x')
    expect(body.model).toBe('model-orch-1')
    expect('cwd' in body).toBe(false)

    const prompt = String(body.prompt)
    expect(prompt).toContain('你是 LinX 助手。')
    expect(prompt).toContain('## 内置技能（按需渐进加载）')
    expect(prompt).toContain('**symphony**')
    expect(prompt).toContain('**xpod-cli**')
    expect(prompt).toContain('之前用 Pi 聊了什么？')
    expect(prompt).toContain('讨论了部署计划。')
    expect(prompt).toContain('帮我查看状态')

    expect(getSavedThread()?.metadata?.assistant_harness).toMatchObject({
      harnessId: 'runner-x',
      deviceId: 'dev-1',
      model: 'model-orch-1',
      cwd: '/Users/dev/default-workspace',
      sessionKey: 'runner-x:dev-1:sess-new',
      nativeSessionId: 'sess-new',
    })
    expect(addedItems).toHaveLength(1)
    expect(addedItems[0]).toMatchObject({
      type: 'assistant_message',
      status: 'completed',
      content: [{ type: 'output_text', text: '你好，我已通过本机 CLI 接管回复。' }],
    })
    expect(events.some((e) => e.type === 'thread.item.done')).toBe(true)
  })

  it('caps bootPrompt at 4,000 chars while preserving currentUserText intact when prior history exceeds budget', async () => {
    const { authFetch, hostSessionCalls } = makeHostSessionFetch(() => jsonResponse({
      sessionKey: 'runner-x:dev-1:sess-long',
      nativeSessionId: 'sess-long',
      cwd: '/Users/dev/long-ws',
      replyText: '收到长上下文消息。',
    }))

    const priorItems: ThreadItem[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `hist-${idx}`,
      thread_id: 't-1',
      type: idx % 2 === 0 ? 'user_message' : 'assistant_message',
      content: idx % 2 === 0
        ? [{ type: 'input_text', text: `OLD_MARKER_${idx} ${'x'.repeat(900)}` }]
        : [{ type: 'output_text', text: `OLD_MARKER_${idx} ${'y'.repeat(900)}` }],
      status: 'completed',
      created_at: idx + 1,
    })) as ThreadItem[]

    const latestUserQuestion = 'LATEST_CRITICAL_USER_QUESTION: 请完整保留这段问题！'
    const currentMsg = makeUserMessage('u-long', latestUserQuestion)
    const { service, store } = makeHarness({
      threadMetadata: {
        chat_id: '__secretary__/index.ttl#this',
        assistant_harness: {
          harnessId: 'runner-x',
          deviceId: 'dev-1',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      },
      priorItems,
      authFetch,
    })

    const thread = await store.loadThread('t-1')
    await collectEvents(
      (service as any).generateResponse(thread, currentMsg, {}, undefined, {
        preloadedItems: [...priorItems, currentMsg],
      }),
    )
    await service.flushThreadPersistence('t-1')

    const body = JSON.parse(String(hostSessionCalls[0]?.init?.body)) as Record<string, unknown>
    const prompt = String(body.prompt)
    expect(prompt.length).toBeLessThanOrEqual(4_000)
    expect(prompt.endsWith(`## 当前用户消息\n${latestUserQuestion}`)).toBe(true)
    expect(prompt).toContain('## 内置技能（按需渐进加载）')
    // Newest prior message kept, oldest dropped.
    expect(prompt).toContain('OLD_MARKER_11')
    expect(prompt).not.toContain('OLD_MARKER_0 ')
  })

  it('continues an existing session with model and finalizes queued: true as a completed assistant message', async () => {
    let callIndex = 0
    const { authFetch, hostSessionCalls } = makeHostSessionFetch(() => {
      callIndex += 1
      if (callIndex === 1) {
        return jsonResponse({ replyText: '第二轮回复。' })
      }
      return jsonResponse({
        queued: true,
        delivery: 'queued',
        messageId: 'q-msg-42',
        cwd: '/Users/dev/updated-ws',
      })
    })

    const { service, store, addedItems, getSavedThread } = makeHarness({
      threadMetadata: {
        chat_id: 'custom-chat/index.ttl#this',
        assistant_harness: {
          harnessId: 'runner-x',
          deviceId: 'dev-1',
          model: 'model-orch-2',
          sessionKey: 'runner-x:dev-1:sess-new',
          nativeSessionId: 'sess-new',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      },
      authFetch,
    })

    const thread = await store.loadThread('t-1')
    const msg2 = makeUserMessage('u-2', '继续下一步')
    const turn2Events = await collectEvents(
      (service as any).generateResponse(thread, msg2, {}, undefined, { preloadedItems: [msg2] }),
    )
    await service.flushThreadPersistence('t-1')

    const { url: contUrl, init: contInit } = hostSessionCalls[0]!
    expect(contUrl).toBe('https://api.undefineds.cn/api/host-sessions/runner-x%3Adev-1%3Asess-new/continue')
    expect(JSON.parse(String(contInit?.body))).toEqual({
      prompt: '继续下一步',
      mode: 'resume',
      model: 'model-orch-2',
    })
    expect(addedItems).toHaveLength(1)
    expect(turn2Events.some((e) => e.type === 'thread.item.done')).toBe(true)

    const msg3 = makeUserMessage('u-3', '排队的请求')
    const turn3Events = await collectEvents(
      (service as any).generateResponse(thread, msg3, {}, undefined, { preloadedItems: [msg3] }),
    )
    await service.flushThreadPersistence('t-1')

    expect(turn3Events.some((e) => e.type === 'error')).toBe(false)
    expect(turn3Events.some((e) => e.type === 'thread.item.done')).toBe(true)
    expect(addedItems).toHaveLength(2)
    expect(addedItems[1]).toMatchObject({
      type: 'assistant_message',
      status: 'completed',
    })
    const queuedText = (addedItems[1] as { content: Array<{ text: string }> }).content[0]?.text ?? ''
    expect(queuedText).toContain('q-msg-42')
    expect(queuedText).toContain('队列')
    expect(queuedText).not.toContain('自动同步')
    expect(getSavedThread()?.metadata?.assistant_harness).toMatchObject({
      sessionKey: 'runner-x:dev-1:sess-new',
      cwd: '/Users/dev/updated-ws',
    })
  })

  it('polls HTTP 202 host session jobs until completed and persists reply', async () => {
    vi.useFakeTimers()
    try {
      let callIndex = 0
      const { authFetch, hostSessionCalls } = makeHostSessionFetch(() => {
        callIndex += 1
        if (callIndex === 1) {
          return jsonResponse({
            status: 'queued',
            jobId: 'job-99',
            pollPath: '/api/host-sessions/jobs/job-99',
          }, 202)
        }
        return jsonResponse({
          job: {
            status: 'completed',
            result: { replyText: '异步任务已完成。', cwd: '/Users/dev/async-ws' },
          },
        }, 200)
      })

      const { service, store, addedItems, getSavedThread } = makeHarness({
        threadMetadata: {
          chat_id: '__secretary__/index.ttl#this',
          assistant_harness: {
            harnessId: 'runner-x',
            deviceId: 'dev-1',
            sessionKey: 'runner-x:dev-1:sess-99',
            updatedAt: '2027-01-01T00:00:00.000Z',
          },
        },
        authFetch,
      })

      const thread = await store.loadThread('t-1')
      const msg = makeUserMessage('u-async', '执行异步命令')
      const promise = collectEvents(
        (service as any).generateResponse(thread, msg, {}, undefined, { preloadedItems: [msg] }),
      )
      await vi.advanceTimersByTimeAsync(1_600)
      const events = await promise
      await service.flushThreadPersistence('t-1')

      expect(hostSessionCalls[1]?.url).toBe('https://api.undefineds.cn/api/host-sessions/jobs/job-99')
      expect(events.some((e) => e.type === 'thread.item.done')).toBe(true)
      expect(addedItems[0]).toMatchObject({
        type: 'assistant_message',
        status: 'completed',
        content: [{ type: 'output_text', text: '异步任务已完成。' }],
      })
      expect(getSavedThread()?.metadata?.assistant_harness).toMatchObject({
        sessionKey: 'runner-x:dev-1:sess-99',
        cwd: '/Users/dev/async-ws',
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps existing Pi path untouched when assistant_harness is absent', async () => {
    const { authFetch, hostSessionCalls } = makeHostSessionFetch(() => jsonResponse({}))
    const { service, store } = makeHarness({
      threadMetadata: { chat_id: '__secretary__/index.ttl#this' },
      authFetch,
    })

    const spy = vi.spyOn(service as any, 'streamHostedChatKitTurn').mockImplementation(async function* (opts: any) {
      opts.onDelta('Pi 回复', [])
      return { completed: true, fullText: 'Pi 回复', annotations: [] }
    })
    vi.spyOn(service as any, 'checkPodWorkerPresence').mockResolvedValue({ status: 'absent', source: 'cache' })
    vi.spyOn(service as any, 'resolveThreadAgentConfig').mockResolvedValue({
      provider: 'undefineds',
      model: 'linx-lite',
      aiRuntimeLocation: 'server',
    })

    const thread = await store.loadThread('t-1')
    const msg = makeUserMessage('u-pi', '默认 Pi 对话')
    const events = await collectEvents(
      (service as any).generateResponse(thread, msg, {}, undefined, { preloadedItems: [msg] }),
    )
    await service.flushThreadPersistence('t-1')

    expect(spy).toHaveBeenCalledTimes(1)
    expect(hostSessionCalls).toHaveLength(0)
    expect(events.some((e) => e.type === 'thread.item.done')).toBe(true)
  })
})
