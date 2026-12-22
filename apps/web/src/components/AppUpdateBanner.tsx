import { CheckCircle2, RefreshCw, X } from 'lucide-react'
import {
  formatShortVersion,
  useVersionUpdateCheck,
  type UseVersionUpdateCheckOptions,
} from '@/lib/pwa/version-update'

export function AppUpdateBanner(props: UseVersionUpdateCheckOptions = {}) {
  const {
    availableVersion,
    justUpdatedVersion,
    reloadNow,
    dismiss,
    dismissJustUpdated,
  } = useVersionUpdateCheck(props)

  if (availableVersion) {
    const shortVersion = formatShortVersion(availableVersion.version)
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="app-update-banner"
        className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+5.25rem)] z-50 mx-auto flex max-w-md items-center justify-between gap-3 rounded-2xl border border-border/80 bg-card/95 px-3.5 py-2.5 text-sm text-foreground shadow-lg backdrop-blur-md md:inset-x-auto md:right-5 md:bottom-5"
      >
        <div className="flex min-w-0 items-center gap-2">
          <RefreshCw className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="truncate font-medium">
            {shortVersion ? `发现新版本 ${shortVersion}` : '发现新版本'}
          </span>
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

  if (justUpdatedVersion) {
    const shortVersion = formatShortVersion(justUpdatedVersion.version)
    if (!shortVersion) return null
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="app-updated-notice"
        className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+5.25rem)] z-50 mx-auto flex w-fit max-w-xs items-center gap-2 rounded-full border border-border/80 bg-card/95 px-3.5 py-2 text-xs text-foreground shadow-md backdrop-blur-md md:inset-x-auto md:right-5 md:bottom-5"
      >
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
        <span className="font-medium">已更新至 {shortVersion}</span>
        <button
          type="button"
          onClick={dismissJustUpdated}
          aria-label="关闭更新提示"
          className="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>
    )
  }

  return null
}
