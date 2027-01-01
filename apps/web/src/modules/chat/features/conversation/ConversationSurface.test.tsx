import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

const stableRollover = { chatRows: [], prepareSendThread: async () => null }
const useSendThreadRolloverMock = vi.fn(() => stableRollover)
vi.mock('./useSendThreadRollover', () => ({
  useSendThreadRollover: (...args: unknown[]) => useSendThreadRolloverMock(...(args as [])),
}))

let refreshSurfaceForTest: () => Promise<void>
vi.mock('./useChatConnectivity', () => ({
  useChatConnectivity: (options: { refreshSurface: () => Promise<void> }) => {
    refreshSurfaceForTest = options.refreshSurface
    return { isOnline: true, synchronize: vi.fn(() => options.refreshSurface()) }
  },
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

vi.mock('@/modules/inbox', () => ({ GrantsView: () => null }))

vi.mock('@/modules/inbox/collections', () => ({ refreshInboxRequests: vi.fn(), useInboxItems: () => [] }))

vi.mock('./ConversationDialogs', () => ({
  ConversationDialogs: () => null,
}))

vi.mock('./cards/TailDecisions', () => ({
  TailDecisions: () => null,
}))

vi.mock('./ui/speaker', () => ({
  useSpeakerName: () => null,
}))

// Keep the real assistant-ui store subscription used by the toolbar. A static
// placeholder hides imports that invalidate a still-mounted message scope.
vi.mock('./ui/MessageToolbar', async () => {
  const { useAuiState } = await import('@assistant-ui/react')
  return { MessageToolbar: () => {
    const id = useAuiState((state) => state.message.id)
    return <div data-testid="message-toolbar" data-message-id={id} />
  } }
})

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

import {
  HostHarnessContinuationError,
  createHostHarnessConversation,
  type HostHarnessConversationApi,
  type HostHarnessContinuationMode,
  type HostHarnessControlCapabilities,
} from './host-harness-conversation'

const defaultHostCaps: HostHarnessControlCapabilities = {
  isReadOnly: false,
  resumable: true,
  canTakeover: true,
  canFork: true,
  sessionStatus: 'active',
}

const localRuntimeMock = {
  db: {},
  localFetch: { conversation: conversationBackend },
  conversation: conversationBackend,
  hostHistory: null as HostHarnessConversationApi | null,
  isSharedRoom: false,
  isHostHarness: false,
  refreshHostHistory: vi.fn(async () => undefined),
  hostSessionCapabilities: defaultHostCaps,
  hostSessionReadOnly: false,
  hostSessionOfflineNotice: null as string | null,
  hostSessionTransportMode: null as 'webrtc' | 'direct' | 'relay' | null,
  requestReadOnlyHostSessionFork: vi.fn(),
  hostSessionContinuationError: null as HostHarnessContinuationError | null,
  retryingHostSessionMode: null as HostHarnessContinuationMode | null,
  dismissHostSessionContinuationError: vi.fn(),
  prepareHostSessionContinuationRetry: vi.fn((_mode: HostHarnessContinuationMode) => null as string | null),
  rollbackHostSessionContinuationRetry: vi.fn(),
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
    localRuntimeMock.refreshHostHistory.mockReset().mockResolvedValue(undefined)
    useSendThreadRolloverMock.mockClear()
    readChatHistoryCacheMock.mockClear()
    writeChatHistoryCacheMock.mockClear()
    localRuntimeMock.isHostHarness = false
    localRuntimeMock.hostHistory = null
    localRuntimeMock.conversation = conversationBackend
    localRuntimeMock.hostSessionCapabilities = defaultHostCaps
    localRuntimeMock.hostSessionReadOnly = false
    localRuntimeMock.hostSessionOfflineNotice = null
    localRuntimeMock.hostSessionTransportMode = null
    localRuntimeMock.requestReadOnlyHostSessionFork.mockReset()
    localRuntimeMock.hostSessionContinuationError = null
    localRuntimeMock.retryingHostSessionMode = null
    localRuntimeMock.dismissHostSessionContinuationError.mockReset()
    localRuntimeMock.prepareHostSessionContinuationRetry.mockReset()
    localRuntimeMock.prepareHostSessionContinuationRetry.mockReturnValue(null)
    localRuntimeMock.rollbackHostSessionContinuationRetry.mockReset()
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

  it('keeps composer unlocked on read-only host sessions, intercepts send client-side without toast, and shows choice card above composer', () => {
    localRuntimeMock.isHostHarness = true
    localRuntimeMock.hostSessionReadOnly = true
    localRuntimeMock.hostSessionCapabilities = {
      isReadOnly: true,
      resumable: false,
      canTakeover: false,
      canFork: true,
      sessionStatus: 'completed',
    }

    const { rerender } = render(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="hs_ro"
        selectedChatId="hch_worker"
        mergeChatThreads={false}
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )

    // Zero persistent top bar.
    expect(screen.queryByTestId('host-session-readonly-banner')).not.toBeInTheDocument()
    expect(screen.queryByTestId('host-session-control-bar')).not.toBeInTheDocument()

    // Composer stays unlocked & typeable; hitting Send intercepts client-side without backend run or toast.
    const input = screen.getByLabelText('消息')
    expect(input).not.toBeDisabled()
    fireEvent.change(input, { target: { value: '带着上下文继续' } })
    fireEvent.click(screen.getByLabelText('发送'))
    expect(localRuntimeMock.requestReadOnlyHostSessionFork).toHaveBeenCalledWith('带着上下文继续')
    expect(runRequests).toHaveLength(0)
    expect(toastMock).not.toHaveBeenCalled()

    // Choice card pops directly above the composer (no top banner duplicate).
    localRuntimeMock.hostSessionContinuationError = new HostHarnessContinuationError({
      code: 'session_readonly',
      prompt: '带着上下文继续',
      canFork: true,
      canTakeover: false,
      message: 'readonly',
    })
    rerender(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="hs_ro"
        selectedChatId="hch_worker"
        mergeChatThreads={false}
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )
    expect(screen.queryByTestId('host-session-continuation-banner')).not.toBeInTheDocument()
    const card = screen.getByTestId('host-session-send-choice-card')
    expect(card).toHaveTextContent('当前会话仅支持只读，无法原地续聊')
    expect(screen.queryByRole('button', { name: '杀掉接过来' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保持只读' })).toBeInTheDocument()
  })

  it('allows direct send without readonly interception on active host sessions with canContinueWhileActive', async () => {
    localRuntimeMock.isHostHarness = true
    localRuntimeMock.hostSessionReadOnly = false
    localRuntimeMock.hostSessionCapabilities = {
      isReadOnly: false,
      resumable: true,
      canContinueWhileActive: true,
      canTakeover: true,
      canFork: true,
      sessionStatus: 'active',
    }

    render(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="hs_active_nc"
        selectedChatId="hch_worker"
        mergeChatThreads={false}
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )

    expect(screen.queryByTestId('host-session-readonly-banner')).not.toBeInTheDocument()
    const input = screen.getByLabelText('消息')
    expect(input).not.toBeDisabled()
    fireEvent.change(input, { target: { value: '排队追加这条指令' } })
    fireEvent.click(screen.getByLabelText('发送'))
    expect(localRuntimeMock.requestReadOnlyHostSessionFork).not.toHaveBeenCalled()
    await waitFor(() => expect(runRequests.length).toBeGreaterThan(0))
  })

  it('renders non-blocking offline cache notice when hostSessionOfflineNotice is set', () => {
    localRuntimeMock.isHostHarness = true
    localRuntimeMock.hostSessionOfflineNotice = '宿主机当前离线，显示上次缓存记录'
    render(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="hs_off"
        selectedChatId="hch_worker"
        mergeChatThreads={false}
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )
    expect(screen.getByTestId('host-session-offline-notice')).toHaveTextContent('宿主机当前离线，显示上次缓存记录')
  })

  it('renders subtle transport mode hint for host sessions (局域网直连 / 直连隧道 / 云端中继)', () => {
    localRuntimeMock.isHostHarness = true
    localRuntimeMock.hostSessionTransportMode = 'webrtc'
    const { rerender } = render(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="hs_rtc"
        selectedChatId="hch_worker"
        mergeChatThreads={false}
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )
    expect(screen.getByTestId('host-session-transport-mode')).toHaveTextContent('局域网直连')

    localRuntimeMock.hostSessionTransportMode = 'direct'
    rerender(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="hs_rtc"
        selectedChatId="hch_worker"
        mergeChatThreads={false}
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )
    expect(screen.getByTestId('host-session-transport-mode')).toHaveTextContent('直连隧道')

    localRuntimeMock.hostSessionTransportMode = 'relay'
    rerender(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="hs_rtc"
        selectedChatId="hch_worker"
        mergeChatThreads={false}
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )
    expect(screen.getByTestId('host-session-transport-mode')).toHaveTextContent('云端中继')
  })

  it('shows 409 session_busy choice card directly above composer with FORK and takeover confirmation (no duplicate top banner)', async () => {
    localRuntimeMock.isHostHarness = true
    localRuntimeMock.hostSessionContinuationError = new HostHarnessContinuationError({
      code: 'session_busy',
      prompt: '继续刚才的分析',
      canFork: true,
      canTakeover: true,
      message: 'busy',
      status: 409,
    })
    localRuntimeMock.prepareHostSessionContinuationRetry.mockReturnValue('继续刚才的分析')

    render(
      <ConversationSurface
        session={fakeSession}
        selectedThreadId="hs_busy"
        selectedChatId="hch_worker"
        mergeChatThreads={false}
        pendingComposerDraft={null}
        onComposerDraftApplied={() => undefined}
        sendDisabled={false}
      />,
    )

    expect(screen.queryByTestId('host-session-continuation-banner')).not.toBeInTheDocument()
    expect(screen.getByTestId('host-session-send-choice-card')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'FORK 出来' }))
    expect(localRuntimeMock.prepareHostSessionContinuationRetry).toHaveBeenCalledWith('fork')
    await waitFor(() => expect(runRequests).toHaveLength(1))
    expect(runRequests[0]).toMatchObject({
      type: 'threads.add_user_message',
      params: { input: { content: [{ type: 'input_text', text: '继续刚才的分析' }] } },
    })

    fireEvent.click(screen.getByRole('button', { name: '杀掉接过来' }))
    fireEvent.click(screen.getByRole('button', { name: '确认接管' }))
    expect(localRuntimeMock.prepareHostSessionContinuationRetry).toHaveBeenCalledWith('takeover')
  })

  it('does not leak retrying mode when thread.append is absent and rolls back on synchronous throw', async () => {
    const runtimeMod = await import('./ag-ui/runtime')
    const realUseRuntime = runtimeMod.useLinxConversationRuntime
    localRuntimeMock.hostSessionContinuationError = new HostHarnessContinuationError({
      code: 'session_busy',
      prompt: '继续刚才的分析',
      canFork: true,
      message: 'busy',
      status: 409,
    })
    localRuntimeMock.prepareHostSessionContinuationRetry.mockReturnValue('继续刚才的分析')

    let overrideAppend: unknown = undefined
    const spy = vi.spyOn(runtimeMod, 'useLinxConversationRuntime').mockImplementation((...args) => {
      const real = realUseRuntime(...args)
      return new Proxy(real, {
        get(target, prop, receiver) {
          if (prop === 'thread') {
            return new Proxy(target.thread, {
              get(tTarget, tProp, tReceiver) {
                if (tProp === 'append') return overrideAppend
                return Reflect.get(tTarget, tProp, tReceiver)
              },
            })
          }
          return Reflect.get(target, prop, receiver)
        },
      })
    })

    try {
      const view = render(
        <ConversationSurface
          session={fakeSession}
          selectedThreadId="hs_busy"
          selectedChatId="hch_worker"
          mergeChatThreads={false}
          pendingComposerDraft={null}
          onComposerDraftApplied={() => undefined}
          sendDisabled={false}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'FORK 出来' }))
      expect(localRuntimeMock.prepareHostSessionContinuationRetry).not.toHaveBeenCalled()
      view.unmount()

      const boom = new Error('sync append failure')
      overrideAppend = () => { throw boom }
      render(
        <ConversationSurface
          session={fakeSession}
          selectedThreadId="hs_busy"
          selectedChatId="hch_worker"
          mergeChatThreads={false}
          pendingComposerDraft={null}
          onComposerDraftApplied={() => undefined}
          sendDisabled={false}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'FORK 出来' }))
      expect(localRuntimeMock.prepareHostSessionContinuationRetry).toHaveBeenCalledWith('fork')
      expect(localRuntimeMock.rollbackHostSessionContinuationRetry).toHaveBeenCalledTimes(1)
      expect(toastMock).toHaveBeenCalledWith({ variant: 'destructive', description: '暂时无法重试续聊，请稍后重试。' })
    } finally {
      spy.mockRestore()
    }
  })
  it.each([
    ['same', ['old', 'user', 'reply']],
    ['short', ['old']],
    ['replacement', ['new']],
    ['empty', []],
    ['reordered', ['reply', 'user', 'old']],
    ['appended', ['old', 'user', 'reply', 'new']],
  ])('atomically replaces cached history (%s) without losing the draft or dispatching', async (_name, ids) => {
    const cache = await vi.importActual<typeof import('./chat-history-cache')>('./chat-history-cache')
    const loaded = (messageIds: string[]) => ({
      messages: messageIds.map((id) => ({ id: `https://alice.example/${id}`, role: 'assistant' as const, content: `cached ${id}` })),
      itemIdByUri: new Map(), makerByUri: new Map(), failedByUri: new Map(),
      cancelledUris: new Set<string>(), feedbackByUri: new Map(), createdAtByUri: new Map(), alternates: [],
    })
    const otherWebId = 'https://bob.example/profile/card#me'
    cache.writeChatHistoryCache(fakeSession.info.webId, 'chat-1', loaded(['old', 'user', 'reply']), 'thread-1')
    cache.writeChatHistoryCache(otherWebId, 'chat-1', loaded(['private']), 'thread-1')
    const otherBefore = cache.readChatHistoryCache(otherWebId, 'chat-1')
    readChatHistoryCacheMock.mockImplementation(cache.readChatHistoryCache as never)
    writeChatHistoryCacheMock.mockImplementation(cache.writeChatHistoryCache as never)
    let resolveLoad!: (value: unknown) => void
    backendLoadSpy.mockImplementationOnce(() => new Promise((resolve) => { resolveLoad = resolve }) as never)
    try {
      render(<ConversationSurface session={fakeSession} selectedThreadId="thread-1" selectedChatId="chat-1"
        pendingComposerDraft={null} onComposerDraftApplied={() => undefined} sendDisabled={false} />)
      await screen.findByText('cached reply')
      const composer = screen.getByLabelText('消息') as HTMLTextAreaElement
      fireEvent.change(composer, { target: { value: 'unsent draft' } })
      await act(async () => {
        resolveLoad({
          thread: { id: 'thread-1', status: { type: 'active' }, created_at: 0, updated_at: 0 },
          threadUri: 'https://alice.example/.data/chat/chat-1/index.ttl#thread-1',
          items: (ids as string[]).map((id, index) => ({
            uri: `https://alice.example/${id}`,
            item: { id, thread_id: 'thread-1', type: 'assistant_message',
              content: [{ type: 'output_text', text: `fresh ${id}` }], status: 'completed', created_at: index },
          })),
        })
      })
      await waitFor(() => expect(writeChatHistoryCacheMock).toHaveBeenCalledTimes(1))
      expect(screen.getByTestId('conversation-surface-host')).toBeInTheDocument()
      expect(screen.queryByText(/cached (old|user|reply)/)).not.toBeInTheDocument()
      for (const id of ids as string[]) expect(screen.getByText(`fresh ${id}`)).toBeInTheDocument()
      expect(composer.value).toBe('unsent draft')
      expect(screen.getByLabelText('消息')).toBe(composer)
      expect(cache.readChatHistoryCache(fakeSession.info.webId, 'chat-1')?.loaded.messages.map((message) => message.id) ?? [])
        .toEqual((ids as string[]).map((id) => `https://alice.example/${id}`))
      expect(cache.readChatHistoryCache(otherWebId, 'chat-1')).toEqual(otherBefore)
      expect(runRequests).toHaveLength(0)
      expect(backendLoadSpy).toHaveBeenCalledTimes(1)
    } finally {
      readChatHistoryCacheMock.mockImplementation(() => null)
      writeChatHistoryCacheMock.mockImplementation(() => undefined)
      localStorage.clear()
    }
  })

  it.each([
    ['same', ['old', 'user', 'reply']],
    ['short', ['old']],
    ['replacement', ['new']],
    ['empty', []],
    ['reordered', ['reply', 'user', 'old']],
    ['appended', ['old', 'user', 'reply', 'new']],
  ])('atomically imports immediate history (%s) without losing the draft or dispatching', async (_name, ids) => {
    const cache = await vi.importActual<typeof import('./chat-history-cache')>('./chat-history-cache')
    const loaded = (messageIds: string[]) => ({
      messages: messageIds.map((id) => ({ id: `https://alice.example/${id}`, role: 'assistant' as const, content: `cached ${id}` })),
      itemIdByUri: new Map(), makerByUri: new Map(), failedByUri: new Map(),
      cancelledUris: new Set<string>(), feedbackByUri: new Map(), createdAtByUri: new Map(), alternates: [],
    })
    const otherWebId = 'https://bob.example/profile/card#me'
    cache.writeChatHistoryCache(fakeSession.info.webId, 'chat-1', loaded(['old', 'user', 'reply']), 'thread-1')
    cache.writeChatHistoryCache(otherWebId, 'chat-1', loaded(['private']), 'thread-1')
    const otherBefore = cache.readChatHistoryCache(otherWebId, 'chat-1')
    readChatHistoryCacheMock.mockImplementation(cache.readChatHistoryCache as never)
    writeChatHistoryCacheMock.mockImplementation(cache.writeChatHistoryCache as never)
    let resolveLoad!: (value: unknown) => void
    backendLoadSpy.mockImplementationOnce(() => new Promise((resolve) => { resolveLoad = resolve }) as never)
    try {
      render(<ConversationSurface session={fakeSession} selectedThreadId="thread-1" selectedChatId="chat-1"
        pendingComposerDraft={null} onComposerDraftApplied={() => undefined} sendDisabled={false} />)
      await act(async () => {
        resolveLoad({
          thread: { id: 'thread-1', status: { type: 'active' }, created_at: 0, updated_at: 0 },
          threadUri: 'https://alice.example/.data/chat/chat-1/index.ttl#thread-1',
          items: (ids as string[]).map((id, index) => ({
            uri: `https://alice.example/${id}`,
            item: { id, thread_id: 'thread-1', type: 'assistant_message',
              content: [{ type: 'output_text', text: `fresh ${id}` }], status: 'completed', created_at: index },
          })),
        })
      })
      await waitFor(() => expect(writeChatHistoryCacheMock).toHaveBeenCalledTimes(1))
      expect(screen.getByTestId('conversation-surface-host')).toBeInTheDocument()
      expect(screen.queryByText(/cached (old|user|reply)/)).not.toBeInTheDocument()
      for (const id of ids as string[]) expect(screen.getByText(`fresh ${id}`)).toBeInTheDocument()
      expect(cache.readChatHistoryCache(fakeSession.info.webId, 'chat-1')?.loaded.messages.map((message) => message.id) ?? [])
        .toEqual((ids as string[]).map((id) => `https://alice.example/${id}`))
      expect(cache.readChatHistoryCache(otherWebId, 'chat-1')).toEqual(otherBefore)
      expect(runRequests).toHaveLength(0)
      expect(backendLoadSpy).toHaveBeenCalledTimes(1)
    } finally {
      readChatHistoryCacheMock.mockImplementation(() => null)
      writeChatHistoryCacheMock.mockImplementation(() => undefined)
      localStorage.clear()
    }
  })

  it('shows only the fully scoped host cache while latest is stalled', async () => {
    const { clearHostSessionMessagesCacheForTests, writeCachedHostSessionMessages } = await import('../../data/host-session-api')
    clearHostSessionMessagesCacheForTests()
    const key = JSON.stringify([fakeSession.info.webId, 'https://fixture.invalid/', 'device', 'codex', 'native', 'cache-fixture'])
    writeCachedHostSessionMessages(key, [{ key: 'scoped', role: 'assistant', content: 'cached phone reply', createdAt: '2026-01-01T00:00:00Z' }], null)
    const unscoped = { threadUri: 'thread-1', loaded: { messages: [{ id: 'wrong', role: 'assistant', content: 'unscoped reply' }],
      itemIdByUri: new Map(), makerByUri: new Map(), failedByUri: new Map(), cancelledUris: new Set(), feedbackByUri: new Map(), createdAtByUri: new Map(), alternates: [] } }
    readChatHistoryCacheMock.mockImplementation((() => unscoped) as never)
    const request = vi.fn(() => new Promise(() => undefined))
    const history = createHostHarnessConversation({ baseConversation: conversationBackend as never, session: fakeSession,
      threadId: 'thread-1', sessionKey: 'cache-fixture', deviceId: 'device', harnessId: 'codex', nativeSessionId: 'native', podBaseUrl: 'https://fixture.invalid/', gatewayOrigin: 'https://fixture.invalid',
      transportRouter: { request } as never, messagesPollIntervalMs: 0 })
    localRuntimeMock.isHostHarness = true
    localRuntimeMock.conversation = history as typeof conversationBackend
    localRuntimeMock.hostHistory = history
    const view = render(<ConversationSurface session={fakeSession} selectedThreadId="thread-1" selectedChatId="chat-1"
      pendingComposerDraft={null} onComposerDraftApplied={() => undefined} sendDisabled={false} />)
    try {
      expect(await screen.findByText('cached phone reply')).toBeInTheDocument()
      expect(screen.queryByText('unscoped reply')).not.toBeInTheDocument()
      expect(screen.getByText('正在确认最新消息…')).toBeInTheDocument()
      expect(runRequests).toHaveLength(0)
    } finally {
      view.unmount()
      localRuntimeMock.conversation = conversationBackend
      localRuntimeMock.hostHistory = null
      readChatHistoryCacheMock.mockImplementation(() => null)
      clearHostSessionMessagesCacheForTests()
    }
  })

  it('shows the latest host page and loads an earlier page only on upward user input', async () => {
    const { clearHostSessionMessagesCacheForTests } = await import('../../data/host-session-api')
    clearHostSessionMessagesCacheForTests()
    const makeMessages = (first: number, count: number) => Array.from({ length: count }, (_, n) => ({
      key: `message-${first + n}`, role: 'assistant', content: `reply ${first + n}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, first + n)).toISOString(),
    }))
    const request = vi.fn(async (_target, input) => {
      const isLatest = input.query.page === 'latest'
      const body = isLatest
        ? { messages: makeMessages(71, 50), pageInfo: { version: 1, oldestCursor: 'older-71', newestCursor: 'tail-120', hasOlder: true, hasNewer: false } }
        : { messages: makeMessages(21, 50), pageInfo: { version: 1, oldestCursor: 'older-21', newestCursor: 'older-70', hasOlder: false, hasNewer: false } }
      return { response: { status: 200, ok: true, body }, mode: 'relay', transportId: 'fixture' }
    })
    const history = createHostHarnessConversation({
      baseConversation: conversationBackend as never, session: fakeSession, threadId: 'thread-1', sessionKey: 'phone-fixture',
      podBaseUrl: 'https://fixture.invalid/', gatewayOrigin: 'https://fixture.invalid', transportRouter: { request } as never, messagesPollIntervalMs: 0,
    })
    localRuntimeMock.isHostHarness = true
    localRuntimeMock.conversation = history as typeof conversationBackend
    localRuntimeMock.hostHistory = history
    const view = render(<ConversationSurface session={fakeSession} selectedThreadId="thread-1" selectedChatId="chat-1"
      pendingComposerDraft={null} onComposerDraftApplied={() => undefined} sendDisabled={false} />)
    try {
      expect(await screen.findByText('reply 120')).toBeInTheDocument()
      expect(screen.getByText('reply 71')).toBeInTheDocument()
      expect(screen.queryByText('reply 70')).not.toBeInTheDocument()
      expect(request.mock.calls.filter(([, input]) => input.query.page === 'before')).toHaveLength(0)
      const viewport = screen.getByTestId('history-viewport')
      fireEvent.scroll(viewport)
      expect(request.mock.calls.filter(([, input]) => input.query.page === 'before')).toHaveLength(0)
      fireEvent.wheel(viewport, { deltaY: -40 })
      expect(await screen.findByText('reply 70')).toBeInTheDocument()
      expect(screen.getByText('reply 120')).toBeInTheDocument()
      expect(request.mock.calls.filter(([, input]) => input.query.page === 'before')).toHaveLength(1)
      expect(request.mock.calls.every(([, input]) => input.method === 'GET')).toBe(true)
      expect(runRequests).toHaveLength(0)
    } finally {
      view.unmount()
      localRuntimeMock.conversation = conversationBackend
      localRuntimeMock.hostHistory = null
      clearHostSessionMessagesCacheForTests()
    }
  })

  it('retries host history explicitly and keeps a rejected read visible without dispatching', async () => {
    localRuntimeMock.isHostHarness = true
    backendLoadSpy.mockRejectedValueOnce(new Error('initial history unavailable'))
    localRuntimeMock.refreshHostHistory.mockRejectedValueOnce(new Error('permission denied'))
    render(<ConversationSurface session={fakeSession} selectedThreadId="thread-1" selectedChatId="chat-1"
      pendingComposerDraft={null} onComposerDraftApplied={() => undefined} sendDisabled={false} />)
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: '重试', exact: true }))
    await waitFor(() => expect(localRuntimeMock.refreshHostHistory).toHaveBeenCalledTimes(1))
    expect(backendLoadSpy).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试', exact: true }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(localRuntimeMock.refreshHostHistory).toHaveBeenCalledTimes(2)
    expect(backendLoadSpy).toHaveBeenCalledTimes(2)
    expect(runRequests).toHaveLength(0)
  })

  it('ignores an old account refresh after the surface is replaced', async () => {
    const first = render(<ConversationSurface session={fakeSession} selectedThreadId="thread-1" selectedChatId="chat-1"
      pendingComposerDraft={null} onComposerDraftApplied={() => undefined} sendDisabled={false} />)
    await waitFor(() => expect(writeChatHistoryCacheMock).toHaveBeenCalledTimes(1))
    let resolveRead!: (value: unknown) => void
    backendLoadSpy.mockImplementationOnce(() => new Promise((resolve) => { resolveRead = resolve }) as never)
    let read!: Promise<void>
    act(() => { read = refreshSurfaceForTest() })
    first.unmount()
    const bob = { ...fakeSession, info: { ...fakeSession.info, webId: 'https://bob.example/profile/card#me' } } as Session
    render(<ConversationSurface session={bob} selectedThreadId="thread-1" selectedChatId="chat-1"
      pendingComposerDraft={null} onComposerDraftApplied={() => undefined} sendDisabled={false} />)
    await waitFor(() => expect(writeChatHistoryCacheMock).toHaveBeenCalledTimes(2))
    await act(async () => {
      resolveRead({ threadUri: 'https://alice.example/thread', items: [{ uri: 'https://alice.example/late', item: {
        id: 'late', thread_id: 'thread-1', type: 'assistant_message', status: 'completed', created_at: 1,
        content: [{ type: 'output_text', text: 'late Alice result' }],
      } }] })
      await read
    })
    expect(writeChatHistoryCacheMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('late Alice result')).not.toBeInTheDocument()
    expect(runRequests).toHaveLength(0)
  })

})
