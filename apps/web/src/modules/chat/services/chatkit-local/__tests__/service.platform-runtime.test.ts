import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocked = vi.hoisted(() => ({
  chatResource: { name: 'chat', buildId: ({ id }: { id: string }) => `${id}/index.ttl#this` },
  threadResource: { name: 'thread', buildId: ({ id }: { id: string }) => id },
  contactResource: { name: 'contact' },
  agentResource: { name: 'agent' },
  credentialResource: { name: 'credential', buildId: ({ id }: { id: string }) => `credentials.ttl#${id}` },
  aiProviderResource: { name: 'ai_provider', buildId: ({ id }: { id: string }) => `${id}.ttl` },
  readChatProjectContext: vi.fn(),
}))

vi.mock('@undefineds.co/models/client', () => ({
  resolveLinxRuntimeApiBaseUrlForIssuerUrl: (url: string) => {
    const clean = url.replace(/\/$/, '')
    return clean === 'https://id.undefineds.co' ? 'https://api.undefineds.co/v1' : `${clean}/v1`
  },
}))

vi.mock('@undefineds.co/models', () => ({
  AIConfigRuntimeCapability: {
    chatCompletions: 'chat_completions',
    responses: 'responses',
    responsesWebSearch: 'responses_web_search',
    imageInput: 'image_input',
    imageGeneration: 'image_generation',
    imageEditing: 'image_editing',
    toolCalls: 'tool_calls',
  },
  agentResource: mocked.agentResource,
  aiProviderResource: mocked.aiProviderResource,
  chatResource: mocked.chatResource,
  threadResource: mocked.threadResource,
  contactResource: mocked.contactResource,
  credentialResource: mocked.credentialResource,
  // Same contract as the real models helper: protocol ids live under
  // metadata.protocols.<namespace>.
  getProtocolMetadata: (metadata: unknown, namespace: string) => {
    if (!metadata || typeof metadata !== 'object') return undefined
    const protocols = (metadata as Record<string, unknown>).protocols
    if (!protocols || typeof protocols !== 'object') return undefined
    const value = (protocols as Record<string, unknown>)[namespace]
    return value && typeof value === 'object' ? value as Record<string, unknown> : undefined
  },
  extractChatIdFromChatRef: (value?: string | null) => {
    if (!value) return null
    const direct = value.match(/^([^/]+)\/index\.ttl#this$/)
    if (direct) return direct[1]
    const command = value.match(/^(?:chat|task)\/([^/]+)\//)
    if (command) return command[1]
    const iri = value.match(/\/\.data\/chat\/([^/]+)\/index\.ttl#this$/)
    if (iri) return iri[1]
    return null
  },
  normalizeAIConfigProviderId: (value?: string | null) => {
    if (!value) return ''
    const tail = value.includes('#') ? value.split('#').pop() : value.split('/').pop()
    return (tail ?? value).replace(/\.ttl$/, '').toLowerCase()
  },
  getDefaultAIConfigCredentialId: (providerId: string) => `${providerId}-default`,
  getAIConfigProviderCapabilities: (providerId: string, explicit?: unknown) => {
    if (Array.isArray(explicit)) return explicit
    if (providerId === 'undefineds') {
      return ['chat_completions', 'responses', 'responses_web_search', 'image_input', 'image_generation', 'image_editing', 'tool_calls']
    }
    return ['chat_completions']
  },
  emptyChatProjectContext: (workspace: string) => ({ workspace, instructions: '', memoryEnabled: true, memories: [], updatedAt: new Date(0).toISOString() }),
  readChatProjectContext: mocked.readChatProjectContext,
  normalizeAIConfigResourceId: (value?: string | null) => {
    if (!value) return ''
    if (value.startsWith('undefineds/')) return value
    const tail = value.includes('#') ? value.split('#').pop() : value.split('/').pop()
    return (tail ?? value).replace(/\.ttl$/, '')
  },
  selectAIConfigCredential: (
    provider: string,
    credentialRows: Array<Record<string, unknown>>,
    providerRows: Array<Record<string, unknown>>,
  ) => {
    const normalizeProvider = (value?: unknown) => {
      if (typeof value !== 'string' || !value) return ''
      const tail = value.includes('#') ? value.split('#').pop() : value.split('/').pop()
      return (tail ?? value).replace(/\.ttl$/, '').toLowerCase()
    }
    const providerId = normalizeProvider(provider)
    const credential = credentialRows.find((row) => normalizeProvider(row.provider ?? row.id) === providerId && row.apiKey)
    if (!credential) return undefined
    const providerRow = providerRows.find((row) => normalizeProvider(row.id) === providerId)
    return {
      providerId,
      credential,
      apiKey: credential.apiKey,
      baseUrl: credential.baseUrl ?? providerRow?.baseUrl,
    }
  },
}))

vi.mock('../runtime-sidecar', () => ({
  RuntimeSidecarSink: class RuntimeSidecarSink {},
}))

vi.mock('@/lib/vendor/xpod-chatkit', () => ({
  extractUserMessageText: (content: Array<{ type: string; text?: string }>) => content
    .filter((part) => part.type === 'input_text')
    .map((part) => part.text ?? '')
    .join('\n'),
  generateId: (prefix: string) => `${prefix}-generated`,
  isStreamingReq: (request: { type?: string }) => request.type === 'threads.add_user_message'
    || request.type === 'threads.retry_after_item',
  nowTimestamp: () => 1,
}))

import { LocalChatKitService } from '../service'

/**
 * The gateway's model list (`/v1/models`) is where the service reads capabilities. Each mock
 * Pod states what its provider can do (`providerCapabilities`); the test gateway lists the
 * agent's model with those capabilities. The LinX platform model declares Responses and
 * web search, as the real gateway does.
 */
let gatewayModels: Array<Record<string, unknown>> = []

/**
 * Besides the model call the service looks up the model list (capabilities) and the
 * withdrawn-cards list. These tests are about model traffic, so the side lookups get
 * answers from the test gateway here and only model requests reach the test's fetch mock.
 */
function modelTraffic(fetchMock: (...args: any[]) => any) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (/\/v1\/models$/.test(url)) {
      // A test that declares model capabilities answers /v1/models itself; ask its
      // implementation directly so the lookup is not recorded as model traffic.
      const implementation = (fetchMock as any).getMockImplementation?.()
      const own = implementation ? await implementation(input, init) : null
      // Read a clone: a queued response may be the one the real call receives later.
      const text = own instanceof Response && own.ok ? await own.clone().text() : ''
      let declared = false
      try { declared = Array.isArray(JSON.parse(text)?.data) } catch { declared = false }
      return new Response(declared ? text : JSON.stringify({ data: gatewayModels }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.endsWith('/settings/linx/withdrawn-cards.ttl')) return new Response('', { status: 404 })
    return fetchMock(input, init)
  }
}

/**
 * Progress text the person sees: before the answer starts, `respond` shows progress in the
 * 处理中 status widget (replaced in place); later it passes progress_update events through.
 */
function progressTexts(events: any[]): string[] {
  const texts: string[] = []
  for (const event of events) {
    if (event?.type === 'progress_update' && typeof event.text === 'string') texts.push(event.text)
    const widget = event?.item?.type === 'widget' ? event.item.widget : null
    const statusRow = widget?.children?.[0]
    if (statusRow?.children?.[0]?.name === 'spinner' && typeof statusRow.children[1]?.value === 'string') {
      texts.push(statusRow.children[1].value)
    }
  }
  return texts
}

function createSseResponse(chunks: string[]) {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

function createByteChunkedSseResponse(payload: string, chunkBytes = 17) {
  const encoded = new TextEncoder().encode(payload)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < encoded.byteLength; offset += chunkBytes) {
        controller.enqueue(encoded.slice(offset, offset + chunkBytes))
      }
      controller.close()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

async function collectStreamEvents(result: Awaited<ReturnType<LocalChatKitService['process']>>) {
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

      if (!rawEvent.trim()) continue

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

function createMockStore(initialItems: any[] = []) {
  const thread = {
    id: 'thread-1',
    status: { type: 'active' as const },
    created_at: 1,
    updated_at: 1,
    metadata: { chat_id: 'chat-1' },
  }
  const items: any[] = initialItems.map((item, itemIndex) => ({
    ...item,
    created_at: item.created_at ?? itemIndex + 1,
  }))
  let index = 0

  return {
    generateThreadId: vi.fn(() => 'thread-generated'),
    generateItemId: vi.fn((itemType: string) => `${itemType}-${++index}`),
    loadThread: vi.fn(async () => thread),
    saveThread: vi.fn(async () => undefined),
    loadThreads: vi.fn(async () => ({ data: [thread], has_more: false })),
    deleteThread: vi.fn(async () => undefined),
    loadThreadItems: vi.fn(async (
      _threadId: string,
      after?: string,
      limit = 50,
      order = 'asc',
    ) => {
      const ordered = order === 'desc' ? [...items].reverse() : [...items]
      const start = after ? Math.max(0, ordered.findIndex((item) => item.id === after) + 1) : 0
      const data = ordered.slice(start, start + limit)
      return {
        data,
        has_more: start + limit < ordered.length,
        first_id: data[0]?.id,
        last_id: data.at(-1)?.id,
      }
    }),
    addThreadItem: vi.fn(async (_threadId: string, item: any) => {
      items.push(item)
    }),
    saveItem: vi.fn(async (_threadId: string, item: any) => {
      const itemIndex = items.findIndex((entry) => entry.id === item.id)
      if (itemIndex >= 0) {
        items[itemIndex] = item
      } else {
        items.push(item)
      }
    }),
    loadItem: vi.fn(),
    deleteThreadItem: vi.fn(),
    saveAttachment: vi.fn(),
    loadAttachment: vi.fn(),
    deleteAttachment: vi.fn(),
  }
}

function createMockDb(
  agent: { provider: string; model: string; metadata?: Record<string, unknown>; contextRound?: number },
  credentialRows: Array<Record<string, unknown>> = [],
  options: {
    exactCredentialRow?: Record<string, unknown>
    findByIdError?: Error
    contactAbout?: string
    contactType?: string
    participantRef?: string
    providerCapabilities?: string[]
    selectError?: Error
  } = {},
) {
  const participantRef = options.participantRef ?? 'contact-1'
  const chat = {
    id: 'chat-1/index.ttl#this',
    participants: [participantRef],
  }
  const contact = {
    id: 'contact-1',
    about: options.contactAbout ?? 'agent-1/',
    contactType: options.contactType ?? 'agent',
  }
  gatewayModels = options.providerCapabilities
    ? [{ id: `${agent.provider}/${agent.model}`, owned_by: agent.provider, capabilities: options.providerCapabilities }]
    : agent.provider === 'undefineds'
      ? [{ id: `undefineds/${agent.model}`, owned_by: 'undefineds', capabilities: ['chat_completions', 'responses', 'responses_web_search'] }]
      : []
  const agentRow = {
    id: 'agent-1/',
    provider: agent.provider,
    model: agent.model,
    metadata: agent.metadata,
    contextRound: agent.contextRound,
  }

  return {
    getDialect: () => ({
      getPodUrl: () => null,
    }),
    resolveRowIri: vi.fn((resource: unknown, row: { id?: string }) => {
      const id = row?.id ?? ''
      if (resource === mocked.chatResource) return `https://node-0000.undefineds.co/alice/.data/chat/${id}`
      if (resource === mocked.threadResource) return `https://node-0000.undefineds.co/alice/.data/${id}`
      return `https://node-0000.undefineds.co/alice/.data/${id}`
    }),
    findById: vi.fn(async (resource: unknown, id?: string) => {
      if (options.findByIdError) {
        throw options.findByIdError
      }
      if (resource === mocked.chatResource && id === chat.id) return chat
      if (resource === mocked.contactResource && id === contact.id) return contact
      if (resource === mocked.agentResource && id === agentRow.id) return agentRow
      if (resource === mocked.aiProviderResource) {
        return {
          id,
          baseUrl: id === 'openai.ttl' ? 'https://openrouter.ai/api/v1' : undefined,
          capabilities: options.providerCapabilities,
        }
      }
      if (resource === mocked.credentialResource) return options.exactCredentialRow ?? null
      return null
    }),
    findByIri: vi.fn(async (resource: unknown, iri?: string) => {
      if (resource === mocked.contactResource && iri === participantRef) {
        return contact
      }
      if (resource === mocked.agentResource && iri === 'https://node-0000.undefineds.co/alice/agents/agent-1/') {
        return agentRow
      }
      return null
    }),
    select: vi.fn(() => ({
      from: (resource: unknown) => {
        const execute = async () => {
          if (options.selectError) {
            throw options.selectError
          }
          if (resource === mocked.chatResource) return [chat]
          if (resource === mocked.contactResource) return [contact]
          if (resource === mocked.agentResource) return [agentRow]
          if (resource === mocked.credentialResource) return credentialRows
          return []
        }

        return {
          execute,
          where: () => ({ execute }),
        }
      },
    })),
  }
}

function createMockDbWithPodUrl(
  agent: { provider: string; model: string },
  podUrl: string,
  credentialRows: Array<Record<string, unknown>> = [],
) {
  return {
    ...createMockDb(agent, credentialRows),
    getDialect: () => ({
      getPodUrl: () => podUrl,
    }),
  }
}

function createMockDbWithoutAgent(podUrl: string) {
  const db = createMockDbWithPodUrl({ provider: 'undefineds', model: 'linx-lite' }, podUrl)
  db.findById.mockImplementation(async (resource: unknown) => {
    if (resource === mocked.chatResource) {
      return { id: 'chat-1', participants: [] }
    }
    return null
  })
  db.select.mockImplementation(() => ({
    from: (resource: unknown) => ({
      execute: async () => resource === mocked.chatResource
        ? [{ id: 'chat-1', participants: [] }]
        : [],
      where: () => ({ execute: async () => [] }),
    }),
  }) as any)
  return db
}

function findAssistantDone(events: Array<Record<string, any>>) {
  return events.find((event) => event.type === 'thread.item.done' && event.item?.type === 'assistant_message')
}

async function sendMessage(service: LocalChatKitService, inferenceOptions?: Record<string, unknown>) {
  return collectStreamEvents(await service.process(JSON.stringify({
    type: 'threads.add_user_message',
    params: {
      thread_id: 'thread-1',
      input: {
        content: [{ type: 'input_text', text: '你好' }],
        ...(inferenceOptions ? { inference_options: inferenceOptions } : {}),
      },
    },
  }), {}))
}

describe('LocalChatKitService platform runtime routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocked.readChatProjectContext.mockResolvedValue({
      workspace: '',
      instructions: '',
      memoryEnabled: true,
      memories: [],
      updatedAt: new Date(0).toISOString(),
    })
    ;(window as Window & { __LINX_SERVICE__?: boolean }).__LINX_SERVICE__ = false
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('does not stream raw implementation errors to the user', async () => {
    const store = createMockStore()
    store.loadThread.mockRejectedValueOnce(
      new Error("Cannot find module 'jsonld'\nRequire stack:\n- /Users/ganlu/Library/Application Support/@linx/xpod.js"),
    )
    const db = createMockDb({
      provider: 'undefineds',
      model: 'undefineds/linx-lite',
    })
    const authFetch = vi.fn()
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(events).toContainEqual(expect.objectContaining({
      type: 'error',
      error: expect.objectContaining({
        code: 'internal_error',
        message: '本机空间启动文件损坏。请重启 LinX 让它自动修复；如果仍失败，请打开本机空间设置修复。',
      }),
    }))
    expect(JSON.stringify(events)).not.toMatch(/jsonld|Require stack|Application Support|\/Users|xpod/i)
  })

  it('routes the default LinX assistant to cloud runtime without a user API key', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'undefineds',
      model: 'undefineds/linx-lite',
    })
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"可以"}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).toHaveBeenCalledWith(
      'https://api.undefineds.co/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
      }),
    )
    const body = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)
    expect(body.model).toBe('linx-lite')
    expect(events.some((event) => event.type === 'thread.item.updated' && event.update?.delta === '可以')).toBe(true)
    expect(findAssistantDone(events)?.item?.status).toBe('completed')
  })

  it('preserves streamed URL citations as ChatKit annotations and Pod history', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'undefineds',
      model: 'undefineds/linx-lite',
    })
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"有来源的回答","annotations":[{"type":"url_citation","url_citation":{"url":"https://example.com/report","title":"Example report","end_index":6}}]}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)
    const completed = findAssistantDone(events)?.item

    expect(completed?.content?.[0]).toEqual({
      type: 'output_text',
      text: '有来源的回答',
      annotations: [{
        index: 6,
        source: {
          type: 'url',
          url: 'https://example.com/report',
          title: 'Example report',
        },
      }],
    })
    expect(store.addThreadItem).toHaveBeenCalledWith(
      'thread-1',
      expect.objectContaining({ status: 'completed', content: completed.content }),
      expect.anything(),
    )
    expect(store.saveItem).not.toHaveBeenCalled()
  })

  it('positions streamed citations without explicit indexes after all preceding text', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'undefineds',
      model: 'undefineds/linx-lite',
    })
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"第二段","annotations":[{"type":"url_citation","url":"https://example.com/stream","title":"Stream source"}]}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)
    const completed = findAssistantDone(events)?.item

    expect(completed?.content?.[0]).toEqual({
      type: 'output_text',
      text: '第一段第二段',
      annotations: [{
        index: 6,
        source: {
          type: 'url',
          url: 'https://example.com/stream',
          title: 'Stream source',
        },
      }],
    })
  })

  it('runs the selected web search tool through Responses and persists clickable sources', async () => {
    const store = createMockStore()
    const db = createMockDbWithPodUrl({
      provider: 'undefineds',
      model: 'linx-lite',
    }, 'http://localhost:5737/')
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      id: 'resp-1',
      status: 'completed',
      output: [{
        type: 'message',
        role: 'assistant',
        content: [{
          type: 'output_text',
          text: '今日结果',
          annotations: [{
            type: 'url_citation',
            url: 'https://example.com/today',
            title: 'Today report',
            end_index: 4,
          }],
        }],
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'http://localhost:5737/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service, { tool_choice: { id: 'web_search' } })

    expect(authFetch).toHaveBeenCalledWith(
      'http://localhost:5737/v1/responses',
      expect.objectContaining({ method: 'POST' }),
    )
    const body = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)
    expect(body).toEqual(expect.objectContaining({
      model: 'linx-lite',
      tools: [{ type: 'web_search' }],
      tool_choice: 'auto',
    }))
    expect(body).not.toHaveProperty('temperature')
    expect(progressTexts(events)).toContain('正在搜索网络并整理来源…')
    expect(findAssistantDone(events)?.item?.content?.[0]).toEqual({
      type: 'output_text',
      text: '今日结果',
      annotations: [{
        index: 4,
        source: {
          type: 'url',
          url: 'https://example.com/today',
          title: 'Today report',
        },
      }],
    })
  })

  it('routes explicit web search ahead of an existing coding runtime session', async () => {
    const store = createMockStore()
    const db = createMockDbWithPodUrl({
      provider: 'undefineds',
      model: 'linx-lite',
    }, 'http://localhost:5737/')
    const browserFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith('/api/runtime/threads')) {
        return new Response(JSON.stringify({
          items: [{ id: 'runtime-1', threadId: 'thread-1', status: 'active' }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response('', { status: 404 })
    })
    vi.stubGlobal('fetch', browserFetch)
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      output: [{
        type: 'message',
        content: [{
          type: 'output_text',
          text: '搜索结果 [官方来源](https://example.com/search)',
          annotations: [],
        }],
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'http://localhost:5737/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service, { tool_choice: { id: 'web_search' } })

    expect(authFetch).toHaveBeenCalledWith(
      'http://localhost:5737/v1/responses',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(browserFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/messages'),
      expect.anything(),
    )
    expect(findAssistantDone(events)?.item?.content?.[0]).toEqual(expect.objectContaining({
      text: '搜索结果 [官方来源](https://example.com/search)',
      annotations: [expect.objectContaining({
        source: expect.objectContaining({
          type: 'url',
          url: 'https://example.com/search',
          title: '官方来源',
        }),
      })],
    }))
  })

  it('uses LinX Lite search when a legacy chat has no resolvable Agent config', async () => {
    const store = createMockStore()
    const db = createMockDbWithoutAgent('http://localhost:5737/')
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: '平台搜索', annotations: [] }] }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'http://localhost:5737/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service, { tool_choice: { id: 'web_search' } })

    const body = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)
    expect(body.model).toBe('linx-lite')
    expect(findAssistantDone(events)?.item?.content?.[0]?.text).toBe('平台搜索')
  })

  it('finishes the search activity with actionable copy when xpod search fails', async () => {
    const store = createMockStore()
    const db = createMockDbWithPodUrl({ provider: 'undefineds', model: 'linx-lite' }, 'http://localhost:5737/')
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      error: 'upstream TLS details that should not be shown',
    }), { status: 500, headers: { 'Content-Type': 'application/json' } }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'http://localhost:5737/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service, { tool_choice: { id: 'web_search' } })

    expect(progressTexts(events)).toContain('联网搜索失败')
    expect(findAssistantDone(events)?.item).toEqual(expect.objectContaining({
      status: 'failed',
      content: [],
      error: expect.objectContaining({
        message: '联网搜索暂不可用。请检查本地 xpod 的 AI 上游配置后重试。',
      }),
    }))
    expect(events).not.toContainEqual(expect.objectContaining({ type: 'error' }))
    expect(JSON.stringify(events)).not.toContain('TLS details')
  })

  it('routes custom OpenAI-compatible provider web search through Xpod Responses', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'openai',
      model: 'gpt-4o-mini',
    }, [{
      id: 'openai-default',
      provider: 'openai',
      apiKey: 'test-key',
      baseUrl: 'https://openrouter.ai/api/v1',
    }], {
      providerCapabilities: ['chat_completions', 'responses', 'responses_web_search'],
    })
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      output: [{
        type: 'message',
        content: [{
          type: 'output_text',
          text: '自定义搜索结果',
          annotations: [{
            type: 'url_citation',
            url: 'https://example.com/custom-source',
            title: 'Custom source',
            end_index: 7,
          }],
        }],
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service, { tool_choice: { id: 'web_search' } })

    expect(authFetch).toHaveBeenCalledWith(
      'https://api.undefineds.co/v1/responses',
      expect.objectContaining({ method: 'POST' }),
    )
    const body = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)
    expect(body).toMatchObject({
      model: 'openai/gpt-4o-mini',
      tools: [{ type: 'web_search' }],
    })
    expect(findAssistantDone(events)?.item).toEqual(expect.objectContaining({
      status: 'completed',
      content: [expect.objectContaining({
        text: '自定义搜索结果',
        annotations: [expect.objectContaining({
          source: expect.objectContaining({ url: 'https://example.com/custom-source' }),
        })],
      })],
    }))
  })

  it('rejects web search before the network when a legacy provider only supports Chat Completions', async () => {
    const store = createMockStore()
    const db = createMockDb({ provider: 'timecc', model: 'chat-model' })
    const authFetch = vi.fn()
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service, { tool_choice: { id: 'web_search' } })

    expect(authFetch).not.toHaveBeenCalled()
    expect(progressTexts(events)).toContain('联网搜索失败')
    expect(findAssistantDone(events)?.item).toEqual(expect.objectContaining({
      status: 'failed',
      content: [],
      error: expect.objectContaining({
        message: expect.stringContaining('未声明 Responses API 能力'),
      }),
    }))
  })

  it('uses Responses for normal generation when Chat Completions is not declared', async () => {
    const store = createMockStore()
    const db = createMockDb({ provider: 'responses-only', model: 'reasoning-model' }, [], {
      providerCapabilities: ['responses'],
    })
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      output: [{
        type: 'message',
        content: [{ type: 'output_text', text: 'Responses 普通回复', annotations: [] }],
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).toHaveBeenCalledWith(
      'https://api.undefineds.co/v1/responses',
      expect.objectContaining({ method: 'POST' }),
    )
    const body = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)
    expect(body).toMatchObject({ model: 'responses-only/reasoning-model' })
    expect(body).not.toHaveProperty('tools')
    expect(findAssistantDone(events)?.item).toEqual(expect.objectContaining({
      status: 'completed',
      content: [expect.objectContaining({ text: 'Responses 普通回复' })],
    }))
  })

  it('allows a text-only turn when only historical messages contain images', async () => {
    const store = createMockStore([{
      id: 'historical-image-message',
      thread_id: 'thread-1',
      type: 'user_message',
      content: [{ type: 'input_text', text: '以前上传过图片' }],
      attachments: [{
        id: 'historical-image',
        type: 'image',
        name: 'old.png',
        mime_type: 'image/png',
      }],
    }]) as ReturnType<typeof createMockStore> & {
      readAttachmentBytes: ReturnType<typeof vi.fn>
    }
    store.readAttachmentBytes = vi.fn(async () => new Uint8Array([1, 2, 3]))
    const db = createMockDb({ provider: 'responses-only', model: 'reasoning-model' }, [], {
      providerCapabilities: ['responses'],
    })
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      output: [{
        type: 'message',
        content: [{ type: 'output_text', text: '你好', annotations: [] }],
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    const body = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)
    expect(JSON.stringify(body.input)).not.toContain('image_url')
    expect(JSON.stringify(body.input)).toContain('以前上传过图片')
    expect(findAssistantDone(events)?.item).toEqual(expect.objectContaining({
      status: 'completed',
      content: [expect.objectContaining({ text: '你好' })],
    }))
  })

  it('still prompts before sending when the current turn contains an unsupported image', async () => {
    const store = createMockStore()
    store.loadAttachment.mockResolvedValue({
      id: 'current-image',
      type: 'image',
      name: 'current.png',
      mime_type: 'image/png',
    })
    const db = createMockDb({ provider: 'responses-only', model: 'reasoning-model' }, [], {
      providerCapabilities: ['responses'],
    })
    const authFetch = vi.fn()
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await collectStreamEvents(await service.process(JSON.stringify({
      type: 'threads.add_user_message',
      params: {
        thread_id: 'thread-1',
        input: {
          content: [{ type: 'input_text', text: '看看这张图' }],
          attachments: ['current-image'],
        },
      },
    }), {}))

    expect(authFetch).not.toHaveBeenCalled()
    expect(findAssistantDone(events)?.item).toEqual(expect.objectContaining({
      status: 'failed',
      content: [],
      error: expect.objectContaining({
        message: expect.stringContaining('未声明 图片输入 能力'),
      }),
    }))
  })

  it('rejects an image as soon as it is attached when the current model does not support image input', async () => {
    const store = createMockStore()
    store.createAttachment = vi.fn()
    const db = createMockDb({ provider: 'responses-only', model: 'reasoning-model' }, [], {
      providerCapabilities: ['responses'],
    })
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(vi.fn()) as any,
      attachmentThreadId: 'thread-1',
    })

    await expect(service.process(JSON.stringify({
      type: 'attachments.create',
      params: { name: 'pasted.png', size: 3, mime_type: 'image/png' },
    }), {})).rejects.toThrow('此模型不支持图像输入。请尝试其他模型')
    expect(store.createAttachment).not.toHaveBeenCalled()
  })

  it('accepts image attachments when the gateway declares image input through modalities', async () => {
    const store = createMockStore()
    store.createAttachment = vi.fn(() => ({
      id: 'image-attachment',
      type: 'image',
      name: 'photo.png',
      mime_type: 'image/png',
    }))
    const db = createMockDb({ provider: 'custom', model: 'gpt-5.5' })
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/models')) {
        return Response.json({
          data: [{
            id: 'gpt-5.5',
            owned_by: 'custom',
            custom: true,
            modalities: { input: ['image'] },
          }],
        })
      }
      return new Response('', { status: 404 })
    })
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
      attachmentThreadId: 'thread-1',
    })

    await service.process(JSON.stringify({
      type: 'attachments.create',
      params: { name: 'photo.png', size: 3, mime_type: 'image/png' },
    }), {})

    expect(store.createAttachment).toHaveBeenCalledOnce()
  })

  it('checks image input against the selected model, not the whole provider', async () => {
    const modelsPayload = {
      data: [
        { id: 'vision-model', owned_by: 'custom', custom: true, modalities: { input: ['image'] } },
        { id: 'text-only-model', owned_by: 'custom', custom: true },
      ],
    }
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/models')) return Response.json(modelsPayload)
      return new Response('', { status: 404 })
    })
    const runCreate = async (model: string) => {
      const store = createMockStore()
      store.createAttachment = vi.fn(() => ({
        id: 'image-attachment',
        type: 'image',
        name: 'photo.png',
        mime_type: 'image/png',
      }))
      const service = new LocalChatKitService({
        store: store as any,
        db: createMockDb({ provider: 'custom', model }) as any,
        webId: 'https://id.undefineds.co/profile/card#me',
        authFetch: modelTraffic(authFetch) as any,
        attachmentThreadId: 'thread-1',
      })
      await service.process(JSON.stringify({
        type: 'attachments.create',
        params: { name: 'photo.png', size: 3, mime_type: 'image/png' },
      }), {})
      return store.createAttachment
    }

    await expect(runCreate('text-only-model')).rejects.toThrow('此模型不支持图像输入。请尝试其他模型')
    await expect(runCreate('vision-model')).resolves.toHaveBeenCalledOnce()
  })

  it('serves persisted image attachments with session object URLs when listing items', async () => {
    const store = createMockStore([{
      id: 'item-1',
      type: 'user_message',
      content: [{ type: 'input_text', text: '看图' }],
      attachments: [{
        id: 'attach-1',
        type: 'image',
        name: 'a.png',
        mime_type: 'image/png',
        pod_url: 'https://pod.example/chat-attachments/a.png',
        preview_url: 'https://pod.example/chat-attachments/a.png',
      }],
    }])
    store.loadAttachmentObjectUrl = vi.fn(async () => 'blob:preview-a')
    const db = createMockDb({ provider: 'custom', model: 'gpt-5.5' })
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(vi.fn()) as any,
    })

    const result = await service.process(JSON.stringify({
      type: 'items.list',
      params: { thread_id: 'thread-1' },
    }), {}) as { type: string; json: string }
    const page = JSON.parse(result.json)
    const attachment = page.data[0].attachments[0]
    expect(attachment.preview_url).toBe('blob:preview-a')
    expect(attachment.download_url).toBe('blob:preview-a')
    expect(store.loadAttachmentObjectUrl).toHaveBeenCalledWith('attach-1')
  })

  it('still accepts non-image attachments for a model without image input', async () => {
    const store = createMockStore()
    store.createAttachment = vi.fn(() => ({
      id: 'document-attachment',
      type: 'file',
      name: 'brief.pdf',
      mime_type: 'application/pdf',
    }))
    const db = createMockDb({ provider: 'responses-only', model: 'reasoning-model' }, [], {
      providerCapabilities: ['responses'],
    })
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(vi.fn()) as any,
      attachmentThreadId: 'thread-1',
    })

    const result = await service.process(JSON.stringify({
      type: 'attachments.create',
      params: { name: 'brief.pdf', size: 3, mime_type: 'application/pdf' },
    }), {})

    expect(result.type).toBe('non_streaming')
    expect(store.createAttachment).toHaveBeenCalledOnce()
  })

  it('streams a long Responses Markdown answer across arbitrary byte boundaries and merges final citations', async () => {
    const store = createMockStore()
    const db = createMockDb({ provider: 'responses-only', model: 'reasoning-model' }, [], {
      providerCapabilities: ['responses'],
    })
    const sections = Array.from({ length: 240 }, (_, index) => (
      `## Section ${index + 1}\n\n| key | value |\n| --- | --- |\n| row | 中文-${index + 1} |\n\n`
    ))
    sections.push('```ts\nexport const finished = true\n```\n\n[Source](https://example.com/long-report)')
    const expectedText = sections.join('')
    const streamPayload = [
      'data: {"type":"response.created","response":{"id":"resp-long"}}\n\n',
      ...sections.map((delta) => `data: ${JSON.stringify({ type: 'response.output_text.delta', delta })}\n\n`),
      `data: ${JSON.stringify({
        type: 'response.content_part.done',
        part: {
          type: 'output_text',
          text: expectedText,
          annotations: [{
            type: 'url_citation',
            url: 'https://example.com/long-report',
            title: 'Long report',
            end_index: expectedText.length,
          }],
        },
      })}\r\n\r\n`,
      'data: [DONE]',
    ].join('')
    const authFetch = vi.fn(async () => createByteChunkedSseResponse(streamPayload, 13))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)
    const completed = findAssistantDone(events)?.item
    const request = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)

    expect(request).toMatchObject({
      model: 'responses-only/reasoning-model',
      stream: true,
    })
    expect((authFetch.mock.calls[0]?.[1] as RequestInit).headers).toMatchObject({
      Accept: 'text/event-stream, application/json',
    })
    expect(events.filter((event) => (
      event.type === 'thread.item.updated' && typeof event.update?.delta === 'string'
    ))).toHaveLength(sections.length)
    expect(completed?.content?.[0]).toEqual({
      type: 'output_text',
      text: expectedText,
      annotations: [{
        index: expectedText.length,
        source: {
          type: 'url',
          url: 'https://example.com/long-report',
          title: 'Long report',
        },
      }],
    })
    expect(store.addThreadItem).toHaveBeenCalledWith(
      'thread-1',
      expect.objectContaining({ status: 'completed', content: completed.content }),
      expect.anything(),
    )
    expect(store.saveItem).not.toHaveBeenCalled()
  })

  it.each(['responses', 'chat_completions'])('ends an errored %s stream as incomplete without exposing provider diagnostics', async (protocol) => {
    const store = createMockStore()
    const db = createMockDb({ provider: 'responses-only', model: 'reasoning-model' }, [], {
      providerCapabilities: [protocol],
    })
    const authFetch = vi.fn(async () => createByteChunkedSseResponse([
      `data: ${JSON.stringify(protocol === 'responses'
        ? { type: 'response.output_text.delta', delta: '已生成部分。' }
        : { choices: [{ delta: { content: '已生成部分。' } }] })}\n\n`,
      `data: ${JSON.stringify({ error: { code: 'provider_error', message: 'private stack /Users/provider/secret.ts:42' } })}\n\n`,
      'data: [DONE]\n\n',
    ].join(''), 7))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)
    const completed = findAssistantDone(events)?.item

    expect(completed).toEqual(expect.objectContaining({
      status: 'failed',
      content: [expect.objectContaining({ text: '已生成部分。' })],
    }))
    expect(events).toContainEqual(expect.objectContaining({
      type: 'error',
      error: expect.objectContaining({ message: '消息生成失败。请稍后重试。' }),
    }))
    expect(JSON.stringify(events)).not.toMatch(/private stack|\/Users|secret\.ts/iu)
  })

  it('routes Matrix group user messages through Matrix send without local duplicate persistence', async () => {
    const store = createMockStore()
    store.loadThread.mockResolvedValue({
      id: 'chat/matrix-room/index.ttl#thread',
      status: { type: 'active' as const },
      created_at: 1,
      updated_at: 1,
      metadata: {
        chat_id: 'matrix-room/index.ttl#this',
        roomId: '!room:node-0000.undefineds.co',
      },
    })
    const db = createMockDbWithPodUrl({
      provider: 'undefineds',
      model: 'undefineds/linx-lite',
    }, 'https://node-0000.undefineds.co/alice/')
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      event_id: '$event:node-0000.undefineds.co',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    // Matrix must use ordinary fetch with the Pod credential, never the
    // session's DPoP-authenticated transport.
    const matrixFetch = vi.fn(async () => new Response(JSON.stringify({
      event_id: '$event:node-0000.undefineds.co',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', matrixFetch)
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/alice/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
      matrixAccess: {
        get: () => ({
          apiKey: 'sk-matrix-test',
          webId: 'https://id.undefineds.co/alice/profile/card#me',
          accountOrigin: 'https://id.undefineds.co',
          origin: 'https://node-0000.undefineds.co',
          podUrl: 'https://node-0000.undefineds.co/alice/',
        }),
        authorize: async () => {
          throw new Error('not used')
        },
        release: async () => undefined,
      },
    })

    const events = await sendMessage(service)

    expect(store.addThreadItem).not.toHaveBeenCalled()
    expect(authFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/_matrix/'),
      expect.anything(),
    )
    const matrixRequest = matrixFetch.mock.calls[0]?.[0] as Request
    expect(matrixRequest).toBeInstanceOf(Request)
    expect(matrixRequest.url).toBe(
      'https://node-0000.undefineds.co/_matrix/client/v3/rooms/!room%3Anode-0000.undefineds.co/send/m.room.message/user_message-1',
    )
    expect(matrixRequest.method).toBe('PUT')
    expect(matrixRequest.credentials).toBe('omit')
    expect(matrixRequest.headers.get('authorization')).toBe('Bearer sk-matrix-test')
    expect(matrixRequest.headers.get('dpop')).toBeNull()
    const body = JSON.parse(await matrixRequest.text())
    expect(body.body).toBe('你好')
    expect(body['co.undefineds.linx'].chat).toBe('https://node-0000.undefineds.co/alice/.data/chat/matrix-room/index.ttl#this')
    expect(body['co.undefineds.linx'].thread).toBe('https://node-0000.undefineds.co/alice/.data/chat/matrix-room/index.ttl#thread')
    expect(body['co.undefineds.linx'].reconciler.latest.eventType).toBe('message.appended')
    expect(body['co.undefineds.linx'].reconciler.latest.chat).toBe('https://node-0000.undefineds.co/alice/.data/chat/matrix-room/index.ttl#this')
    expect(body['co.undefineds.linx'].reconciler.latest.thread).toBe('https://node-0000.undefineds.co/alice/.data/chat/matrix-room/index.ttl#thread')
    expect(events.map((event) => event.type)).toEqual(['thread.item.added', 'thread.item.done'])
  })

  it('routes a server-shaped Matrix thread through the room send, not a local message', async () => {
    const store = createMockStore()
    // Exactly what Xpod persists for a Matrix room thread row: the room id is
    // namespaced under metadata.protocols.matrix, with no top-level roomId.
    store.loadThread.mockResolvedValue({
      id: 'chat/matrix-room/index.ttl#thread',
      status: { type: 'active' as const },
      created_at: 1,
      updated_at: 1,
      metadata: {
        chat_id: 'matrix-room/index.ttl#this',
        protocol: 'matrix',
        protocols: { matrix: { roomId: '!room:node-0000.undefineds.co' } },
      },
    })
    const db = createMockDbWithPodUrl({
      provider: 'undefineds',
      model: 'undefineds/linx-lite',
    }, 'https://node-0000.undefineds.co/alice/')
    const matrixFetch = vi.fn(async () => new Response(JSON.stringify({
      event_id: '$event:node-0000.undefineds.co',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', matrixFetch)
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/alice/profile/card#me',
      authFetch: modelTraffic(vi.fn()) as any,
      matrixAccess: {
        get: () => ({
          apiKey: 'sk-matrix-test',
          webId: 'https://id.undefineds.co/alice/profile/card#me',
          accountOrigin: 'https://id.undefineds.co',
          origin: 'https://node-0000.undefineds.co',
          podUrl: 'https://node-0000.undefineds.co/alice/',
        }),
        authorize: async () => {
          throw new Error('not used')
        },
        release: async () => undefined,
      },
    })

    await sendMessage(service)

    // The defect was that this array stayed empty and the message was written
    // locally instead, so the shared room never received it.
    const matrixRequest = matrixFetch.mock.calls[0]?.[0] as Request
    expect(matrixRequest).toBeInstanceOf(Request)
    expect(matrixRequest.method).toBe('PUT')
    expect(matrixRequest.url).toContain(
      '/_matrix/client/v3/rooms/!room%3Anode-0000.undefineds.co/send/m.room.message/',
    )
    expect(store.addThreadItem).not.toHaveBeenCalled()
  })

  it('shows the Matrix server refusal without treating the login as expired', async () => {
    const store = createMockStore()
    store.loadThread.mockResolvedValue({
      id: 'chat/matrix-room/index.ttl#thread',
      status: { type: 'active' as const },
      created_at: 1,
      updated_at: 1,
      metadata: {
        chat_id: 'matrix-room/index.ttl#this',
        roomId: '!room:node-0000.undefineds.co',
      },
    })
    const db = createMockDbWithPodUrl({
      provider: 'undefineds',
      model: 'undefineds/linx-lite',
    }, 'https://node-0000.undefineds.co/alice/')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      errcode: 'M_FORBIDDEN',
      error: 'An invitation is required',
    }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    })))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/alice/profile/card#me',
      authFetch: vi.fn() as any,
      matrixAccess: {
        get: () => ({
          apiKey: 'sk-matrix-test',
          webId: 'https://id.undefineds.co/alice/profile/card#me',
          accountOrigin: 'https://id.undefineds.co',
          origin: 'https://node-0000.undefineds.co',
          podUrl: 'https://node-0000.undefineds.co/alice/',
        }),
        authorize: async () => {
          throw new Error('not used')
        },
        release: async () => undefined,
      },
    })

    const events = await sendMessage(service)
    const text = events.find((event) => event.type === 'error')?.error?.message ?? ''
    expect(text).toContain('An invitation is required')
    expect(text).not.toMatch(/登录|过期|expired/iu)
  })

  it('asks for explicit Matrix authorization and stops when the person declines', async () => {
    const store = createMockStore()
    store.loadThread.mockResolvedValue({
      id: 'chat/matrix-room/index.ttl#thread',
      status: { type: 'active' as const },
      created_at: 1,
      updated_at: 1,
      metadata: {
        chat_id: 'matrix-room/index.ttl#this',
        roomId: '!room:node-0000.undefineds.co',
      },
    })
    const db = createMockDbWithPodUrl({
      provider: 'undefineds',
      model: 'undefineds/linx-lite',
    }, 'https://node-0000.undefineds.co/alice/')
    const onMatrixAuthorizationRequired = vi.fn()
    const sessionFetch = vi.fn()
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/alice/profile/card#me',
      authFetch: sessionFetch as any,
      matrixAccess: {
        get: () => null,
        authorize: async () => {
          throw new Error('not used')
        },
        release: async () => undefined,
      },
      onMatrixAuthorizationRequired,
    })

    const events = await sendMessage(service)
    expect(onMatrixAuthorizationRequired).toHaveBeenCalledTimes(1)
    expect(sessionFetch).not.toHaveBeenCalled()
    const text = events.find((event) => event.type === 'error')?.error?.message ?? ''
    expect(text).toContain('授权访问当前空间')
  })

  it('routes a local LinX assistant to the local xpod runtime', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: '/settings/providers/undefineds.ttl',
      model: 'undefineds/linx-lite',
    })
    const authFetch = vi.fn(async () => new Response('本地可聊', {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'http://localhost:5737/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).toHaveBeenCalledWith(
      'http://localhost:5737/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
      }),
    )
    expect(events.some((event) => event.type === 'thread.item.updated' && event.update?.delta === '本地可聊')).toBe(true)
  })

  it('marks an empty platform runtime response incomplete instead of persisting a blank reply', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const store = createMockStore()
    const db = createMockDb({
      provider: '/settings/providers/undefineds.ttl',
      model: 'undefineds/linx-lite',
    })
    const authFetch = vi.fn(async () => createSseResponse(['data: [DONE]\n\n']))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'http://localhost:5737/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(findAssistantDone(events)?.item).toEqual(expect.objectContaining({
      status: 'failed',
      content: [],
      error: expect.objectContaining({
        message: expect.stringContaining('服务没有返回内容'),
      }),
    }))
    expect(events).toContainEqual(expect.objectContaining({
      type: 'error',
      error: expect.objectContaining({ code: 'generation_error' }),
    }))
  })

  it('defaults platform runtime calls to client-originated Pod access', async () => {
    const store = createMockStore()
    const db = createMockDbWithPodUrl({
      provider: 'undefineds',
      model: 'linx-lite',
    }, 'https://node-0000.undefineds.co/alice/')
    const browserFetch = vi.fn()
    vi.stubGlobal('fetch', browserFetch)
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"客户端"}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/alice/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    await sendMessage(service)

    expect(authFetch).toHaveBeenCalledWith(
      'https://node-0000.undefineds.co/v1/chat/completions',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(browserFetch).not.toHaveBeenCalledWith('/api/ai/chat/completions', expect.anything())
  })

  it('routes server-selected platform runtime calls through the local service bridge', async () => {
    ;(window as Window & { __LINX_SERVICE__?: boolean }).__LINX_SERVICE__ = true
    const store = createMockStore()
    const db = createMockDbWithPodUrl({
      provider: 'undefineds',
      model: 'linx-lite',
      metadata: {
        linx: {
          aiRuntimeLocation: 'server',
        },
      },
    }, 'https://node-0000.undefineds.co/alice/')
    const browserFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/runtime/threads')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === '/api/ai/chat/completions') {
        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"服务端"}}]}\n\n',
          'data: [DONE]\n\n',
        ])
      }
      return new Response('', { status: 404 })
    })
    vi.stubGlobal('fetch', browserFetch)
    const authFetch = vi.fn(async () => new Response('', { status: 404 }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/alice/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(browserFetch).toHaveBeenCalledWith('/api/ai/chat/completions', expect.objectContaining({
      method: 'POST',
    }))
    expect(authFetch).not.toHaveBeenCalled()
    const body = JSON.parse((browserFetch.mock.calls.find(([input]) => input === '/api/ai/chat/completions')?.[1] as RequestInit).body as string)
    expect(body.model).toBe('linx-lite')
    expect(events.some((event) => event.type === 'thread.item.updated' && event.update?.delta === '服务端')).toBe(true)
  })

  it('does not silently fall back when server-selected runtime is unavailable', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'undefineds',
      model: 'linx-lite',
      metadata: {
        linx: {
          aiRuntimeLocation: 'server',
        },
      },
    })
    const browserFetch = vi.fn()
    vi.stubGlobal('fetch', browserFetch)
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"fallback"}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).not.toHaveBeenCalled()
    expect(browserFetch).not.toHaveBeenCalledWith('/api/ai/chat/completions', expect.anything())
    expect(findAssistantDone(events)?.item?.status).toBe('failed')
    expect(events).toContainEqual(expect.objectContaining({
      type: 'error',
      error: expect.objectContaining({
        code: 'generation_error',
        message: '服务端 AI 运行只支持 LinX 桌面或本地服务。请切回客户端运行，或先启动本机空间。',
      }),
    }))
  })

  it('fails a retryable provider request once without deferring it', async () => {
    const store = createMockStore()
    const db = createMockDb({ provider: 'undefineds', model: 'linx-lite' })
    const authFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service, { model: 'linx-lite' })

    expect(findAssistantDone(events)?.item?.status).toBe('failed')
    expect(findAssistantDone(events)?.item?.content).toEqual([])
    expect(findAssistantDone(events)?.item?.error?.message)
      .toBe('网络或 AI 上游暂不可用，请稍后重试。')
    expect(events.some((event) => event.type === 'error')).toBe(false)
  })

  it('does not queue a permanently invalid credential row', async () => {
    const store = createMockStore()
    const db = createMockDb({ provider: 'undefineds', model: 'linx-lite' })
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      error: {
        code: 'internal_error',
        message: 'Invalid credential row: Credential row is missing encrypted secret payload',
      },
    }), { status: 500, headers: { 'Content-Type': 'application/json' } }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service, { model: 'linx-lite' })

    expect(findAssistantDone(events)?.item?.content).toEqual([])
    expect(findAssistantDone(events)?.item?.error?.message)
      .toBe('当前模型密钥不可用，请在“模型服务”中重新验证。')
    expect(events).toContainEqual(expect.objectContaining({
      type: 'error',
      error: expect.objectContaining({
        message: '当前模型密钥不可用，请在“模型服务”中重新验证。',
      }),
    }))
  })

  it('requests explicit Xpod service access without queueing the generation', async () => {
    const store = createMockStore()
    const db = createMockDb({ provider: 'undefineds', model: 'linx-lite' })
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      error: {
        code: 'service_access_missing',
        message: 'Pod service access is missing or has been revoked',
        status: 403,
      },
    }), { status: 403, headers: { 'Content-Type': 'application/json' } }))
    const onServiceAccessRequired = vi.fn()
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
      onServiceAccessRequired,
    })

    const events = await sendMessage(service, { model: 'linx-lite' })

    expect(onServiceAccessRequired).toHaveBeenCalledOnce()
    expect(findAssistantDone(events)?.item?.content).toEqual([])
    expect(findAssistantDone(events)?.item?.error?.message).toContain('授权后请重新发送')
    expect(events.some((event) => event.type === 'error')).toBe(false)
  })

  it('requests Xpod service access when the model list is refused for lack of it', async () => {
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      error: { code: 'service_access_missing', message: 'Pod service access is missing or has been revoked' },
    }), { status: 403, headers: { 'Content-Type': 'application/json' } }))
    const onServiceAccessRequired = vi.fn()
    const service = new LocalChatKitService({
      store: createMockStore() as any,
      db: createMockDb({ provider: 'undefineds', model: 'linx-lite' }) as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: authFetch as any,
      onServiceAccessRequired,
    })

    const events = await sendMessage(service, { model: 'linx-lite' })

    expect(onServiceAccessRequired).toHaveBeenCalledOnce()
    expect(findAssistantDone(events)?.item?.error?.message).toContain('授权后请重新发送')
  })

  it('lets ChatKit platform model selection override the default LinX Lite model', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'undefineds',
      model: 'linx-lite',
    })
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"深度"}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    await sendMessage(service, { model: 'linx' })

    const body = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)
    expect(body.model).toBe('linx')
  })

  it('injects transparent workspace instructions and enabled memories into the system context', async () => {
    const store = createMockStore()
    store.loadThread.mockResolvedValue({
      id: 'thread-1',
      status: { type: 'active' },
      metadata: { chat_id: 'chat-1', workspace: 'https://pod.example/workspaces/project/' },
    })
    const db = createMockDbWithPodUrl({ provider: 'undefineds', model: 'linx-lite' }, 'https://pod.example/')
    mocked.readChatProjectContext.mockResolvedValue({
      workspace: 'https://pod.example/workspaces/project/',
      instructions: 'Always cite project decisions.',
      memoryEnabled: true,
      memories: [{ id: 'm1.ttl', text: 'Release is Friday.', createdAt: '2026-08-11T00:00:00Z' }],
      updatedAt: '2026-08-11T00:00:00Z',
    })
    const authFetch = vi.fn(async () => createSseResponse([
        'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
        'data: [DONE]\n\n',
      ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    await sendMessage(service)

    const runtimeCall = authFetch.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    const body = JSON.parse((runtimeCall?.[1] as RequestInit).body as string)
    expect(body.messages[0].content).toContain('Always cite project decisions.')
    expect(body.messages[0].content).toContain('Release is Friday.')
  })

  it('routes the image-generation composer tool through the explicit capability and stores the result as a Pod attachment', async () => {
    const store = createMockStore() as any
    store.createAttachment = vi.fn(() => ({
      id: 'generated-attachment',
      type: 'image',
      name: 'generated.png',
      mime_type: 'image/png',
    }))
    store.uploadAttachment = vi.fn(async (_id: string, _body: BodyInit, mimeType: string) => ({
      id: 'generated-attachment',
      type: 'image',
      name: 'generated.png',
      mime_type: mimeType,
      preview_url: 'blob:generated',
    }))
    const db = createMockDb({ provider: 'undefineds', model: 'linx-lite' })
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/models')) {
        return Response.json({ data: [{ id: 'image-model', owned_by: 'undefineds', capabilities: { imageGeneration: true } }] })
      }
      if (String(input).endsWith('/images/generations')) {
        return Response.json({ data: [{ b64_json: btoa('png-bytes') }] })
      }
      return new Response('', { status: 404 })
    })
    const service = new LocalChatKitService({ store, db: db as any, webId: 'https://id.undefineds.co/profile/card#me', authFetch: modelTraffic(authFetch) as any })

    const events = await sendMessage(service, {
      model: 'linx-lite',
      tool_choice: { id: 'image_generation' },
    })

    expect(authFetch).toHaveBeenCalledWith(expect.stringMatching(/\/images\/generations$/u), expect.objectContaining({ method: 'POST' }))
    const generateCall = authFetch.mock.calls.find(([input]) => String(input).endsWith('/images/generations'))
    expect(JSON.parse((generateCall?.[1] as RequestInit).body as string).model).toBe('undefineds/image-model')
    expect(store.uploadAttachment).toHaveBeenCalledWith('generated-attachment', expect.any(Blob), 'image/png', undefined)
    expect(findAssistantDone(events)?.item?.attachments).toEqual([expect.objectContaining({ id: 'generated-attachment' })])
    const generatedImageDone = events.find(event => (
      event.type === 'thread.item.done' && (event as any).item?.type === 'generated_image'
    )) as any
    expect(generatedImageDone?.item).toEqual(expect.objectContaining({
      image: { id: 'generated-attachment', url: expect.stringMatching(/^data:image\/png;base64,/u) },
      attachment: expect.objectContaining({ id: 'generated-attachment' }),
    }))
    expect(events).toContainEqual(expect.objectContaining({
      type: 'thread.item.updated',
      update: expect.objectContaining({ type: 'generated_image.updated', progress: 1 }),
    }))
    expect(events.some((event) => event.type === 'error')).toBe(false)
  })

  it('routes a selected image-only model to image generation without requiring a composer tool choice', async () => {
    const store = createMockStore() as any
    store.createAttachment = vi.fn(() => ({
      id: 'generated-attachment',
      type: 'image',
      name: 'generated.png',
      mime_type: 'image/png',
    }))
    store.uploadAttachment = vi.fn(async (_id: string, _body: BodyInit, mimeType: string) => ({
      id: 'generated-attachment',
      type: 'image',
      name: 'generated.png',
      mime_type: mimeType,
      preview_url: 'blob:generated',
    }))
    const db = createMockDb(
      { provider: 'openai', model: 'gpt-5.6-sol' },
      [],
      { providerCapabilities: ['chat_completions', 'image_generation'] },
    )
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/models')) {
        return Response.json({ data: [{ id: 'gpt-image-1', owned_by: 'openai' }] })
      }
      if (String(input).endsWith('/images/generations')) {
        return Response.json({ data: [{ b64_json: btoa('png-bytes') }] })
      }
      return new Response('', { status: 404 })
    })
    const service = new LocalChatKitService({
      store,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service, { model: 'gpt-image-1' })

    expect(authFetch.mock.calls.some(([input]) => String(input).endsWith('/chat/completions'))).toBe(false)
    expect(authFetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/images\/generations$/u),
      expect.objectContaining({ method: 'POST' }),
    )
    expect(findAssistantDone(events)?.item?.status).toBe('completed')
  })

  it('retries once when Chat Completions succeeds without returning any content', async () => {
    const store = createMockStore()
    const db = createMockDb({ provider: 'openai', model: 'gpt-5.6-terra' })
    const authFetch = vi.fn()
      .mockResolvedValueOnce(createSseResponse(['data: [DONE]\n\n']))
      .mockResolvedValueOnce(createSseResponse([
        'data: {"choices":[{"delta":{"content":"第二次返回正常"}}]}\n\n',
        'data: [DONE]\n\n',
      ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).toHaveBeenCalledTimes(2)
    expect(progressTexts(events)).toContain('服务暂未返回内容，正在重试…')
    expect(findAssistantDone(events)?.item?.content?.[0]?.text).toBe('第二次返回正常')
    expect(findAssistantDone(events)?.item?.status).toBe('completed')
  })

  it('rejects insecure provider-hosted image URLs before downloading them', async () => {
    const store = createMockStore() as any
    store.createAttachment = vi.fn()
    store.uploadAttachment = vi.fn()
    const db = createMockDb({ provider: 'undefineds', model: 'linx-lite' })
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/models')) {
        return Response.json({ data: [{ id: 'image-model', owned_by: 'undefineds', capabilities: { imageGeneration: true } }] })
      }
      if (String(input).endsWith('/images/generations')) {
        return Response.json({ data: [{ url: 'http://attacker.example/generated.png' }] })
      }
      return new Response('', { status: 404 })
    })
    const downloadFetch = vi.spyOn(globalThis, 'fetch')
    const service = new LocalChatKitService({ store, db: db as any, webId: 'https://id.undefineds.co/profile/card#me', authFetch: modelTraffic(authFetch) as any })

    const events = await sendMessage(service, {
      model: 'linx-lite',
      tool_choice: { id: 'image_generation' },
    })

    expect(downloadFetch).not.toHaveBeenCalled()
    expect(store.uploadAttachment).not.toHaveBeenCalled()
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'error',
        error: expect.objectContaining({ message: '消息生成失败。请稍后重试。' }),
      }),
    ]))
  })

  it.each([
    'https://localhost/generated.png',
    'https://127.0.0.1/generated.png',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/generated.png',
    'https://[fd00::1]/generated.png',
  ])('rejects provider image URLs targeting private networks: %s', async (imageUrl) => {
    const store = createMockStore() as any
    store.createAttachment = vi.fn()
    store.uploadAttachment = vi.fn()
    const db = createMockDb({ provider: 'undefineds', model: 'linx-lite' })
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/models')) {
        return Response.json({ data: [{ id: 'image-model', owned_by: 'undefineds', capabilities: { imageGeneration: true } }] })
      }
      if (String(input).endsWith('/images/generations')) {
        return Response.json({ data: [{ url: imageUrl }] })
      }
      return new Response('', { status: 404 })
    })
    const downloadFetch = vi.spyOn(globalThis, 'fetch')
    const service = new LocalChatKitService({ store, db: db as any, webId: 'https://id.undefineds.co/profile/card#me', authFetch: modelTraffic(authFetch) as any })

    await sendMessage(service, {
      model: 'linx-lite',
      tool_choice: { id: 'image_generation' },
    })

    expect(downloadFetch).not.toHaveBeenCalled()
    expect(store.uploadAttachment).not.toHaveBeenCalled()
  })

  it('refuses image generation when the selected provider exposes no capable image model', async () => {
    const store = createMockStore() as any
    const db = createMockDb({ provider: 'undefineds', model: 'linx-lite' })
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/models')) {
        return Response.json({
          data: [
            { id: 'linx-lite', owned_by: 'undefineds', capabilities: { chatCompletions: true } },
            { id: 'foreign-image', owned_by: 'another-provider', capabilities: { imageGeneration: true } },
          ],
        })
      }
      return new Response('', { status: 404 })
    })
    const service = new LocalChatKitService({
      store,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service, {
      model: 'linx-lite',
      tool_choice: { id: 'image_generation' },
    })

    expect(authFetch.mock.calls.some(([input]) => String(input).endsWith('/images/generations'))).toBe(false)
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'error',
        // Refused either because the provider declares no image generation or no model offers it.
        error: expect.objectContaining({ message: expect.stringMatching(/图片生成/u) }),
      }),
    ]))
  })

  it('routes an attached source image through the explicit image-editing capability', async () => {
    const store = createMockStore() as any
    store.loadAttachment.mockResolvedValue({
      id: 'source-1',
      type: 'image',
      name: 'source.png',
      mime_type: 'image/png',
      preview_url: 'blob:source',
    })
    store.readAttachmentBytes = vi.fn(async () => new TextEncoder().encode('source-image'))
    store.createAttachment = vi.fn(() => ({
      id: 'edited-attachment',
      type: 'image',
      name: 'edited.png',
      mime_type: 'image/png',
    }))
    store.uploadAttachment = vi.fn(async (_id: string, _body: BodyInit, mimeType: string) => ({
      id: 'edited-attachment',
      type: 'image',
      name: 'edited.png',
      mime_type: mimeType,
      preview_url: 'blob:edited',
    }))
    const db = createMockDb({ provider: 'undefineds', model: 'linx-lite' })
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/models')) {
        return Response.json({ data: [{ id: 'image-edit-model', owned_by: 'undefineds', custom_capabilities: ['image_editing'] }] })
      }
      if (String(input).endsWith('/images/edits')) {
        return Response.json({ data: [{ b64_json: btoa('edited-bytes') }] })
      }
      return new Response('', { status: 404 })
    })
    const service = new LocalChatKitService({ store, db: db as any, webId: 'https://id.undefineds.co/profile/card#me', authFetch: modelTraffic(authFetch) as any })

    const events = await collectStreamEvents(await service.process(JSON.stringify({
      type: 'threads.add_user_message',
      params: {
        thread_id: 'thread-1',
        input: {
          content: [{ type: 'input_text', text: '把背景改成蓝色' }],
          attachments: [{ id: 'source-1', type: 'image', name: 'source.png', mime_type: 'image/png', preview_url: 'blob:source' }],
          inference_options: { model: 'linx-lite', tool_choice: { id: 'image_generation' } },
        },
      },
    }), {}))

    const editCall = authFetch.mock.calls.find(([input]) => String(input).endsWith('/images/edits'))
    expect(editCall).toBeDefined()
    const body = JSON.parse((editCall?.[1] as RequestInit).body as string)
    expect(body).toMatchObject({
      model: 'undefineds/image-edit-model',
      prompt: '把背景改成蓝色',
      image: { name: 'source.png', mime_type: 'image/png' },
    })
    expect(atob(body.image.data)).toBe('source-image')
    expect(store.readAttachmentBytes).toHaveBeenCalledWith('source-1')
    expect(store.uploadAttachment).toHaveBeenCalledWith('edited-attachment', expect.any(Blob), 'image/png', undefined)
    expect(findAssistantDone(events)?.item?.content[0]?.text).toContain('已编辑图片')
  })


  it('routes platform runtime calls through the selected Local SP, not the Cloud WebID origin', async () => {
    const store = createMockStore()
    const db = createMockDbWithPodUrl({
      provider: '/settings/providers/undefineds.ttl',
      model: 'undefineds/linx-lite',
    }, 'https://node-0000.undefineds.co/alice/')
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"本机空间"}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/alice/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).toHaveBeenCalledWith(
      'https://node-0000.undefineds.co/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
      }),
    )
    expect(authFetch).not.toHaveBeenCalledWith(
      'https://api.undefineds.co/v1/chat/completions',
      expect.anything(),
    )
    expect(events.some((event) => event.type === 'thread.item.updated' && event.update?.delta === '本机空间')).toBe(true)
  })

  it('stores a message to a human (person) contact without invoking the AI', async () => {
    const store = createMockStore()
    const db = createMockDb({ provider: 'undefineds', model: 'undefineds/linx-lite' }, [], {
      contactType: 'person',
      contactAbout: 'http://localhost:39340/test/profile/card#me',
    })
    const authFetch = vi.fn(async () => createSseResponse(['data: [DONE]\n\n']))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(events.some((event) => event.type === 'thread.item.done' && event.item?.type === 'user_message')).toBe(true)
    expect(findAssistantDone(events)).toBeUndefined()
    expect(events.some((event) => event.type === 'error')).toBe(false)
    expect(authFetch).not.toHaveBeenCalled()
  })

  it('resolves an Agent contact about IRI with findByIri instead of deriving a row id from the IRI', async () => {
    const store = createMockStore()
    const agentIri = 'https://node-0000.undefineds.co/alice/agents/agent-1/'
    const db = createMockDb({
      provider: 'undefineds',
      model: 'undefineds/linx-lite',
    }, [], {
      contactAbout: agentIri,
    })
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"IRI OK"}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect((db as any).findByIri).toHaveBeenCalledWith(mocked.agentResource, agentIri)
    expect((db as any).findById).not.toHaveBeenCalledWith(mocked.agentResource, expect.stringContaining('https://'))
    expect(authFetch).toHaveBeenCalledWith(
      'https://api.undefineds.co/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
      }),
    )
    expect(events.some((event) => event.type === 'thread.item.updated' && event.update?.delta === 'IRI OK')).toBe(true)
  })

  it('routes non-platform providers through the authenticated Pod runtime', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'timecc',
      model: 'codex-auto-review',
    }, [{
      id: 'credentials.ttl#timecc-default',
      provider: '/settings/providers/timecc.ttl',
      service: 'ai',
      status: 'active',
      apiKey: 'sk-test',
      baseUrl: 'https://timicc.example/v1',
    }], {
      participantRef: 'https://node-0000.undefineds.co/alice/.data/contacts/contact-1.ttl',
      contactAbout: 'https://node-0000.undefineds.co/alice/agents/agent-1/',
    })
    const providerFetch = vi.fn()
    vi.stubGlobal('fetch', providerFetch)
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"用户模型"}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).toHaveBeenCalledWith(
      'https://api.undefineds.co/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
      }),
    )
    expect(providerFetch).not.toHaveBeenCalled()
    const gatewayCall = authFetch.mock.calls.find(([url, init]) => (
      url === 'https://api.undefineds.co/v1/chat/completions'
      && (init as RequestInit | undefined)?.method === 'POST'
    ))
    expect(gatewayCall).toBeDefined()
    const requestBody = JSON.parse((gatewayCall?.[1] as RequestInit).body as string)
    expect(requestBody.provider).toBe('timecc')
    expect(requestBody.model).toBe('timecc/codex-auto-review')
    expect(db.findByIri).toHaveBeenCalledWith(
      mocked.contactResource,
      'https://node-0000.undefineds.co/alice/.data/contacts/contact-1.ttl',
    )
    expect(db.findByIri).toHaveBeenCalledWith(
      mocked.agentResource,
      'https://node-0000.undefineds.co/alice/agents/agent-1/',
    )
    expect(events.some((event) => event.type === 'thread.item.updated' && event.update?.delta === '用户模型')).toBe(true)
  })

  it('limits provider history to the agent context rounds without starting on an assistant message', async () => {
    const store = createMockStore([
      { id: 'user-1', type: 'user_message', content: [{ type: 'input_text', text: 'old user' }] },
      { id: 'assistant-1', type: 'assistant_message', content: [{ type: 'output_text', text: 'old assistant' }] },
      { id: 'user-2', type: 'user_message', content: [{ type: 'input_text', text: 'recent user' }] },
      { id: 'assistant-2', type: 'assistant_message', content: [{ type: 'output_text', text: 'recent assistant' }] },
    ])
    const db = createMockDb({
      provider: 'timecc',
      model: 'codex-auto-review',
      contextRound: 2,
    })
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"OK"}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    await sendMessage(service)

    const requestBody = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)
    expect(requestBody.messages).toEqual([
      expect.objectContaining({ role: 'system' }),
      { role: 'user', content: 'recent user' },
      { role: 'assistant', content: 'recent assistant' },
      { role: 'user', content: '你好' },
    ])
  })

  it('keeps the anchored user prompt when retry branch projection temporarily hides history', async () => {
    const store = createMockStore()
    const originalLoadItems = store.loadThreadItems
    const db = createMockDb({ provider: 'timecc', model: 'codex-auto-review', contextRound: 2 })
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"OK"}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })
    await sendMessage(service)
    const persistedItems = (await originalLoadItems()).data
    const assistant = persistedItems.find((item: any) => item.type === 'assistant_message')
    store.loadThreadItems
      .mockResolvedValueOnce({ data: persistedItems, has_more: false })
      .mockResolvedValueOnce({ data: [], has_more: false })

    await collectStreamEvents(await service.process(JSON.stringify({
      type: 'threads.retry_after_item',
      params: { thread_id: 'thread-1', item_id: assistant.id },
    }), {}))

    const retryBody = JSON.parse((authFetch.mock.calls.at(-1)?.[1] as RequestInit).body as string)
    expect(retryBody.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: '你好' }),
    ]))
  })

  it('falls back to the scoped credential collection when the exact cached row is partial', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'openai',
      model: 'gpt-4o-mini',
    }, [{
      id: 'credentials.ttl#openai-default',
      provider: '/settings/providers/openai.ttl',
      service: 'ai',
      status: 'active',
      apiKey: 'sk-test',
      baseUrl: 'https://api.openai.example/v1',
    }], {
      exactCredentialRow: {
        id: 'credentials.ttl#openai-default',
        provider: '/settings/providers/openai.ttl',
        service: 'ai',
        status: 'active',
      },
    })
    const providerFetch = vi.fn()
    vi.stubGlobal('fetch', providerFetch)
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"缓存恢复"}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).toHaveBeenCalledWith(
      'https://api.undefineds.co/v1/chat/completions',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(providerFetch).not.toHaveBeenCalled()
    expect(events.some((event) => event.type === 'thread.item.updated' && event.update?.delta === '缓存恢复')).toBe(true)
  })

  it('does not raw-fetch credentials.ttl when shared credential lookup has no match', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    const providerFetch = vi.fn()
    vi.stubGlobal('fetch', providerFetch)
    const authFetch = vi.fn(async () => new Response(JSON.stringify({
      error: { code: 'model_not_configured', message: 'No AI provider configured.' },
    }), { status: 400 }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).toHaveBeenCalledWith(
      'https://api.undefineds.co/v1/chat/completions',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(providerFetch).not.toHaveBeenCalled()
    expect(findAssistantDone(events)?.item?.content).toEqual([])
    expect(findAssistantDone(events)?.item?.error?.message).toBe('还没有连接 AI 模型。请到 设置 → 模型连接 添加一个模型后再试。')
  })

  it('surfaces shared credential query failures instead of pretending the API key is missing', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'openai',
      model: 'gpt-4o-mini',
    }, [], {
      findByIdError: new Error('findById failed'),
    })
    const providerFetch = vi.fn()
    vi.stubGlobal('fetch', providerFetch)
    const authFetch = vi.fn(async () => new Response('', { status: 404 }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(providerFetch).not.toHaveBeenCalled()
    expect(findAssistantDone(events)?.item?.status).toBe('failed')
    expect(findAssistantDone(events)?.item?.content).toEqual([])
    expect(findAssistantDone(events)?.item?.error?.message).toBe('消息生成失败。请稍后重试。')
    expect(events).toContainEqual(expect.objectContaining({
      type: 'error',
      error: expect.objectContaining({
        code: 'generation_error',
        message: '消息生成失败。请稍后重试。',
      }),
    }))
  })

  it('surfaces agent config query failures instead of falling back to generic AI config', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'openai',
      model: 'gpt-4o-mini',
    }, [{
      id: 'credentials.ttl#openai-default',
      provider: '/settings/providers/openai.ttl',
      service: 'ai',
      status: 'active',
      apiKey: 'sk-test',
      baseUrl: 'https://api.openai.example/v1',
    }], {
      selectError: new Error('contact query failed'),
    })
    const providerFetch = vi.fn()
    vi.stubGlobal('fetch', providerFetch)
    const authFetch = vi.fn(async () => new Response('', { status: 404 }))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(providerFetch).not.toHaveBeenCalled()
    expect(findAssistantDone(events)?.item?.status).toBe('failed')
    expect(events).toContainEqual(expect.objectContaining({
      type: 'error',
      error: expect.objectContaining({
        code: 'generation_error',
        message: '消息生成失败。请稍后重试。',
      }),
    }))
  })

  it('omits reasoning_effort on linx-lite when effort is auto', async () => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'undefineds',
      model: 'undefineds/linx-lite',
      metadata: { linx: { reasoningEffort: 'auto' } },
    })
    const authFetch = vi.fn(async () => createSseResponse([
      'data: {"choices":[{"delta":{"content":"秒回成功"}}]}\n\n',
      'data: [DONE]\n\n',
    ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).toHaveBeenCalledTimes(1)
    const body = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)
    expect(body.model).toBe('linx-lite')
    expect(body).not.toHaveProperty('reasoning_effort')
    expect(findAssistantDone(events)?.item?.content?.[0]?.text).toBe('秒回成功')
  })

  it.each([
    {
      label: 'HTTP 400 bad request',
      status: 400,
      errorBody: JSON.stringify({ error: { code: 'invalid_request_error', message: 'Unrecognized parameter: reasoning_effort' } }),
    },
    {
      label: 'HTTP 500 wrapped upstream error',
      status: 500,
      errorBody: JSON.stringify({ error: { code: 'internal_error', message: 'Upstream returned 400 Bad Request' } }),
    },
  ])('retries linx-lite once without reasoning_effort when explicit none fails with $label', async ({ status, errorBody }) => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'undefineds',
      model: 'undefineds/linx-lite',
      metadata: { linx: { reasoningEffort: 'none' } },
    })
    const authFetch = vi.fn()
      .mockResolvedValueOnce(new Response(errorBody, {
        status,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(createSseResponse([
        'data: {"choices":[{"delta":{"content":"重试成功"}}]}\n\n',
        'data: [DONE]\n\n',
      ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).toHaveBeenCalledTimes(2)
    const firstBody = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)
    const secondBody = JSON.parse((authFetch.mock.calls[1]?.[1] as RequestInit).body as string)
    expect(firstBody.reasoning_effort).toBe('none')
    expect(secondBody).not.toHaveProperty('reasoning_effort')
    expect(findAssistantDone(events)?.item?.content?.[0]?.text).toBe('重试成功')
  })

  it.each([
    {
      label: 'HTTP 400 bad request',
      status: 400,
      errorBody: JSON.stringify({ error: { message: 'reasoning_effort is unsupported' } }),
    },
    {
      label: 'HTTP 500 wrapped provider error',
      status: 500,
      errorBody: JSON.stringify({ error: { code: 'provider_error', message: 'Upstream 400' } }),
    },
  ])('retries custom provider once without reasoning_effort when explicit none fails with $label', async ({ status, errorBody }) => {
    const store = createMockStore()
    const db = createMockDb({
      provider: 'openai',
      model: 'gpt-4o-mini',
      metadata: { linx: { reasoningEffort: 'none' } },
    }, [{
      id: 'openai-default',
      provider: 'openai',
      apiKey: 'sk-test',
      baseUrl: 'https://openrouter.ai/api/v1',
    }])
    const authFetch = vi.fn()
      .mockResolvedValueOnce(new Response(errorBody, {
        status,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(createSseResponse([
        'data: {"choices":[{"delta":{"content":"自定义重试成功"}}]}\n\n',
        'data: [DONE]\n\n',
      ]))
    const service = new LocalChatKitService({
      store: store as any,
      db: db as any,
      webId: 'https://id.undefineds.co/profile/card#me',
      authFetch: modelTraffic(authFetch) as any,
    })

    const events = await sendMessage(service)

    expect(authFetch).toHaveBeenCalledTimes(2)
    const firstBody = JSON.parse((authFetch.mock.calls[0]?.[1] as RequestInit).body as string)
    const secondBody = JSON.parse((authFetch.mock.calls[1]?.[1] as RequestInit).body as string)
    expect(firstBody.reasoning_effort).toBe('none')
    expect(secondBody).not.toHaveProperty('reasoning_effort')
    expect(findAssistantDone(events)?.item?.content?.[0]?.text).toBe('自定义重试成功')
  })
})

