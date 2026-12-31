import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockNavigate = vi.fn()
const mockUseInboxStore = vi.fn()
const mockUseInboxItems = vi.fn()
const mockUseInboxSummary = vi.fn()
const mockUsePodInterfaceAccess = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
}))

vi.mock('@/lib/matrix/usePodInterfaceAccess', () => ({
  usePodInterfaceAccess: () => mockUsePodInterfaceAccess(),
}))

const mockMatrixInvitationListProps = vi.fn()

vi.mock('@/modules/chat/components/MatrixInvitationList', () => ({
  MatrixInvitationList: (props: Record<string, unknown>) => {
    mockMatrixInvitationListProps(props)
    return null
  },
}))

vi.mock('../../app/store', () => ({
  useInboxStore: (selector: (state: unknown) => unknown) => mockUseInboxStore(selector),
}))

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

const mockTakenBackKinds = vi.fn(() => [] as Array<{ id: string; title: string }>)
const mockGiveBack = vi.fn(async () => undefined)
vi.mock('../../data/assistant-decision', () => ({
  useAssistantIdentity: () => ({ iri: 'https://alice.example/agents/__secretary__/', name: '小林' }),
  useTakenBackKinds: () => mockTakenBackKinds(),
  useGiveBackKind: () => mockGiveBack,
}))

vi.mock('../../data/collections', () => ({
  useInboxItems: () => mockUseInboxItems(),
  useInboxSummary: () => mockUseInboxSummary(),
  useResolveInboxApproval: () => ({ mutate: vi.fn(), isPending: false }),
}))

import { InboxListPane } from '../InboxListPane'
import { InboxList } from '../../ui/InboxList'

describe('InboxListPane', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) =>
      selector({
        filter: 'all',
        setFilter: vi.fn(),
        selectedItemId: null,
        selectItem: vi.fn(),
      }))

    mockUseInboxSummary.mockReturnValue({
      total: 2,
      pending: 1,
      audit: 2,
    })

    mockUsePodInterfaceAccess.mockReturnValue({
      get: () => null,
    })
  })

  const workerRequest = (id: string, phase: string, patch: Record<string, unknown> = {}, handling = false) => {
    const approval = {
      id, status: 'pending', target: 'https://alice.example/.data/run', leaseOwner: 'linx:auto-judge', leaseExpiresAt: new Date(Date.now() + 8_500),
      context: JSON.stringify({ assistantDecision: { phase, question: `问题 ${id}`, lean: 'approved', confidence: 'high', reason: '测试需要它。' } }), ...patch,
    }
    return { id, kind: 'approval', category: 'approval', title: `问题 ${id}`, description: '', timestamp: '', status: approval.status, assistantHandling: handling, approval }
  }

  it('shows what the assistant is deciding apart from what waits for the person', () => {
    const select = vi.fn()
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({ filter: 'pending', setFilter: vi.fn(), selectedItemId: null, selectItem: select }))
    mockUseInboxItems.mockReturnValue({ data: [workerRequest('a', 'counting', {}, true)], isLoading: false })
    render(<InboxListPane theme="light" compact />)
    const section = screen.getByRole('region', { name: '小林正在定' })
    expect(section).toHaveTextContent(/问题 a倾向同意 · 还有 [89] 秒/)
    expect(screen.queryByText('现在批准')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /问题 a/ }))
    expect(select).toHaveBeenCalledWith('a')
  })

  it('finds waiting and handled requests by what they are about', () => {
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({ filter: 'pending', setFilter: vi.fn(), selectedItemId: null, selectItem: vi.fn() }))
    mockUseInboxItems.mockReturnValue({ data: [
      workerRequest('a', 'decided', { status: 'approved', decisionRole: 'secretary' }), workerRequest('b', 'asking'),
    ], isLoading: false })
    render(<InboxListPane theme="light" />)
    const search = screen.getByRole('textbox', { name: '搜索收件箱' })
    fireEvent.change(search, { target: { value: '测试 问题 a' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(screen.getByRole('option')).toHaveTextContent('问题 a')
    expect(screen.queryByRole('group', { name: '收件箱视图' })).toBeNull()
    fireEvent.change(search, { target: { value: '没有这个' } })
    expect(screen.getByText('没有找到')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    expect(screen.getByRole('group', { name: '收件箱视图' })).toBeInTheDocument()
  })

  it('seals what was decided and lists the kinds only the person decides', () => {
    mockTakenBackKinds.mockReturnValue([{ id: 'g1', title: '装依赖' }])
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) => selector({ filter: 'done', setFilter: vi.fn(), selectedItemId: null, selectItem: vi.fn() }))
    mockUseInboxItems.mockReturnValue({ data: [
      workerRequest('a', 'decided', { status: 'approved', decisionRole: 'secretary' }),
      workerRequest('b', 'counting', { status: 'rejected', decisionRole: 'human' }),
    ], isLoading: false })
    render(<InboxListPane theme="light" compact />)
    expect(screen.getByRole('img', { name: '小林定的：同意' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '我定的：不同意' })).toBeInTheDocument()
    expect(screen.getByText(/小林原本倾向同意$/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '把“装依赖”交还给小林' }))
    expect(mockGiveBack).toHaveBeenCalledWith({ id: 'g1', title: '装依赖' })
  })

  it('shows resolved auth items as completed instead of pending', () => {
    mockUseInboxItems.mockReturnValue({
      data: [
        {
          id: 'audit:resolved-auth',
          kind: 'audit',
          category: 'auth_required',
          title: '认证请求 · oauth2',
          description: '认证已完成 · https://example.com/auth',
          timestamp: '2026-03-12T12:00:00.000Z',
          status: 'resolved',
        },
      ],
      isLoading: false,
    })

    render(<InboxListPane />)

    expect(screen.getByText('已完成')).toBeInTheDocument()
    expect(screen.queryByText('待登录')).not.toBeInTheDocument()
  })

  it('keeps pending auth items actionable in the list', () => {
    const selectItem = vi.fn()
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) =>
      selector({
        filter: 'all',
        setFilter: vi.fn(),
        selectedItemId: null,
        selectItem,
      }))

    mockUseInboxItems.mockReturnValue({
      data: [
        {
          id: 'audit:pending-auth',
          kind: 'audit',
          category: 'auth_required',
          title: '认证请求 · oauth2',
          description: '请完成登录',
          timestamp: '2026-03-12T12:00:00.000Z',
          status: 'pending',
        },
      ],
      isLoading: false,
    })

    render(<InboxListPane />)

    expect(screen.getByText('待登录')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('option', { name: /认证请求 · oauth2/i }))

    expect(selectItem).toHaveBeenCalledWith('audit:pending-auth')
  })

  it('shows generic mapped status labels for audit timeline items', () => {
    mockUseInboxItems.mockReturnValue({
      data: [
        {
          id: 'audit:runtime-completed',
          kind: 'audit',
          category: 'audit',
          title: '运行时已完成',
          description: '代码修复 · 工具 codex',
          timestamp: '2026-03-12T12:00:00.000Z',
          status: 'completed',
        },
      ],
      isLoading: false,
    })

    render(<InboxListPane />)

    expect(screen.getByText('已完成')).toBeInTheDocument()
    expect(screen.getByText('运行时已完成')).toBeInTheDocument()
  })

  it('shows approval targets so same-tool requests can be distinguished', () => {
    const target = 'https://pod.example/.data/proposals/source/source-refresh.ttl#proposal'
    mockUseInboxItems.mockReturnValue({
      data: [
        {
          id: 'approval:source-refresh',
          kind: 'approval',
          category: 'approval',
          title: 'files.source.proposal',
          description: '等待授权 · medium 风险',
          timestamp: '2026-03-12T12:00:00.000Z',
          status: 'pending',
          approval: {
            id: 'source-refresh',
            status: 'pending',
            toolName: 'files.source.proposal',
            risk: 'medium',
            target,
            createdAt: '2026-03-12T12:00:00.000Z',
          },
        },
      ],
      isLoading: false,
    })

    render(<InboxListPane />)

    const detail = screen.getByText('source-refresh.ttl', { exact: false })
    expect(detail).toHaveAttribute('title', target)
    expect(screen.getByText('待批准')).toBeInTheDocument()
  })

  it('switches between waiting and handled work, with the activity log inside the header overflow menu', () => {
    const setFilter = vi.fn()
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) =>
      selector({ filter: 'pending', setFilter, selectedItemId: null, selectItem: vi.fn() }))
    mockUseInboxItems.mockReturnValue({ data: [], isLoading: false })

    render(<InboxListPane />)

    expect(mockMatrixInvitationListProps).toHaveBeenCalledWith(
      expect.objectContaining({ hideWhenUnauthorized: true }),
    )
    expect(screen.getByRole('button', { name: '待处理 1' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('没有要决定的事')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '活动记录' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '已处理' }))
    expect(setFilter).toHaveBeenCalledWith('done')

    fireEvent.pointerDown(screen.getByRole('button', { name: '更多操作' }), { button: 0 })
    expect(screen.getByRole('menuitem', { name: '开启群聊邀请' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: '活动记录' }))
    expect(setFilter).toHaveBeenCalledWith('audit')
  })

  it('reveals group chat authorization when 开启群聊邀请 is selected from the overflow menu', () => {
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) =>
      selector({ filter: 'pending', setFilter: vi.fn(), selectedItemId: null, selectItem: vi.fn() }))
    mockUseInboxItems.mockReturnValue({ data: [], isLoading: false })

    render(<InboxListPane />)

    expect(mockMatrixInvitationListProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ hideWhenUnauthorized: true }),
    )

    fireEvent.pointerDown(screen.getByRole('button', { name: '更多操作' }), { button: 0 })
    fireEvent.click(screen.getByRole('menuitem', { name: '开启群聊邀请' }))

    expect(mockMatrixInvitationListProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ hideWhenUnauthorized: false }),
    )
  })

  it('hides 开启群聊邀请 in the overflow menu once authorized', () => {
    mockUsePodInterfaceAccess.mockReturnValue({
      get: () => ({ apiKey: 'sk-bob' }),
    })
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) =>
      selector({ filter: 'pending', setFilter: vi.fn(), selectedItemId: null, selectItem: vi.fn() }))
    mockUseInboxItems.mockReturnValue({ data: [], isLoading: false })

    render(<InboxListPane />)

    fireEvent.pointerDown(screen.getByRole('button', { name: '更多操作' }), { button: 0 })
    expect(screen.getByRole('menuitem', { name: '活动记录' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: '开启群聊邀请' })).not.toBeInTheDocument()
  })

  it('opens the activity log as its own view with a way back', () => {
    const setFilter = vi.fn()
    mockUseInboxStore.mockImplementation((selector: (state: unknown) => unknown) =>
      selector({ filter: 'audit', setFilter, selectedItemId: null, selectItem: vi.fn() }))
    mockUseInboxItems.mockReturnValue({ data: [], isLoading: false })

    render(<InboxListPane />)

    expect(screen.getByRole('heading', { name: '活动记录' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '已处理' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '返回收件箱' }))
    expect(setFilter).toHaveBeenCalledWith('pending')
  })

  it('offers no rules to add: LinX decides by itself', () => {
    mockUseInboxItems.mockReturnValue({ data: [], isLoading: false })
    render(<InboxListPane theme="light" />)
    fireEvent.pointerDown(screen.getByRole('button', { name: '更多操作' }), { button: 0 })
    expect(screen.getByRole('menuitem', { name: '活动记录' })).toBeInTheDocument()
    expect(screen.queryByText(/规则/)).toBeNull()
  })

  it('uses >=44px mobile touch targets for header and quick-approve controls', () => {
    const { rerender } = render(
      <InboxList
        filter="pending"
        setFilter={vi.fn()}
        selectedItemId={null}
        selectItem={vi.fn()}
        items={[]}
        isLoading={false}
        summary={{ total: 1, pending: 1, audit: 0, autoWaiting: 1, autoApproved: 0 }}
        autoWaiting={[{
          id: 'auto-1',
          title: '读取日程',
          remainingLabel: '3 分钟后',
          confidenceLabel: '高把握',
          detail: 'calendar.ttl',
        }]}
        onApproveWaiting={vi.fn()}
        onRejectWaiting={vi.fn()}
        onTakeOverWaiting={vi.fn()}
        selectedIndex={-1}
        onItemKeyDown={vi.fn()}
        registerItemRef={vi.fn()}
      />,
    )

    for (const name of ['待处理 1', '已处理', '更多操作', '现在批准', '拒绝', '我来判断']) {
      const btn = screen.getByRole('button', { name })
      expect(btn.className).toMatch(/max-md:(?:min-)?h-11/)
      expect(btn.className).toMatch(/max-md:(?:min-)?w-11/)
    }

    rerender(
      <InboxList
        filter="audit"
        setFilter={vi.fn()}
        selectedItemId={null}
        selectItem={vi.fn()}
        items={[]}
        isLoading={false}
        summary={{ total: 0, pending: 0, audit: 0, autoWaiting: 0, autoApproved: 0 }}
        autoWaiting={[]}
        onApproveWaiting={vi.fn()}
        onRejectWaiting={vi.fn()}
        onTakeOverWaiting={vi.fn()}
        selectedIndex={-1}
        onItemKeyDown={vi.fn()}
        registerItemRef={vi.fn()}
      />,
    )

    const backBtn = screen.getByRole('button', { name: '返回收件箱' })
    expect(backBtn.className).toMatch(/max-md:(?:min-)?h-11/)
    expect(backBtn.className).toMatch(/max-md:(?:min-)?w-11/)
  })
})
