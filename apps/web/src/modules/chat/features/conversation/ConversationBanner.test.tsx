import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ConversationBanner, type ConversationBannerRuntime } from './ConversationBanner'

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
})
