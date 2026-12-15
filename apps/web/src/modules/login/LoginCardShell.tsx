import type { ReactNode } from 'react'

export function LoginCardShell({
  children,
  overlayClassName,
  cardClassName,
  cardSize = 'compact',
}: {
  children: ReactNode
  overlayClassName?: string
  cardClassName?: string
  cardSize?: 'compact' | 'auto'
}) {
  const baseCardClassName = cardSize === 'auto'
    ? 'w-compact-modal max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-hidden rounded-xl border border-border/50 bg-card flex flex-col'
    : 'w-compact-modal h-compact-modal max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-hidden rounded-xl border border-border/50 bg-card flex flex-col'

  return (
    <div className={['fixed inset-0 z-[999] flex items-center justify-center bg-black/50', overlayClassName]
      .filter(Boolean)
      .join(' ')}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="登录 LinX"
        data-login-card-size={cardSize}
        className={[baseCardClassName, cardClassName]
        .filter(Boolean)
        .join(' ')}
      >
        {children}
      </div>
    </div>
  )
}
