import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import linxLogoUrl from '@/assets/linx-logo.png'
import { ChatListPane } from './ChatListPane'
import { projectChatListEntry, type ChatListEntrySource } from '../domain/chat-list-model'

const mockNavigate = vi.fn()
const mockShowSectionList = vi.fn()
const mockSelectSection = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
}))

vi.mock('@/modules/settings/store', () => ({
  useSettingsStore: {
    getState: () => ({
      showSectionList: mockShowSectionList,
      selectSection: mockSelectSection,
    }),
  },
}))

const mockFavoriteState = vi.hoisted(() => ({
  rows: [] as Array<{ sourceModule?: string; sourceId?: string; snapshotMeta?: unknown }>,
  onStarredChange: vi.fn(async () => undefined),
}))
vi.mock('@/modules/favorites/collections', () => ({
  favoriteHooks: { onStarredChange: mockFavoriteState.onStarredChange },
  useFavoriteList: () => ({ data: mockFavoriteState.rows }),
}))

const mockCatalogEntries = vi.hoisted(() => ({
  entries: [] as Array<Record<string, unknown>>,
  harnesses: undefined as Array<{ harnessId: string; harnessName: string; supportsCreate: boolean }> | undefined,
}))
const mockUseChatStore = vi.fn()
vi.mock('../features/host-sessions/host-harness-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/host-sessions/host-harness-catalog')>()
  const entriesForChat = () => mockCatalogEntries.entries
  const addDiscovered = () => false
  const isDiscoveredForChat = () => false
  return {
    ...actual,
    useHostSessionsCatalog: () => ({
      entries: mockCatalogEntries.entries,
      entriesForChat,
      addDiscovered,
      isDiscoveredForChat,
      ...(mockCatalogEntries.harnesses !== undefined ? { harnesses: mockCatalogEntries.harnesses } : {}),
      isLoading: false,
      isError: false,
      isFetching: false,
      hasResolved: true,
      refetch: vi.fn(),
    }),
  }
})

vi.mock('../store', () => ({
  useChatStore: (selector: (state: unknown) => unknown) => mockUseChatStore(selector),
}))

const mutations = {
  updateChat: { mutateAsync: vi.fn(), isPending: false },
  deleteChat: { mutateAsync: vi.fn(), isPending: false },
  toggleThreadStar: { mutateAsync: vi.fn(), isPending: false },
}
const mockUseChatList = vi.fn(() => ({ data: [] as any[], isLoading: false, error: null, refetch: vi.fn() }))
const mockUseThreadIndex = vi.fn(() => ({ data: [] as any[], isLoading: false, error: null, refetch: vi.fn() }))
const mockUseThreadList = vi.fn(() => ({ data: [] as any[], isLoading: false, error: null, refetch: vi.fn() }))
vi.mock('../collections', () => ({
  LINX_DEFAULT_SECRETARY: { chatId: '__secretary__/index.ttl#this', title: 'LinX 助手' },
  isLinxDefaultSecretaryChat: (chat: { id?: string; title?: string } | null | undefined) => (
    chat?.id === '__secretary__/index.ttl#this' || chat?.title === 'AI Secretary'
  ),
  useChatList: () => mockUseChatList(),
  useThreadIndex: () => mockUseThreadIndex(),
  useThreadList: () => mockUseThreadList(),
  useChatMutations: () => mutations,
  useChatInit: () => ({ db: null, isReady: true }),
  chatOps: { getThreads: () => [{}, {}] },
}))

const listState = {
  entries: [] as ReturnType<typeof projectChatListEntry>[],
  isLoading: false,
  isError: false,
  isForbidden: false,
  refetch: vi.fn(),
}
vi.mock('../features/list/useChatListEntries', () => ({ useChatListEntries: () => listState }))

vi.mock('../features/search/GlobalSearchResults', () => ({
  GlobalSearchResults: ({ query }: { query: string }) => <div data-testid="global-search-results">{query}</div>,
}))
vi.mock('./AddChatDialog', () => ({ AddChatDialog: () => null }))
vi.mock('@/modules/contacts/features/picker/ContactPickerDialog', () => ({
  ContactPickerDialog: ({ open }: { open: boolean }) => (open ? <div role="dialog" aria-label="找人聊天" /> : null),
}))
const online = { value: true }
vi.mock('@/lib/use-browser-online', () => ({ useBrowserOnline: () => online.value }))
const mockToast = vi.fn()
vi.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }))

function entry(overrides: Partial<ChatListEntrySource> & { id: string; title: string }) {
  return projectChatListEntry({
    kind: 'person',
    starred: false,
    muted: false,
    unreadCount: 0,
    isProtected: false,
    ...overrides,
  })
}

const selectChat = vi.fn()
const selectThread = vi.fn()
const openAddDialog = vi.fn()
function storeState(overrides = {}) {
  return {
    search: '',
    setSearch: vi.fn(),
    searchRequest: 0,
    selectedChatId: null,
    selectedThreadId: null,
    selectChat,
    selectThread,
    openAddDialog,
    ...overrides,
  }
}

describe('ChatListPane', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    mockFavoriteState.rows = []
    mockFavoriteState.onStarredChange.mockResolvedValue(undefined)
    mockCatalogEntries.entries = []
    mockCatalogEntries.harnesses = undefined
    online.value = true
    Object.assign(listState, { entries: [], isLoading: false, isError: false, isForbidden: false })
    mockUseChatList.mockReturnValue({ data: [], isLoading: false, error: null, refetch: vi.fn() })
    mockUseThreadIndex.mockReturnValue({ data: [], isLoading: false, error: null, refetch: vi.fn() })
    mockUseThreadList.mockReturnValue({ data: [], isLoading: false, error: null, refetch: vi.fn() })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector(storeState()))
  })

  it('uses the 48px list head and shows one flat row per identity', () => {
    listState.entries = [
      entry({ id: 'a', title: 'LinX 助手', kind: 'assistant', isProtected: true, preview: '你好' }),
      entry({ id: 'b', title: '周禾', preview: '收到', unreadCount: 3 }),
    ]
    render(<ChatListPane theme="light" />)
    expect(screen.getByTestId('chat-list-header')).toHaveClass('h-12')
    expect(screen.getAllByTestId('chat-list-item')).toHaveLength(2)
    expect(screen.getByText('收到')).toBeInTheDocument()
    expect(screen.getByLabelText('3 条未读')).toBeInTheDocument()
  })

  it('opens a chat from the keyboard', () => {
    listState.entries = [entry({ id: 'k', title: 'Keyboard Chat' })]
    render(<ChatListPane theme="light" />)
    const option = screen.getByRole('option', { name: 'Keyboard Chat' })
    fireEvent.keyDown(option, { key: 'Enter' })
    expect(selectChat).toHaveBeenCalledWith('k')
  })

  it('shows the state that needs you in the preview, without a topic name', () => {
    listState.entries = [entry({
      id: 'a', title: 'LinX 助手', kind: 'assistant',
      headlineTopic: { title: '每周排班提醒', status: { kind: 'decision', label: '等你决定', needsYou: true } },
    })]
    render(<ChatListPane theme="light" />)
    expect(screen.getByText('等你决定')).toBeInTheDocument()
    expect(screen.queryByText(/每周排班提醒/)).not.toBeInTheDocument()
  })

  it('filters to unread chats from the unified trailing ⋯ menu', async () => {
    listState.entries = [
      entry({ id: 'a', title: '有未读', unreadCount: 1 }),
      entry({ id: 'b', title: '已读' }),
    ]
    render(<ChatListPane theme="light" />)
    const addButton = screen.getByRole('button', { name: '新建聊天' })
    const moreButton = screen.getByRole('button', { name: '筛选对话' })
    // Order: + then ⋯ (unified ListPaneShell frame).
    expect(addButton.compareDocumentPosition(moreButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.pointerDown(moreButton, { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: '只看未读' }))
    expect(screen.queryByText('已读')).not.toBeInTheDocument()
    expect(screen.getByText('有未读')).toBeInTheDocument()

    const activeMore = screen.getByRole('button', { name: '筛选对话（只看未读）' })
    fireEvent.pointerDown(activeMore, { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: '只看未读' }))
    expect(screen.getByRole('button', { name: '筛选对话' })).toBeInTheDocument()
    expect(screen.getByText('已读')).toBeInTheDocument()
  })

  it('toggles hiding worker chats from the unified ⋯ menu using hideableAsWorker only', async () => {
    listState.entries = [
      entry({ id: 'worker-row', title: '子任务执行器', hideableAsWorker: true }),
      entry({ id: 'worker-named-regular', title: 'worker 讨论组', hideableAsWorker: false }),
    ]
    render(<ChatListPane theme="light" />)
    expect(screen.getByText('子任务执行器')).toBeInTheDocument()
    expect(screen.getByText('worker 讨论组')).toBeInTheDocument()

    fireEvent.pointerDown(screen.getByRole('button', { name: '筛选对话' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: '隐藏后台助手' }))
    expect(screen.queryByText('子任务执行器')).not.toBeInTheDocument()
    expect(screen.getByText('worker 讨论组')).toBeInTheDocument()

    const activeMore = screen.getByRole('button', { name: '筛选对话（已隐藏后台助手）' })
    fireEvent.pointerDown(activeMore, { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: '显示后台助手' }))
    expect(screen.getByRole('button', { name: '筛选对话' })).toBeInTheDocument()
    expect(screen.getByText('子任务执行器')).toBeInTheDocument()
  })

  it('shows a clear empty state when all visible entries are hidden workers', async () => {
    listState.entries = [
      entry({ id: 'w1', title: 'Worker 1', hideableAsWorker: true }),
    ]
    render(<ChatListPane theme="light" />)
    fireEvent.pointerDown(screen.getByRole('button', { name: '筛选对话' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: '隐藏后台助手' }))
    expect(screen.getByText('暂时没有其他对话')).toBeInTheDocument()
  })

  it('combines mobile filters into a labeled menu and mounts compactNavigation inside the single header', async () => {
    listState.entries = [
      entry({ id: 'w1', title: '子任务执行器', hideableAsWorker: true }),
      entry({ id: 'u1', title: '周禾', unreadCount: 2 }),
    ]
    render(
      <ChatListPane
        theme="light"
        compact
        compactNavigation={<button type="button" aria-label="收件箱">铃铛</button>}
      />,
    )

    expect(screen.getByTestId('chat-list-header')).toContainElement(screen.getByRole('button', { name: '收件箱' }))
    const searchInput = screen.getByRole('textbox', { name: '搜索' })
    expect(searchInput.className).toContain('pr-8')
    expect(searchInput.className).toContain('sm:pr-14')

    const filterTrigger = screen.getByRole('button', { name: '筛选对话' })
    fireEvent.pointerDown(filterTrigger, { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: '隐藏后台助手' }))
    expect(screen.queryByText('子任务执行器')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '筛选对话（已隐藏后台助手）' })).toBeInTheDocument()

    fireEvent.pointerDown(screen.getByRole('button', { name: '筛选对话（已隐藏后台助手）' }), { button: 0, ctrlKey: false })
    expect(await screen.findByRole('menuitem', { name: '显示后台助手' })).toBeInTheDocument()
  })

  it('offers only 找人聊天 and 发起群聊 (no 新的 AI 工作) from the + menu', async () => {
    render(<ChatListPane theme="light" />)
    fireEvent.pointerDown(screen.getByTitle('新建聊天'), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText('发起群聊'))
    expect(openAddDialog).toHaveBeenCalledWith('group')
    fireEvent.pointerDown(screen.getByTitle('新建聊天'), { button: 0, ctrlKey: false })
    expect(await screen.findByText('找人聊天')).toBeInTheDocument()
    expect(screen.queryByText('新的 AI 工作')).not.toBeInTheDocument()
    fireEvent.click(await screen.findByText('找人聊天'))
    expect(await screen.findByRole('dialog', { name: '找人聊天' })).toBeInTheDocument()
  })

  it('says when it shows old content offline, failed, or not allowed', () => {
    online.value = false
    const { rerender } = render(<ChatListPane theme="light" />)
    expect(screen.getByText('网络不可用，显示的是上次的内容')).toBeInTheDocument()
    online.value = true
    listState.isError = true
    rerender(<ChatListPane theme="light" />)
    fireEvent.click(screen.getByText('重试'))
    expect(listState.refetch).toHaveBeenCalled()
    listState.isForbidden = true
    rerender(<ChatListPane theme="light" />)
    expect(screen.getByText('没有权限读取你的对话，请到设置里检查空间授权')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '打开设置' }))
    expect(mockSelectSection).toHaveBeenCalledWith('space')
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/$microAppId', params: { microAppId: 'settings' } })
  })

  it('shows loading and empty states', () => {
    listState.isLoading = true
    const { rerender } = render(<ChatListPane theme="light" />)
    expect(screen.getByText('正在加载...')).toBeInTheDocument()
    listState.isLoading = false
    rerender(<ChatListPane theme="light" />)
    expect(screen.getByText('还没有会话')).toBeInTheDocument()
  })

  it('shows search results while a search is typed', () => {
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector(storeState({ search: 'alice' })))
    render(<ChatListPane theme="light" />)
    return waitFor(() => expect(screen.getByTestId('global-search-results')).toHaveTextContent('alice'))
  })

  it('confirms deletion in a dialog and never offers it for LinX 助手', async () => {
    listState.entries = [
      entry({ id: 'a', title: 'LinX 助手', kind: 'assistant', isProtected: true }),
      entry({ id: 'b', title: '周禾' }),
    ]
    mutations.deleteChat.mutateAsync.mockResolvedValue(undefined)
    render(<ChatListPane theme="light" />)

    fireEvent.contextMenu(screen.getByRole('option', { name: 'LinX 助手' }))
    await screen.findByText('标为未读')
    expect(screen.queryByText('删除会话…')).not.toBeInTheDocument()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

    fireEvent.contextMenu(screen.getByRole('option', { name: '周禾' }))
    fireEvent.click(await screen.findByText('删除会话…'))
    expect(await screen.findByText('删除和周禾的会话？')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    await waitFor(() => expect(mutations.deleteChat.mutateAsync).toHaveBeenCalledWith('b'))
  })

  it('stars and mutes from the right-click menu', async () => {
    listState.entries = [entry({ id: 'b', title: '周禾' })]
    mutations.updateChat.mutateAsync.mockResolvedValue(undefined)
    render(<ChatListPane theme="light" />)
    fireEvent.contextMenu(screen.getByRole('option', { name: '周禾' }))
    fireEvent.click(await screen.findByText('收藏'))
    await waitFor(() => expect(mutations.updateChat.mutateAsync).toHaveBeenCalledWith({ id: 'b', starred: true }))
  })

  it('resets selected thread when opening a multi-session worker chat', () => {
    listState.entries = [entry({ id: 'hch_worker', title: 'Worker Surface', kind: 'assistant', isMultiSessionWorker: true })]
    render(<ChatListPane theme="light" />)
    fireEvent.click(screen.getByRole('option', { name: 'Worker Surface' }))
    expect(selectChat).toHaveBeenCalledWith('hch_worker', { resetThread: true })
  })

  it('resets selected thread when opening a legacy cached unprotected assistant without isMultiSessionWorker', () => {
    const legacyAssistant = entry({ id: 'legacy_assistant', title: 'Legacy Assistant', kind: 'assistant', isProtected: false })
    expect(legacyAssistant.isMultiSessionWorker).toBeUndefined()
    listState.entries = [legacyAssistant]
    render(<ChatListPane theme="light" />)
    fireEvent.click(screen.getByRole('option', { name: 'Legacy Assistant' }))
    expect(selectChat).toHaveBeenCalledWith('legacy_assistant', { resetThread: true })
  })

  it('keeps lastThreadByChat when opening a live unprotected 1:1 assistant projected with isMultiSessionWorker: false', () => {
    const regularAssistant = entry({
      id: 'regular_assistant',
      title: 'Regular Assistant',
      kind: 'assistant',
      isProtected: false,
      isMultiSessionWorker: false,
    })
    expect(regularAssistant.isMultiSessionWorker).toBe(false)
    listState.entries = [regularAssistant]
    render(<ChatListPane theme="light" />)
    fireEvent.click(screen.getByRole('option', { name: 'Regular Assistant' }))
    expect(selectChat).toHaveBeenCalledWith('regular_assistant')
  })

  it('resets selected thread when live chat or thread metadata identifies a multi-session worker', () => {
    const cachedAsNonWorker = {
      ...entry({ id: 'live_worker', title: 'Live Worker', kind: 'assistant', isProtected: false }),
      isMultiSessionWorker: false,
    }
    listState.entries = [cachedAsNonWorker]
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'live_worker',
        title: 'Live Worker',
        metadata: { source: 'host-harness', surfaceRole: 'worker' },
      }],
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    })
    render(<ChatListPane theme="light" />)
    fireEvent.click(screen.getByRole('option', { name: 'Live Worker' }))
    expect(selectChat).toHaveBeenCalledWith('live_worker', { resetThread: true })
  })

  it('keeps LinX 助手 sticky outside ScrollArea with pinned styling, Pin icon, and default logo avatar', () => {
    const pinnedEntry = entry({ id: '__secretary__/index.ttl#this', title: 'LinX 助手', kind: 'assistant', isProtected: true })
    expect(pinnedEntry.avatarUrl).toBe(linxLogoUrl)

    listState.entries = [
      pinnedEntry,
      entry({ id: 'b', title: '周禾', preview: '收到' }),
      entry({ id: 'c', title: '陈野', preview: '好的' }),
    ]
    const { container } = render(<ChatListPane theme="light" />)

    const pinnedSection = screen.getByTestId('chat-list-pinned')
    const scrollViewport = container.querySelector('[data-scroll-area-viewport="true"]')
    expect(scrollViewport).not.toBeNull()
    expect(pinnedSection.contains(scrollViewport)).toBe(false)
    expect(scrollViewport?.contains(pinnedSection)).toBe(false)

    const pinnedRow = screen.getByRole('option', { name: 'LinX 助手' })
    expect(pinnedSection.contains(pinnedRow)).toBe(true)
    expect(pinnedRow).toHaveAttribute('data-pinned', 'true')
    expect(pinnedRow.className).toContain('bg-muted/45')
    expect(screen.queryByLabelText('已置顶')).not.toBeInTheDocument()

    // Roving keyboard navigation crosses seamlessly from pinned into scrollable rows.
    fireEvent.keyDown(pinnedRow, { key: 'ArrowDown' })
    expect(selectChat).toHaveBeenLastCalledWith('b')
  })

  it('drills ChatListPane into a WeChat-style Level 2 list for a multi-session worker chat', async () => {
    listState.entries = [
      entry({ id: 'hch_worker', title: 'Worker Surface', kind: 'assistant', isMultiSessionWorker: true }),
    ]
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'hch_worker',
        title: 'Worker Surface',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker' } } },
      }],
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    })
    mockUseThreadList.mockReturnValue({
      data: [
        {
          id: 'hs_1',
          title: '排查查询延迟',
          metadata: { protocols: { hostHarness: { status: 'active', cwd: '/repo/xpod', gitBranch: 'staging', updatedAt: '2026-12-28T06:00:00.000Z' } } },
        },
        {
          id: 'hs_2',
          title: '整理文档',
          metadata: { protocols: { hostHarness: { status: 'completed', cwd: '/repo/docs', updatedAt: '2026-12-27T06:00:00.000Z' } } },
        },
      ],
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector(storeState({
      selectedChatId: 'hch_worker',
      selectedThreadId: null,
    })))

    render(<ChatListPane theme="light" />)

    expect(screen.getByTestId('host-session-list-view')).toBeInTheDocument()
    expect(screen.queryByTestId('host-session-search-header')).not.toBeInTheDocument()
    const header = screen.getByTestId('host-session-list-header')
    expect(header).toHaveClass('h-12')
    expect(screen.getByText('Worker Surface')).toBeInTheDocument()
    expect(screen.getByLabelText('已加载 2 个会话')).toHaveTextContent('2')

    // ⌘K expands and focuses the Level 2 inline search input.
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(await screen.findByRole('textbox', { name: '搜索会话' })).toHaveFocus()

    const rows = screen.getAllByTestId('host-session-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveClass('h-16')
    fireEvent.click(rows[0])
    expect(selectThread).toHaveBeenCalledWith('hs_1')

    // Context menu toggles 收藏 (starred) via mutation.
    mutations.toggleThreadStar.mutateAsync.mockResolvedValue(undefined)
    fireEvent.contextMenu(rows[0])
    fireEvent.click(await screen.findByText('收藏'))
    await waitFor(() => expect(mutations.toggleThreadStar.mutateAsync).toHaveBeenCalledWith({
      id: 'hs_1',
      chatId: 'hch_worker',
      currentStarred: false,
    }))

    fireEvent.click(screen.getByRole('button', { name: '返回聊天列表' }))
    expect(selectChat).toHaveBeenCalledWith(null)
  })

  it('hydrates starred state from favoriteCollection and toggles stars on Zero-Pod catalog harnesses via favoriteHooks without mutating Pod threads', async () => {
    mockCatalogEntries.entries = [
      {
        sessionKey: 'codex-1',
        harnessId: 'codex',
        harnessName: 'Codex',
        title: '修复 CI',
        updatedAt: '2026-12-30T08:00:00.000Z',
        deviceOnline: true,
      },
      {
        sessionKey: 'codex-2',
        harnessId: 'codex',
        harnessName: 'Codex',
        title: '重构路由',
        updatedAt: '2026-12-30T09:00:00.000Z',
        deviceOnline: true,
      },
    ]
    mockFavoriteState.rows = [
      {
        sourceModule: 'thread',
        sourceId: 'codex-1',
        snapshotMeta: JSON.stringify({ threadId: 'codex-1' }),
      },
    ]
    mockUseChatList.mockReturnValue({ data: [], isLoading: false, error: null, refetch: vi.fn() })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector(storeState({
      selectedChatId: 'host-harness:codex',
      selectedThreadId: null,
    })))

    render(<ChatListPane theme="light" />)

    const rows = await screen.findAllByTestId('host-session-row')
    // Hydrated starred session (codex-1) pins first even though codex-2 is newer.
    expect(rows.map((row) => row.getAttribute('data-thread-id'))).toEqual(['codex-1', 'codex-2'])
    expect(rows[0]).toHaveAttribute('data-starred', 'true')

    const starButtons = screen.getAllByTestId('host-session-star-button')
    expect(starButtons).toHaveLength(2)
    expect(starButtons[0]).toHaveAttribute('aria-pressed', 'true')
    expect(starButtons[1]).toHaveAttribute('aria-pressed', 'false')

    // Toggle unstarred codex-2 directly — uses favoriteHooks, never writes Pod thread row
    fireEvent.click(starButtons[1])
    await waitFor(() => expect(mockFavoriteState.onStarredChange).toHaveBeenCalledWith(
      'thread',
      'codex-2',
      true,
      expect.objectContaining({
        title: '重构路由',
        chatId: 'host-harness:codex',
        chatTitle: 'Codex',
        threadId: 'codex-2',
      }),
    ))
    expect(mutations.toggleThreadStar.mutateAsync).not.toHaveBeenCalled()
    expect(selectThread).not.toHaveBeenCalled()

    // Optimistic state updates immediately to starred
    await waitFor(() => {
      const targetRow = screen.getAllByTestId('host-session-row').find((row) => row.getAttribute('data-thread-id') === 'codex-2')
      expect(targetRow).toHaveAttribute('data-starred', 'true')
    })
  })

  it('opens NewHostSessionDialog (not AddChatDialog) when clicking + inside a Harness Level-2 list', async () => {
    mockCatalogEntries.harnesses = [
      { harnessId: 'codex', harnessName: 'Codex', supportsCreate: true },
    ]
    mockCatalogEntries.entries = [
      {
        sessionKey: 'codex-1',
        harnessId: 'codex',
        harnessName: 'Codex',
        deviceId: 'dev-1',
        hostName: 'Mac mini',
        cwd: '/Users/dev/repos/linx',
        title: '修复 CI',
        updatedAt: '2026-12-30T08:00:00.000Z',
        deviceOnline: true,
      },
    ]
    mockUseChatList.mockReturnValue({ data: [], isLoading: false, error: null, refetch: vi.fn() })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector(storeState({
      selectedChatId: 'host-harness:codex',
      selectedThreadId: null,
    })))

    render(<ChatListPane theme="light" />)

    fireEvent.click(await screen.findByRole('button', { name: '新建会话' }))
    expect(await screen.findByRole('dialog', { name: '新建宿主机对话' })).toBeInTheDocument()
    expect(openAddDialog).not.toHaveBeenCalled()
  })
})
