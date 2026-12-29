import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LocalChatKitStore } from '../../services/chatkit-local/store'
import { LocalChatKitService } from '../../services/chatkit-local/service'
import { createHostHarnessConversation } from './host-harness-conversation'
import type { Session } from '@inrupt/solid-client-authn-browser'
import type { StreamingReq, ThreadItem, ThreadStreamEvent } from '@/lib/vendor/xpod-chatkit'

const toastMock = vi.fn()
const runRequests: StreamingReq[] = []
let nextStreamEvents: () => ThreadStreamEvent[] = () => []

vi.mock('@/components/ui/use-toast', () => ({
  useToast: () => ({ toast: toastMock }),
}))

vi.mock('@/lib/data/current-pod-base', () => ({
  resolveCurrentPodBaseUrl: () => 'https://alice.example/',
}))

vi.mock('../../collections', () => ({
  useThreadList: () => ({ data: [] }),
  useChatMessageRows: () => [],
  LINX_DEFAULT_SECRETARY: { chatId: 'linx-chat' },
}))

vi.mock('../../store', () => ({
  useChatStore: (select: (state: Record<string, unknown>) => unknown) => select({
    messageAnchorId: null,
    clearMessageAnchor: () => undefined,
    requestExecutionConditions: () => undefined,
  }),
}))

const useSendThreadRolloverMock = vi.fn(() => ({ chatRows: [], prepareSendThread: async () => null }))
vi.mock('./useSendThreadRollover', () => ({
  useSendThreadRollover: (...args: unknown[]) => useSendThreadRolloverMock(...(args as [])),
}))

vi.mock('./useChatConnectivity', () => ({
  useChatConnectivity: () => ({ isOnline: true, synchronize: vi.fn() }),
}))

vi.mock('./ConversationContext', () => ({
  ConversationProvider: ({ children }: { children: unknown }) => children,
  useResolveConversationIdentity: () => ({
    chatId: 'chat-1',
    threadId: 'thread-1',
    threadUri: 'https://alice.example/.data/chat/chat-1/index.ttl#thread-1',
    agentId: null,
    agentUri: null,
    agentName: 'LinX 助手',
    selfName: 'Alice',
    contactId: null,
    isSecretary: false,
    isGroup: false,
    podBaseUrl: 'https://alice.example/',
    rememberedUrl: null,
  }),
  useOptionalConversationIdentity: () => ({
    chatId: 'chat-1',
    threadId: 'thread-1',
    threadUri: 'https://alice.example/.data/chat/chat-1/index.ttl#thread-1',
    agentId: null,
    agentUri: null,
    agentName: 'LinX 助手',
    selfName: 'Alice',
    contactId: null,
    isSecretary: false,
    isGroup: false,
    podBaseUrl: 'https://alice.example/',
    rememberedUrl: null,
  }),
}))

vi.mock('./ConversationDialogs', () => ({
  ConversationDialogs: () => null,
}))

vi.mock('./cards/TailDecisions', () => ({
  TailDecisions: () => null,
}))

vi.mock('./ui/speaker', () => ({
  useSpeakerName: () => null,
}))

vi.mock('./ui/MessageToolbar', () => ({
  MessageToolbar: ({ role }: { role: string }) => <div data-testid={`message-toolbar-${role}`} />,
}))

vi.mock('./ui/MessageActions', () => ({
  MessageActionsBoundary: ({ children }: { children: unknown }) => children,
}))

const readChatHistoryCacheMock = vi.fn(() => null)
const writeChatHistoryCacheMock = vi.fn(() => undefined)
vi.mock('./chat-history-cache', () => ({
  readChatHistoryCache: (...args: unknown[]) => readChatHistoryCacheMock(...(args as [])),
  writeChatHistoryCache: (...args: unknown[]) => writeChatHistoryCacheMock(...(args as [])),
}))

const backendLoadSpy = vi.fn(async (_threadId: string, _chatId?: string) => ({
  thread: { id: 'thread-1', status: { type: 'active' as const }, created_at: 0, updated_at: 0 },
  threadUri: 'https://alice.example/.data/chat/chat-1/index.ttl#thread-1',
  items: [],
}))
const conversationBackend = {
  load: (threadId: string, chatId?: string) => backendLoadSpy(threadId, chatId),
  resolveItemUri: (id: string) => `https://alice.example/${id}`,
  uploadAttachment: async (file: { name: string; mimeType: string }) => ({
    id: 'att-1',
    type: 'file' as const,
    name: file.name,
    mime_type: file.mimeType,
  }),
  async *run(request: StreamingReq) {
    runRequests.push(request)
    for (const event of nextStreamEvents()) yield event
  },
}

const localRuntimeMock = {
  db: {},
  localFetch: { conversation: conversationBackend },
  conversation: conversationBackend,
  isSharedRoom: false,
  authFetch: vi.fn(),
  threadAttachments: [],
  setThreadAttachments: vi.fn(),
  threadItems: [],
  isGenerating: false,
  reconnectStatus: 'idle' as const,
  setReconnectStatus: vi.fn(),
  serviceAccessRequired: false,
  serviceAccessError: null,
  isGrantingServiceAccess: false,
  grantServiceAccess: vi.fn(),
  matrixAuthorizationRequired: false,
  matrixAuthorizationError: null,
  matrixNativeGrantRequired: false,
  matrixAccountOrigin: null,
  importMatrixAccess: vi.fn(),
  dismissMatrixNativeGrant: vi.fn(),
  isAuthorizingMatrix: false,
  authorizeMatrixAccess: vi.fn(),
  interrupt: vi.fn(),
}

vi.mock('./useLocalChatRuntime', () => ({
  useLocalChatRuntime: () => localRuntimeMock,
}))

import { ConversationSurface } from './ConversationSurface'

const fakeSession = {
  info: { webId: 'https://alice.example/profile/card#me', isLoggedIn: true, sessionId: 's1' },
  fetch: vi.fn(),
} as unknown as Session

describe('ConversationSurface persistent tools & inline errors', () => {
  beforeEach(() => {
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
    Element.prototype.scrollIntoView ??= () => undefined
    Element.prototype.scrollTo ??= (() => undefined) as never
    toastMock.mockReset()
    backendLoadSpy.mockClear()
    useSendThreadRolloverMock.mockClear()
    readChatHistoryCacheMock.mockClear()
    writeChatHistoryCacheMock.mockClear()
    runRequests.length = 0
    let seq = 0
    nextStreamEvents = () => {
      seq += 1
      const item: ThreadItem = {
        id: `a-${seq}`,
        thread_id: 'thread-1',
        type: 'assistant_message',
        content: [{ type: 'output_text', text: `回复 ${seq}` }],
        status: 'completed',
        created_at: seq,
      }
      return [
        { type: 'thread.item.added', item: { ...item, content: [], status: 'in_progress' } },
        { type: 'thread.item.updated', item_id: item.id, update: { type: 'assistant_message.content_part.text_delta', delta: `回复 ${seq}` } },
        { type: 'thread.item.done', item },
      ]
    }
  })

  it('keeps 联网搜索 and 生成图片 toggled on across multiple turns until switched or toggled off', async () => {
    render(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="thread-1"
        selectedChatId="chat-1"
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )

    const webSearchBtn = screen.getByLabelText('联网搜索')
    const imageGenBtn = screen.getByLabelText('生成图片')
    const input = screen.getByLabelText('消息') as HTMLTextAreaElement

    // Turn on 联网搜索
    fireEvent.click(webSearchBtn)
    expect(webSearchBtn.getAttribute('aria-pressed')).toBe('true')
    expect(webSearchBtn.textContent).toContain('联网搜索')

    // Send turn 1
    fireEvent.change(input, { target: { value: '第一条搜索' } })
    fireEvent.click(screen.getByLabelText('发送'))
    await waitFor(() => expect(runRequests).toHaveLength(1))
    expect(runRequests[0]).toMatchObject({
      params: { input: { inference_options: { tool_choice: { id: 'web_search' } } } },
    })
    // Still toggled ON after sending!
    expect(webSearchBtn.getAttribute('aria-pressed')).toBe('true')

    // Send turn 2 — still uses web_search
    fireEvent.change(input, { target: { value: '第二条搜索' } })
    fireEvent.click(screen.getByLabelText('发送'))
    await waitFor(() => expect(runRequests).toHaveLength(2))
    expect(runRequests[1]).toMatchObject({
      params: { input: { inference_options: { tool_choice: { id: 'web_search' } } } },
    })
    expect(webSearchBtn.getAttribute('aria-pressed')).toBe('true')

    // Switch to 生成图片 — webSearch turns off, imageGeneration turns on and persists
    fireEvent.click(imageGenBtn)
    expect(webSearchBtn.getAttribute('aria-pressed')).toBe('false')
    expect(imageGenBtn.getAttribute('aria-pressed')).toBe('true')
    expect(imageGenBtn.textContent).toContain('生成图片')

    fireEvent.change(input, { target: { value: '画一只猫' } })
    fireEvent.click(screen.getByLabelText('发送'))
    await waitFor(() => expect(runRequests).toHaveLength(3))
    expect(runRequests[2]).toMatchObject({
      params: { input: { inference_options: { tool_choice: { id: 'image_generation' } } } },
    })
    expect(imageGenBtn.getAttribute('aria-pressed')).toBe('true')

    // Toggle off 生成图片
    fireEvent.click(imageGenBtn)
    expect(imageGenBtn.getAttribute('aria-pressed')).toBe('false')

    fireEvent.change(input, { target: { value: '普通聊天' } })
    fireEvent.click(screen.getByLabelText('发送'))
    await waitFor(() => expect(runRequests).toHaveLength(4))
    expect(runRequests[3]).toMatchObject({
      params: { input: { inference_options: {} } },
    })
  })

  it('does not show a redundant destructive toast when an inline assistant turn error is already rendered', async () => {
    nextStreamEvents = () => [
      {
        type: 'thread.item.added',
        item: { id: 'a-fail', thread_id: 'thread-1', type: 'assistant_message', content: [], status: 'in_progress', created_at: 1 },
      },
      {
        type: 'thread.item.done',
        item: {
          id: 'a-fail',
          thread_id: 'thread-1',
          type: 'assistant_message',
          content: [],
          status: 'failed',
          error: { code: 'generation_error', message: '上游服务暂不可用，请重试。', retryable: true },
          created_at: 1,
        },
      },
    ]

    render(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="thread-1"
        selectedChatId="chat-1"
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )

    fireEvent.change(screen.getByLabelText('消息'), { target: { value: '测试失败' } })
    fireEvent.click(screen.getByLabelText('发送'))

    await waitFor(() => expect(screen.getByText('上游服务暂不可用，请重试。')).toBeInTheDocument())
    expect(screen.getByText('重试')).toBeInTheDocument()
    expect(toastMock).not.toHaveBeenCalled()
  })

  it('loads only the single thread and scopes history cache per thread when mergeChatThreads is false', async () => {
    render(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="hs_42"
        selectedChatId="hch_worker"
        mergeChatThreads={false}
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )

    await waitFor(() => expect(backendLoadSpy).toHaveBeenCalledWith('hs_42', undefined))
    expect(useSendThreadRolloverMock).toHaveBeenCalledWith('hch_worker', undefined, { enabled: false })
    expect(readChatHistoryCacheMock).toHaveBeenCalledWith(
      'https://alice.example/profile/card#me',
      'hch_worker',
      undefined,
      'hs_42',
    )
    expect(writeChatHistoryCacheMock).toHaveBeenCalledWith(
      'https://alice.example/profile/card#me',
      'hch_worker',
      expect.any(Object),
      expect.any(String),
      undefined,
      'hs_42',
    )
  })

  it('keeps the same agent without reloading when selectedThreadId rolls over on a continuous chat', async () => {
    const { rerender } = render(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="thread-1"
        selectedChatId="chat-1"
        mergeChatThreads={true}
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )

    await waitFor(() => expect(backendLoadSpy).toHaveBeenCalledTimes(1))
    expect(backendLoadSpy).toHaveBeenLastCalledWith('thread-1', 'chat-1')

    rerender(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="thread-2"
        selectedChatId="chat-1"
        mergeChatThreads={true}
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(backendLoadSpy).toHaveBeenCalledTimes(1)
  })
  it.each([false, true])('keeps a failed host history read retryable without resending (existing cache: %s)', async (hasCache) => {
    const cache = await vi.importActual<typeof import('./chat-history-cache')>('./chat-history-cache')
    const root = 'https://alice.example/'
    const failure = new Error('Timed out reading https://private.example/synthetic-thread?token=synthetic')
    const row = {
      id: 'chat/chat-1/1970/01/01/messages.ttl#recovered',
      chat: `${root}.data/chat/chat-1/index.ttl#this`,
      thread: `${root}.data/chat/chat-1/index.ttl#thread-1`,
      role: 'assistant', content: 'Synthetic recovered host reply', status: 'completed',
      createdAt: new Date(2000),
    }
    const execute = vi.fn().mockRejectedValueOnce(failure).mockRejectedValueOnce(failure).mockResolvedValue([row])
    const query = { where: vi.fn().mockReturnThis(), orderBy: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), execute }
    const db = {
      getDialect: () => ({ getPodUrl: () => root }),
      select: vi.fn(() => ({ from: vi.fn(() => query) })),
      findById: vi.fn().mockResolvedValue(null),
      resolveRowIri: (_resource: unknown, value: { id: string }) => `${root}.data/${value.id}`,
    }
    const authFetch = vi.fn()
    const store = new LocalChatKitStore(db as never, fakeSession.info.webId!, authFetch, {
      id: 'thread-1', status: { type: 'active' }, created_at: 1, updated_at: 1,
      metadata: { chat_id: 'chat-1' },
    })
    // Thread metadata is already selected; inject it separately so this fixture
    // exercises only the real message query/fallback, service, host adapter and UI.
    vi.spyOn(store, 'loadThread').mockResolvedValue({
      id: 'thread-1', status: { type: 'active' }, created_at: 1, updated_at: 1,
      metadata: { chat_id: 'chat-1' },
    })
    const service = new LocalChatKitService({ store, db: db as never, webId: fakeSession.info.webId!, authFetch })
    const host = createHostHarnessConversation({
      baseConversation: { ...conversationBackend, load: (id) => service.loadConversation(id) },
      session: fakeSession, threadId: 'thread-1', podBaseUrl: root,
    })
    backendLoadSpy.mockImplementationOnce((id) => host.load(id)).mockImplementationOnce((id) => host.load(id))
    localStorage.clear()
    if (hasCache) {
      cache.writeChatHistoryCache(fakeSession.info.webId, 'chat-1', {
        messages: [{ id: 'cached-reply', role: 'assistant', content: 'Synthetic previously saved reply' }],
        itemIdByUri: new Map(), makerByUri: new Map(), failedByUri: new Map(),
        cancelledUris: new Set(), feedbackByUri: new Map(), createdAtByUri: new Map(), alternates: [],
      }, 'thread-1', undefined, 'thread-1')
    }
    readChatHistoryCacheMock.mockImplementation(cache.readChatHistoryCache as never)
    writeChatHistoryCacheMock.mockImplementation(cache.writeChatHistoryCache as never)
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      render(<ConversationSurface session={fakeSession} selectedThreadId="thread-1" selectedChatId="chat-1"
        mergeChatThreads={false} pendingComposerDraft={null} onComposerDraftApplied={() => undefined} sendDisabled={false} />)
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('读不到这个聊天的消息。请稍后重试。'))
      expect(screen.queryByText(/private\.example|synthetic-thread|token=synthetic/)).not.toBeInTheDocument()
      expect(writeChatHistoryCacheMock).not.toHaveBeenCalled()
      if (hasCache) {
        expect(screen.getByText('Synthetic previously saved reply')).toBeInTheDocument()
        expect(cache.readChatHistoryCache(fakeSession.info.webId, 'chat-1', undefined, 'thread-1')?.loaded.messages)
          .toEqual([expect.objectContaining({ content: 'Synthetic previously saved reply' })])
      }
      fireEvent.click(screen.getByRole('button', { name: '重试', exact: true }))
      await waitFor(() => expect(screen.getByText('Synthetic recovered host reply')).toBeInTheDocument())
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(writeChatHistoryCacheMock).toHaveBeenCalledTimes(1)
      expect(cache.readChatHistoryCache(fakeSession.info.webId, 'chat-1', undefined, 'thread-1')?.loaded.messages)
        .toEqual([expect.objectContaining({ content: 'Synthetic recovered host reply' })])
      expect(execute).toHaveBeenCalledTimes(3)
      expect(runRequests).toHaveLength(0)
      expect(authFetch).not.toHaveBeenCalled()
      expect(fakeSession.fetch).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
      readChatHistoryCacheMock.mockImplementation(() => null)
      writeChatHistoryCacheMock.mockImplementation(() => undefined)
      localStorage.clear()
    }
  })

})
