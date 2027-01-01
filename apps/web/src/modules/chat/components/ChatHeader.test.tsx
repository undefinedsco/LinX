import type { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockToggleRightSidebar = vi.fn()
const mockRequestInviteLinks = vi.fn()
const mockSelectChat = vi.fn()
const mockUpdateChat = vi.fn()
const mockUpdateAgentProfile = vi.fn()
const mockUpdateAgentModel = vi.fn()
const mockUpdateThread = vi.fn()
const mockToggleThreadStar = vi.fn()
const mockOnFavoriteStarredChange = vi.fn(async () => undefined)
const mockFavoriteListRows = { current: [] as Array<{ sourceModule?: string; sourceId?: string; snapshotMeta?: unknown }> }
const mockHostCatalogState = { current: [] as any[] }
const mockSessionFetch = vi.fn()
const mockRefreshContact = vi.fn().mockResolvedValue(undefined)
const mockRefreshAgent = vi.fn().mockResolvedValue(undefined)
const mockToast = vi.fn()
const mockUseChatStore = vi.fn()
const mockUseEntity = vi.fn()
const mockUseChatList = vi.fn()
const mockUseThreadList = vi.fn()
const mockCreateThread = vi.fn()
const mockSelectThread = vi.fn()
const mockAgentCollectionGet = vi.fn()
const mockOpenAgentMethod = vi.fn()
let conditionsRequest = 0

vi.mock('@/modules/favorites/collections', () => ({
  favoriteHooks: { onStarredChange: (...args: unknown[]) => mockOnFavoriteStarredChange(...(args as [])) },
  useFavoriteList: () => ({ data: mockFavoriteListRows.current }),
}))

class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal('ResizeObserver', ResizeObserverStub)
Element.prototype.scrollIntoView = vi.fn()

/** 执行条件 is opened from 聊天信息; the header listens for that request. */
function requestConditions(rerender: (ui: ReactNode) => void) {
  conditionsRequest += 1
  rerender(<ChatHeader />)
}

vi.mock('../features/host-sessions/host-harness-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/host-sessions/host-harness-catalog')>()
  return {
    ...actual,
    useHostSessionsCatalog: () => ({
      entries: mockHostCatalogState.current,
      isLoading: false,
      isError: false,
      isFetching: false,
      hasResolved: true,
      refetch: vi.fn(),
    }),
  }
})

vi.mock('@/modules/my-ai/app/open-method', () => ({
  useOpenAgentMethod: () => mockOpenAgentMethod,
}))

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({
    session: {
      info: {
        webId: 'https://user.example/profile/card#me',
      },
      fetch: (...args: unknown[]) => mockSessionFetch(...args),
    },
  }),
}))

const mockDbSelectExecute = vi.fn(async () => [] as any[])
const mockDbFindById = vi.fn(async () => null as any)
const mockDbInsertExecute = vi.fn(async () => [] as any[])
const mockDbInsertValues = vi.fn((_payload?: unknown) => ({ execute: mockDbInsertExecute }))
const mockDbUpdateById = vi.fn(async () => ({}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({
    db: {
      getDialect: () => ({
        getPodUrl: () => 'https://user.example/',
      }),
      select: () => ({ from: () => ({ execute: mockDbSelectExecute }) }),
      findById: mockDbFindById,
      insert: () => ({ values: mockDbInsertValues }),
      updateById: mockDbUpdateById,
    },
  }),
}))

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

vi.mock('@/components/ui/model-selector', () => ({
  ModelSelector: ({
    value,
    onChange,
  }: {
    value?: string
    onChange?: (value: string) => void
  }) => (
    <select
      aria-label="选择模型"
      value={value}
      onChange={(event) => onChange?.(event.target.value)}
    >
      <option value="linx-lite">linx-lite</option>
      <option value="gpt-4o-mini">gpt-4o-mini</option>
      <option value="claude-3-5-sonnet-latest">claude-3-5-sonnet-latest</option>
    </select>
  ),
}))

vi.mock('@/modules/model-services/data/use-model-services', () => ({
  useModelServices: () => ({
    builtinDirectory: { status: 'ready', providers: [] },
    providers: {
      undefineds: {
        id: 'undefineds',
        name: 'LinX Platform',
        enabled: true,
        models: [{ id: 'linx-lite', name: 'LinX Lite', enabled: true, capabilities: [] }],
      },
      openai: {
        id: 'openai',
        name: 'OpenAI',
        enabled: true,
        models: [{ id: 'gpt-4o-mini', name: 'GPT-4o mini', enabled: true, capabilities: [] }],
      },
      anthropic: {
        id: 'anthropic',
        name: 'Anthropic',
        enabled: true,
        models: [{ id: 'claude-3-5-sonnet-latest', name: 'Claude', enabled: true, capabilities: [] }],
      },
    },
  }),
}))

vi.mock('@/lib/agent-providers', () => ({
  DEFAULT_LINX_PLATFORM_MODEL_ID: 'linx-lite',
  LINX_PLATFORM_PROVIDER_ID: 'undefineds',
  normalizeChatModelId: (modelId: string) => modelId === 'undefineds/linx-lite' ? 'linx-lite' : modelId,
  findAgentProviderForModel: (modelId: string) => {
    if (modelId === 'claude-3-5-sonnet-latest') return 'anthropic'
    if (modelId === 'linx-lite' || modelId === 'undefineds/linx-lite') return 'undefineds'
    return 'openai'
  },
  getAgentProviderInfo: (slug: string) => ({
    slug,
    displayName:
      slug === 'anthropic'
        ? 'Anthropic'
        : slug === 'undefineds'
          ? 'LinX Platform'
          : 'OpenAI',
    logoUrl: `${slug}.png`,
  }),
}))

vi.mock('@/components/ui/use-toast', () => ({
  useToast: () => ({ toast: mockToast }),
}))

vi.mock('../store', () => ({
  useChatStore: (selector: (state: unknown) => unknown) => mockUseChatStore(selector),
}))

vi.mock('../collections', () => ({
  LINX_DEFAULT_SECRETARY: {
    agentId: 'agents/__secretary__/',
    contactId: 'contacts/__secretary__',
    chatId: 'chat/__secretary__',
    title: 'AI Secretary',
  },
  isLinxDefaultSecretaryChat: (chat: { title?: string } | null | undefined) => chat?.title === 'AI Secretary',
  useChatList: () => mockUseChatList(),
  useThreadList: () => mockUseThreadList(),
  useChatMutations: () => ({
    createThread: {
      mutateAsync: mockCreateThread,
      isPending: false,
    },
    updateChat: {
      mutateAsync: mockUpdateChat,
      isPending: false,
    },
    updateAgentProfile: {
      mutateAsync: mockUpdateAgentProfile,
      isPending: false,
    },
    updateAgentModel: {
      mutateAsync: mockUpdateAgentModel,
      isPending: false,
    },
    updateThread: {
      mutateAsync: mockUpdateThread,
      isPending: false,
    },
    toggleThreadStar: {
      mutateAsync: mockToggleThreadStar,
      isPending: false,
    },
  }),
}))

vi.mock('../features/threads/useTopicStatuses', () => ({
  useTopicStatuses: () => ({
    byThread: new Map([['thread-2', { kind: 'decision', label: '等你决定', needsYou: true }]]),
    byChat: new Map(),
    runtimeByThread: new Map(),
  }),
}))

const mockSchedule = vi.fn(() => ({ schedule: null as unknown, runs: [], setAutoRun: vi.fn(), setRepeat: vi.fn() }))
vi.mock('../features/schedule/useThreadSchedule', () => ({
  useThreadSchedule: () => mockSchedule(),
}))

vi.mock('../contacts-port', () => ({
  agentCollection: {
    get: (...args: unknown[]) => mockAgentCollectionGet(...args),
  },
}))

vi.mock('../agent-runtime-location', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../agent-runtime-location')>()
  return {
    ...actual,
    readAgentAiRuntimeLocation: (metadata: any) => metadata?.linx?.aiRuntimeLocation === 'server' ? 'server' : 'client',
    describeAgentWorkspaceAccess: (runtimeLocation: 'client' | 'server') =>
      runtimeLocation === 'server'
        ? '服务端 / xpod：空间在 server 侧按本地文件夹访问。'
        : '在这台设备上运行：设备关掉时会暂停，读写你的空间仍按你的授权来。',
  }
})

vi.mock('../utils/chat-participants', () => ({
  getPrimaryParticipantUri: () => 'contact-iri',
}))

vi.mock('@/lib/data/use-entity', () => ({
  useEntity: (...args: unknown[]) => mockUseEntity(...args),
}))

vi.mock('../data/shared-room-runtime', () => ({
  isSharedRoomChatRow: (chat: { metadata?: { sharedRoom?: unknown } | null } | null | undefined) => Boolean(chat?.metadata?.sharedRoom),
}))

vi.mock('../data/matrix-service', () => ({
  readMatrixRoomId: (metadata: Record<string, unknown> | null | undefined) => {
    const protocols = metadata?.protocols as { matrix?: { roomId?: string } } | undefined
    if (typeof protocols?.matrix?.roomId === 'string' && protocols.matrix.roomId.length > 0) {
      return protocols.matrix.roomId
    }
    return typeof metadata?.roomId === 'string' && metadata.roomId.length > 0 ? metadata.roomId : null
  },
}))

vi.mock('@undefineds.co/models', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@undefineds.co/models')>()
  return {
    ...actual,
    extractAIConfigProviderId: (value: string) => value || null,
    extractAIConfigResourceId: (value: string) => value || null,
    normalizeAIConfigProviderId: (value: string) => value || 'openai',
    normalizeAIConfigResourceId: (value: string) => value || null,
    resolveRowId: (row: Record<string, unknown> | null | undefined) => row?.id ?? null,
    contactResource: { name: 'contact' },
    agentResource: { name: 'agent' },
    isAgentContact: (contact: { contactType?: string; rdfType?: string } | null | undefined) =>
      contact?.contactType === 'agent' || contact?.rdfType === 'https://vocab.undefineds.co/AgentContact',
    isGroupContact: (contact: { rdfType?: string } | null | undefined) =>
      contact?.rdfType === 'https://undefineds.co/ns#GroupContact',
  }
})

import { ChatHeader, buildChatModelOptions } from './ChatHeader'

describe('ChatHeader', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAgentCollectionGet.mockReturnValue(undefined)

    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat-1',
      selectedThreadId: null,
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))

    mockUseThreadList.mockReturnValue({ data: [] })

    mockUseChatList.mockReturnValue({
      data: [
        {
          id: 'chat-1',
          title: '代码助手',
          starred: false,
        },
      ],
    })

    mockUseEntity.mockImplementation((_resource: unknown, iri: string | null | undefined) => {
      if (iri === 'contact-iri') {
        return {
          data: {
            id: 'contact-1',
            about: 'agent-iri',
            contactType: 'agent',
          },
          refresh: mockRefreshContact,
        }
      }

      if (iri === 'agent-iri') {
        return {
          data: {
            id: 'agent-1',
            name: '助手A',
            instructions: '原提示词',
            provider: 'openai',
            model: 'gpt-4o-mini',
            metadata: {
              linx: {
                aiRuntimeLocation: 'client',
              },
            },
            avatarUrl: 'openai.png',
          },
          refresh: mockRefreshAgent,
        }
      }

      return {
        data: null,
        refresh: vi.fn(),
      }
    })
  })

  it('shows no topic switcher beside an assistant title', () => {
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat-1',
      selectedThreadId: 'thread-1',
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))
    mockUseThreadList.mockReturnValue({
      data: [
        { id: 'thread-1', title: '比较三种工具' },
        { id: 'thread-2', title: '排班规则草稿' },
      ],
    })

    render(<ChatHeader />)

    expect(screen.queryByRole('button', { name: /切换话题/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/比较三种工具/)).not.toBeInTheDocument()
  })

  it('shows the schedule label next to a recurring topic', () => {
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat-1',
      selectedThreadId: 'thread-1',
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))
    mockSchedule.mockReturnValueOnce({ schedule: { scheduleKind: 'cron', cron: '0 9 * * 1' }, runs: [], setAutoRun: vi.fn(), setRepeat: vi.fn() })
    render(<ChatHeader />)
    expect(screen.getByText('每周一 9:00')).toBeInTheDocument()
  })

  it('returns to the chat list from the compact header', () => {
    render(<ChatHeader />)

    fireEvent.click(screen.getByRole('button', { name: '返回聊天列表' }))

    expect(mockSelectChat).toHaveBeenCalledWith(null)
    expect(mockSelectThread).not.toHaveBeenCalled()
  })

  it('returns to Level 2 session list (selectThread(null)) from a multi-session worker session', () => {
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'hch_worker',
        title: 'Worker Surface',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker' } } },
      }],
    })
    mockUseThreadList.mockReturnValue({
      data: [{
        id: 'hs_1',
        title: '排查查询延迟',
        metadata: { protocols: { hostHarness: { cwd: '/repo/xpod', gitBranch: 'staging' } } },
      }],
    })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'hch_worker',
      selectedThreadId: 'hs_1',
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))

    render(<ChatHeader />)

    expect(screen.getByText('排查查询延迟')).toBeInTheDocument()
    const repoMeta = screen.getByTitle('/repo/xpod')
    expect(repoMeta).toHaveTextContent('xpod · staging')
    expect(repoMeta.querySelector('.text-muted-foreground\\/60')?.textContent).toContain('staging')
    fireEvent.click(screen.getByRole('button', { name: '返回会话列表' }))
    expect(mockSelectThread).toHaveBeenCalledWith(null)
    expect(mockSelectChat).not.toHaveBeenCalled()
  })

  it('shows declarative 运行中 / 只读 status badge in header and omits it for idle resumable sessions', () => {
    const setupSession = (hostHarness: Record<string, unknown>) => {
      mockUseChatList.mockReturnValue({
        data: [{
          id: 'hch_worker',
          title: 'Worker Surface',
          metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker' } } },
        }],
      })
      mockUseThreadList.mockReturnValue({
        data: [{
          id: 'hs_1',
          title: '会话标题',
          metadata: { protocols: { hostHarness } },
        }],
      })
      mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
        selectedChatId: 'hch_worker',
        selectedThreadId: 'hs_1',
        selectChat: mockSelectChat,
        selectThread: mockSelectThread,
        showRightSidebar: false,
        toggleRightSidebar: mockToggleRightSidebar,
        requestInviteLinks: mockRequestInviteLinks,
        executionConditionsRequest: conditionsRequest,
      }))
    }

    setupSession({ status: 'active', resumable: true })
    const { rerender } = render(<ChatHeader />)
    expect(screen.getByTestId('host-session-status-badge')).toHaveTextContent('运行中')

    setupSession({ status: 'completed', resumable: false })
    rerender(<ChatHeader />)
    expect(screen.getByTestId('host-session-status-badge')).toHaveTextContent('只读')

    setupSession({ status: 'completed', resumable: true })
    rerender(<ChatHeader />)
    expect(screen.queryByTestId('host-session-status-badge')).not.toBeInTheDocument()
  })

  it('shows the back-to-list button on the default LinX assistant chat for WeChat-style two-level mobile navigation', () => {
    mockUseChatList.mockReturnValue({
      data: [
        {
          id: 'chat/__secretary__',
          title: 'AI Secretary',
          participants: ['https://user.example/profile/card#me'],
        },
      ],
    })
    mockUseChatStore.mockImplementation((selector: (state: any) => unknown) => selector({
      selectedChatId: 'chat/__secretary__',
      selectedThreadId: 'thread-1',
      selectChat: mockSelectChat,
      toggleRightSidebar: mockToggleRightSidebar,
      executionConditionsRequest: 0,
    }))

    render(<ChatHeader />)

    fireEvent.click(screen.getByRole('button', { name: '返回聊天列表' }))
    expect(mockSelectChat).toHaveBeenCalledWith(null)
    expect(screen.queryByRole('button', { name: '切换对话' })).not.toBeInTheDocument()
  })

  it('does not render the redundant compact chat switcher beside the assistant title', () => {
    render(<ChatHeader />)

    expect(screen.queryByRole('button', { name: '切换对话' })).not.toBeInTheDocument()
    expect(screen.queryByTitle('切换对话（POA / 人际与群聊）')).not.toBeInTheDocument()
  })

  it('formats builtin LinX model ids with human-friendly labels when no configured name exists', () => {
    const options = buildChatModelOptions({}, 'undefineds', 'linx-lite')
    expect(options).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'undefineds/linx-lite', name: 'LinX Lite' }),
    ]))

    expect(buildChatModelOptions(
      {
        undefineds: {
          id: 'undefineds',
          name: 'LinX',
          enabled: false,
          models: [{ id: 'linx-pro', enabled: false, capabilities: [] }],
        } as any,
      },
      'undefineds',
      'linx-pro',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'undefineds/linx-pro', name: 'LinX Pro' }),
    ]))
  })

  it('does not expose or execute the star action for AI Secretary', () => {
    mockUseChatList.mockReturnValue({
      data: [
        {
          id: 'chat-1',
          title: 'AI Secretary',
          starred: false,
        },
      ],
    })

    render(<ChatHeader />)

    const starButton = screen.queryByTitle('收藏')
    if (starButton) fireEvent.click(starButton)

    expect({
      hasStarButton: Boolean(starButton),
      mutationCalls: mockUpdateChat.mock.calls,
    }).toEqual({
      hasStarButton: false,
      mutationCalls: [],
    })
  })

  it('titles a human chat with the contact remark, then name, not the raw chat title', () => {
    const personChat = {
      id: 'chat-1',
      title: 'test@localhost:39340',
      participants: ['https://user.example/profile/card#me', 'http://localhost:39340/test/profile/card#me'],
      starred: false,
    }
    mockUseChatList.mockReturnValue({ data: [personChat] })
    const setContact = (contact: Record<string, unknown>) => mockUseEntity.mockImplementation(
      (_resource: unknown, iri: string | null | undefined) => ({
        data: iri ? contact : null,
        refresh: vi.fn().mockResolvedValue(undefined),
      }),
    )

    setContact({ id: 'c1', name: '王小明', alias: '小王', contactType: 'person' })
    const { unmount } = render(<ChatHeader />)
    expect(screen.getAllByText('小王').length).toBeGreaterThan(0)
    expect(screen.queryByText('test@localhost:39340')).not.toBeInTheDocument()
    unmount()

    setContact({ id: 'c1', name: '王小明', contactType: 'person' })
    render(<ChatHeader />)
    expect(screen.getAllByText('王小明').length).toBeGreaterThan(0)
  })

  it('leaves the right sidebar toggle to the shared page header', () => {
    render(<ChatHeader />)

    expect(screen.queryByTitle('显示设置')).not.toBeInTheDocument()
    expect(screen.queryByTitle('隐藏设置')).not.toBeInTheDocument()
    expect(screen.getByTitle('编辑助手设置：助手A')).toBeInTheDocument()
    expect(screen.queryByTitle('切换模型：gpt-4o-mini')).not.toBeInTheDocument()
  })

  it('updates agent profile from the header dialog', async () => {
    render(<ChatHeader />)

    fireEvent.click(screen.getByText('助手A'))
    fireEvent.change(screen.getByLabelText('助手名称'), { target: { value: '新的助手名' } })
    expect(screen.queryByLabelText('系统提示词')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(mockUpdateAgentProfile).toHaveBeenCalledWith({
        agentId: 'agent-1',
        currentAgent: expect.objectContaining({ id: 'agent-1' }),
        name: '新的助手名',
        aiRuntimeLocation: 'client',
        chatId: 'chat-1',
        contactId: 'contact-1',
      })
    })

    expect(mockRefreshAgent).toHaveBeenCalled()
    expect(mockRefreshContact).toHaveBeenCalled()
  })

  it('sends method editing to the single editor in My AI', () => {
    render(<ChatHeader />)

    fireEvent.click(screen.getByText('助手A'))
    fireEvent.click(screen.getByRole('button', { name: '在“我的 AI”里编辑' }))

    expect(mockOpenAgentMethod).toHaveBeenCalledWith('agent-1')
    expect(mockUpdateAgentProfile).not.toHaveBeenCalled()
  })

  it('updates model from the header dialog and derives provider', async () => {
    const { rerender } = render(<ChatHeader />)

    requestConditions(rerender)
    fireEvent.change(screen.getByLabelText('选择模型'), { target: { value: 'claude-3-5-sonnet-latest' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(mockUpdateAgentModel).toHaveBeenCalledWith({
        agentId: 'agent-1',
        currentAgent: expect.objectContaining({ id: 'agent-1' }),
        provider: 'anthropic',
        model: 'claude-3-5-sonnet-latest',
      })
    })

    expect(mockRefreshAgent).toHaveBeenCalled()
    expect(mockRefreshContact).toHaveBeenCalled()
  })

  it('uses the staged Secretary agent while its physical Agent Home is settling', async () => {
    mockUseChatList.mockReturnValue({
      data: [{ id: 'chat/__secretary__', title: 'AI Secretary', starred: false }],
    })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat/__secretary__',
      selectChat: mockSelectChat,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))
    mockUseEntity.mockReturnValue({ data: null, refresh: vi.fn().mockResolvedValue(undefined) })
    mockAgentCollectionGet.mockReturnValue({
      id: 'agents/__secretary__/',
      name: 'LinX 主理人',
      provider: 'undefineds',
      model: 'linx-lite',
    })

    const { rerender } = render(<ChatHeader />)

    requestConditions(rerender)
    expect(screen.getByText('模型与偏好')).toBeInTheDocument()
    expect(screen.getByText(/换模型不会改变助手的名字、头像和聊天记录/)).toBeInTheDocument()
    expect(mockToast).not.toHaveBeenCalledWith(expect.objectContaining({
      title: '当前聊天没有可编辑的模型',
    }))
  })

  it('hides the local runtime selector in 模型与偏好 and removes mobile description contradiction', () => {
    const previousMatchMedia = window.matchMedia
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('max-width: 699px'),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })

    try {
      const { rerender } = render(<ChatHeader />)
      const titleSpan = screen.getByText('助手A')
      expect(titleSpan).toHaveClass('flex-1', 'min-w-0')
      expect(titleSpan).not.toHaveClass('max-w-[148px]')

      fireEvent.click(titleSpan)
      expect(screen.getByText(/模型和回答深度在“模型与偏好”里/)).toBeInTheDocument()
      expect(screen.queryByText(/模型和运行位置在/)).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: '取消' }))

      requestConditions(rerender)
      expect(screen.getByText('模型与偏好')).toBeInTheDocument()
      expect(screen.queryByLabelText('在哪里运行')).not.toBeInTheDocument()
      expect(screen.getByLabelText('回答深度')).toBeInTheDocument()
    } finally {
      Object.defineProperty(window, 'matchMedia', { writable: true, value: previousMatchMedia })
    }
  })

  it('changes where the assistant runs from 模型与偏好, next to the model', async () => {
    const { rerender } = render(<ChatHeader />)

    fireEvent.click(screen.getByText('助手A'))
    // The profile dialog is only about the assistant itself now.
    expect(screen.queryByLabelText('在哪里运行')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))

    requestConditions(rerender)
    fireEvent.change(screen.getByLabelText('在哪里运行'), { target: { value: 'server' } })
    fireEvent.change(screen.getByLabelText('回答深度'), { target: { value: 'low' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(mockUpdateAgentProfile).toHaveBeenCalledWith(expect.objectContaining({
        agentId: 'agent-1',
        aiRuntimeLocation: 'server',
        reasoningEffort: 'low',
      }))
    })
  })

  it('shows the star indicator next to the title for starred host-session threads', () => {
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'chat-worker',
        title: 'Worker Surface',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker' } } },
      }],
    })
    mockUseThreadList.mockReturnValue({
      data: [{
        id: 'hs_star',
        title: '常驻调度',
        starred: true,
        metadata: {
          protocols: { hostHarness: { source: 'host-harness', cwd: '/repo/xpod', gitBranch: 'staging' } },
        },
      }],
    })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat-worker',
      selectedThreadId: 'hs_star',
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))

    render(<ChatHeader />)

    expect(screen.getByText('常驻调度')).toBeInTheDocument()
    expect(screen.getByTestId('starred-session-indicator')).toHaveAttribute('aria-label', '已收藏')
    expect(screen.getByTestId('chat-header-star-button')).toHaveAttribute('aria-pressed', 'true')
  })

  it('allows unstarring a Pod-backed Harness session directly from ChatHeader', async () => {
    mockToggleThreadStar.mockReset().mockResolvedValue(undefined)
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'chat-worker',
        title: 'Worker Surface',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker' } } },
      }],
    })
    mockUseThreadList.mockReturnValue({
      data: [{
        id: 'hs_star',
        title: '常驻调度',
        starred: true,
        metadata: {
          protocols: { hostHarness: { source: 'host-harness', cwd: '/repo/xpod', gitBranch: 'staging' } },
        },
      }],
    })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat-worker',
      selectedThreadId: 'hs_star',
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))

    render(<ChatHeader />)

    const starButton = screen.getByTestId('chat-header-star-button')
    expect(starButton).toHaveAttribute('aria-label', '取消收藏')
    fireEvent.click(starButton)

    await waitFor(() => {
      expect(mockToggleThreadStar).toHaveBeenCalledWith({
        id: 'hs_star',
        chatId: 'chat-worker',
        currentStarred: true,
      })
    })
    expect(starButton).toHaveAttribute('aria-pressed', 'false')
    expect(starButton).toHaveAttribute('aria-label', '收藏')
    expect(screen.queryByTestId('starred-session-indicator')).not.toBeInTheDocument()
  })

  it('allows unstarring a catalog-only Harness session from ChatHeader without snapping back', async () => {
    const sessionKey = 'codex:dev-1:hdr-1'
    mockOnFavoriteStarredChange.mockReset().mockResolvedValue(undefined)
    mockFavoriteListRows.current = [{ sourceModule: 'thread', sourceId: sessionKey }]
    mockHostCatalogState.current = [{
      sessionKey,
      harnessId: 'codex',
      harnessName: 'Codex',
      nativeSessionId: 'hdr-1',
      title: '目录会话',
      deviceId: 'dev-1',
      status: 'idle',
      resumable: true,
      updatedAt: '2026-12-30T10:00:00.000Z',
      deviceOnline: true,
    }]
    mockUseChatList.mockReturnValue({ data: [] })
    mockUseThreadList.mockReturnValue({ data: [] })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'host-harness:codex',
      selectedThreadId: sessionKey,
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))

    try {
      render(<ChatHeader />)
      const starButton = screen.getByTestId('chat-header-star-button')
      expect(starButton).toHaveAttribute('aria-pressed', 'true')
      fireEvent.click(starButton)

      await waitFor(() => {
        expect(mockOnFavoriteStarredChange).toHaveBeenCalledWith(
          'thread',
          sessionKey,
          false,
          expect.objectContaining({ chatId: 'host-harness:codex', threadId: sessionKey }),
        )
      })
      // Stays unstarred even while mockFavoriteListRows still holds the stale row.
      expect(starButton).toHaveAttribute('aria-pressed', 'false')
      expect(screen.queryByTestId('starred-session-indicator')).not.toBeInTheDocument()
    } finally {
      mockFavoriteListRows.current = []
      mockHostCatalogState.current = []
    }
  })

  it('hides chat-header-star-button for ephemeral draft host sessions', async () => {
    const { useDraftHostSessionStore } = await import('../features/host-sessions/draft-host-session')
    const draftId = 'draft-host-session:codex:test-1'
    useDraftHostSessionStore.setState({
      drafts: {
        [draftId]: {
          draftId,
          chatId: 'host-harness:codex',
          harnessId: 'codex',
          harnessName: 'Codex',
          deviceId: 'dev-1',
          hostName: 'Mac mini',
          cwd: '/repo/xpod',
          createdAt: '2026-12-31T00:00:00.000Z',
        },
      },
      promoted: {},
    })
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'host-harness:codex',
        title: 'Codex',
        metadata: { source: 'host-harness', harnessId: 'codex', catalogOnly: true, protocols: { hostHarness: { source: 'host-harness', harnessId: 'codex', catalogOnly: true } } },
      }],
    })
    mockUseThreadList.mockReturnValue({ data: [] })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'host-harness:codex',
      selectedThreadId: draftId,
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))
    try {
      render(<ChatHeader />)
      expect(screen.queryByTestId('chat-header-star-button')).not.toBeInTheDocument()
    } finally {
      useDraftHostSessionStore.setState({ drafts: {}, promoted: {} })
    }
  })

  it('renders cleanly for a multi-session worker chat backed by declarative harness icon metadata', () => {
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'chat-harness',
        title: 'Claude Code',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker', harnessId: 'claude-code' } } },
      }],
    })
    mockUseEntity.mockReturnValue({ data: null, refresh: vi.fn().mockResolvedValue(undefined) })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat-harness',
      selectedThreadId: null,
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))

    render(<ChatHeader />)
    expect(screen.getByText('Claude Code')).toBeInTheDocument()
  })

  it('classifies a 1-member owner-only Matrix group as a group with inline member count and no 邀请进群 CTA', () => {
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'matrix-solo/index.ttl#this',
        title: '新建邀请群',
        participants: ['https://user.example/profile/card#me'],
        metadata: {
          protocol: 'matrix',
          roomId: '!solo:pod.example',
          memberRoles: {
            'https://user.example/profile/card#me': 'owner',
          },
        },
      }],
    })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'matrix-solo/index.ttl#this',
      selectedThreadId: null,
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))
    mockUseEntity.mockReturnValue({ data: null, refresh: vi.fn().mockResolvedValue(undefined) })

    render(<ChatHeader />)

    expect(screen.getByText('新建邀请群')).toBeInTheDocument()
    expect(screen.getByText('(1)')).toBeInTheDocument()
    expect(screen.queryByText('1 人')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '邀请进群' })).not.toBeInTheDocument()
  })

  it('hides 邀请进群 button for joined shared rooms (non-owner)', () => {
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'shared-1',
        title: '外部群聊',
        participants: ['https://user.example/profile/card#me', 'https://other.example/card#me', 'https://third.example/card#me'],
        metadata: {
          protocol: 'matrix',
          roomId: '!shared:owner.example',
          sharedRoom: { roomId: '!shared:owner.example' },
        },
      }],
    })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'shared-1',
      selectedThreadId: null,
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))
    mockUseEntity.mockReturnValue({ data: null, refresh: vi.fn().mockResolvedValue(undefined) })

    render(<ChatHeader />)

    expect(screen.getByText('外部群聊')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '邀请进群' })).not.toBeInTheDocument()
  })

  it('renders 执行设备 selector on both mobile and desktop and persists selection to thread metadata', async () => {
    mockUpdateThread.mockReset()
    mockUpdateThread.mockResolvedValue(undefined)
    mockUpdateAgentModel.mockResolvedValue(undefined)
    mockSessionFetch.mockReset()
    mockSessionFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://user.example/.data/worker/-/sparql') {
        return Response.json({
          results: {
            bindings: [
              {
                target: { type: 'uri', value: 'https://user.example/.data/worker/t1.ttl#t' },
                device: { type: 'literal', value: 'worker-mini' },
                label: { type: 'literal', value: 'GBB’s Mac mini' },
                workspace: { type: 'uri', value: 'https://user.example/workspaces/linx/' },
                runner: { type: 'literal', value: 'acp:codex' },
                modified: { type: 'literal', value: new Date().toISOString() },
              },
            ],
          },
        })
      }
      return new Response('', { status: 404 })
    })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat-1',
      selectedThreadId: 'thread-1',
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))
    mockUseThreadList.mockReturnValue({
      data: [{
        id: 'thread-1',
        title: '默认话题',
        metadata: { keep: 'yes' },
      }],
    })

    const previousMatchMedia = window.matchMedia
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('max-width: 699px'),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })

    try {
      const { rerender } = render(<ChatHeader />)
      requestConditions(rerender)

      // Visible on compact/mobile viewport (even though 在哪里运行 is hidden).
      expect(screen.queryByLabelText('在哪里运行')).not.toBeInTheDocument()
      const select = screen.getByLabelText('执行设备')
      expect(select).toBeInTheDocument()
      expect(select.className).toContain('max-md:h-11')

      await waitFor(() => {
        expect(screen.getByRole('option', { name: 'GBB’s Mac mini（在线）' })).toBeInTheDocument()
      })

      fireEvent.change(select, { target: { value: 'worker-mini' } })
      fireEvent.click(screen.getByRole('button', { name: '保存' }))

      await waitFor(() => {
        expect(mockUpdateThread).toHaveBeenCalledWith({
          id: 'thread-1',
          data: {
            metadata: expect.objectContaining({
              keep: 'yes',
              execution_device: expect.objectContaining({
                kind: 'pod-worker',
                deviceId: 'worker-mini',
                label: 'GBB’s Mac mini',
              }),
            }),
          },
        })
      })
    } finally {
      Object.defineProperty(window, 'matchMedia', { writable: true, value: previousMatchMedia })
    }
  })

  it('shows SuperAgent promotion control only on host harness sessions, never on __secretary__ or custom assistants', () => {
    // 1. Built-in LinX Assistant (__secretary__): natively SuperAgent, NO promote button.
    mockUseChatList.mockReturnValue({
      data: [{ id: 'chat/__secretary__', title: 'LinX 助手', metadata: { agentId: 'agents/__secretary__/' } }],
    })
    mockUseThreadList.mockReturnValue({ data: [{ id: 'thread-sec', title: '默认对话' }] })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat/__secretary__',
      selectedThreadId: 'thread-sec',
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))
    const { rerender } = render(<ChatHeader />)
    expect(screen.queryByTestId('host-session-promote-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('host-session-superagent-control')).not.toBeInTheDocument()

    // 2. Custom user assistant ("我的 AI"): does NOT participate in promotion.
    mockUseChatList.mockReturnValue({
      data: [{ id: 'chat/custom-ai', title: '我的写作助手', metadata: { agentId: 'agents/custom-ai/' } }],
    })
    mockUseThreadList.mockReturnValue({ data: [{ id: 'thread-custom', title: '草稿' }] })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat/custom-ai',
      selectedThreadId: 'thread-custom',
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))
    rerender(<ChatHeader />)
    expect(screen.queryByTestId('host-session-promote-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('host-session-superagent-control')).not.toBeInTheDocument()

    // 3. Resumable host harness session: shows enabled promote button.
    mockUseChatList.mockReturnValue({
      data: [{
        id: 'chat-worker',
        title: 'Codex',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker', harnessId: 'codex' } } },
      }],
    })
    mockUseThreadList.mockReturnValue({
      data: [{
        id: 'hs_codex_1',
        title: 'SuperAgent 运维',
        metadata: { protocols: { hostHarness: { source: 'host-harness', sessionKey: 'hs_codex_1', resumable: true } } },
      }],
    })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat-worker',
      selectedThreadId: 'hs_codex_1',
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))
    rerender(<ChatHeader />)
    expect(screen.getByTestId('host-session-promote-button')).not.toBeDisabled()

    // 4. Read-only host harness session: shows disabled promote button.
    mockUseThreadList.mockReturnValue({
      data: [{
        id: 'hs_agy_desktop',
        title: 'Desktop App',
        metadata: { protocols: { hostHarness: { source: 'host-harness', sessionKey: 'hs_agy_desktop', resumable: false } } },
      }],
    })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat-worker',
      selectedThreadId: 'hs_agy_desktop',
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))
    rerender(<ChatHeader />)
    expect(screen.getByTestId('host-session-promote-button')).toBeDisabled()
  })

  it('discovers Pod ROADMAP.md and promotes directly via drizzle-solid without calling /superagents, /promote, or /demote', async () => {
    mockDbSelectExecute.mockResolvedValue([])
    mockDbFindById.mockResolvedValue(null)
    mockDbInsertValues.mockClear()
    mockDbInsertExecute.mockClear()
    mockSessionFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === 'https://user.example/projects/' && method === 'GET') {
        return new Response(
          '@prefix ldp: <http://www.w3.org/ns/ldp#>.\n<> ldp:contains <demo/>.',
          { status: 200, headers: { 'Content-Type': 'text/turtle' } },
        )
      }
      if (url === 'https://user.example/projects/demo/ROADMAP.md' && method === 'HEAD') {
        return new Response(null, { status: 200 })
      }
      return new Response(null, { status: 404 })
    })

    mockUseChatList.mockReturnValue({
      data: [{
        id: 'chat-worker',
        title: 'Codex',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker', harnessId: 'codex' } } },
      }],
    })
    mockUseThreadList.mockReturnValue({
      data: [{
        id: 'hs_codex_1',
        title: 'SuperAgent 运维',
        metadata: {
          protocols: {
            hostHarness: {
              source: 'host-harness',
              sessionKey: 'hs_codex_1',
              harnessId: 'codex',
              deviceId: 'dev-1',
              nativeSessionId: 's1',
              resumable: true,
            },
          },
        },
      }],
    })
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat-worker',
      selectedThreadId: 'hs_codex_1',
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))

    render(<ChatHeader />)
    fireEvent.click(screen.getByTestId('host-session-promote-button'))

    await waitFor(() => {
      expect(screen.getByTestId('superagent-discovered-roadmaps')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'projects/demo/ROADMAP.md' }))
    fireEvent.click(screen.getByTestId('superagent-confirm-promote'))

    await waitFor(() => {
      expect(mockDbInsertValues).toHaveBeenCalledTimes(1)
    })
    expect(mockDbInsertValues).toHaveBeenCalledWith(expect.objectContaining({
      sessionKey: 'hs_codex_1',
      status: 'promoted',
      alignmentStatus: 'pending',
      roadmapUrl: 'https://user.example/projects/demo/ROADMAP.md',
    }))
    for (const call of mockSessionFetch.mock.calls) {
      const url = String(call[0])
      expect(url).not.toContain('/superagents')
      expect(url).not.toContain('/promote')
      expect(url).not.toContain('/demote')
    }
  })

  it('resets promote dialog state and ignores late roadmap discovery or pending action from a previous session', async () => {
    mockDbSelectExecute.mockResolvedValue([])
    mockDbFindById.mockResolvedValue(null)
    mockDbInsertValues.mockClear()
    mockDbInsertExecute.mockClear()

    let resolveDiscoveryA!: (res: Response) => void
    let resolveInsertA!: (rows: any[]) => void
    mockSessionFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://user.example/projects/') {
        return new Promise<Response>((resolve) => {
          resolveDiscoveryA = resolve
        })
      }
      return new Response(null, { status: 404 })
    })
    mockDbInsertExecute.mockImplementationOnce(
      () => new Promise<any[]>((resolve) => {
        resolveInsertA = resolve
      }),
    )

    mockUseChatList.mockReturnValue({
      data: [{
        id: 'chat-worker',
        title: 'Codex',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker', harnessId: 'codex' } } },
      }],
    })
    mockUseThreadList.mockReturnValue({
      data: [
        {
          id: 'hs_a',
          title: 'Session A',
          metadata: {
            protocols: {
              hostHarness: { source: 'host-harness', sessionKey: 'hs_a', harnessId: 'codex', deviceId: 'dev-1', nativeSessionId: 'a', resumable: true },
            },
          },
        },
        {
          id: 'hs_b',
          title: 'Session B',
          metadata: {
            protocols: {
              hostHarness: { source: 'host-harness', sessionKey: 'hs_b', harnessId: 'codex', deviceId: 'dev-1', nativeSessionId: 'b', resumable: true },
            },
          },
        },
      ],
    })

    let currentThreadId = 'hs_a'
    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedChatId: 'chat-worker',
      selectedThreadId: currentThreadId,
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
      showRightSidebar: false,
      toggleRightSidebar: mockToggleRightSidebar,
      requestInviteLinks: mockRequestInviteLinks,
      executionConditionsRequest: conditionsRequest,
    }))

    const { rerender } = render(<ChatHeader />)
    fireEvent.click(screen.getByTestId('host-session-promote-button'))
    expect(screen.getByTestId('superagent-roadmap-input')).toBeInTheDocument()

    // Start in-flight promote on session A.
    fireEvent.click(screen.getByTestId('superagent-confirm-promote'))
    await waitFor(() => {
      expect(mockDbInsertValues).toHaveBeenCalledTimes(1)
    })

    // Switch to session B while A's discovery & insert are still pending.
    currentThreadId = 'hs_b'
    rerender(<ChatHeader />)
    expect(screen.queryByTestId('superagent-roadmap-input')).not.toBeInTheDocument()
    // Session B's promote button must NOT be disabled by A's in-flight action.
    expect(screen.getByTestId('host-session-promote-button')).not.toBeDisabled()

    // Resolve late discovery for A; it must not reopen or leak into B.
    resolveDiscoveryA(
      new Response('@prefix ldp: <http://www.w3.org/ns/ldp#>.\n<> ldp:contains <stale/>.', {
        status: 200,
        headers: { 'Content-Type': 'text/turtle' },
      }),
    )
    // Open promote dialog on B and ensure A's insert resolving does NOT close B's dialog.
    mockSessionFetch.mockImplementation(async () => new Response(null, { status: 404 }))
    fireEvent.click(screen.getByTestId('host-session-promote-button'))
    expect(screen.getByTestId('superagent-roadmap-input')).toBeInTheDocument()

    resolveInsertA([])
    await waitFor(() => {
      expect(screen.getByTestId('superagent-roadmap-input')).toBeInTheDocument()
    })
    expect(screen.queryByText('projects/stale/ROADMAP.md')).not.toBeInTheDocument()
  })
})
