import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockNavigate = vi.fn()
const mockUseInboxItems = vi.fn()
const mockSelectInboxItem = vi.fn()
const mockSetInboxFilter = vi.fn()
const { mockRefreshThreadItems, mockPrepareAttachmentForReuse } = vi.hoisted(() => ({
  mockRefreshThreadItems: vi.fn(async () => undefined),
  mockPrepareAttachmentForReuse: vi.fn(async (attachment: unknown) => attachment),
}))
const mockIsRuntimeSessionMode = vi.fn()
const mockUseRuntimeSession = vi.fn()
const mockResolveLocalWorkspaceUri = vi.fn(async () => 'linx://device-123/repo/linx')
const mockUseWorkspaceList = vi.fn()
const mockUseChatList = vi.fn()
const mockUseThreadList = vi.fn()
const mockRefetchMessages = vi.fn(async () => undefined)
const mockUseMessageList = vi.fn((_chatId?: string | null, _threadId?: string | null) => ({ data: [] as any[], refetch: mockRefetchMessages }))
const mockUseChatMessageRows = vi.fn((_chatId?: string | null) => mockUseMessageList().data ?? [])
const mockUseMessageIndex = vi.fn(() => ({ data: [] as any[], refetch: mockRefetchMessages }))
const mockUseDefaultSecretaryBootstrapSettling = vi.fn()
const mockChatRefetch = vi.fn()
const mockThreadRefetch = vi.fn()
const mockDatabaseRetry = vi.fn()
const mockUseSolidDatabase = vi.fn()
const mockClearMessageAnchor = vi.fn()
const mockRuntimeEventHandler = { current: null as ((event: unknown) => void) | null }
const mockRuntimeConnectionHandler = { current: null as ((state: unknown) => void) | null }
const mockUseRuntimeSessionEvents = vi.hoisted(() => vi.fn())
const mockSession = {
  info: { webId: 'https://alice.example/profile/card#me' as string | undefined },
  fetch: vi.fn() as ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) | undefined,
}

const storeState = {
  selectedChatId: 'chat-1',
  selectedThreadId: 'thread-1',
  messageAnchorId: null as string | null,
  selectThread: vi.fn(),
  selectChat: vi.fn(),
  requestInviteLinks: vi.fn(),
  clearMessageAnchor: mockClearMessageAnchor,
}

vi.mock('../features/host-sessions/host-harness-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/host-sessions/host-harness-catalog')>()
  return {
    ...actual,
    useHostSessionsCatalog: () => ({
      entries: [],
      isLoading: false,
      isError: false,
      isFetching: false,
      hasResolved: true,
      refetch: vi.fn(),
    }),
  }
})

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
}))

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({
    session: mockSession,
  }),
}))

vi.mock('@undefineds.co/models', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@undefineds.co/models')>()
  return {
    ...actual,
    resolveRowId: (row: { id?: string }) => row?.id ?? null,
  }
})

const mockResolveApproval = vi.fn().mockResolvedValue(undefined)
vi.mock('@/modules/inbox/collections', () => ({
  useInboxItems: (..._args: unknown[]) => mockUseInboxItems(),
  useResolveInboxApproval: () => ({ mutateAsync: mockResolveApproval, isPending: false }),
  useResolveInboxInputRequest: () => ({ mutateAsync: vi.fn().mockResolvedValue(undefined), isPending: false }),
}))

vi.mock('@/modules/inbox/store', () => ({
  useInboxStore: (selector: (state: unknown) => unknown) =>
    selector({
      selectedItemId: null,
      filter: 'all',
      selectItem: mockSelectInboxItem,
      setFilter: mockSetInboxFilter,
    }),
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => mockUseSolidDatabase(),
}))

vi.mock('../services/chatkit-local/fetch-handler', () => ({
  createLocalChatKitFetch: () => Object.assign(vi.fn(), {
    refreshThreadItems: mockRefreshThreadItems,
    loadAttachmentObjectUrl: vi.fn(),
    prepareAttachmentForReuse: mockPrepareAttachmentForReuse,
    saveArtifactVersion: vi.fn(),
    dispose: vi.fn(),
  }),
}))

vi.mock('../store', () => ({
  useChatStore: (selector: (state: unknown) => unknown) => selector(storeState),
}))

const mockMutations = {
  createThread: {
    isPending: false,
    mutate: vi.fn(),
  },
  ensureThreadWorkspace: {
    isPending: false,
    mutateAsync: vi.fn(),
  },
}

vi.mock('../collections', () => ({
  useChatInit: () => ({ isReady: true }),
  useChatList: () => mockUseChatList(),
  useThreadList: () => mockUseThreadList(),
  useMessageList: (chatId: string | null, threadId: string | null) => mockUseMessageList(chatId, threadId),
  useChatMessageRows: (chatId: string | null) => mockUseChatMessageRows(chatId),
  useMessageIndex: () => mockUseMessageIndex(),
  useWorkspaceList: () => mockUseWorkspaceList(),
  useChatMutations: () => mockMutations,
  useLinxDefaultSecretaryBootstrapSettling: () => mockUseDefaultSecretaryBootstrapSettling(),
  LINX_DEFAULT_SECRETARY: {
    chatId: '__secretary__/index.ttl#this',
    threadKey: '__default__',
    threadTitle: '默认话题',
  },
}))

vi.mock('../runtime-client', () => ({
  fetchRuntimeSessionLog: vi.fn(),
  isRuntimeSessionMode: () => mockIsRuntimeSessionMode(),
  resolveLocalContainer: (...args: unknown[]) => mockResolveLocalWorkspaceUri(...args),
  useRuntimeSession: () => mockUseRuntimeSession(),
  useRuntimeSessionEvents: (...args: [string | undefined, (event: unknown) => void, ...unknown[]]) => {
    mockUseRuntimeSessionEvents(...args)
    const [, handler] = args
    mockRuntimeEventHandler.current = handler
    mockRuntimeConnectionHandler.current = args[3] as ((state: unknown) => void) | null
  },
}))

vi.mock('./ChatListPane', () => ({
  ChatListPane: () => <div data-testid="compact-chat-list">Compact chat list</div>,
}))

vi.mock('../features/conversation/ConversationSurface', () => ({
  ConversationSurface: ({ sendDisabled, mergeChatThreads }: { sendDisabled: boolean; mergeChatThreads?: boolean }) => (
    <div
      data-testid="conversation-surface-stub"
      aria-disabled={sendDisabled}
      data-merge-chat-threads={String(mergeChatThreads ?? true)}
    />
  ),
}))

vi.mock('../features/conversation/welcome/WelcomeConversation', async () => {
  const { SecretaryWelcome } = await import('../ui/SecretaryWelcome')
  return {
    WelcomeConversation: ({ chatId: _chatId, ...props }: { chatId: string } & Record<string, unknown>) => (
      <SecretaryWelcome {...(props as React.ComponentProps<typeof SecretaryWelcome>)} />
    ),
    InlineWelcomeHost: ({ render, active = true }: { render: (welcome: unknown) => React.ReactNode; active?: boolean }) => (
      active
        ? <div data-testid="welcome-conversation-stub">{render({ content: () => null, onStarted: () => undefined })}</div>
        : <>{render(undefined)}</>
    ),
  }
})

import { ask, useAskLinx } from '@/lib/ask-linx'
import { useWorkbenchDialogs } from '../features/conversation/workbench-dialogs'
import { ChatContentPane, chatThreadRefsMatch, readActiveBranchSelections } from './ChatContentPane'

describe('chatThreadRefsMatch', () => {
  it('matches a selected fragment id to its resource-relative Pod row id', () => {
    expect(chatThreadRefsMatch('chat/example/index.ttl#thread-1', 'thread-1')).toBe(true)
    expect(chatThreadRefsMatch('chat/example/index.ttl#thread-2', 'thread-1')).toBe(false)
    expect(chatThreadRefsMatch('chat/one/index.ttl#thread-1', 'chat/two/index.ttl#thread-1')).toBe(false)
  })
})

describe('readActiveBranchSelections', () => {
  it('restores nested JSON literals returned by the Pod object decoder', () => {
    expect(readActiveBranchSelections({
      active_branch_by_parent: '{"user-1":"assistant-1"}',
    })).toEqual({ 'user-1': 'assistant-1' })
  })
})

describe('ChatContentPane', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    mockUseMessageList.mockReturnValue({ data: [], refetch: mockRefetchMessages })
    mockUseMessageIndex.mockReturnValue({ data: [], refetch: mockRefetchMessages })
    mockUseSolidDatabase.mockReturnValue({
      db: {},
      status: 'ready',
      error: null,
      retry: mockDatabaseRetry,
      scopeKey: 'account:alice',
    })
    mockIsRuntimeSessionMode.mockReturnValue(false)
    useWorkbenchDialogs.getState().close()
    mockUseWorkspaceList.mockReturnValue({
      data: [],
      isLoading: false,
    })
    mockUseChatList.mockReturnValue({
      data: [{ id: 'chat-1', title: 'Runtime Chat' }],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [{ id: 'thread-1', title: '默认话题' }],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })
    mockUseDefaultSecretaryBootstrapSettling.mockReturnValue(false)
    mockUseRuntimeSession.mockReturnValue({
      runtimeSession: null,
      refetch: vi.fn(),
      createSession: { isPending: false, mutateAsync: vi.fn() },
      startSession: { isPending: false, mutateAsync: vi.fn() },
      pauseSession: { isPending: false, mutateAsync: vi.fn() },
      resumeSession: { isPending: false, mutateAsync: vi.fn() },
      stopSession: { isPending: false, mutateAsync: vi.fn() },
    })
    mockUseInboxItems.mockReturnValue({
      data: [],
      isLoading: false,
    })
    mockMutations.ensureThreadWorkspace.mutateAsync.mockResolvedValue('https://alice.example/.data/workspaces/thread-1/')
    mockResolveLocalWorkspaceUri.mockResolvedValue('linx://device-123/repo/linx')
    storeState.messageAnchorId = null
    storeState.selectedChatId = 'chat-1'
    storeState.selectedThreadId = 'thread-1'
    mockSession.info.webId = 'https://alice.example/profile/card#me'
    mockSession.fetch = vi.fn()
    mockRuntimeEventHandler.current = null
    mockRuntimeConnectionHandler.current = null
    mockUseRuntimeSessionEvents.mockClear()
  })

  it('shows the existing chat list in compact content when no chat is selected', () => {
    storeState.selectedChatId = null
    storeState.selectedThreadId = null

    render(<ChatContentPane theme="light" compact />)

    expect(screen.getByTestId('compact-chat-list')).toBeInTheDocument()
    expect(screen.queryByText('选择或创建一个聊天')).not.toBeInTheDocument()
  })

  it('shows the empty prompt instead of the inline list on desktop when no chat is selected', () => {
    storeState.selectedChatId = null
    storeState.selectedThreadId = null

    render(<ChatContentPane theme="light" />)

    expect(screen.getByText('选择或创建一个聊天')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '和助手聊聊' })).toBeInTheDocument()
    expect(screen.queryByTestId('compact-chat-list')).not.toBeInTheDocument()
  })

  it('replaces a restored thread that does not belong to the selected chat', async () => {
    storeState.selectedThreadId = 'restored-thread'
    mockUseThreadList.mockReturnValue({
      data: [{ id: 'unrelated-empty-thread', title: '默认话题' }],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })

    render(<ChatContentPane theme="light" />)

    await waitFor(() => expect(storeState.selectThread).toHaveBeenCalledWith('unrelated-empty-thread'))
  })

  describe('welcome in the assistant topic', () => {
    const secretaryChatId = '__secretary__/index.ttl#this'
    const arrange = (messages: unknown[]) => {
      storeState.selectedChatId = secretaryChatId
      storeState.selectedThreadId = 'thread-1'
      mockUseChatList.mockReturnValue({
        data: [{ id: secretaryChatId, title: 'LinX 助手' }],
        isLoading: false,
        error: null,
        refetch: mockChatRefetch,
      })
      mockUseMessageList.mockReturnValue({ data: messages as any[], refetch: mockRefetchMessages })
    }

    it('shows the welcome when the default topic already exists but has no messages', () => {
      arrange([])
      render(<ChatContentPane theme="light" />)
      expect(screen.getByTestId('welcome-conversation-stub')).toBeTruthy()
      expect(screen.getByTestId('conversation-surface-stub')).toBeTruthy()
    })

    it('shows the welcome on the full conversation as soon as the default thread is selected, before the thread list has it', () => {
      arrange([])
      mockUseThreadList.mockReturnValue({ data: [], isLoading: false, error: null, refetch: mockThreadRefetch })
      render(<ChatContentPane theme="light" />)
      expect(screen.getByTestId('welcome-conversation-stub')).toBeTruthy()
      expect(screen.getByTestId('conversation-surface-stub')).toBeTruthy()
    })

    it('does not show the welcome once the topic has messages', () => {
      arrange([{ id: 'm1' }])
      render(<ChatContentPane theme="light" />)
      expect(screen.queryByTestId('welcome-conversation-stub')).toBeNull()
      expect(screen.getByTestId('conversation-surface-stub')).toBeTruthy()
    })
  })

  it('opens the LinX 助手 chat when something asks LinX (问 LinX)', () => {
    storeState.selectedChatId = 'someone-else'
    render(<ChatContentPane theme="light" />)
    expect(storeState.selectChat).not.toHaveBeenCalled()
    act(() => {
      useAskLinx.getState().listen()
      ask({ text: '关于这段' })
    })
    expect(storeState.selectChat).toHaveBeenCalledWith('__secretary__/index.ttl#this')
    useAskLinx.setState({ pending: null, listeners: 0 })
  })

  it('uses the chat workspace as a full-bleed operational surface', () => {
    render(<ChatContentPane theme="light" />)

    const workspace = screen.getByTestId('chat-workspace-surface')
    expect(workspace.className).not.toMatch(/rounded-|backdrop-blur|\bm-4\b/)
  })

  it('summarizes runtime activity and connection recovery without exposing raw errors', async () => {
    const refetch = vi.fn(async () => undefined)
    mockIsRuntimeSessionMode.mockReturnValue(true)
    mockUseRuntimeSession.mockReturnValue({
      runtimeSession: {
        id: 'runtime-1',
        threadId: 'thread-1',
        title: 'Runtime Chat',
        status: 'active',
        tool: 'codex',
        tokenUsage: 0,
        updatedAt: new Date().toISOString(),
      },
      refetch,
      createSession: { isPending: false, mutateAsync: vi.fn() },
      startSession: { isPending: false, mutateAsync: vi.fn() },
      pauseSession: { isPending: false, mutateAsync: vi.fn() },
      resumeSession: { isPending: false, mutateAsync: vi.fn() },
      stopSession: { isPending: false, mutateAsync: vi.fn() },
    })

    render(<ChatContentPane theme="light" />)
    expect(mockRuntimeEventHandler.current).not.toBeNull()

    act(() => mockRuntimeEventHandler.current?.({
      type: 'tool_call', ts: 1, threadId: 'runtime-1', name: 'workspace_search', requestId: 'request-1', arguments: {},
    }))
    expect(screen.getByText('正在搜索相关资料')).toBeInTheDocument()
    expect(screen.getByText('workspace_search')).toBeInTheDocument()

    act(() => mockRuntimeEventHandler.current?.({
      type: 'auth_required', ts: 2, threadId: 'runtime-1', method: 'browser',
    }))
    expect(screen.getByText('等待完成认证后继续')).toBeInTheDocument()

    act(() => mockRuntimeConnectionHandler.current?.('reconnecting'))
    expect(screen.getByRole('status')).toHaveTextContent('运行时连接已中断，正在自动恢复')

    act(() => mockRuntimeEventHandler.current?.({
      type: 'assistant_done', ts: 3, threadId: 'runtime-1', text: 'done',
    }))
    expect(screen.queryByText('等待完成认证后继续')).not.toBeInTheDocument()

    act(() => mockRuntimeEventHandler.current?.({
      type: 'error', ts: 4, threadId: 'runtime-1',
      message: 'findById requires a base-relative resource id. Use findByIri(resource, iri) for full IRIs.',
    }))
    expect(screen.getByText('LinX 初始化失败。请刷新页面；如果仍失败，请换一个空间重新登录。')).toBeInTheDocument()
    expect(screen.queryByText(/findById/)).not.toBeInTheDocument()
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1))
  })

  it('renders an interactive Secretary welcome while bootstrap is still pending', async () => {
    storeState.selectedChatId = '__secretary__/index.ttl#this'
    storeState.selectedThreadId = null
    mockUseChatList.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })
    mockUseDefaultSecretaryBootstrapSettling.mockReturnValue(true)

    render(<ChatContentPane theme="light" />)

    expect(screen.getByRole('heading', { name: '你好，我是 LinX 助手' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '给 LinX 助手发消息' })).toBeEnabled()
    fireEvent.change(screen.getByRole('textbox', { name: '给 LinX 助手发消息' }), { target: { value: '先写一点' } })
    expect(screen.getByRole('textbox', { name: '给 LinX 助手发消息' })).toHaveValue('先写一点')
    expect(screen.queryByText('正在准备话题...')).not.toBeInTheDocument()
    // The default thread is created eagerly so the full conversation can take over.
    await waitFor(() => expect(mockMutations.createThread.mutate).toHaveBeenCalledTimes(1))
  })

  it('creates the Secretary default thread after bootstrap settles even before the chat query returns', async () => {
    storeState.selectedChatId = '__secretary__/index.ttl#this'
    storeState.selectedThreadId = null
    mockUseChatList.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })
    mockUseDefaultSecretaryBootstrapSettling.mockReturnValue(false)

    render(<ChatContentPane theme="light" />)

    await waitFor(() => expect(mockMutations.createThread.mutate).toHaveBeenCalledTimes(1))
    expect(mockMutations.createThread.mutate).toHaveBeenCalledWith(
      {
        chatId: '__secretary__/index.ttl#this',
        title: '默认话题',
        threadId: '__default__',
      },
      expect.any(Object),
    )
  })

  it('shows forbidden query state and retries chat and thread reads', async () => {
    mockUseChatList.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: Object.assign(new Error('HTTP 403'), { status: 403 }),
      refetch: mockChatRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.getByText('无法读取当前空间中的聊天')).toBeInTheDocument()
    expect(screen.getByText(/没有读取这个空间的权限/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    await waitFor(() => {
      expect(mockChatRefetch).toHaveBeenCalledTimes(1)
      expect(mockThreadRefetch).toHaveBeenCalledTimes(1)
    })
    expect(mockMutations.createThread.mutate).not.toHaveBeenCalled()
  })

  it('shows timeout separately from forbidden and offers retry', () => {
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
      error: Object.assign(new Error('request timed out'), { name: 'TimeoutError' }),
      refetch: mockThreadRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.getByText('读取聊天超时')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    expect(screen.queryByText(/权限/)).not.toBeInTheDocument()
  })

  it('does not project loading after the chat query completes without a match', () => {
    mockUseChatList.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.getByText('找不到这个聊天')).toBeInTheDocument()
    expect(screen.queryByText('正在加载聊天')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    expect(mockMutations.createThread.mutate).not.toHaveBeenCalled()
  })

  it('projects not-found when no thread is selected and the completed chat query has no match', () => {
    storeState.selectedThreadId = null
    mockUseChatList.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.getByText('找不到这个聊天')).toBeInTheDocument()
    expect(screen.queryByText('正在加载聊天')).not.toBeInTheDocument()
    expect(mockMutations.createThread.mutate).not.toHaveBeenCalled()
  })

  it('keeps the cached conversation visible when a background query reports an error', () => {
    mockUseChatList.mockReturnValue({
      data: [{ id: 'chat-1', title: 'Cached Chat' }],
      isLoading: false,
      error: Object.assign(new Error('HTTP 403'), { status: 403 }),
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [{ id: 'thread-1', title: 'Cached Thread' }],
      isLoading: false,
      error: Object.assign(new Error('request timed out'), { name: 'TimeoutError' }),
      refetch: mockThreadRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.getByTestId('conversation-surface-stub')).toBeInTheDocument()
    expect(screen.getByText('聊天同步失败，当前显示缓存内容')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试同步' }))
    expect(mockChatRefetch).toHaveBeenCalledTimes(1)
    expect(mockThreadRefetch).toHaveBeenCalledTimes(1)
  })

  it('does not turn a staged Secretary welcome into a chat-sync failure banner', () => {
    storeState.selectedChatId = '__secretary__/index.ttl#this'
    storeState.selectedThreadId = null
    mockUseChatList.mockReturnValue({
      data: [{ id: '__secretary__/index.ttl#this', title: 'AI Secretary' }],
      isLoading: false,
      error: Object.assign(new Error('HTTP 403'), { status: 403 }),
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
      error: Object.assign(new Error('request timed out'), { name: 'TimeoutError' }),
      refetch: mockThreadRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.getByTestId('secretary-welcome')).toBeInTheDocument()
    expect(screen.queryByText('聊天同步失败，当前显示缓存内容')).not.toBeInTheDocument()
  })

  it('keeps cached content visible but disables sending while the database is invalid', () => {
    mockUseSolidDatabase.mockReturnValue({
      db: null,
      status: 'error',
      error: new Error('database unavailable'),
      retry: mockDatabaseRetry,
      scopeKey: 'account:alice',
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.getByTestId('conversation-surface-stub')).toBeInTheDocument()
    expect(screen.getByText('当前空间连接已失效')).toBeInTheDocument()
    expect(screen.getByTestId('conversation-surface-stub')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(screen.getByRole('button', { name: '重试连接' }))
    expect(mockDatabaseRetry).toHaveBeenCalledTimes(1)
  })

  it('keeps cached content read-only while the database is still reinitializing', () => {
    mockUseSolidDatabase.mockReturnValue({
      db: null,
      status: 'initializing',
      error: null,
      retry: mockDatabaseRetry,
      scopeKey: 'account:alice',
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.getByTestId('conversation-surface-stub')).toBeInTheDocument()
    expect(screen.getByText('正在恢复当前空间连接')).toBeInTheDocument()
    expect(screen.getByTestId('conversation-surface-stub')).toHaveAttribute('aria-disabled', 'true')
  })

  it('ignores a thread creation callback after the user switches chats', async () => {
    storeState.selectedChatId = '__secretary__/index.ttl#this'
    storeState.selectedThreadId = null
    mockUseChatList.mockReturnValue({
      data: [{ id: '__secretary__/index.ttl#this', title: 'AI Secretary' }],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })

    const view = render(<ChatContentPane theme="light" />)
    await waitFor(() => expect(mockMutations.createThread.mutate).toHaveBeenCalledTimes(1))
    const [, options] = mockMutations.createThread.mutate.mock.calls[0]

    storeState.selectedChatId = 'chat-2'
    mockUseChatList.mockReturnValue({
      data: [{ id: 'chat-2', title: 'Other Chat' }],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    view.rerender(<ChatContentPane theme="light" />)
    act(() => options.onSuccess({ id: 'stale-thread' }))

    expect(storeState.selectThread).not.toHaveBeenCalledWith('stale-thread')
  })

  it('offers a dedicated Secretary thread retry even when the draft is empty', async () => {
    storeState.selectedChatId = '__secretary__/index.ttl#this'
    storeState.selectedThreadId = null
    mockUseChatList.mockReturnValue({
      data: [{ id: '__secretary__/index.ttl#this', title: 'AI Secretary' }],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })

    render(<ChatContentPane theme="light" />)

    await waitFor(() => expect(mockMutations.createThread.mutate).toHaveBeenCalledTimes(1))
    const [, options] = mockMutations.createThread.mutate.mock.calls[0]
    act(() => options.onError(new Error('thread write failed')))

    expect(screen.getByRole('button', { name: '开始对话' })).toBeDisabled()
    fireEvent.click(await screen.findByRole('button', { name: '重试' }))

    await waitFor(() => expect(mockMutations.createThread.mutate).toHaveBeenCalledTimes(2))
  })

  it('restores the Secretary draft after a page remount for the same account and chat', async () => {
    storeState.selectedChatId = '__secretary__/index.ttl#this'
    storeState.selectedThreadId = null
    mockUseChatList.mockReturnValue({
      data: [{ id: '__secretary__/index.ttl#this', title: 'AI Secretary' }],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })

    const first = render(<ChatContentPane theme="light" />)
    fireEvent.change(screen.getByRole('textbox', { name: '给 LinX 助手发消息' }), {
      target: { value: '刷新后仍需保留的草稿' },
    })
    first.unmount()

    render(<ChatContentPane theme="light" />)

    await waitFor(() => expect(screen.getByRole('textbox', { name: '给 LinX 助手发消息' }))
      .toHaveValue('刷新后仍需保留的草稿'))
  })

  it('clears Secretary draft, pending handoff, and thread error when the account scope changes', async () => {
    storeState.selectedChatId = '__secretary__/index.ttl#this'
    storeState.selectedThreadId = null
    mockUseChatList.mockReturnValue({
      data: [{ id: '__secretary__/index.ttl#this', title: 'AI Secretary' }],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })

    const view = render(<ChatContentPane theme="light" />)
    fireEvent.click(screen.getByRole('button', { name: /整理今天的工作/ }))
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(mockMutations.createThread.mutate).toHaveBeenCalled())
    const [, options] = mockMutations.createThread.mutate.mock.calls[0]
    act(() => options.onError(new Error('old account thread failure')))
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()

    mockSession.info.webId = 'https://bob.example/profile/card#me'
    mockUseSolidDatabase.mockReturnValue({
      db: null,
      status: 'initializing',
      error: null,
      retry: mockDatabaseRetry,
      scopeKey: 'account:bob',
    })
    mockUseDefaultSecretaryBootstrapSettling.mockReturnValue(true)
    mockUseChatList.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
      refetch: mockChatRefetch,
    })
    view.rerender(<ChatContentPane theme="light" />)

    expect(screen.getByRole('textbox', { name: '给 LinX 助手发消息' })).toHaveValue('')
    expect(screen.getByRole('button', { name: '开始对话' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument()
    expect(screen.queryByText(/old account thread failure/)).not.toBeInTheDocument()
  })

  it('projects Solid database initialization errors and exposes database retry', () => {
    storeState.selectedThreadId = null
    mockUseSolidDatabase.mockReturnValue({
      db: null,
      status: 'error',
      error: new Error('database initialization failed'),
      retry: mockDatabaseRetry,
      scopeKey: 'account:alice',
    })
    mockUseChatList.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.getByText('无法读取聊天')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(mockDatabaseRetry).toHaveBeenCalledTimes(1)
  })

  it('shows login-required without treating it as a recoverable query failure', () => {
    mockSession.info.webId = undefined
    mockSession.fetch = undefined

    render(<ChatContentPane theme="light" />)

    expect(screen.getByText('登录未完成')).toBeInTheDocument()
    expect(screen.getByText('请先完成登录，再开始聊天。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument()
  })

  it('treats an authenticated 401 query failure as transient loading and auto-retries', async () => {
    mockUseChatList.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: Object.assign(new Error('Request failed'), { status: 401 }),
      refetch: mockChatRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.queryByText('登录未完成')).not.toBeInTheDocument()
    expect(screen.getByText('正在加载聊天')).toBeInTheDocument()
    await waitFor(() => expect(mockChatRefetch).toHaveBeenCalled(), { timeout: 1000 })
  })

  it('shows login-required only after the grace period when an authenticated 401 persists', async () => {
    mockUseChatList.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: Object.assign(new Error('Request failed'), { status: 401 }),
      refetch: mockChatRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.queryByText('登录未完成')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('登录未完成')).toBeInTheDocument(), { timeout: 4000 })
  }, 6000)

  it('creates a random-id initial thread and binds the default Pod workspace after bootstrap when no thread exists', async () => {
    storeState.selectedChatId = 'chat-1'
    storeState.selectedThreadId = null
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
    })
    mockUseDefaultSecretaryBootstrapSettling.mockReturnValue(false)

    render(<ChatContentPane theme="light" />)

    await waitFor(() => {
      expect(mockMutations.createThread.mutate).toHaveBeenCalled()
    })
    const [input] = mockMutations.createThread.mutate.mock.calls[0]
    expect(input).toEqual({
      chatId: 'chat-1',
      title: '默认话题',
    })
    expect(input).not.toHaveProperty('threadId')

    const [, options] = mockMutations.createThread.mutate.mock.calls[0]
    await act(async () => {
      options.onSuccess({ id: 'thread-1' })
    })

    expect(storeState.selectThread).toHaveBeenCalledWith('thread-1')
    expect(mockMutations.ensureThreadWorkspace.mutateAsync).toHaveBeenCalledWith({
      threadId: 'thread-1',
      title: '默认话题',
    })
  })

  it('rechecks the Pod before creating a thread from an empty hydrated cache', async () => {
    storeState.selectedThreadId = 'persisted-thread'
    const refetch = vi.fn(async () => [{ id: 'persisted-thread', title: '已有话题' }])
    mockUseThreadList.mockReturnValue({ data: [], isLoading: false, refetch })

    render(<ChatContentPane theme="light" />)

    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(storeState.selectThread).toHaveBeenCalledWith('persisted-thread'))
    expect(mockMutations.createThread.mutate).not.toHaveBeenCalled()
  })

  it('does not create a new empty thread when the restoration lookup fails', async () => {
    const refetch = vi.fn(async () => { throw new Error('恢复话题超时') })
    mockUseThreadList.mockReturnValue({ data: [], isLoading: false, refetch })

    render(<ChatContentPane theme="light" />)

    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1))
    expect(mockMutations.createThread.mutate).not.toHaveBeenCalled()
  })

  it('shows a recoverable error after initial thread creation fails', async () => {
    storeState.selectedChatId = 'chat-1'
    storeState.selectedThreadId = null
    mockUseThreadList.mockReturnValue({
      data: [],
      isLoading: false,
    })
    mockUseDefaultSecretaryBootstrapSettling.mockReturnValue(false)

    render(<ChatContentPane theme="light" />)

    await waitFor(() => {
      expect(mockMutations.createThread.mutate).toHaveBeenCalledTimes(1)
    })
    const [, options] = mockMutations.createThread.mutate.mock.calls[0]

    act(() => {
      options.onError(new Error('network down'))
    })

    expect(await screen.findByText('聊天暂时无法准备')).toBeInTheDocument()
    expect(screen.getByText(/network down/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    await waitFor(() => expect(mockMutations.createThread.mutate).toHaveBeenCalledTimes(2))
  })

  it('keeps the chat quiet when runtime mode is on and no runtime session exists', () => {
    mockIsRuntimeSessionMode.mockReturnValue(true)
    mockUseWorkspaceList.mockReturnValue({
      data: [{
        id: 'ws-1',
        title: 'Pod Workspace',
        workspaceType: 'pod',
        kind: 'folder',
        rootUri: 'https://alice.example/.data/workspaces/ws-1/',
        repoRootUri: null,
        baseRef: 'origin/main',
        branch: 'main',
      }],
      isLoading: false,
    })
    mockUseThreadList.mockReturnValue({
      data: [{
        id: 'chat/chat-1/index.ttl#thread-1',
        title: '默认话题',
        workspace: 'https://alice.example/.data/workspaces/ws-1/',
      }],
      isLoading: false,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.queryByText('当前聊天已绑定空间文件夹')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /创建运行时会话/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('creates a Pod-container runtime session from the bound workspace without requiring a local repo path', async () => {
    const createSession = vi.fn(async () => ({ id: 'runtime-pod-1' }))
    const startSession = vi.fn(async () => ({ id: 'runtime-pod-1', status: 'active' }))
    const refetch = vi.fn()
    mockIsRuntimeSessionMode.mockReturnValue(true)
    mockUseRuntimeSession.mockReturnValue({
      runtimeSession: null,
      refetch,
      createSession: { isPending: false, mutateAsync: createSession },
      startSession: { isPending: false, mutateAsync: startSession },
      pauseSession: { isPending: false, mutateAsync: vi.fn() },
      resumeSession: { isPending: false, mutateAsync: vi.fn() },
      stopSession: { isPending: false, mutateAsync: vi.fn() },
    })
    mockUseWorkspaceList.mockReturnValue({
      data: [{
        id: 'ws-1',
        title: 'Pod Workspace',
        workspaceType: 'pod',
        kind: 'folder',
        rootUri: 'https://alice.example/.data/workspaces/ws-1/',
      }],
      isLoading: false,
    })
    mockUseThreadList.mockReturnValue({
      data: [{
        id: 'thread-1',
        title: '默认话题',
        workspace: 'https://alice.example/.data/workspaces/ws-1/',
      }],
      isLoading: false,
    })

    render(<ChatContentPane theme="light" />)

    act(() => useWorkbenchDialogs.getState().open('runtime-session'))
    fireEvent.click(screen.getByRole('button', { name: '创建并启动' }))

    await waitFor(() => {
      expect(createSession).toHaveBeenCalledWith({
        threadId: 'thread-1',
        container: 'https://alice.example/.data/workspaces/ws-1/',
        workspaceKind: 'pod-container',
        title: '默认话题',
        tool: 'codex',
        baseRef: 'HEAD',
        branch: undefined,
      })
    })
    expect(startSession).toHaveBeenCalledWith('runtime-pod-1')
    expect(refetch).toHaveBeenCalled()
    expect(mockResolveLocalWorkspaceUri).not.toHaveBeenCalled()
    expect(mockMutations.ensureThreadWorkspace.mutateAsync).not.toHaveBeenCalled()
  })

  it('does not expose internal runtime event errors', () => {
    mockIsRuntimeSessionMode.mockReturnValue(true)
    mockUseRuntimeSession.mockReturnValue({
      runtimeSession: { id: 'runtime-1', status: 'active' },
      refetch: vi.fn(),
      createSession: { isPending: false, mutateAsync: vi.fn() },
      startSession: { isPending: false, mutateAsync: vi.fn() },
      pauseSession: { isPending: false, mutateAsync: vi.fn() },
      resumeSession: { isPending: false, mutateAsync: vi.fn() },
      stopSession: { isPending: false, mutateAsync: vi.fn() },
    })

    render(<ChatContentPane theme="light" />)

    act(() => {
      mockRuntimeEventHandler.current?.({
        type: 'error',
        message: 'Failed to create Pod container https://node.example/alice/agents/__secretary__/: HTTP 403',
      })
    })

    expect(screen.getByText('这个账号还不能写入当前空间。请换一个空间；如果这是你的本机空间，请先完成空间创建。')).toBeInTheDocument()
    expect(screen.queryByText(/HTTP 403|node\.example|__secretary__|Pod container/i)).not.toBeInTheDocument()
  })

  it('shows runtime tools as a restrained activity summary with optional technical detail', () => {
    mockIsRuntimeSessionMode.mockReturnValue(true)
    mockUseRuntimeSession.mockReturnValue({
      runtimeSession: { id: 'runtime-1', status: 'active', title: '默认话题', tool: 'codex' },
      refetch: vi.fn(),
      createSession: { isPending: false, mutateAsync: vi.fn() },
      startSession: { isPending: false, mutateAsync: vi.fn() },
      pauseSession: { isPending: false, mutateAsync: vi.fn() },
      resumeSession: { isPending: false, mutateAsync: vi.fn() },
      stopSession: { isPending: false, mutateAsync: vi.fn() },
    })

    render(<ChatContentPane theme="light" />)

    act(() => {
      mockRuntimeEventHandler.current?.({
        type: 'tool_call',
        name: 'write_file',
        arguments: '{"path":"secret.txt"}',
      })
    })

    expect(screen.getByText('等待确认工作区变更')).toBeInTheDocument()
    expect(screen.getByText('write_file')).toBeInTheDocument()
    expect(screen.queryByText(/secret\.txt/)).not.toBeInTheDocument()
  })

  it('keeps the runtime event handler stable across unrelated rerenders', () => {
    const refetch = vi.fn()
    mockIsRuntimeSessionMode.mockReturnValue(true)
    mockUseRuntimeSession.mockImplementation(() => ({
      runtimeSession: { id: 'runtime-1', status: 'active', title: '默认话题', tool: 'codex' },
      refetch,
      createSession: { isPending: false, mutateAsync: vi.fn() },
      startSession: { isPending: false, mutateAsync: vi.fn() },
      pauseSession: { isPending: false, mutateAsync: vi.fn() },
      resumeSession: { isPending: false, mutateAsync: vi.fn() },
      stopSession: { isPending: false, mutateAsync: vi.fn() },
    }))

    const { rerender } = render(<ChatContentPane theme="light" />)
    const initialHandler = mockUseRuntimeSessionEvents.mock.calls.at(-1)?.[1]

    rerender(<ChatContentPane theme="dark" />)

    expect(mockUseRuntimeSessionEvents.mock.calls.at(-1)?.[1]).toBe(initialHandler)
  })

  it('shows a clean empty state on desktop for a multi-session worker chat without a second list column or message queries', () => {
    storeState.selectedChatId = 'hch_worker'
    storeState.selectedThreadId = null
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'hch_worker',
        title: 'Worker Surface',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker' } } },
      }],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [
        { id: 'hs_1', title: 'Session One', metadata: { protocols: { hostHarness: { status: 'active', cwd: '/repo/one', updatedAt: '2026-12-28T06:00:00.000Z' } } } },
        { id: 'hs_2', title: 'Session Two', metadata: { protocols: { hostHarness: { status: 'completed', cwd: '/repo/two', updatedAt: '2026-12-27T06:00:00.000Z' } } } },
      ],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.getByText('选择一个会话')).toBeInTheDocument()
    expect(screen.queryByTestId('host-session-list-view')).not.toBeInTheDocument()
    expect(screen.queryByTestId('compact-chat-list')).not.toBeInTheDocument()
    expect(screen.queryByTestId('conversation-surface-stub')).not.toBeInTheDocument()
    expect(storeState.selectThread).not.toHaveBeenCalled()
    expect(mockMutations.createThread.mutate).not.toHaveBeenCalled()
    expect(mockUseMessageList).toHaveBeenCalledWith(null, null)
    expect(mockUseChatMessageRows).toHaveBeenCalledWith(null)
  })

  it('delegates Level 2 session browsing to ChatListPane on compact viewports with zero message queries', () => {
    storeState.selectedChatId = 'hch_worker'
    storeState.selectedThreadId = null
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'hch_worker',
        title: 'Worker Surface',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker' } } },
      }],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [
        { id: 'hs_1', title: 'Session One', metadata: { protocols: { hostHarness: { status: 'active', cwd: '/repo/one' } } } },
      ],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })

    render(<ChatContentPane theme="light" compact />)

    expect(screen.getByTestId('compact-chat-list')).toBeInTheDocument()
    expect(screen.queryByText('选择一个会话')).not.toBeInTheDocument()
    expect(screen.queryByTestId('conversation-surface-stub')).not.toBeInTheDocument()
    expect(mockUseMessageList).toHaveBeenCalledWith(null, null)
    expect(mockUseChatMessageRows).toHaveBeenCalledWith(null)
  })

  it('disables thread merging without stacking a duplicate header bar when a worker session is selected', () => {
    storeState.selectedChatId = 'hch_worker'
    storeState.selectedThreadId = 'hs_1'
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'hch_worker',
        title: 'Worker Surface',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker' } } },
      }],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [
        { id: 'hs_1', title: 'Session One', metadata: { protocols: { hostHarness: { cwd: '/repo/one', gitBranch: 'main' } } } },
        { id: 'hs_2', title: 'Session Two', metadata: { protocols: { hostHarness: { cwd: '/repo/two' } } } },
      ],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.queryByTestId('host-session-header-bar')).not.toBeInTheDocument()
    expect(screen.getByTestId('conversation-surface-stub')).toHaveAttribute('data-merge-chat-threads', 'false')
  })

  it('shows solo owner group invite CTA bar and opens invite links on tap', () => {
    storeState.selectedChatId = 'matrix-solo/index.ttl#this'
    storeState.selectedThreadId = 'thread-1'
    storeState.requestInviteLinks.mockClear()
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'matrix-solo/index.ttl#this',
        title: '新建邀请群',
        participants: ['https://alice.example/profile/card#me'],
        metadata: {
          protocol: 'matrix',
          roomId: '!solo:pod.example',
          memberRoles: {
            'https://alice.example/profile/card#me': 'owner',
          },
        },
      }],
      isLoading: false,
      error: null,
      refetch: mockChatRefetch,
    })
    mockUseThreadList.mockReturnValue({
      data: [{ id: 'thread-1', title: '默认话题' }],
      isLoading: false,
      error: null,
      refetch: mockThreadRefetch,
    })

    render(<ChatContentPane theme="light" />)

    expect(screen.getByTestId('solo-group-invite-cta')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '邀请进群' }))
    expect(storeState.requestInviteLinks).toHaveBeenCalledTimes(1)
  })

})
