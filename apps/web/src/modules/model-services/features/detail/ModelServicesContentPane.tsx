import { useEffect, useRef, useState } from 'react'
import { ChevronLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { MicroAppPaneProps } from '@/modules/layout/micro-app-registry'
import { useShellStore } from '@/modules/layout/shell-store'
import { useMountedModelServices } from '../../xpod/ModelServicesProvider'

export function ModelServicesContentPane({ compact = false, compactNavigation }: MicroAppPaneProps) {
  const { slots, controller } = useMountedModelServices()
  const setCompactDetailActive = useShellStore((state) => state.setCompactDetailActive)
  const [compactView, setCompactView] = useState<'list' | 'detail'>('list')
  const selectionKey = `${controller?.selectedSection ?? ''}:${controller?.selectedProvider ?? ''}:${controller?.selectedCredentialId ?? ''}`
  const lastSelectionKeyRef = useRef(selectionKey)

  useEffect(() => {
    if (!compact) return
    if (lastSelectionKeyRef.current !== selectionKey) {
      lastSelectionKeyRef.current = selectionKey
      setCompactView('detail')
    }
  }, [compact, selectionKey])

  useEffect(() => {
    setCompactDetailActive(compact && compactView === 'detail')
  }, [compact, compactView, setCompactDetailActive])

  useEffect(() => () => {
    setCompactDetailActive(false)
  }, [setCompactDetailActive])

  if (!compact) {
    return <div className="h-full min-h-0 min-w-0 w-full max-w-full overflow-auto">{slots.main}</div>
  }

  if (compactView === 'list') {
    return (
      <div className="flex h-full min-h-0 min-w-0 w-full flex-col overflow-hidden bg-layout-list-item" data-testid="model-services-mobile-list">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-layout-list-header px-3">
          <span className="shrink-0 text-sm font-semibold text-foreground">模型连接</span>
          <div className="min-w-0 flex-1 overflow-hidden">{slots.listHeader}</div>
          {compactNavigation}
        </header>
        <div
          className="min-h-0 flex-1 overflow-y-auto"
          onClick={(event) => {
            const target = event.target as HTMLElement | null
            if (target?.closest('button, [role="option"], [role="listitem"]')) {
              setCompactView('detail')
            }
          }}
        >
          {slots.list}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 w-full flex-col overflow-hidden bg-layout-content" data-testid="model-services-mobile-detail">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border bg-layout-content px-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 shrink-0 gap-1 px-2 text-xs"
          aria-label="返回模型提供商列表"
          onClick={() => setCompactView('list')}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          提供商
        </Button>
        <div className="min-w-0 flex-1 overflow-hidden">{slots.mainHeader}</div>
        {compactNavigation}
      </header>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto">{slots.main}</div>
    </div>
  )
}
