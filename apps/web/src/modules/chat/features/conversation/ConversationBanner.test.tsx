import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ConversationBanner, type ConversationBannerRuntime } from './ConversationBanner'
import { HostHarnessContinuationError } from './host-harness-conversation'

const runtime: ConversationBannerRuntime = {
  matrixAuthorizationRequired: true,
  matrixAuthorizationError: null,
  matrixNativeGrantRequired: false,
  matrixAccountOrigin: null,
  isAuthorizingMatrix: false,
  authorizeMatrixAccess: vi.fn(async () => undefined),
  importMatrixAccess: vi.fn(async () => undefined),
  dismissMatrixNativeGrant: vi.fn(),
  serviceAccessError: null,
  isGrantingServiceAccess: false,
  grantServiceAccess: vi.fn(async () => undefined),
  reconnectStatus: 'error',
}

describe('ConversationBanner flow layout', () => {
  it.each(['load-error', 'matrix-authorization', 'service-access', 'offline', 'reconnect'] as const)(
    'renders %s in normal document flow instead of absolute overlay',
    (kind) => {
      render(
        <ConversationBanner
          kind={kind}
          runtime={runtime}
          loadErrorMessage="加载失败"
          onRetryLoad={() => undefined}
          onSynchronize={async () => undefined}
        />,
      )
      const alert = screen.getByRole('alert')
      expect(alert).not.toHaveClass('absolute')
      expect(alert).toHaveClass('shrink-0')
    },
  )

  it('renders calm readonly banner with explicit reason or descriptive fallback', () => {
    const { rerender } = render(
      <ConversationBanner
        kind="host-session-readonly"
        runtime={runtime}
        loadErrorMessage={null}
        onRetryLoad={() => undefined}
        onSynchronize={async () => undefined}
      />,
    )
    const banner = screen.getByRole('status')
    expect(banner).toHaveTextContent('该工具暂未开放原地续聊接口，当前仅支持查看历史记录，不支持直接续聊')
    expect(banner).not.toHaveClass('absolute')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()

    rerender(
      <ConversationBanner
        kind="host-session-readonly"
        runtime={{ ...runtime, hostSessionReadOnlyReason: '当前历史记录已归档，仅支持只读查看' }}
        loadErrorMessage={null}
        onRetryLoad={() => undefined}
        onSynchronize={async () => undefined}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('当前历史记录已归档，仅支持只读查看')
  })

  it('renders session_busy banner with fork/takeover confirmation/resume/dismiss and loading states', () => {
    const onRetry = vi.fn()
    const onDismiss = vi.fn()
    const error = new HostHarnessContinuationError({
      code: 'session_busy',
      prompt: '继续',
      canFork: true,
      canTakeover: true,
      message: 'busy',
      status: 409,
    })

    const { rerender } = render(
      <ConversationBanner
        kind="host-session-continuation"
        runtime={{ ...runtime, hostSessionContinuationError: error, dismissHostSessionContinuationError: onDismiss }}
        loadErrorMessage={null}
        onRetryLoad={() => undefined}
        onSynchronize={async () => undefined}
        onRetryHostSessionContinuation={onRetry}
      />,
    )

    const banner = screen.getByTestId('host-session-continuation-banner')
    expect(banner.className).toContain('flex-col')
    expect(banner.className).toContain('sm:flex-row')
    expect(screen.getByText('电脑端正在运行此会话，直接续聊会冲突')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'FORK 出来' }))
    expect(onRetry).toHaveBeenCalledWith('fork')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(onRetry).toHaveBeenCalledWith('resume')
    fireEvent.click(screen.getByRole('button', { name: '杀掉接过来' }))
    expect(screen.getByText('确认结束电脑端进程并接管此会话？')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onRetry).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: '杀掉接过来' }))
    fireEvent.click(screen.getByRole('button', { name: '确认接管' }))
    expect(onRetry).toHaveBeenLastCalledWith('takeover')
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)

    rerender(
      <ConversationBanner
        kind="host-session-continuation"
        runtime={{ ...runtime, hostSessionContinuationError: error, retryingHostSessionMode: 'fork', dismissHostSessionContinuationError: onDismiss }}
        loadErrorMessage={null}
        onRetryLoad={() => undefined}
        onSynchronize={async () => undefined}
        onRetryHostSessionContinuation={onRetry}
      />,
    )
    expect(screen.getByRole('button', { name: '正在 FORK…' })).toBeDisabled()
    const dismissBtn = screen.getByRole('button', { name: '关闭' })
    expect(dismissBtn).not.toBeDisabled()
    fireEvent.click(dismissBtn)
    expect(onDismiss).toHaveBeenCalledTimes(2)
  })

  it('hides 杀掉接过来 on session_busy banner when canTakeover is false', () => {
    const error = new HostHarnessContinuationError({
      code: 'session_busy',
      prompt: '继续',
      canFork: true,
      canTakeover: false,
      message: 'busy',
      status: 409,
    })

    render(
      <ConversationBanner
        kind="host-session-continuation"
        runtime={{ ...runtime, hostSessionContinuationError: error }}
        loadErrorMessage={null}
        onRetryLoad={() => undefined}
        onSynchronize={async () => undefined}
      />,
    )

    expect(screen.getByText('电脑端远程托管/锁定中，无法直接接管，请点「FORK 出来」基于当前上下文新开分支继续。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'FORK 出来' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '杀掉接过来' })).not.toBeInTheDocument()
  })

  it('renders device_offline banner with 重试发送 and hides fork and takeover buttons', () => {
    const onRetry = vi.fn()
    const error = new HostHarnessContinuationError({
      code: 'device_offline',
      prompt: '检查状态',
      canFork: false,
      message: 'offline',
      status: 202,
    })

    render(
      <ConversationBanner
        kind="host-session-continuation"
        runtime={{ ...runtime, hostSessionContinuationError: error }}
        loadErrorMessage={null}
        onRetryLoad={() => undefined}
        onSynchronize={async () => undefined}
        onRetryHostSessionContinuation={onRetry}
      />,
    )

    expect(screen.getByText('宿主机未在线，暂时无法续聊')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'FORK 出来' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '杀掉接过来' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试发送' }))
    expect(onRetry).toHaveBeenCalledWith('resume')
  })
})
