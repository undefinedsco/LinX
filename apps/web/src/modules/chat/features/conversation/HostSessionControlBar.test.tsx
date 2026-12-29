import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  HOST_SESSION_TAKEOVER_CONFIRM_TEXT,
  HostSessionSendChoiceCard,
  HostSessionStatusBadge,
} from './HostSessionControlBar'
import { HostHarnessContinuationError } from './host-harness-conversation'

describe('HostSessionStatusBadge', () => {
  it('renders nothing for null, muted 只读 pill for readonly, and amber 运行中 pill for active', () => {
    const { rerender, container } = render(<HostSessionStatusBadge kind={null} />)
    expect(container).toBeEmptyDOMElement()

    rerender(<HostSessionStatusBadge kind="readonly" />)
    const roBadge = screen.getByTestId('host-session-status-badge')
    expect(roBadge).toHaveAttribute('data-status', 'readonly')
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
      message: 'readonly',
    })

    render(
      <HostSessionSendChoiceCard
        error={error}
        onChooseMode={onChooseMode}
        onKeepReadOnly={onKeepReadOnly}
      />,
    )

    expect(screen.getByText('当前会话仅支持只读，无法原地续聊')).toBeInTheDocument()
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

    expect(screen.getByText('电脑端正在使用此会话，无法原地续聊')).toBeInTheDocument()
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

    expect(screen.getByRole('button', { name: 'FORK 出来' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '杀掉接过来' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保持只读' })).toBeInTheDocument()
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
