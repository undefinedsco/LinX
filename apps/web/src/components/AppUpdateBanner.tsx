import { RefreshCw, X } from 'lucide-react'
import { useVersionUpdateCheck, type UseVersionUpdateCheckOptions } from '@/lib/pwa/version-update'

export function AppUpdateBanner(props: UseVersionUpdateCheckOptions = {}) {
  const { availableVersion, reloadNow, dismiss } = useVersionUpdateCheck(props)

  if (!availableVersion) return null

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="app-update-banner"
      className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+5.25rem)] z-50 mx-auto flex max-w-md items-center justify-between gap-3 rounded-2xl border border-border/80 bg-card/95 px-3.5 py-2.5 text-sm text-foreground shadow-lg backdrop-blur-md md:inset-x-auto md:right-5 md:bottom-5"
    >
      <div className="flex min-w-0 items-center gap-2">
        <RefreshCw className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <span className="truncate font-medium">发现新版本</span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={reloadNow}
          className="rounded-xl bg-primary px-3 py-1 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 active:opacity-80"
        >
          立即刷新
        </button>
        <button
          type="button"
          onClick={dismiss}
          aria-label="稍后提醒"
          className="rounded-lg p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
