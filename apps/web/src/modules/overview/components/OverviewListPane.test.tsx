import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useOverviewStore } from '../app/store'

const mockCreateProjectFolder = vi.fn()
const mockRefetchFolders = vi.fn()
const mockRefetchTracks = vi.fn()
const mockUseProjectTracks = vi.fn()
const mockUsePodProjectFolders = vi.fn()
const mockUseOverviewAutonomy = vi.fn()
const mockUseThreadIndex = vi.fn()

vi.mock('@/modules/chat', () => ({
  useThreadIndex: () => mockUseThreadIndex(),
}))

vi.mock('../data/overview-collections', () => ({
  useOverviewLiveSubscriptions: () => undefined,
  useProjectTracks: () => mockUseProjectTracks(),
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
      selectedTrackId: null,
      projectSubTab: 'roadmap',
      roadmapFilter: 'all',
      compactLevel: 'projects',
    })
    mockUseThreadIndex.mockReturnValue({ data: [] })
    mockUseProjectTracks.mockReturnValue({
      data: [
        { id: 't1.ttl', workspace: `${POD}projects/trip/`, title: '定机票', trackStage: 'in_progress', status: 'active' },
      ],
      isLoading: false,
      isError: false,
      refetch: mockRefetchTracks,
    })
    mockUsePodProjectFolders.mockReturnValue({
      podBaseUrl: POD,
      folders: [{ uri: `${POD}projects/trip/`, name: 'trip' }],
      isLoading: false,
      isError: false,
      refetch: mockRefetchFolders,
      createProjectFolder: mockCreateProjectFolder,
      isCreatingFolder: false,
    })
    mockUseOverviewAutonomy.mockReturnValue({
      pendingDecisions: [
        { id: 'a1', toolName: '确认酒店预算', target: `${POD}projects/trip/hotel.md`, status: 'pending' },
      ],
      aiDecisions: [
        { id: 'd1', approval: { id: 'd1', target: `${POD}projects/trip/` }, workspace: `${POD}projects/trip/`, title: '整理行程表' },
      ],
      grants: [],
      grantUseCounts: new Map(),
      isLoading: false,
      actions: {},
    })
  })

  it('renders 64px project rows under unified search header with pending badge, weak AI decision count, uncategorized row, and no device strip', () => {
    render(<OverviewListPane />)

    const header = screen.getByTestId('overview-list-header')
    expect(header).toHaveClass('h-12')
    expect(header.firstElementChild?.querySelector('input')).not.toBeNull()
    expect(screen.getByLabelText('搜索项目')).toHaveClass('h-8')
    const projectRow = screen.getByTestId('overview-project-row')
    expect(projectRow).toHaveClass('h-16')
    expect(projectRow).toHaveTextContent('trip')
    expect(projectRow).toHaveTextContent('/projects/trip/')
    expect(projectRow).toHaveTextContent('1 项')
    expect(projectRow).toHaveTextContent('AI 代决 1')
    expect(screen.getByLabelText('1 项等你拍板')).toBeInTheDocument()
    expect(screen.getByTestId('overview-uncategorized-row')).toHaveClass('h-16')
    expect(screen.queryByText(/在线设备/)).not.toBeInTheDocument()

    fireEvent.click(projectRow)
    expect(useOverviewStore.getState().selectedProjectUri).toBe(`${POD}projects/trip/`)
    expect(useOverviewStore.getState().compactLevel).toBe('project')
  })

  it('creates a new /projects/ folder from the + button and selects it', async () => {
    mockCreateProjectFolder.mockResolvedValue({ uri: `${POD}projects/study/`, name: 'study' })
    render(<OverviewListPane />)

    fireEvent.click(screen.getByRole('button', { name: '新建项目' }))
    fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: 'Study' } })
    fireEvent.click(screen.getByRole('button', { name: '创建' }))

    await waitFor(() => expect(mockCreateProjectFolder).toHaveBeenCalledWith('Study'))
    expect(useOverviewStore.getState().selectedProjectUri).toBe(`${POD}projects/study/`)
  })

  it('surfaces load errors with a retry button instead of showing an empty state', () => {
    mockUsePodProjectFolders.mockReturnValue({
      podBaseUrl: POD,
      folders: [],
      isLoading: false,
      isError: true,
      refetch: mockRefetchFolders,
      createProjectFolder: mockCreateProjectFolder,
      isCreatingFolder: false,
    })
    mockUseProjectTracks.mockReturnValue({
      data: [],
      isLoading: false,
      isError: true,
      refetch: mockRefetchTracks,
    })

    render(<OverviewListPane />)

    const alert = screen.getByTestId('overview-list-error')
    expect(alert).toHaveTextContent('没能读取项目与进度')
    expect(screen.queryByText(/还没有项目/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(mockRefetchFolders).toHaveBeenCalledTimes(1)
    expect(mockRefetchTracks).toHaveBeenCalledTimes(1)
  })

  it('filters projects and shows an empty-search state with clear button', () => {
    render(<OverviewListPane />)

    const searchInput = screen.getByLabelText('搜索项目')
    // Matches linked track title even when folder slug differs.
    fireEvent.change(searchInput, { target: { value: '定机票' } })
    expect(screen.getByTestId('overview-project-row')).toHaveTextContent('trip')
    expect(screen.queryByTestId('overview-uncategorized-row')).not.toBeInTheDocument()

    // No matches → clean empty-search state with clear button.
    fireEvent.change(searchInput, { target: { value: '不存在的项目XYZ' } })
    expect(screen.queryByTestId('overview-project-row')).not.toBeInTheDocument()
    expect(screen.getByText('没找到匹配的项目')).toBeInTheDocument()

    const clearButtons = screen.getAllByRole('button', { name: '清除搜索' })
    expect(clearButtons.length).toBeGreaterThanOrEqual(2)
    fireEvent.click(clearButtons[clearButtons.length - 1])
    expect(screen.getByTestId('overview-project-row')).toHaveTextContent('trip')
    expect(screen.getByTestId('overview-uncategorized-row')).toBeInTheDocument()
  })
})
