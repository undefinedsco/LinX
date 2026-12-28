import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useOverviewStore } from '../app/store'

const mockRotateDevSession = vi.fn()
const mockAssignVerifierSession = vi.fn()
const mockUpdateFeature = vi.fn()
const mockCreateFeature = vi.fn()
const mockDeleteFeature = vi.fn()
const mockMarkReviewed = vi.fn()
const mockRevokeGrant = vi.fn()
const mockResolveApproval = vi.fn()
const mockListPodFolderContents = vi.fn()
const mockReadProjectContext = vi.fn()
const mockWriteProjectContext = vi.fn()
const mockUseProjectFeatures = vi.fn()
const mockUseOverviewAutonomy = vi.fn()

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({ session: { info: { webId: 'https://id.example/alice#me' }, fetch: vi.fn() } }),
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({ db: { kind: 'mock-db' } }),
}))

vi.mock('@/modules/chat', () => ({
  useThreadIndex: () => ({ data: [{ id: 'temp-1', title: '临时会话', workspace: null }] }),
}))

vi.mock('@/modules/chat/services/project-context', () => ({
  emptyProjectContext: (workspace: string) => ({ workspace, instructions: '', memoryEnabled: true, memories: [] }),
  readProjectContext: (...args: unknown[]) => mockReadProjectContext(...args),
  writeProjectContext: (...args: unknown[]) => mockWriteProjectContext(...args),
}))

vi.mock('../data/overview-collections', () => ({
  listPodFolderContents: (...args: unknown[]) => mockListPodFolderContents(...args),
  useProjectFeatures: () => mockUseProjectFeatures(),
  useOverviewAutonomy: () => mockUseOverviewAutonomy(),
  useProjectFeatureMutations: () => ({
    createFeature: { mutateAsync: mockCreateFeature, isPending: false },
    updateFeature: { mutate: mockUpdateFeature, isPending: false },
    rotateDevSession: { mutateAsync: mockRotateDevSession, isPending: false },
    assignVerifierSession: { mutateAsync: mockAssignVerifierSession, isPending: false },
    deleteFeature: { mutate: mockDeleteFeature, isPending: false },
  }),
}))

vi.mock('./OverviewListPane', () => ({
  OverviewListPane: () => <div data-testid="overview-list-stub">Overview list</div>,
}))

import { OverviewContentPane } from './OverviewContentPane'
import { OverviewAutonomyPanel } from './OverviewAutonomyPanel'

const POD = 'https://pod.example/alice/'
const PROJECT_URI = `${POD}projects/alpha/`

const FEATURE = {
  id: 'feat-1.ttl',
  workspace: PROJECT_URI,
  title: 'Roadmap Engine',
  description: 'Deliver end-to-end overview',
  roadmapStage: 'dev',
  status: 'active',
  devSessionRef: 'session-dev-1',
  devSessionLabel: 'Dev Session #1',
  devSessionHealth: 'healthy',
  verifierSessionRef: 'session-ver-1',
  verifierSessionLabel: 'Verifier #1',
  handoffSummary: 'Schema ready',
  metadata: { historySessions: [], checklist: [{ id: 'c1', text: 'Write tests', done: false }] },
}

const GRANT = {
  id: 'grant-1',
  title: '允许写入文档目录',
  target: PROJECT_URI,
  action: 'write',
}

const AI_DECISION = {
  id: 'dec-1',
  approval: { id: 'dec-1', toolName: 'write_doc', status: 'approved' },
  state: { grantId: 'grant-1', confidence: 'high', decidedAt: '2026-12-28T10:00:00Z' },
  grant: GRANT,
  title: 'write_doc',
  reason: '命中文档授权规则',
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
      selectedFeatureId: 'feat-1.ttl',
      projectSubTab: 'roadmap',
      roadmapFilter: 'all',
      compactLevel: 'feature',
    })
    mockUseProjectFeatures.mockReturnValue({ data: [FEATURE], isLoading: false })
    mockUseOverviewAutonomy.mockReturnValue({
      pendingDecisions: [{ id: 'p-1', toolName: 'deploy_staging', status: 'pending', target: PROJECT_URI }],
      aiDecisions: [AI_DECISION],
      grants: [GRANT],
      grantUseCounts: new Map([['grant-1', 3]]),
      isLoading: false,
      actions: {
        markReviewed: { mutate: mockMarkReviewed, isPending: false },
        revokeGrant: { mutate: mockRevokeGrant, isPending: false },
        takeOver: { mutate: vi.fn(), isPending: false },
        resolveApproval: { mutate: mockResolveApproval, isPending: false },
      },
    })
    mockListPodFolderContents.mockResolvedValue([
      { url: `${PROJECT_URI}docs/`, name: 'docs', isContainer: true },
      { url: `${PROJECT_URI}README.md`, name: 'README.md', isContainer: false },
    ])
    mockReadProjectContext.mockResolvedValue({
      workspace: PROJECT_URI,
      instructions: 'Keep changes minimal.',
      memoryEnabled: true,
      memories: [{ id: 'm1', text: 'Ship via staging', createdAt: '2026-12-28T00:00:00Z' }],
    })
    mockWriteProjectContext.mockImplementation(async ({ context }: { context: unknown }) => context)
  })

  it('switches across Roadmap, 文件夹, and 说明与记忆 sub-tabs', async () => {
    const onOpenInFiles = vi.fn()
    render(<OverviewContentPane onOpenInFiles={onOpenInFiles} />)

    expect(screen.getByTestId('overview-roadmap-tab')).toBeInTheDocument()
    expect(screen.getByTestId('overview-pending-strip')).toHaveTextContent('等你拍板（1）')
    expect(screen.getByTestId('overview-ai-decisions-strip')).toHaveTextContent('AI 已代决 (1) · 未打扰你')

    fireEvent.click(screen.getByRole('tab', { name: '文件夹' }))
    expect(await screen.findByText('README.md')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '在「文件」Tab 中打开' }))
    expect(onOpenInFiles).toHaveBeenCalledWith(PROJECT_URI)

    fireEvent.click(screen.getByRole('tab', { name: '说明与记忆' }))
    expect(await screen.findByDisplayValue('Keep changes minimal.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '保存上下文' }))
    await waitFor(() => expect(mockWriteProjectContext).toHaveBeenCalledTimes(1))
  })

  it('supports AI decision review/revoke, dev session rotation, and enforces Dev !== Verifier', async () => {
    mockRotateDevSession.mockResolvedValue({})
    mockAssignVerifierSession.mockRejectedValue(new Error('独立验收会话不能与开发会话相同（Dev !== Verifier）'))

    const onOpenChat = vi.fn()
    render(<OverviewContentPane onOpenChat={onOpenChat} />)

    fireEvent.click(screen.getByRole('button', { name: '认可' }))
    expect(mockMarkReviewed).toHaveBeenCalledWith(AI_DECISION.approval)

    fireEvent.click(screen.getByRole('button', { name: '以后这类问我（收权）' }))
    expect(mockRevokeGrant).toHaveBeenCalledWith(GRANT)

    fireEvent.click(screen.getByRole('button', { name: '直达续聊' }))
    expect(onOpenChat).toHaveBeenCalledWith('session-dev-1')

    fireEvent.click(screen.getByRole('button', { name: '交接换新会话' }))
    fireEvent.change(screen.getByLabelText('新 Dev 会话引用'), { target: { value: 'session-dev-2' } })
    fireEvent.change(screen.getByLabelText('交接摘要'), { target: { value: '切换新会话' } })
    fireEvent.click(screen.getByRole('button', { name: '确认交接' }))
    await waitFor(() => expect(mockRotateDevSession).toHaveBeenCalledWith(expect.objectContaining({
      nextSessionRef: 'session-dev-2',
      handoffSummary: '切换新会话',
    })))

    fireEvent.change(screen.getByLabelText('独立验收会话引用'), { target: { value: 'session-dev-1' } })
    fireEvent.click(screen.getByRole('button', { name: '指派' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Dev !== Verifier')
  })

  it('drills back on compact mobile viewports', () => {
    render(<OverviewContentPane compact />)
    expect(screen.getByTestId('overview-feature-detail')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(useOverviewStore.getState().compactLevel).toBe('project')
  })

  it('renders cross-project AI auto-decisions and Grant Wiki controls in OverviewAutonomyPanel', () => {
    render(<OverviewAutonomyPanel />)
    expect(screen.getByTestId('autonomy-ai-decision-row')).toHaveTextContent('命中文档授权规则')
    expect(screen.getByTestId('autonomy-grant-row')).toHaveTextContent('允许写入文档目录')
    expect(screen.getByTestId('autonomy-grant-row')).toHaveTextContent('已使用 3 次')

    fireEvent.click(screen.getByRole('button', { name: '收回' }))
    expect(mockRevokeGrant).toHaveBeenCalledWith(GRANT)
  })
})
