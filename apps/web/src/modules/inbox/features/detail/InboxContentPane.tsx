import { Suspense, lazy } from 'react'
import { ChevronLeft } from 'lucide-react'
import type { MicroAppPaneProps } from '@/modules/layout/micro-app-registry'
import { Button } from '@/components/ui/button'
import { InboxDetail } from '../../ui/InboxDetail'
import { InboxListPane } from '../list/InboxListPane'
import { useInboxContentPaneController } from './useInboxContentPaneController'

const OverviewAutonomyPanel = lazy(() =>
  import('@/modules/overview/components/OverviewAutonomyPanel').then((mod) => ({
    default: mod.OverviewAutonomyPanel,
  })),
)

export function InboxContentPane({ compact = false, compactNavigation, theme }: MicroAppPaneProps) {
  const controller = useInboxContentPaneController({ compact })

  if (controller.filter === 'autonomy') {
    const panel = (
      <Suspense fallback={<div className="flex h-full items-center justify-center text-sm text-muted-foreground">正在读取…</div>}>
        <OverviewAutonomyPanel />
      </Suspense>
    )
    if (compact) {
      return (
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-border/30 px-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1 px-2 text-xs [@media(pointer:coarse)]:min-h-10"
              onClick={() => controller.setFilter('pending')}
              aria-label="返回收件箱"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              列表
            </Button>
            {compactNavigation}
          </div>
          <div className="min-h-0 flex-1">{panel}</div>
        </div>
      )
    }
    return panel
  }

  if (controller.isLoading) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        正在读取…
      </div>
    )
  }

  if (compact && !controller.selectedItem) {
    return <InboxListPane theme={theme} compact={compact} compactNavigation={compactNavigation} />
  }

  if (!controller.selectedItem) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        选一件事看看
      </div>
    )
  }

  const detail = <InboxDetail {...controller} selectedItem={controller.selectedItem} compact={compact} />

  if (compact) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-border/30 px-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1 px-2 text-xs"
            onClick={() => controller.selectItem(null)}
            aria-label="返回收件箱"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            列表
          </Button>
          {compactNavigation}
        </div>
        <div className="min-h-0 flex-1">{detail}</div>
      </div>
    )
  }

  return detail
}

export default InboxContentPane
