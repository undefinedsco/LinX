import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HostSessionHeaderBar, HostSessionListView } from './HostSessionListView'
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
  it('renders an empty state when there are no sessions', () => {
    render(
      <HostSessionListView
        chatTitle="Worker Surface"
        threads={[]}
        onSelectThread={vi.fn()}
      />,
    )
    expect(screen.getByTestId('host-session-list-empty')).toBeInTheDocument()
    expect(screen.getByText('暂无会话记录')).toBeInTheDocument()
    expect(screen.queryByLabelText('搜索会话')).not.toBeInTheDocument()
  })

  it('sorts sessions newest-updated first, shows badges/chips, and selects exact threadId', () => {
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
        onSelectThread={onSelectThread}
      />,
    )

    const rows = screen.getAllByTestId('host-session-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('新会话')
    expect(rows[0]).toHaveTextContent('待输入')
    expect(rows[0]).toHaveTextContent('beta')
    expect(rows[0]).toHaveTextContent('feat/session-list')
    expect(rows[0]).toHaveTextContent('12 条消息')
    expect(rows[1]).toHaveTextContent('旧会话')
    expect(rows[1]).toHaveTextContent('已完成')
    // Search stays hidden when count <= 8.
    expect(screen.queryByLabelText('搜索会话')).not.toBeInTheDocument()

    fireEvent.click(rows[0])
    expect(onSelectThread).toHaveBeenCalledTimes(1)
    expect(onSelectThread).toHaveBeenCalledWith('hs_newer')
  })

  it('shows client-side search when more than 8 sessions exist and filters by title/folder/branch', () => {
    const threads = Array.from({ length: 10 }, (_, idx) => makeSession(idx + 1))
    render(
      <HostSessionListView
        chatTitle="Worker Surface"
        threads={threads}
        onSelectThread={vi.fn()}
      />,
    )

    const searchInput = screen.getByLabelText('搜索会话')
    expect(screen.getAllByTestId('host-session-row')).toHaveLength(10)

    fireEvent.change(searchInput, { target: { value: 'branch-10' } })
    const filtered = screen.getAllByTestId('host-session-row')
    expect(filtered).toHaveLength(1)
    expect(filtered[0]).toHaveTextContent('会话 10')

    fireEvent.change(searchInput, { target: { value: 'non-existent-session' } })
    expect(screen.getByText('没有匹配的会话')).toBeInTheDocument()
  })

  it('renders HostSessionHeaderBar with session count, folder/branch pills, and back button', () => {
    const onBack = vi.fn()
    render(
      <HostSessionHeaderBar
        sessionCount={84}
        thread={{
          id: 'hs_42',
          title: '排查查询延迟',
          metadata: {
            hostHarness: {
              cwd: '/Users/dev/projects/xpod',
              gitBranch: 'staging',
            },
          },
        }}
        onBack={onBack}
      />,
    )

    expect(screen.getByTestId('host-session-header-bar')).toHaveTextContent('排查查询延迟')
    expect(screen.getByTestId('host-session-header-bar')).toHaveTextContent('xpod')
    expect(screen.getByTestId('host-session-header-bar')).toHaveTextContent('staging')
    fireEvent.click(screen.getByRole('button', { name: '会话列表 (84)' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})
