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
  it('renders an empty state and Level 2 back header when there are no sessions', () => {
    const onBack = vi.fn()
    render(
      <HostSessionListView
        chatTitle="Worker Surface"
        threads={[]}
        onBack={onBack}
        onSelectThread={vi.fn()}
      />,
    )
    expect(screen.getByTestId('host-session-list-header')).toHaveClass('h-12')
    expect(screen.getByTestId('host-session-list-empty')).toBeInTheDocument()
    expect(screen.getByText('暂无会话记录')).toBeInTheDocument()
    expect(screen.getByText('电脑上的对话同步后会显示在这里')).toBeInTheDocument()
    expect(screen.queryByLabelText('搜索会话')).not.toBeInTheDocument()

    const backButton = screen.getByRole('button', { name: '返回聊天列表' })
    expect(backButton).toHaveClass('max-md:h-11', 'max-md:w-11')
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
    // Search stays hidden when count <= 8.
    expect(screen.queryByLabelText('搜索会话')).not.toBeInTheDocument()

    fireEvent.click(rows[0])
    expect(onSelectThread).toHaveBeenCalledTimes(1)
    expect(onSelectThread).toHaveBeenCalledWith('hs_newer')

    fireEvent.keyDown(rows[0], { key: 'ArrowDown' })
    expect(onSelectThread).toHaveBeenLastCalledWith('hs_older')
  })

  it('shows client-side search when more than 8 sessions exist and filters by title/folder/branch', () => {
    const threads = Array.from({ length: 10 }, (_, idx) => makeSession(idx + 1))
    render(
      <HostSessionListView
        chatTitle="Worker Surface"
        threads={threads}
        onBack={vi.fn()}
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
})
