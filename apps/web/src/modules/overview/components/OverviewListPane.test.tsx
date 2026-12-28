import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useOverviewStore } from '../app/store'

const mockCreateProjectFolder = vi.fn()
const mockUseProjectFeatures = vi.fn()
const mockUsePodProjectFolders = vi.fn()
const mockUseOverviewAutonomy = vi.fn()
const mockUseThreadIndex = vi.fn()

vi.mock('@/modules/chat', () => ({
  useThreadIndex: () => mockUseThreadIndex(),
}))

vi.mock('../data/overview-collections', () => ({
  useProjectFeatures: () => mockUseProjectFeatures(),
  usePodProjectFolders: () => mockUsePodProjectFolders(),
  useOverviewAutonomy: () => mockUseOverviewAutonomy(),
}))

import { OverviewListPane } from './OverviewListPane'

const POD = 'https://pod.example/alice/'

describe('OverviewListPane', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useOverviewStore.setState({
      selectedProjectUri: null,
      selectedFeatureId: null,
      projectSubTab: 'roadmap',
      roadmapFilter: 'all',
      compactLevel: 'projects',
    })
    mockUseThreadIndex.mockReturnValue({ data: [] })
    mockUseProjectFeatures.mockReturnValue({
      data: [
        { id: 'f1.ttl', workspace: `${POD}projects/alpha/`, title: 'Feature One', roadmapStage: 'dev', status: 'active' },
      ],
      isLoading: false,
    })
    mockUsePodProjectFolders.mockReturnValue({
      podBaseUrl: POD,
      folders: [{ uri: `${POD}projects/alpha/`, name: 'alpha' }],
      isLoading: false,
      createProjectFolder: mockCreateProjectFolder,
      isCreatingFolder: false,
    })
    mockUseOverviewAutonomy.mockReturnValue({
      pendingDecisions: [
        { id: 'a1', toolName: 'approve-alpha', target: `${POD}projects/alpha/spec.md`, status: 'pending' },
      ],
      aiDecisions: [
        { id: 'd1', approval: { id: 'd1', target: `${POD}projects/alpha/` }, workspace: `${POD}projects/alpha/`, title: 'auto-op' },
      ],
      grants: [],
      grantUseCounts: new Map(),
      isLoading: false,
      actions: {},
    })
  })

  it('renders 64px project rows with pending badge, weak AI decision count, uncategorized row, and no device strip', () => {
    render(<OverviewListPane />)

    expect(screen.getByTestId('overview-list-header')).toHaveClass('h-12')
    const projectRow = screen.getByTestId('overview-project-row')
    expect(projectRow).toHaveClass('h-16')
    expect(projectRow).toHaveTextContent('alpha')
    expect(projectRow).toHaveTextContent('/projects/alpha/')
    expect(projectRow).toHaveTextContent('1 个特性')
    expect(projectRow).toHaveTextContent('AI 代决 1')
    expect(screen.getByLabelText('1 项待拍板')).toBeInTheDocument()
    expect(screen.getByTestId('overview-uncategorized-row')).toHaveClass('h-16')
    expect(screen.queryByText(/在线设备/)).not.toBeInTheDocument()

    fireEvent.click(projectRow)
    expect(useOverviewStore.getState().selectedProjectUri).toBe(`${POD}projects/alpha/`)
    expect(useOverviewStore.getState().compactLevel).toBe('project')
  })

  it('creates a new /projects/ folder from the + button and selects it', async () => {
    mockCreateProjectFolder.mockResolvedValue({ uri: `${POD}projects/gamma/`, name: 'gamma' })
    render(<OverviewListPane />)

    fireEvent.click(screen.getByRole('button', { name: '新建项目文件夹' }))
    fireEvent.change(screen.getByLabelText('项目文件夹名称'), { target: { value: 'Gamma' } })
    fireEvent.click(screen.getByRole('button', { name: '创建' }))

    await waitFor(() => expect(mockCreateProjectFolder).toHaveBeenCalledWith('Gamma'))
    expect(useOverviewStore.getState().selectedProjectUri).toBe(`${POD}projects/gamma/`)
  })
})
