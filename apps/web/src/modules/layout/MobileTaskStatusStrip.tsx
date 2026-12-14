import { ChevronRight } from 'lucide-react'
import { useRunningTaskCount } from './use-running-task-count'

export interface MobileTaskStatusStripProps {
  pendingInboxCount: number
  onOpenInbox: () => void
  onOpenTasks: () => void
}

/**
 * Contextual slim status strip shown at the top of mobile Chat ONLY when there
 * are running background tasks or pending approvals. Stays hidden when idle so
 * devices & background tasks never clutter the default POA timeline.
 */
export function MobileTaskStatusStrip({
  pendingInboxCount,
  onOpenInbox,
  onOpenTasks,
}: MobileTaskStatusStripProps) {
  const runningCount = useRunningTaskCount()

  if (runningCount <= 0 && pendingInboxCount <= 0) {
    return null
  }

  const parts: string[] = []
  if (runningCount > 0) parts.push(`后台有 ${runningCount} 个任务进行中`)
  if (pendingInboxCount > 0) parts.push(`${pendingInboxCount} 项等你拍板`)

  const openPrimary = pendingInboxCount > 0 ? onOpenInbox : onOpenTasks
  const actionLabel = pendingInboxCount > 0 ? '去收件箱' : '查看运行状态'

  return (
    <div
      data-testid="mobile-task-status-strip"
      className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-secondary/70 px-3 py-1.5 text-xs text-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className={pendingInboxCount > 0
            ? 'h-2 w-2 shrink-0 rounded-full bg-primary'
            : 'h-2 w-2 shrink-0 rounded-full bg-success'}
        />
        <span className="truncate">{parts.join(' · ')}</span>
      </div>
      <button
        type="button"
        onClick={openPrimary}
        className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 font-medium text-primary hover:bg-primary/10"
      >
        <span>{actionLabel}</span>
        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  )
}
