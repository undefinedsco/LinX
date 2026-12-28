import type { ReactNode } from 'react'
import { PodSignInFrame } from '@undefineds.co/shared-ui'

/**
 * Shared sign-in dialog shell backed by `@undefineds.co/shared-ui`'s
 * `PodSignInFrame` so every LinX sign-in screen shares the exact v13 geometry,
 * typography, tokens, and focus trap with zero layout jump across transitions.
 */
export function LoginCardShell({
  children,
  cardSize = 'compact',
  onClose,
  closeLabel,
  ariaLabel = '登录 LinX',
}: {
  children: ReactNode
  overlayClassName?: string
  cardClassName?: string
  cardSize?: 'compact' | 'auto'
  onClose?: () => void
  closeLabel?: string
  ariaLabel?: string
}) {
  return (
    <PodSignInFrame
      presentation="dialog"
      modal
      ariaLabel={ariaLabel}
      onClose={onClose}
      closeLabel={closeLabel}
      dataAttributes={{ 'data-login-card-size': cardSize }}
    >
      {children}
    </PodSignInFrame>
  )
}
