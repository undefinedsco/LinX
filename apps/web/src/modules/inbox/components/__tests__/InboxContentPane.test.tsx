import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockNavigate = vi.fn()
const mockSelectChat = vi.fn()
const mockSelectThread = vi.fn()
const mockMutateAsync = vi.fn().mockResolvedValue(undefined)

const mockUseInboxStore = vi.fn()
const mockUseInboxItems = vi.fn()
const mockUseResolveInboxApproval = vi.fn()
const mockUseChatStore = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
}))

vi.mock('@/modules/chat/store', () => ({
  useChatStore: (selector: (state: unknown) => unknown) => mockUseChatStore(selector),
}))

const mockCreateUserMessage = vi.fn().mockResolvedValue({ id: 'message-1' })
vi.mock('@/modules/chat/collections', () => ({
  chatOps: { createUserMessage: (...args: unknown[]) => mockCreateUserMessage(...args) },
}))

vi.mock('@/modules/overview/components/OverviewAutonomyPanel', () => ({
  OverviewAutonomyPanel: () => <div data-testid="overview-autonomy-panel-stub">Autonomy panel</div>,
}))

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({ session: { info: { webId: 'https://alice.example/profile/card#me' } } }),
}))

vi.mock('../../app/store', () => ({
  useInboxStore: (selector: (state: unknown) => unknown) => mockUseInboxStore(selector),
}))

const mockResolveInputMutateAsync = vi.fn().mockResolvedValue(undefined)

vi.mock('../../app/auto-judge-sweep', () => ({
  useInboxAutoJudgeSweep: () => undefined,
  useAutoJudgeSettingsSync: () => undefined,
}))

vi.mock('../../data/auto-judge', () => ({
  useInboxAutoJudgeSweep: () => undefined,
  useGrantRows: () => ({ data: [], all: [], isLoading: false }),
  useAutoJudgeActions: () => ({
    takeOver: { mutate: vi.fn(), isPending: false },
    markReviewed: { mutate: vi.fn(), isPending: false },
    revokeGrant: { mutate: vi.fn(), isPending: false },
  }),
}))

vi.mock('../../data/collections', () => ({
  refreshInboxRequests: () => undefined,
  useInboxItems: () => mockUseInboxItems(),
  useResolveInboxApproval: () => mockUseResolveInboxApproval(),
  useResolveInboxInputRequest: () => ({
    mutateAsync: mockResolveInputMutateAsync,
    isPending: false,
    error: null,
  }),
}))

import { signInItem } from '@/modules/chat/features/conversation/cards/card-test-support'
import { InboxContentPane } from '../InboxContentPane'

const authRequiredItem = {
  id: 'audit:audit-1',
  kind: 'audit' as const,
  category: 'auth_required' as const,
  title: '认证请求',
  description: '运行时需要额外认证后才能继续。',
  timestamp: '2026-03-10T12:00:00.000Z',
  chatId: 'chat-1',
  threadId: 'thread-1',
  audit: {
    id: 'audit-1',
    action: 'runtime.auth_required',
    actorRole: 'system',
    session: 'urn:linx:runtime-session:runtime-1',
    entry: 'https://alice.example/.data/chat/chat-1/index.ttl#thread-1',
    createdAt: '2026-03-10T12:00:00.000Z',
  },
}

const approvalItem = {
  id: 'approval:approval-1',
  kind: 'approval' as const,
  category: 'approval' as const,
  title: 'files.access.proposal',
  description: 'Access proposal requires review.',
  timestamp: '2026-03-10T12:00:00.000Z',
  status: 'pending' as const,
  approval: {
    id: 'approval-1',
    status: 'pending',
    risk: 'medium',
    toolName: 'files.access.proposal',
    target: 'https://pod.example/.data/proposals/access/authenticated-contributor.ttl#proposal',
    createdAt: '2026-03-10T12:00:00.000Z',
    resolvedAt: null,
  },
}

describe('InboxContentPane', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedItemId: 'audit:audit-1',
    }))

    mockUseInboxItems.mockReturnValue({
      data: [authRequiredItem],
      isLoading: false,
    })

    mockUseResolveInboxApproval.mockReturnValue({
      mutateAsync: mockMutateAsync,
      isPending: false,
      error: null,
    })

    mockUseChatStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectChat: mockSelectChat,
      selectThread: mockSelectThread,
    }))
  })

  it('renders auth-required actions and audit pointers', () => {
    render(<InboxContentPane />)

    expect(screen.getByText('还需要你验证一次登录')).toBeInTheDocument()
    expect(screen.getByText('打开会话')).toBeInTheDocument()
    expect(screen.getByText('事件详情')).toBeInTheDocument()
    expect(screen.getByText('https://alice.example/.data/chat/chat-1/index.ttl#thread-1')).toBeInTheDocument()
  })

  it('keeps the raw action, entry, and audit metadata under a collapsed 详细信息', () => {
    render(<InboxContentPane />)

    const details = screen.getByText('详细信息').closest('details')
    expect(details).not.toBeNull()
    expect(details).not.toHaveAttribute('open')
    expect(details).toContainElement(screen.getByText('runtime.auth_required'))
    expect(details).toContainElement(screen.getByText('事件详情'))
    expect(details).toContainElement(screen.getByText('来源'))
  })

  it('offers the auth page button and does not list the raw auth address', () => {
    mockUseInboxItems.mockReturnValue({
      data: [{
        ...authRequiredItem,
        authMethod: 'oauth',
        authUrl: 'https://auth.example/login?token=abc',
      }],
      isLoading: false,
    })

    render(<InboxContentPane />)

    expect(screen.getByText('认证方式')).toBeInTheDocument()
    expect(screen.queryByText('认证地址')).not.toBeInTheDocument()
    expect(screen.queryByText('https://auth.example/login?token=abc')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '打开认证页' })).toHaveAttribute('href', 'https://auth.example/login?token=abc')
  })

  it('shows 处理时间 only once the approval is resolved', () => {
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedItemId: approvalItem.id,
    }))
    mockUseInboxItems.mockReturnValue({ data: [approvalItem], isLoading: false })
    const { unmount } = render(<InboxContentPane />)
    expect(screen.getByText('创建时间')).toBeInTheDocument()
    expect(screen.queryByText('处理时间')).not.toBeInTheDocument()
    unmount()

    mockUseInboxItems.mockReturnValue({
      data: [{ ...approvalItem, status: 'approved', approval: { ...approvalItem.approval, status: 'approved', resolvedAt: '2026-03-10T12:05:00.000Z' } }],
      isLoading: false,
    })
    render(<InboxContentPane />)
    expect(screen.getByText('处理时间')).toBeInTheDocument()
  })

  it('opens the linked conversation when user clicks open conversation', () => {
    render(<InboxContentPane />)

    fireEvent.click(screen.getByText('打开会话'))

    expect(mockSelectChat).toHaveBeenCalledWith('chat-1')
    expect(mockSelectThread).toHaveBeenCalledWith('thread-1')
    expect(mockNavigate).toHaveBeenCalledWith({
      to: '/$microAppId',
      params: { microAppId: 'chat' },
    })
  })

  it('does not show pending auth guidance once auth request is resolved', () => {
    mockUseInboxItems.mockReturnValue({
      data: [
        {
          ...authRequiredItem,
          status: 'resolved',
        },
      ],
      isLoading: false,
    })

    render(<InboxContentPane />)

    expect(screen.queryByText('还需要你验证一次登录')).not.toBeInTheDocument()
    expect(screen.getByText('验证已完成')).toBeInTheDocument()
    expect(screen.getByText('打开会话')).toBeInTheDocument()
  })

  it('puts approve and reject before an optional note that opens on demand', () => {
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedItemId: approvalItem.id,
    }))
    mockUseInboxItems.mockReturnValue({ data: [approvalItem], isLoading: false })

    render(<InboxContentPane />)

    expect(screen.queryByLabelText('处理备注')).toBeNull()
    const approve = screen.getByText('批准这一次')
    const addNote = screen.getByText('添加备注')
    expect(approve.compareDocumentPosition(addNote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(addNote)
    expect(screen.getByLabelText('处理备注')).toBeVisible()
  })

  it('handles approval mutation failures through hook error state without surfacing the rejection', async () => {
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedItemId: approvalItem.id,
    }))
    mockUseInboxItems.mockReturnValue({
      data: [approvalItem],
      isLoading: false,
    })
    mockMutateAsync.mockRejectedValueOnce(new Error('ACR access proposal cannot be approved automatically.'))

    render(<InboxContentPane />)

    fireEvent.click(screen.getByText('添加备注'))
    fireEvent.change(screen.getByLabelText('处理备注'), { target: { value: 'Needs policy support.' } })
    fireEvent.click(screen.getByText('批准这一次'))

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({
        approval: approvalItem.approval,
        decision: 'approved',
        reason: 'Needs policy support.',
      })
    })
    expect(screen.getByLabelText('处理备注')).toHaveValue('Needs policy support.')
  })

  const inputRequestItem = {
    id: 'input:input-1',
    kind: 'input_request' as const,
    category: 'input_request' as const,
    title: '周日下午几点开始？',
    description: '等待输入',
    timestamp: '2026-10-10T10:42:00.000Z',
    status: 'pending',
    chatId: 'chat-1',
    threadId: 'thread-1',
    inputRequest: {
      id: 'input-1',
      session: 'urn:linx:runtime-session:runtime-1',
      requestKind: 'user-input',
      prompt: '周日下午几点开始？',
      inputOptions: '["13:00","14:00"]',
      status: 'pending',
      createdAt: '2026-10-10T10:42:00.000Z',
    },
  }

  it('labels an input request as needing input and answers it in place', async () => {
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedItemId: inputRequestItem.id,
    }))
    mockUseInboxItems.mockReturnValue({ data: [inputRequestItem], isLoading: false })

    render(<InboxContentPane />)

    expect(screen.getByText('需要输入')).toBeInTheDocument()
    expect(screen.queryByText('操作记录')).not.toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('14:00'))
    fireEvent.click(screen.getByRole('button', { name: '提交' }))

    await waitFor(() => {
      expect(mockResolveInputMutateAsync).toHaveBeenCalledWith({
        inputRequest: inputRequestItem.inputRequest,
        response: '14:00',
      })
    })
    // Plain submit only queues the answer; it does not interrupt the conversation.
    expect(mockCreateUserMessage).not.toHaveBeenCalled()
  })

  it('can steer the waiting run by also posting the answer into the original topic', async () => {
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedItemId: inputRequestItem.id,
    }))
    mockUseInboxItems.mockReturnValue({ data: [inputRequestItem], isLoading: false })

    render(<InboxContentPane />)

    fireEvent.click(screen.getByLabelText('14:00'))
    fireEvent.click(screen.getByRole('button', { name: '立即插话' }))

    await waitFor(() => {
      expect(mockCreateUserMessage).toHaveBeenCalledWith(
        'chat-1',
        'thread-1',
        '回答「周日下午几点开始？」：14:00',
        'https://alice.example/profile/card#me',
      )
    })
    expect(mockResolveInputMutateAsync).toHaveBeenCalledWith({
      inputRequest: inputRequestItem.inputRequest,
      response: '14:00',
    })
  })

  it('uses a masked field for secret input requests', () => {
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedItemId: inputRequestItem.id,
    }))
    mockUseInboxItems.mockReturnValue({
      data: [{
        ...inputRequestItem,
        inputRequest: { ...inputRequestItem.inputRequest, requestKind: 'secret', inputOptions: null },
      }],
      isLoading: false,
    })

    render(<InboxContentPane />)

    expect(screen.getByLabelText('你的回答')).toHaveAttribute('type', 'password')
    expect(screen.getByRole('button', { name: '提交' })).toBeDisabled()
    // Secrets only queue; they never go into the conversation.
    expect(screen.queryByRole('button', { name: '立即插话' })).not.toBeInTheDocument()
  })

  it('says an expired request can no longer be decided', () => {
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({ selectedItemId: approvalItem.id }))
    mockUseInboxItems.mockReturnValue({
      data: [{ ...approvalItem, approval: { ...approvalItem.approval, expiresAt: '2020-01-01T00:00:00.000Z' } }],
      isLoading: false,
    })
    render(<InboxContentPane />)
    expect(screen.getByText('这个请求已经过期')).toBeInTheDocument()
    expect(screen.queryByText('批准这一次')).not.toBeInTheDocument()
  })

  it('tells when the open request was decided somewhere else', () => {
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({ selectedItemId: approvalItem.id }))
    mockUseInboxItems.mockReturnValue({ data: [approvalItem], isLoading: false })
    const { rerender } = render(<InboxContentPane />)
    mockUseInboxItems.mockReturnValue({
      data: [{ ...approvalItem, status: 'approved', chatId: 'chat-1', approval: { ...approvalItem.approval, status: 'approved', resolvedAt: '2026-03-10T12:05:00.000Z' } }],
      isLoading: false,
    })
    rerender(<InboxContentPane />)
    expect(screen.getByText('正在看的请求在别处被处理了')).toBeInTheDocument()
    expect(screen.getByText('回到会话')).toBeInTheDocument()
  })

  it('holds decisions while offline', () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    try {
      mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({ selectedItemId: approvalItem.id }))
      mockUseInboxItems.mockReturnValue({ data: [approvalItem], isLoading: false })
      render(<InboxContentPane />)
      expect(screen.getByText('没有网络，恢复后才能处理')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /批准这一次|处理中/ })).toBeDisabled()
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
    }
  })

  describe('agent sign-in', () => {
    const show = (status: string, extra: Record<string, unknown> = {}) => {
      const item = { ...signInItem(status), ...extra }
      mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({ selectedItemId: item.id }))
      mockUseInboxItems.mockReturnValue({ data: [item], isLoading: false })
      return render(<InboxContentPane />)
    }

    it('asks for the code instead of an approval and submits it sealed', async () => {
      show('pending')
      expect(screen.getByText('需要登录验证')).toBeInTheDocument()
      expect(screen.queryByText('批准这一次')).not.toBeInTheDocument()
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
      expect(screen.queryByText('还需要你验证一次登录')).not.toBeInTheDocument()
      fireEvent.change(screen.getByLabelText('验证码'), { target: { value: 'secret-code' } })
      fireEvent.click(screen.getByRole('button', { name: '提交验证码' }))
      await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(1))
      expect(mockMutateAsync.mock.calls[0][0]).toMatchObject({ decision: 'approved', reason: expect.stringMatching(/^v1\./u) })
      expect(JSON.stringify(mockMutateAsync.mock.calls[0][0])).not.toContain('secret-code')
    })

    it('renders pending device-code sign-in as a focused single card without tinted wrapper or duplicate description box', () => {
      const item = signInItem('pending')
      const request = { ...item.signIn!.request!, url: 'https://auth.openai.com/codex/device', userCode: 'WXYZ-98765' }
      const { container } = show('pending', {
        title: '登录 Codex',
        description: '请在浏览器里完成 Codex 登录',
        signIn: { agentName: 'Codex', request },
      })
      expect(container.querySelector('.max-w-md')).not.toBeNull()
      expect(container.querySelector('.bg-primary\\/5')).toBeNull()
      expect(screen.getByText('一次性设备码')).toBeInTheDocument()
      expect(screen.getByText('WXYZ-98765')).toBeInTheDocument()
      expect(screen.getByText(/auth\.openai\.com · 仅在官方页输入密码/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '复制链接' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '登录好了' })).toBeInTheDocument()
    })

    it('hides the sealed answer afterwards and does not say it was approved', () => {
      const item = signInItem('approved')
      show('approved', { approval: { ...item.approval, reason: 'v1.sealed.answer.text' } })
      expect(screen.getByText('已提交')).toBeInTheDocument()
      expect(screen.queryByText('v1.sealed.answer.text')).not.toBeInTheDocument()
      expect(screen.queryByText('你已批准')).not.toBeInTheDocument()
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    })
  })

  it('renders OverviewAutonomyPanel when inbox filter is autonomy', async () => {
    const setFilter = vi.fn()
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({
      selectedItemId: null,
      filter: 'autonomy',
      setFilter,
      selectItem: vi.fn(),
    }))
    mockUseInboxItems.mockReturnValue({ data: [], isLoading: false })

    render(<InboxContentPane compact />)

    expect(await screen.findByTestId('overview-autonomy-panel-stub')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '返回收件箱' }))
    expect(setFilter).toHaveBeenCalledWith('pending')
  })
})
