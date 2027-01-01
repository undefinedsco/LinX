import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  HOST_SESSION_TAKEOVER_CONFIRM_TEXT,
  HostSessionSendChoiceCard,
  HostSessionStatusBadge,
  HostSessionSuperAgentControl,
} from './HostSessionControlBar'
import {
  HOST_HARNESS_READONLY_SEND_MESSAGE,
  HostHarnessContinuationError,
} from './host-harness-conversation'

describe('HostSessionStatusBadge', () => {
  it('renders nothing for null, muted 只读 pill for readonly, and amber 运行中 pill for active', () => {
    const { rerender, container } = render(<HostSessionStatusBadge kind={null} />)
    expect(container).toBeEmptyDOMElement()

    rerender(<HostSessionStatusBadge kind="readonly" reason="Antigravity 暂未开放原地续聊接口，当前仅同步历史记录" />)
    const roBadge = screen.getByTestId('host-session-status-badge')
    expect(roBadge).toHaveAttribute('data-status', 'readonly')
    expect(roBadge).toHaveAttribute('title', 'Antigravity 暂未开放原地续聊接口，当前仅同步历史记录')
    expect(roBadge).toHaveTextContent('只读')

    rerender(<HostSessionStatusBadge kind="active" />)
    const activeBadge = screen.getByTestId('host-session-status-badge')
    expect(activeBadge).toHaveAttribute('data-status', 'active')
    expect(activeBadge).toHaveTextContent('运行中')
  })
})

describe('HostSessionSendChoiceCard', () => {
  it('shows FORK 出来 and 保持只读 for client-side readonly send interception', () => {
    const onChooseMode = vi.fn()
    const onKeepReadOnly = vi.fn()
    const error = new HostHarnessContinuationError({
      code: 'session_readonly',
      prompt: '继续分析这个问题',
      canFork: true,
      canTakeover: false,
      message: 'Antigravity 暂未开放原地续聊接口，当前仅同步历史记录。',
    })

    const { rerender } = render(
      <HostSessionSendChoiceCard
        error={error}
        onChooseMode={onChooseMode}
        onKeepReadOnly={onKeepReadOnly}
      />,
    )

    expect(screen.getByText('当前会话仅支持只读，无法原地续聊')).toBeInTheDocument()
    expect(
      screen.getByText('Antigravity 暂未开放原地续聊接口，当前仅同步历史记录。可点「FORK 出来」基于当前上下文新开分支继续对话。'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '杀掉接过来' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument()

    const forkBtn = screen.getByRole('button', { name: 'FORK 出来' })
    const keepBtn = screen.getByRole('button', { name: '保持只读' })
    expect(forkBtn.className).toContain('max-md:min-h-11')
    expect(keepBtn.className).toContain('max-md:min-h-11')

    fireEvent.click(forkBtn)
    expect(onChooseMode).toHaveBeenCalledWith('fork')
    fireEvent.click(keepBtn)
    expect(onKeepReadOnly).toHaveBeenCalledTimes(1)

    // Falls back to plain interface explanation when error.message is the generic default.
    rerender(
      <HostSessionSendChoiceCard
        error={new HostHarnessContinuationError({
          code: 'session_readonly',
          prompt: '继续分析这个问题',
          canFork: false,
          canTakeover: false,
          message: HOST_HARNESS_READONLY_SEND_MESSAGE,
        })}
        onChooseMode={onChooseMode}
        onKeepReadOnly={onKeepReadOnly}
      />,
    )
    expect(screen.getByText('该工具暂未开放原地续聊接口，当前仅同步历史记录。')).toBeInTheDocument()
  })

  it('shows 3 options for 409 session_busy when canTakeover is true, with 1-tap inline confirmation', () => {
    const onChooseMode = vi.fn()
    const onKeepReadOnly = vi.fn()
    const error = new HostHarnessContinuationError({
      code: 'session_busy',
      prompt: '继续跑测试',
      canFork: true,
      canTakeover: true,
      message: 'busy',
      status: 409,
    })

    const { rerender } = render(
      <HostSessionSendChoiceCard
        error={error}
        onChooseMode={onChooseMode}
        onKeepReadOnly={onKeepReadOnly}
      />,
    )

    const card = screen.getByTestId('host-session-send-choice-card')
    const layoutRow = card.firstElementChild as HTMLElement
    expect(layoutRow.className).toContain('flex-col')
    expect(layoutRow.className).toContain('sm:flex-row')
    expect(screen.getByText('电脑端正在运行此会话，直接续聊会冲突')).toBeInTheDocument()
    expect(screen.getByText(/建议直接 FORK/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'FORK 出来' }))
    expect(onChooseMode).toHaveBeenCalledWith('fork')

    // Inline confirmation protects takeover.
    fireEvent.click(screen.getByRole('button', { name: '杀掉接过来' }))
    expect(onChooseMode).toHaveBeenCalledTimes(1)
    expect(screen.getByText(HOST_SESSION_TAKEOVER_CONFIRM_TEXT)).toBeInTheDocument()

    // Cancel returns cleanly to the choice card without firing takeover or dismissing.
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onChooseMode).toHaveBeenCalledTimes(1)
    expect(onKeepReadOnly).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'FORK 出来' })).toBeInTheDocument()

    // Confirm fires takeover.
    fireEvent.click(screen.getByRole('button', { name: '杀掉接过来' }))
    fireEvent.click(screen.getByRole('button', { name: '确认接管' }))
    expect(onChooseMode).toHaveBeenLastCalledWith('takeover')

    // Loading state disables action buttons while keeping 保持只读 clickable.
    rerender(
      <HostSessionSendChoiceCard
        error={error}
        retryingMode="fork"
        onChooseMode={onChooseMode}
        onKeepReadOnly={onKeepReadOnly}
      />,
    )
    expect(screen.getByRole('button', { name: '正在 FORK…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '杀掉接过来' })).toBeDisabled()
    const keepBtn = screen.getByRole('button', { name: '保持只读' })
    expect(keepBtn).not.toBeDisabled()
    fireEvent.click(keepBtn)
    expect(onKeepReadOnly).toHaveBeenCalledTimes(1)
  })

  it('hides 杀掉接过来 on session_busy when canTakeover is false', () => {
    const error = new HostHarnessContinuationError({
      code: 'session_busy',
      prompt: '继续',
      canFork: true,
      canTakeover: false,
      message: 'busy',
      status: 409,
    })

    render(
      <HostSessionSendChoiceCard
        error={error}
        onChooseMode={vi.fn()}
        onKeepReadOnly={vi.fn()}
      />,
    )

    expect(screen.getByText('电脑端远程托管/锁定中，无法直接接管，请点「FORK 出来」基于当前上下文新开分支继续。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'FORK 出来' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '杀掉接过来' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保持只读' })).toBeInTheDocument()
  })

  it('displays sanitized backend reason under execution_failed', () => {
    const error = new HostHarnessContinuationError({
      code: 'execution_failed',
      prompt: '接管',
      canFork: true,
      canTakeover: false,
      message: '远程托管会话不支持终止本地进程',
      status: 500,
    })

    render(
      <HostSessionSendChoiceCard
        error={error}
        onChooseMode={vi.fn()}
        onKeepReadOnly={vi.fn()}
      />,
    )

    expect(screen.getByText('续聊或接管失败')).toBeInTheDocument()
    expect(screen.getByText('远程托管会话不支持终止本地进程')).toBeInTheDocument()
  })

  it('renders retry option for device_offline', () => {
    const onChooseMode = vi.fn()
    const error = new HostHarnessContinuationError({
      code: 'device_offline',
      prompt: '重试这条',
      canFork: false,
      canTakeover: false,
      message: 'offline',
      status: 202,
    })

    render(
      <HostSessionSendChoiceCard
        error={error}
        onChooseMode={onChooseMode}
        onKeepReadOnly={vi.fn()}
      />,
    )

    expect(screen.getByText('宿主机未在线，暂时无法续聊')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试发送' }))
    expect(onChooseMode).toHaveBeenCalledWith('resume')
  })
})

describe('HostSessionSuperAgentControl', () => {
  it('renders promote button for resumable sessions and disables it for readonly sessions', () => {
    const onPromote = vi.fn()
    const { rerender } = render(
      <HostSessionSuperAgentControl
        resumable={true}
        onPromote={onPromote}
        onDemote={vi.fn()}
      />,
    )
    const btn = screen.getByTestId('host-session-promote-button')
    expect(btn).not.toBeDisabled()
    fireEvent.click(btn)
    expect(onPromote).toHaveBeenCalledTimes(1)

    rerender(
      <HostSessionSuperAgentControl
        resumable={false}
        onPromote={onPromote}
        onDemote={vi.fn()}
      />,
    )
    expect(screen.getByTestId('host-session-promote-button')).toBeDisabled()
  })

  it('renders promoted state badge for pending/aligned/queued/failed with roadmapUrl tooltip, realign, and demote controls', () => {
    const onPromote = vi.fn()
    const onDemote = vi.fn()
    const { rerender } = render(
      <HostSessionSuperAgentControl
        resumable={true}
        superagent={{
          status: 'promoted',
          alignmentStatus: 'pending',
          authorityRoot: 'https://id.undefineds.cn/gbb-cloud/',
          roadmapUrl: 'https://id.undefineds.cn/gbb-cloud/projects/demo/ROADMAP.md',
        }}
        onPromote={onPromote}
        onDemote={onDemote}
      />,
    )
    expect(screen.getByTestId('host-session-superagent-control')).toHaveAttribute('data-alignment', 'pending')
    expect(screen.getByText('SuperAgent · 等待本机对齐')).toBeInTheDocument()
    expect(screen.getByText('SuperAgent · 等待本机对齐').parentElement).toHaveAttribute(
      'title',
      expect.stringContaining('projects/demo/ROADMAP.md'),
    )

    rerender(
      <HostSessionSuperAgentControl
        resumable={true}
        superagent={{
          status: 'promoted',
          alignmentStatus: 'queued',
          authorityRoot: 'https://id.undefineds.cn/gbb-cloud/',
        }}
        onPromote={onPromote}
        onDemote={onDemote}
      />,
    )
    expect(screen.getByText('SuperAgent · 已排队')).toBeInTheDocument()

    rerender(
      <HostSessionSuperAgentControl
        resumable={true}
        superagent={{
          status: 'promoted',
          alignmentStatus: 'failed',
          authorityRoot: 'https://id.undefineds.cn/gbb-cloud/',
          alignmentError: 'worker offline',
        }}
        onPromote={onPromote}
        onDemote={onDemote}
      />,
    )
    expect(screen.getByText('SuperAgent · 对齐失败')).toBeInTheDocument()
    expect(screen.getByText('SuperAgent · 对齐失败').parentElement).toHaveAttribute(
      'title',
      expect.stringContaining('worker offline'),
    )

    rerender(
      <HostSessionSuperAgentControl
        resumable={true}
        superagent={{
          status: 'promoted',
          alignmentStatus: 'aligned',
          authorityRoot: 'https://id.undefineds.cn/gbb-cloud/',
          lastAlignedAt: '2027-01-01T10:00:00.000Z',
        }}
        onPromote={onPromote}
        onDemote={onDemote}
      />,
    )
    const container = screen.getByTestId('host-session-superagent-control')
    expect(container).toHaveAttribute('data-state', 'promoted')
    expect(container).toHaveAttribute('data-alignment', 'aligned')
    expect(screen.getByText('SuperAgent · 已对齐')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('host-session-realign-button'))
    expect(onPromote).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('host-session-demote-button'))
    expect(onDemote).toHaveBeenCalledTimes(1)
  })

  it('offers Fork 晋升 for non-resumable sessions with canFork: true while keeping in-place promote disabled', () => {
    const onPromote = vi.fn()
    const onPromoteFork = vi.fn()
    render(
      <HostSessionSuperAgentControl
        resumable={false}
        canFork={true}
        onPromote={onPromote}
        onPromoteFork={onPromoteFork}
        onDemote={vi.fn()}
      />,
    )
    expect(screen.getByTestId('host-session-promote-button')).toBeDisabled()
    const forkBtn = screen.getByTestId('host-session-fork-promote-button')
    expect(forkBtn).not.toBeDisabled()
    fireEvent.click(forkBtn)
    expect(onPromoteFork).toHaveBeenCalledTimes(1)
    expect(onPromote).not.toHaveBeenCalled()
  })
})
