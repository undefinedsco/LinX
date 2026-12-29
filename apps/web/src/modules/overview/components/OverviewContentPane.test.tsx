import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useOverviewStore } from '../app/store'

const mockRotateOwnerSession = vi.fn()
const mockAssignReviewerSession = vi.fn()
const mockUpdateTrack = vi.fn()
const mockCreateTrack = vi.fn()
const mockDeleteTrack = vi.fn()
const mockMigrateLegacyTracks = vi.fn()
const mockMarkReviewed = vi.fn()
const mockRevokeGrant = vi.fn()
const mockResolveApproval = vi.fn()
const mockCreateGrant = vi.fn()
const mockListProjectWikiDocs = vi.fn()
const mockReadPodTextFile = vi.fn()
const mockWritePodMarkdownFile = vi.fn()
const mockReadProjectContext = vi.fn()
const mockWriteProjectContext = vi.fn()
const mockUseProjectTracks = vi.fn()
const mockUsePodProjectFolders = vi.fn()
const mockUseOverviewAutonomy = vi.fn()

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({ session: { info: { webId: 'https://id.example/alice#me' }, fetch: vi.fn() } }),
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({ db: { kind: 'mock-db' } }),
}))

vi.mock('@/modules/chat', () => ({
  useThreadIndex: () => ({ data: [{ id: 'temp-1', title: '临时对话', workspace: null }] }),
}))

vi.mock('@/modules/chat/components/Markdown', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown-preview">{content}</div>,
}))

vi.mock('@/modules/chat/services/project-context', () => ({
  emptyProjectContext: (workspace: string) => ({ workspace, instructions: '', memoryEnabled: true, memories: [] }),
  readProjectContext: (...args: unknown[]) => mockReadProjectContext(...args),
  writeProjectContext: (...args: unknown[]) => mockWriteProjectContext(...args),
}))

vi.mock('../data/overview-collections', () => ({
  useOverviewLiveSubscriptions: () => undefined,
  listProjectWikiDocs: (...args: unknown[]) => mockListProjectWikiDocs(...args),
  readPodTextFile: (...args: unknown[]) => mockReadPodTextFile(...args),
  writePodMarkdownFile: (...args: unknown[]) => mockWritePodMarkdownFile(...args),
  usePodProjectFolders: () => mockUsePodProjectFolders(),
  useProjectTracks: () => mockUseProjectTracks(),
  useOverviewAutonomy: () => mockUseOverviewAutonomy(),
  useProjectTrackMutations: () => ({
    createTrack: { mutateAsync: mockCreateTrack, isPending: false },
    updateTrack: { mutate: mockUpdateTrack, isPending: false },
    rotateOwnerSession: { mutateAsync: mockRotateOwnerSession, isPending: false },
    assignReviewerSession: { mutateAsync: mockAssignReviewerSession, isPending: false },
    deleteTrack: { mutate: mockDeleteTrack, isPending: false },
    migrateLegacyTracks: { mutateAsync: mockMigrateLegacyTracks, isPending: false },
  }),
}))

vi.mock('./OverviewListPane', () => ({
  OverviewListPane: () => <div data-testid="overview-list-stub">Overview list</div>,
}))

import { OverviewContentPane } from './OverviewContentPane'
import { OverviewAutonomyPanel } from './OverviewAutonomyPanel'

const POD = 'https://pod.example/alice/'
const PROJECT_URI = `${POD}projects/home/`

const TRACK = {
  id: 'track-1.ttl',
  workspace: PROJECT_URI,
  title: '选客厅瓷砖',
  description: '对比哑光与柔光砖，控制在预算内',
  trackStage: 'in_progress',
  status: 'active',
  tags: ['硬装', '预算'],
  ownerSessionRef: 'https://pod.example/chat/owner-1',
  ownerSessionLabel: '建材对比对话',
  ownerSessionHealth: 'healthy',
  reviewerSessionRef: 'https://pod.example/chat/reviewer-1',
  reviewerSessionLabel: '独立核价对话',
  handoffSummary: '已挑出两款候选',
  metadata: { historySessions: [], checklist: [{ id: 'c1', text: '索要小样', done: false }] },
}

const GRANT = {
  id: 'grant-1',
  title: '允许整理资料夹',
  target: PROJECT_URI,
  action: 'organize',
}

const AI_DECISION = {
  id: 'dec-1',
  approval: { id: 'dec-1', toolName: '归档报价单', status: 'approved' },
  state: { grantId: 'grant-1', confidence: 'high', decidedAt: '2026-12-28T10:00:00Z' },
  grant: GRANT,
  title: '归档报价单',
  reason: '符合你允许的规则',
  risk: 'low',
  grantId: 'grant-1',
  reviewed: false,
  decidedAt: '2026-12-28T10:00:00Z',
  workspace: PROJECT_URI,
}

describe('OverviewContentPane & OverviewAutonomyPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useOverviewStore.setState({
      selectedProjectUri: PROJECT_URI,
      selectedTrackId: 'track-1.ttl',
      projectSubTab: 'roadmap',
      roadmapFilter: 'all',
      compactLevel: 'track',
    })
    mockUsePodProjectFolders.mockReturnValue({
      podBaseUrl: POD,
      folders: [{ uri: PROJECT_URI, name: 'home' }],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    })
    mockUseProjectTracks.mockReturnValue({
      data: [TRACK],
      canonicalCount: 1,
      legacyItems: [],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    })
    mockUseOverviewAutonomy.mockReturnValue({
      pendingDecisions: [{ id: 'p-1', toolName: '确认定金金额', status: 'pending', target: PROJECT_URI }],
      aiDecisions: [AI_DECISION],
      grants: [GRANT],
      grantUseCounts: new Map([['grant-1', 3]]),
      isLoading: false,
      isError: false,
      actions: {
        markReviewed: { mutate: mockMarkReviewed, isPending: false },
        revokeGrant: { mutate: mockRevokeGrant, isPending: false },
        takeOver: { mutate: vi.fn(), isPending: false },
        resolveApproval: { mutate: mockResolveApproval, isPending: false },
        createGrant: { mutateAsync: mockCreateGrant, isPending: false },
      },
    })
    mockListProjectWikiDocs.mockResolvedValue([
      { url: `${PROJECT_URI}wiki/decisions.md`, name: 'decisions.md', relativePath: 'wiki/decisions.md', extension: '.md' },
      { url: `${PROJECT_URI}ROADMAP.md`, name: 'ROADMAP.md', relativePath: 'ROADMAP.md', extension: '.md' },
    ])
    mockReadPodTextFile.mockImplementation(async ({ url }: { url: string }) => {
      if (url.endsWith('ROADMAP.md')) return '# 项目路线图\n\n- 完成硬装选材'
      if (url.endsWith('decisions.md')) return '# 决策记录\n\n选定哑光砖'
      return null
    })
    mockWritePodMarkdownFile.mockResolvedValue(undefined)
    mockReadProjectContext.mockResolvedValue({
      workspace: PROJECT_URI,
      instructions: '优先考虑环保材料。',
      memoryEnabled: true,
      memories: [{ id: 'm1', text: '总预算 20 万以内', createdAt: '2026-12-28T00:00:00Z' }],
    })
    mockWriteProjectContext.mockImplementation(async ({ context }: { context: unknown }) => context)
  })

  it('renders 路线图 (with ROADMAP.md preview), 自动审批, and 知识百科 sub-tabs with non-technical copy', async () => {
    const onOpenInFiles = vi.fn()
    render(<OverviewContentPane onOpenInFiles={onOpenInFiles} />)

    expect(screen.getByRole('tab', { name: '路线图' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '自动审批' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '知识百科' })).toBeInTheDocument()

    expect(screen.getByTestId('overview-roadmap-tab')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '#硬装' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '#预算' })).toBeInTheDocument()
    expect(screen.getByTestId('overview-pending-strip')).toHaveTextContent('等你拍板（1）')
    expect(screen.getByTestId('overview-ai-decisions-strip')).toHaveTextContent('AI 已代决 (1) · 未打扰你')
    expect(screen.getByText('熟悉上下文 · 可直接续聊')).toBeInTheDocument()
    expect(screen.getByText('上次交接要点：已挑出两款候选')).toBeInTheDocument()
    expect(await screen.findByTestId('overview-roadmap-markdown-card')).toHaveTextContent('完成硬装选材')
    expect(screen.queryByText(/staging|发版|SuperAgent|热会话|Verifier/i)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '自动审批' }))
    expect(screen.getByTestId('overview-autonomy-panel')).toBeInTheDocument()
    expect(screen.getByText('哪些可以自己批（1）')).toBeInTheDocument()
    expect(screen.getByTestId('autonomy-grant-row')).toHaveTextContent('允许整理资料夹')

    fireEvent.click(screen.getByRole('tab', { name: '知识百科' }))
    expect(await screen.findByRole('button', { name: 'wiki/decisions.md' })).toBeInTheDocument()
    expect(await screen.findByText(/选定哑光砖/)).toBeInTheDocument()
    expect(await screen.findByDisplayValue('优先考虑环保材料。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(mockWriteProjectContext).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getAllByRole('button', { name: '在「文件」中打开' })[0])
    expect(onOpenInFiles).toHaveBeenCalledWith(PROJECT_URI)
  })

  it('creates a new wiki markdown doc under /wiki/ in 知识百科', async () => {
    useOverviewStore.setState({ selectedTrackId: null, projectSubTab: 'wiki', compactLevel: 'project' })
    render(<OverviewContentPane />)

    await screen.findByRole('button', { name: 'wiki/decisions.md' })
    fireEvent.click(screen.getByRole('button', { name: '新建百科' }))
    fireEvent.change(screen.getByLabelText('百科标题'), { target: { value: 'tile guide' } })
    fireEvent.change(screen.getByLabelText('百科内容'), { target: { value: '# Tile Guide\n\nMatte first' } })
    fireEvent.click(screen.getByRole('button', { name: '保存百科' }))

    await waitFor(() => expect(mockWritePodMarkdownFile).toHaveBeenCalledWith(expect.objectContaining({
      url: `${PROJECT_URI}wiki/tile-guide.md`,
      parentContainerUri: `${PROJECT_URI}wiki/`,
      content: '# Tile Guide\n\nMatte first',
    })))
  })

  it('auto-selects the first project on desktop when none is selected', async () => {
    useOverviewStore.setState({
      selectedProjectUri: null,
      selectedTrackId: null,
      projectSubTab: 'roadmap',
      compactLevel: 'projects',
    })
    render(<OverviewContentPane />)

    await waitFor(() => expect(useOverviewStore.getState().selectedProjectUri).toBe(PROJECT_URI))
  })

  it('supports creating real auto-approval grant rules via preset and custom form', async () => {
    mockCreateGrant.mockResolvedValue({ id: 'g-new' })
    render(<OverviewAutonomyPanel workspaceUri={PROJECT_URI} />)

    expect(screen.getByTestId('autonomy-ai-decision-row')).toHaveTextContent('符合你允许的规则')
    expect(screen.getByTestId('autonomy-grant-row')).toHaveTextContent('允许整理资料夹')
    expect(screen.getByTestId('autonomy-grant-row')).toHaveTextContent('已用 3 次')

    // Preset matching existing organize grant is disabled; update-notes preset writes a real grant.
    expect(screen.getByRole('button', { name: '整理项目文件夹' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '更新说明与笔记' }))
    await waitFor(() => expect(mockCreateGrant).toHaveBeenCalledWith(expect.objectContaining({
      target: PROJECT_URI,
      action: 'write',
      title: '更新说明与笔记',
      riskCeiling: 'low',
    })))

    // Custom rule form
    fireEvent.click(screen.getByRole('button', { name: '新增规则' }))
    fireEvent.change(screen.getByLabelText('规则名称'), { target: { value: '自动汇总周报' } })
    fireEvent.change(screen.getByLabelText('允许动作'), { target: { value: 'summarize' } })
    fireEvent.click(screen.getByRole('button', { name: '保存规则' }))
    await waitFor(() => expect(mockCreateGrant).toHaveBeenCalledWith(expect.objectContaining({
      title: '自动汇总周报',
      action: 'summarize',
      target: PROJECT_URI,
      riskCeiling: 'low',
    })))

    fireEvent.click(screen.getByRole('button', { name: '收回' }))
    expect(mockRevokeGrant).toHaveBeenCalledWith(GRANT)
  })

  it('supports AI decision review/revoke, owner conversation rotation, and owner !== reviewer guard', async () => {
    mockRotateOwnerSession.mockResolvedValue({})
    mockAssignReviewerSession.mockRejectedValue(new Error('独立把关对话不能与当前跟进对话相同'))

    const onOpenChat = vi.fn()
    render(<OverviewContentPane onOpenChat={onOpenChat} />)

    fireEvent.click(screen.getByRole('button', { name: '认可' }))
    expect(mockMarkReviewed).toHaveBeenCalledWith(AI_DECISION.approval)

    fireEvent.click(screen.getByRole('button', { name: '以后这类问我' }))
    expect(mockRevokeGrant).toHaveBeenCalledWith(GRANT)

    fireEvent.click(screen.getByRole('button', { name: '继续聊' }))
    expect(onOpenChat).toHaveBeenCalledWith('https://pod.example/chat/owner-1')

    fireEvent.click(screen.getByRole('button', { name: '换新对话' }))
    fireEvent.change(screen.getByLabelText('新跟进对话'), { target: { value: 'https://pod.example/chat/owner-2' } })
    fireEvent.change(screen.getByLabelText('上次交接要点'), { target: { value: '已拿到小样' } })
    fireEvent.click(screen.getByRole('button', { name: '确认换新对话' }))
    await waitFor(() => expect(mockRotateOwnerSession).toHaveBeenCalledWith(expect.objectContaining({
      nextSessionRef: 'https://pod.example/chat/owner-2',
      handoffSummary: '已拿到小样',
    })))

    fireEvent.change(screen.getByLabelText('独立把关对话'), { target: { value: 'https://pod.example/chat/owner-1' } })
    fireEvent.click(screen.getByRole('button', { name: '指派' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('独立把关对话不能与当前跟进对话相同')
  })

  it('drills back on compact mobile viewports', () => {
    render(<OverviewContentPane compact />)
    expect(screen.getByTestId('overview-track-detail')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(useOverviewStore.getState().compactLevel).toBe('project')
  })

  it('filters pending tracks strictly to pending_decision or directly linked approvals', () => {
    const unrelatedTrack = {
      ...TRACK,
      id: 'track-active.ttl',
      title: '无关进行中事项',
      status: 'active',
      ownerSessionRef: 'https://pod.example/chat/other-owner',
      reviewerSessionRef: 'https://pod.example/chat/other-reviewer',
    }
    const pendingTrack = {
      ...TRACK,
      id: 'track-pending.ttl',
      title: '需要拍板的事项',
      status: 'pending_decision',
    }
    const linkedTrack = {
      ...TRACK,
      id: 'track-linked.ttl',
      title: '关联待拍板事项',
      status: 'active',
      ownerSessionRef: 'https://pod.example/chat/linked-owner',
    }
    useOverviewStore.setState({ selectedTrackId: null, roadmapFilter: 'pending', compactLevel: 'project' })
    mockUseProjectTracks.mockReturnValue({ data: [unrelatedTrack, pendingTrack, linkedTrack], isLoading: false, isError: false, refetch: vi.fn() })
    mockUseOverviewAutonomy.mockReturnValue({
      pendingDecisions: [
        { id: 'p-1', toolName: '确认定金金额', status: 'pending', target: PROJECT_URI, session: 'https://pod.example/chat/linked-owner' },
      ],
      aiDecisions: [],
      grants: [],
      grantUseCounts: new Map(),
      isLoading: false,
      isError: false,
      actions: {
        markReviewed: { mutate: mockMarkReviewed, isPending: false },
        revokeGrant: { mutate: mockRevokeGrant, isPending: false },
        takeOver: { mutate: vi.fn(), isPending: false },
        resolveApproval: { mutate: mockResolveApproval, isPending: false },
        createGrant: { mutateAsync: mockCreateGrant, isPending: false },
      },
    })

    render(<OverviewContentPane />)
    const rows = screen.getAllByTestId('overview-track-row')
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => row.textContent)).toEqual(expect.arrayContaining([
      expect.stringContaining('需要拍板的事项'),
      expect.stringContaining('关联待拍板事项'),
    ]))
    expect(screen.queryByText('无关进行中事项')).toBeNull()
  })

  it('shows an inline error when creating a progress track fails', async () => {
    mockCreateTrack.mockRejectedValueOnce(new Error('暂时无法保存进度项'))
    useOverviewStore.setState({ selectedTrackId: null, compactLevel: 'project' })

    render(<OverviewContentPane />)
    fireEvent.click(screen.getByRole('button', { name: '记一项' }))
    fireEvent.change(screen.getByLabelText('事项标题'), { target: { value: '确认橱柜尺寸' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法保存进度项')
  })

  it('shows a non-destructive migration banner for legacy project-tracks and preserves ROADMAP.md preview', async () => {
    const legacyItem = {
      ...TRACK,
      id: 'legacy-1.ttl',
      title: '旧版进度条目',
      source: 'legacy_track' as const,
    }
    mockMigrateLegacyTracks.mockResolvedValue([legacyItem])
    useOverviewStore.setState({ selectedTrackId: null, compactLevel: 'project', projectSubTab: 'roadmap' })
    mockUseProjectTracks.mockReturnValue({
      data: [legacyItem],
      canonicalCount: 0,
      legacyItems: [legacyItem],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    })

    render(<OverviewContentPane />)

    expect(screen.getByTestId('overview-legacy-migration-banner')).toHaveTextContent('检测到 1 条旧版进度记录')
    expect(screen.getByText('旧记录')).toBeInTheDocument()
    expect(await screen.findByTestId('overview-roadmap-markdown-card')).toHaveTextContent('完成硬装选材')

    fireEvent.click(screen.getByRole('button', { name: '一键迁移' }))
    await waitFor(() => expect(mockMigrateLegacyTracks).toHaveBeenCalledWith([legacyItem]))
  })
})
