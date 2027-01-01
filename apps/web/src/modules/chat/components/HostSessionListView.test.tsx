import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HostSessionListView } from './HostSessionListView'
import type { HostSessionMetadataCandidate } from '../domain/host-session-chat'

function makeSession(index: number, overrides: Partial<HostSessionMetadataCandidate> = {}): HostSessionMetadataCandidate {
  const updatedAt = new Date(Date.UTC(2026, 11, 20 + (index % 8), index % 24, 0, 0)).toISOString()
  return {
    id: `hs_${index}`,
    title: `会话 ${index}`,
    updatedAt,
    metadata: {
      protocols: {
        hostHarness: {
          source: 'host-harness',
          status: index % 3 === 0 ? 'active' : index % 3 === 1 ? 'waiting_input' : 'completed',
          cwd: `/Users/dev/repos/repo-${index}`,
          gitBranch: `branch-${index}`,
          messageCount: index + 2,
          lastMessagePreview: `预览消息 ${index}`,
          updatedAt,
        },
      },
    },
    ...overrides,
  }
}

describe('HostSessionListView', () => {
  it('renders a single h-12 header bar with back, title, count, collapsible search, and + button without global compactNavigation', () => {
    const onBack = vi.fn()
    const onNewSession = vi.fn()
    render(
      <HostSessionListView
        chatTitle="Worker Surface"
        threads={[]}
        isCompact
        compactNavigation={<button type="button" aria-label="收件箱">铃铛</button>}
        onBack={onBack}
        onSelectThread={vi.fn()}
        onNewSession={onNewSession}
      />,
    )
    expect(screen.queryByTestId('host-session-search-header')).not.toBeInTheDocument()
    const header = screen.getByTestId('host-session-list-header')
    expect(header).toHaveClass('h-12')
    expect(header).not.toContainElement(screen.queryByRole('button', { name: '收件箱' }))
    expect(screen.getByTestId('host-session-breadcrumb')).toHaveTextContent('Worker Surface')
    expect(screen.getByTestId('host-session-list-empty')).toBeInTheDocument()
    expect(screen.getByText('暂无会话记录')).toBeInTheDocument()
    expect(screen.getByText('电脑上的对话同步后会显示在这里')).toBeInTheDocument()

    // Expand inline search, then close it on Escape
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    const searchInput = screen.getByRole('textbox', { name: '搜索会话' })
    expect(header).toContainElement(searchInput)
    fireEvent.keyDown(searchInput, { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: '搜索会话' })).not.toBeInTheDocument()

    // New session (+) button invokes handler
    fireEvent.click(screen.getByRole('button', { name: '新建会话' }))
    expect(onNewSession).toHaveBeenCalledTimes(1)

    const backButton = screen.getByRole('button', { name: '返回聊天列表' })
    expect(backButton).toHaveClass('max-md:h-11')
    fireEvent.click(backButton)
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('uses flat 64px WeChat rows, sorts newest-updated first, and selects exact threadId', () => {
    const onSelectThread = vi.fn()
    const threads: HostSessionMetadataCandidate[] = [
      {
        id: 'hs_older',
        title: '旧会话',
        metadata: JSON.stringify({
          protocols: {
            hostHarness: {
              source: 'host-harness',
              status: 'completed',
              cwd: '/workspace/alpha',
              gitBranch: 'main',
              updatedAt: '2026-12-26T00:00:00.000Z',
            },
          },
        }),
      },
      {
        id: 'hs_newer',
        title: '新会话',
        metadata: {
          protocols: {
            hostHarness: {
              source: 'host-harness',
              status: 'waiting_input',
              cwd: '/workspace/beta',
              gitBranch: 'feat/session-list',
              messageCount: 12,
              lastMessagePreview: '等待确认下一步操作',
              updatedAt: '2026-12-28T06:00:00.000Z',
            },
          },
        },
      },
    ]

    render(
      <HostSessionListView
        chatTitle="Worker Surface"
        threads={threads}
        selectedThreadId="hs_older"
        onBack={vi.fn()}
        onSelectThread={onSelectThread}
      />,
    )

    const rows = screen.getAllByTestId('host-session-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveClass('h-16')
    expect(rows[0].querySelector('img')).toBeNull()
    expect(rows[0]).toHaveTextContent('新会话')
    expect(rows[0]).toHaveTextContent('等待确认下一步操作')
    expect(rows[0]).toHaveTextContent('待输入')
    expect(rows[0]).toHaveAttribute('aria-selected', 'false')

    expect(rows[1]).toHaveClass('h-16')
    expect(rows[1]).toHaveTextContent('旧会话')
    expect(rows[1]).toHaveTextContent('alpha · main')
    expect(rows[1].querySelector('.text-muted-foreground\\/60')?.textContent).toContain('main')
    expect(rows[1]).not.toHaveTextContent('已完成')
    expect(rows[1]).toHaveAttribute('aria-selected', 'true')
    // Search is always visible even when count <= 8.
    expect(screen.getByLabelText('搜索会话')).toBeInTheDocument()

    fireEvent.click(rows[0])
    expect(onSelectThread).toHaveBeenCalledTimes(1)
    expect(onSelectThread).toHaveBeenCalledWith('hs_newer')

    fireEvent.keyDown(rows[0], { key: 'ArrowDown' })
    expect(onSelectThread).toHaveBeenLastCalledWith('hs_older')
  })

  it('renders 运行中 badge on active rows, 只读 badge on resumable:false rows, and no badge on idle resumable rows', () => {
    const threads: HostSessionMetadataCandidate[] = [
      {
        id: 'hs_active',
        title: '活跃会话',
        metadata: { protocols: { hostHarness: { source: 'host-harness', status: 'active', resumable: true, updatedAt: '2026-12-28T09:00:00.000Z' } } },
      },
      {
        id: 'hs_ro',
        title: '只读会话',
        metadata: { protocols: { hostHarness: { source: 'host-harness', status: 'completed', resumable: false, updatedAt: '2026-12-28T08:00:00.000Z' } } },
      },
      {
        id: 'hs_idle',
        title: '空闲会话',
        metadata: { protocols: { hostHarness: { source: 'host-harness', status: 'completed', updatedAt: '2026-12-28T07:00:00.000Z' } } },
      },
    ]

    render(
      <HostSessionListView
        chatTitle="Worker Surface"
        threads={threads}
        onBack={vi.fn()}
        onSelectThread={vi.fn()}
      />,
    )

    const rows = screen.getAllByTestId('host-session-row')
    expect(rows[0].querySelector('[data-testid="host-session-status-badge"]')?.textContent).toBe('运行中')
    expect(rows[1].querySelector('[data-testid="host-session-status-badge"]')?.textContent).toBe('只读')
    expect(rows[2].querySelector('[data-testid="host-session-status-badge"]')).toBeNull()
  })

  it('renders 离线 badge only when deviceOnline is explicitly false', () => {
    const threads: HostSessionMetadataCandidate[] = [
      {
        id: 'hs_offline',
        title: '离线会话',
        metadata: { protocols: { hostHarness: { source: 'host-harness', deviceOnline: false, updatedAt: '2026-12-28T09:00:00.000Z' } } },
      },
      {
        id: 'hs_online',
        title: '在线会话',
        metadata: { protocols: { hostHarness: { source: 'host-harness', deviceOnline: true, updatedAt: '2026-12-28T08:00:00.000Z' } } },
      },
      {
        id: 'hs_unknown',
        title: '旧会话',
        metadata: { protocols: { hostHarness: { source: 'host-harness', updatedAt: '2026-12-28T07:00:00.000Z' } } },
      },
    ]

    render(
      <HostSessionListView
        chatTitle="Worker Surface"
        threads={threads}
        onBack={vi.fn()}
        onSelectThread={vi.fn()}
      />,
    )

    const rows = screen.getAllByTestId('host-session-row')
    expect(rows[0].querySelector('[data-testid="host-session-offline-badge"]')?.textContent).toBe('离线')
    expect(rows[1].querySelector('[data-testid="host-session-offline-badge"]')).toBeNull()
    expect(rows[2].querySelector('[data-testid="host-session-offline-badge"]')).toBeNull()
  })

  it('filters client-side by title/folder/branch and clears on Escape', () => {
    const threads = Array.from({ length: 10 }, (_, idx) => makeSession(idx + 1))
    render(
      <HostSessionListView
        chatTitle="Worker Surface"
        threads={threads}
        onBack={vi.fn()}
        onSelectThread={vi.fn()}
      />,
    )

    expect(screen.getAllByTestId('host-session-row')).toHaveLength(10)

    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    const searchInput = screen.getByRole('textbox', { name: '搜索会话' })
    fireEvent.change(searchInput, { target: { value: 'branch-10' } })
    const filtered = screen.getAllByTestId('host-session-row')
    expect(filtered).toHaveLength(1)
    expect(filtered[0]).toHaveTextContent('会话 10')

    fireEvent.change(searchInput, { target: { value: 'non-existent-session' } })
    expect(screen.getByText('没有匹配的会话')).toBeInTheDocument()

    fireEvent.keyDown(searchInput, { key: 'Escape' })
    expect(screen.getAllByTestId('host-session-row')).toHaveLength(10)
  })

  it('pins starred sessions, renders star indicator, filters by "收藏", and toggles via context menu and action button', async () => {
    const onSelectThread = vi.fn()
    const onToggleStar = vi.fn()
    const threads: HostSessionMetadataCandidate[] = [
      makeSession(1, {
        id: 'hs_starred',
        title: '常驻调度',
        starred: true,
        updatedAt: '2026-12-10T00:00:00.000Z',
        metadata: {
          protocols: { hostHarness: { source: 'host-harness', updatedAt: '2026-12-10T00:00:00.000Z' } },
        },
      }),
      makeSession(2, {
        id: 'hs_normal',
        title: '普通会话',
        starred: false,
        updatedAt: '2026-12-28T00:00:00.000Z',
      }),
    ]

    render(
      <HostSessionListView
        chatTitle="Worker Surface"
        threads={threads}
        onBack={vi.fn()}
        onSelectThread={onSelectThread}
        onToggleStar={onToggleStar}
      />,
    )

    const rows = screen.getAllByTestId('host-session-row')
    expect(rows.map((row) => row.getAttribute('data-thread-id'))).toEqual(['hs_starred', 'hs_normal'])
    expect(rows[0]).toHaveAttribute('data-starred', 'true')
    // Only ONE star indicator renders on the starred row (inside the direct star button)
    expect(screen.getAllByTestId('starred-session-indicator')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: '更多操作' })).not.toBeInTheDocument()

    // Search "收藏" matches starred session.
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    fireEvent.change(screen.getByRole('textbox', { name: '搜索会话' }), { target: { value: '收藏' } })
    expect(screen.getAllByTestId('host-session-row')).toHaveLength(1)
    expect(screen.getByTestId('host-session-row')).toHaveAttribute('data-thread-id', 'hs_starred')
    fireEvent.keyDown(screen.getByRole('textbox', { name: '搜索会话' }), { key: 'Escape' })

    const refreshedRows = screen.getAllByTestId('host-session-row')
    // Desktop right-click ContextMenu toggles star on normal row.
    fireEvent.contextMenu(refreshedRows[1])
    fireEvent.click(await screen.findByText('收藏'))
    expect(onToggleStar).toHaveBeenCalledWith('hs_normal', false)

    // Direct clickable star button toggles without selecting the row.
    const starButtons = screen.getAllByTestId('host-session-star-button')
    expect(starButtons).toHaveLength(2)
    expect(starButtons[0]).toHaveAttribute('aria-label', '取消收藏')
    expect(starButtons[0]).toHaveAttribute('aria-pressed', 'true')
    expect(starButtons[1]).toHaveAttribute('aria-label', '收藏')
    expect(starButtons[1]).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(starButtons[0])
    expect(onToggleStar).toHaveBeenCalledWith('hs_starred', true)
    expect(onSelectThread).not.toHaveBeenCalled()
    fireEvent.click(starButtons[1])
    expect(onToggleStar).toHaveBeenLastCalledWith('hs_normal', false)
    expect(onSelectThread).not.toHaveBeenCalled()
  })
  it('explains the bounded search and only queries on user request', () => {
    const lookup = vi.fn()
    const {rerender} = render(<HostSessionListView threads={[makeSession(1)]} onBack={vi.fn()} onSelectThread={vi.fn()} onFindMoreSessions={lookup} />)
    expect(lookup).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', {name:'搜索会话'}))
    expect(screen.getByText('搜索当前已加载的会话，较早会话可能未显示。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', {name:'查询此类型最近 200 个会话'}))
    expect(lookup).toHaveBeenCalledTimes(1)
    rerender(<HostSessionListView threads={[makeSession(1)]} onBack={vi.fn()} onSelectThread={vi.fn()} onFindMoreSessions={lookup} lookupStatus="done" />)
    expect(screen.getByText('已查询最近 200 个，仍可能有更早会话。')).toBeInTheDocument()
  })

  it('keeps the initial query explicit, disables while loading, retries errors, and retains local filter focus', () => {
    const lookup = vi.fn()
    const select = vi.fn()
    const threads = [makeSession(1), makeSession(2)]
    const view = (lookupStatus: 'idle' | 'loading' | 'done' | 'error') => (
      <HostSessionListView
        threads={threads}
        onBack={vi.fn()}
        onSelectThread={select}
        onFindMoreSessions={lookup}
        lookupStatus={lookupStatus}
        lookupPageState="initial"
      />
    )
    const { rerender } = render(view('idle'))
    expect(lookup).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    expect(screen.getByRole('status')).toHaveTextContent('搜索当前已加载的会话，较早会话可能未显示。')

    const input = screen.getByRole('textbox', { name: '搜索会话' })
    fireEvent.change(input, { target: { value: '会话 1' } })
    input.focus()
    expect(document.activeElement).toBe(input)
    expect(lookup).not.toHaveBeenCalled()
    expect(screen.getAllByTestId('host-session-row')).toHaveLength(1)

    const initialAction = screen.getByRole('button', { name: '查询此类型最近 200 个会话' })
    expect(fireEvent.mouseDown(initialAction)).toBe(false)
    fireEvent.click(initialAction)
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(input)
    expect(input).toHaveValue('会话 1')

    rerender(view('loading'))
    const loadingAction = screen.getByRole('button', { name: '查询此类型最近 200 个会话' })
    expect(loadingAction).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('正在查询最近 200 个会话…')
    expect(input).toHaveValue('会话 1')
    expect(document.activeElement).toBe(input)
    fireEvent.click(loadingAction)
    expect(lookup).toHaveBeenCalledTimes(1)

    rerender(view('error'))
    expect(screen.getByRole('status')).toHaveTextContent('查询失败，请重试。')
    const retryAction = screen.getByRole('button', { name: '查询此类型最近 200 个会话' })
    expect(retryAction).toBeEnabled()
    fireEvent.click(retryAction)
    expect(lookup).toHaveBeenCalledTimes(2)
    expect(input).toHaveValue('会话 1')

    fireEvent.click(screen.getByTestId('host-session-row'))
    expect(select).toHaveBeenCalledWith('hs_1')
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('renders the more state and only queries earlier pages on explicit action', () => {
    const lookup = vi.fn()
    const select = vi.fn()
    const view = (lookupStatus: 'idle' | 'loading' | 'done' | 'error') => (
      <HostSessionListView
        threads={[makeSession(1)]}
        onBack={vi.fn()}
        onSelectThread={select}
        onFindMoreSessions={lookup}
        lookupStatus={lookupStatus}
        lookupPageState="more"
      />
    )
    const { rerender } = render(view('done'))
    expect(lookup).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    expect(screen.getByRole('status')).toHaveTextContent('仍有更早会话，可继续查询。')
    expect(screen.queryByRole('button', { name: '查询此类型最近 200 个会话' })).not.toBeInTheDocument()
    const input = screen.getByRole('textbox', { name: '搜索会话' })
    fireEvent.change(input, { target: { value: '会话' } })
    expect(lookup).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '查询更早会话' }))
    expect(lookup).toHaveBeenCalledTimes(1)

    rerender(view('loading'))
    const loadingAction = screen.getByRole('button', { name: '查询更早会话' })
    expect(loadingAction).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('正在查询更早的会话…')
    fireEvent.click(loadingAction)
    expect(lookup).toHaveBeenCalledTimes(1)

    rerender(view('error'))
    expect(screen.getByRole('status')).toHaveTextContent('查询失败，请重试。')
    const retryAction = screen.getByRole('button', { name: '查询更早会话' })
    expect(retryAction).toBeEnabled()
    fireEvent.click(retryAction)
    expect(lookup).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByTestId('host-session-row'))
    expect(select).toHaveBeenCalledWith('hs_1')
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['end', '已读完当前可见的目录。'],
    ['legacy', '已载入有限范围的会话，当前服务无法继续查询更早会话。'],
    ['unsupported', '当前服务不支持查询更早的会话。'],
  ] as const)('renders the terminal %s state without query actions or extra requests', (lookupPageState, expectedStatus) => {
    const lookup = vi.fn()
    const select = vi.fn()
    const { unmount } = render(
      <HostSessionListView
        threads={[makeSession(1)]}
        onBack={vi.fn()}
        onSelectThread={select}
        onFindMoreSessions={lookup}
        lookupStatus="done"
        lookupPageState={lookupPageState}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    expect(screen.getByRole('status')).toHaveTextContent(expectedStatus)
    expect(screen.queryByRole('button', { name: '查询此类型最近 200 个会话' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '查询更早会话' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '从最近重新查询' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: '搜索会话' }), { target: { value: '会话' } })
    fireEvent.click(screen.getByTestId('host-session-row'))
    expect(select).toHaveBeenCalledWith('hs_1')
    expect(lookup).not.toHaveBeenCalled()
    unmount()
  })

  it('renders the restart state and requires a manual query from latest', () => {
    const lookup = vi.fn()
    const select = vi.fn()
    const view = (lookupStatus: 'idle' | 'loading' | 'done' | 'error') => (
      <HostSessionListView
        threads={[makeSession(1)]}
        onBack={vi.fn()}
        onSelectThread={select}
        onFindMoreSessions={lookup}
        lookupStatus={lookupStatus}
        lookupPageState="restart"
      />
    )
    const { rerender } = render(view('idle'))
    expect(lookup).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    expect(screen.getByRole('status')).toHaveTextContent('查询位置已失效，请从最近重新查询。')
    const restartAction = screen.getByRole('button', { name: '从最近重新查询' })
    fireEvent.click(restartAction)
    expect(lookup).toHaveBeenCalledTimes(1)

    rerender(view('loading'))
    const loadingAction = screen.getByRole('button', { name: '从最近重新查询' })
    expect(loadingAction).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('正在从最近重新查询会话…')
    fireEvent.click(loadingAction)
    expect(lookup).toHaveBeenCalledTimes(1)

    rerender(view('error'))
    expect(screen.getByRole('status')).toHaveTextContent('查询位置已失效，请从最近重新查询。')
    fireEvent.click(screen.getByRole('button', { name: '从最近重新查询' }))
    expect(lookup).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByTestId('host-session-row'))
    expect(select).toHaveBeenCalledWith('hs_1')
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('shows the unsupported message without a retry action when unsupported carries error', () => {
    const lookup = vi.fn()
    const select = vi.fn()
    render(
      <HostSessionListView
        threads={[makeSession(1)]}
        onBack={vi.fn()}
        onSelectThread={select}
        onFindMoreSessions={lookup}
        lookupStatus="error"
        lookupPageState="unsupported"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    expect(screen.getByRole('status')).toHaveTextContent('当前服务不支持查询更早的会话。')
    expect(screen.queryByRole('button', { name: '查询此类型最近 200 个会话' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '查询更早会话' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '从最近重新查询' })).not.toBeInTheDocument()
    expect(lookup).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('host-session-row'))
    expect(select).toHaveBeenCalledWith('hs_1')
    expect(lookup).not.toHaveBeenCalled()
  })

})
