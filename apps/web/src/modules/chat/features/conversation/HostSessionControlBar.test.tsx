import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  HOST_SESSION_FORK_PLACEHOLDER,
  HOST_SESSION_TAKEOVER_CONFIRM_TEXT,
  HOST_SESSION_TAKEOVER_PLACEHOLDER,
  HostSessionControlBar,
  getHostSessionComposerCopy,
} from './HostSessionControlBar'
import type { HostHarnessControlCapabilities } from './host-harness-conversation'

const resumableCaps: HostHarnessControlCapabilities = {
  isReadOnly: false,
  resumable: true,
  canTakeover: true,
  canFork: true,
  sessionStatus: 'active',
}

const readOnlyForkableCaps: HostHarnessControlCapabilities = {
  isReadOnly: true,
  resumable: false,
  canTakeover: false,
  canFork: true,
  sessionStatus: 'completed',
}

describe('getHostSessionComposerCopy', () => {
  it('leaves non-host conversations unlocked with default placeholder', () => {
    expect(getHostSessionComposerCopy({
      isHostHarness: false,
      mode: 'view-only',
      capabilities: readOnlyForkableCaps,
    })).toEqual({ sendLocked: false })
  })

  it('locks view-only mode and unlocks FORK/takeover modes with clear placeholders', () => {
    expect(getHostSessionComposerCopy({
      isHostHarness: true,
      mode: 'view-only',
      capabilities: readOnlyForkableCaps,
    })).toEqual({
      sendLocked: true,
      disabledReason: '此会话为只读记录，点击上方「FORK 出来」可新开分支继续',
    })
    expect(getHostSessionComposerCopy({
      isHostHarness: true,
      mode: 'fork',
      capabilities: readOnlyForkableCaps,
    })).toEqual({
      sendLocked: false,
      placeholder: HOST_SESSION_FORK_PLACEHOLDER,
    })
    expect(getHostSessionComposerCopy({
      isHostHarness: true,
      mode: 'takeover',
      capabilities: resumableCaps,
    })).toEqual({
      sendLocked: false,
      placeholder: HOST_SESSION_TAKEOVER_PLACEHOLDER,
    })
  })
})

describe('HostSessionControlBar', () => {
  it('shows all 3 modes on resumable sessions with inline takeover confirmation', () => {
    const onModeChange = vi.fn()
    const onConfirmTakeover = vi.fn()

    render(
      <HostSessionControlBar
        capabilities={resumableCaps}
        mode="resume"
        onModeChange={onModeChange}
        onConfirmTakeover={onConfirmTakeover}
      />,
    )

    expect(screen.getByText('电脑端运行中')).toBeInTheDocument()
    const viewOnlyBtn = screen.getByRole('button', { name: '只读' })
    const takeoverBtn = screen.getByRole('button', { name: '杀掉接过来' })
    const forkBtn = screen.getByRole('button', { name: 'FORK 出来' })

    expect(viewOnlyBtn.className).toContain('max-md:min-h-11')
    expect(takeoverBtn.className).toContain('max-md:min-h-11')
    expect(forkBtn.className).toContain('max-md:min-h-11')

    fireEvent.click(viewOnlyBtn)
    expect(onModeChange).toHaveBeenCalledWith('view-only')

    fireEvent.click(forkBtn)
    expect(onModeChange).toHaveBeenCalledWith('fork')

    // Takeover requires 1-tap inline confirmation.
    fireEvent.click(takeoverBtn)
    expect(onConfirmTakeover).not.toHaveBeenCalled()
    expect(screen.getByText(HOST_SESSION_TAKEOVER_CONFIRM_TEXT)).toBeInTheDocument()

    // Cancel closes confirmation without firing takeover.
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onConfirmTakeover).not.toHaveBeenCalled()
    expect(screen.queryByTestId('host-session-takeover-confirm')).not.toBeInTheDocument()

    // Confirm triggers takeover callback.
    fireEvent.click(screen.getByRole('button', { name: '杀掉接过来' }))
    fireEvent.click(screen.getByRole('button', { name: '确认接管' }))
    expect(onConfirmTakeover).toHaveBeenCalledTimes(1)
  })

  it('hides 杀掉接过来 on read-only sessions and allows switching straight into FORK mode', () => {
    const onModeChange = vi.fn()
    const { rerender } = render(
      <HostSessionControlBar
        capabilities={readOnlyForkableCaps}
        mode="view-only"
        onModeChange={onModeChange}
      />,
    )

    expect(screen.getByText('此会话为只读记录，仅实时同步')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '杀掉接过来' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '恢复续聊' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'FORK 出来' }))
    expect(onModeChange).toHaveBeenCalledWith('fork')

    rerender(
      <HostSessionControlBar
        capabilities={readOnlyForkableCaps}
        mode="fork"
        onModeChange={onModeChange}
      />,
    )
    expect(screen.getByTestId('host-session-fork-pill')).toHaveTextContent('FORK 模式 · 将新开可续聊分支')
    fireEvent.click(screen.getByRole('button', { name: '退出' }))
    expect(onModeChange).toHaveBeenLastCalledWith('view-only')
  })

  it('shows 恢复续聊 when user proactively switched a resumable session into 只读 mode', () => {
    const onModeChange = vi.fn()
    render(
      <HostSessionControlBar
        capabilities={resumableCaps}
        mode="view-only"
        onModeChange={onModeChange}
      />,
    )

    expect(screen.getByText('只读模式 · 仅实时同步，不影响电脑端')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '恢复续聊' }))
    expect(onModeChange).toHaveBeenCalledWith('resume')
  })

  it('shows armed takeover pill and cancels back to resume', () => {
    const onModeChange = vi.fn()
    render(
      <HostSessionControlBar
        capabilities={resumableCaps}
        mode="takeover"
        onModeChange={onModeChange}
      />,
    )

    expect(screen.getByTestId('host-session-takeover-pill')).toHaveTextContent('接管模式 · 下条消息将结束电脑端进程并接管')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onModeChange).toHaveBeenCalledWith('resume')
  })
})
