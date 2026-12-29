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

  it('renders calm readonly banner without action buttons', () => {
    render(
      <ConversationBanner
        kind="host-session-readonly"
        runtime={runtime}
        loadErrorMessage={null}
        onRetryLoad={() => undefined}
        onSynchronize={async () => undefined}
      />,
    )
    const banner = screen.getByRole('status')
    expect(banner).toHaveTextContent('此会话为只读记录，不支持直接续聊')
    expect(banner).not.toHaveClass('absolute')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('renders session_busy banner with fork/resume/dismiss and loading states', () => {
    const onRetry = vi.fn()
    const onDismiss = vi.fn()
    const error = new HostHarnessContinuationError({
      code: 'session_busy',
      prompt: '继续',
      canFork: true,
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

    expect(screen.getByText('电脑端正在使用此会话，无法原地续聊')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '新分支续聊' }))
    expect(onRetry).toHaveBeenCalledWith('fork')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(onRetry).toHaveBeenCalledWith('resume')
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
    expect(screen.getByRole('button', { name: '正在新分支续聊…' })).toBeDisabled()
    const dismissBtn = screen.getByRole('button', { name: '关闭' })
    expect(dismissBtn).not.toBeDisabled()
    fireEvent.click(dismissBtn)
    expect(onDismiss).toHaveBeenCalledTimes(2)
  })

  it('renders device_offline banner with 重试发送 and hides fork button', () => {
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
    expect(screen.queryByRole('button', { name: '新分支续聊' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试发送' }))
    expect(onRetry).toHaveBeenCalledWith('resume')
  })
})
