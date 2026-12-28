import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { ChevronLeft, FolderTree } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import type { MicroAppPaneProps } from '@/modules/layout/micro-app-registry'
import { useShellStore } from '@/modules/layout/shell-store'
import { extractProjectFolderName, isProjectsFolderWorkspaceUri } from '@/modules/overview/domain/overview-model'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { isGrantsViewUri } from '../domain/list/explorer-virtual-entries'
import { parseTreeNodeId } from '../domain/resource/tree-model'
import { FilesListPane } from '../features/list/FilesListPane'
import { useFilesStore } from './store'
import { structuredSubjectRouteFromBrowser, structuredSubjectRouteFromSearchObject } from './route-state'
import { useFilesRouteBridge } from './FilesRouteContext'
import { FilesPrivateCloudBenchmark } from './FilesPrivateCloudBenchmark'
import { navigateFilesBack, useFilesHistorySync } from './useFilesHistorySync'

const FileDetailPane = lazy(() =>
  import('../features/detail/FileDetailPane').then((mod) => ({ default: mod.FileDetailPane })),
)
const FilesTreePane = lazy(() =>
  import('../features/tree/FilesTreePane').then((mod) => ({ default: mod.FilesTreePane })),
)
const FilesGrantsView = lazy(() =>
  import('../data/queries/inbox-approval-queries').then((mod) => ({ default: mod.FilesGrantsView })),
)

function PaneFallback() {
  return <div className="h-full w-full animate-pulse bg-muted/10" />
}

function readableUriSegment(raw: string | null | undefined): string | null {
  if (!raw) return null
  const withoutPrefix = raw.startsWith('container:') ? raw.slice('container:'.length) : raw
  if (!withoutPrefix.includes('/')) return null
  const trimmed = withoutPrefix.replace(/#.*$/, '').replace(/\/+$/, '')
  const segment = trimmed.split('/').filter(Boolean).pop()
  if (!segment) return null
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

function compactFilesHeaderLabel(
  selectedFileId: string | null,
  selectedTreeNodeId: string | null,
  entryScope: string,
): string {
  if (selectedFileId) {
    if (isGrantsViewUri(selectedFileId)) return '授权与共享'
    return readableUriSegment(selectedFileId) ?? '文件详情'
  }
  if (entryScope === 'chat-files') return '聊天文件'
  if (selectedTreeNodeId === 'recent') return '最近文件'
  if (selectedTreeNodeId === 'all' || !selectedTreeNodeId) return '文件'
  return readableUriSegment(selectedTreeNodeId) ?? '文件'
}

function resolveOpenProjectFolderLink(
  selectedFileId: string | null,
  selectedTreeNodeId: string | null,
  podBaseUrl: string | null,
): { uri: string; name: string } | null {
  const parsedNode = parseTreeNodeId(selectedTreeNodeId)
  const candidate = selectedFileId
    ?? (parsedNode?.kind === 'container' || parsedNode?.kind === 'workspace' ? parsedNode.uri ?? null : null)
  if (!candidate || !candidate.endsWith('/')) return null
  if (!isProjectsFolderWorkspaceUri(candidate, podBaseUrl)) return null
  const name = extractProjectFolderName(candidate)
  if (!name) return null
  try {
    const parsed = new URL(candidate)
    const match = parsed.pathname.match(/^(.*\/projects\/[^/]+)/iu)
    if (match?.[1]) {
      return { uri: `${parsed.origin}${match[1]}/`, name }
    }
  } catch {
    return null
  }
  return null
}

export interface FilesWorkspacePaneProps extends MicroAppPaneProps {
  onOpenProjectOverview?: (workspaceUri: string) => void
}

function FilesWorkspacePaneContent(props: FilesWorkspacePaneProps) {
  const { compact = false, compactNavigation, theme, onOpenProjectOverview } = props
  const entryScope = useFilesStore((state) => state.entryScope)
  const selectedFileId = useFilesStore((state) => state.selectedFileId)
  const selectFile = useFilesStore((state) => state.selectFile)
  const restoreStructuredSubjectRoute = useFilesStore((state) => state.restoreStructuredSubjectRoute)
  const returnToStructuredSubject = useFilesStore((state) => state.returnToStructuredSubject)
  const filesRouteBridge = useFilesRouteBridge()
  const compactDetailActive = Boolean(selectedFileId)
  useFilesHistorySync({ compact })
  useEffect(() => {
    useShellStore.getState().setCompactDetailActive(compact && compactDetailActive)
    return () => {
      useShellStore.getState().setCompactDetailActive(false)
    }
  }, [compact, compactDetailActive])
  const [compactTreeOpen, setCompactTreeOpen] = useState(false)
  const treeNodeAtOpenRef = useRef<string | null>(null)
  const { db } = useSolidDatabase()
  const podBaseUrl = db ? resolveCurrentPodBaseUrl(db) : null
  const selectedTreeNodeId = useFilesStore((state) => state.selectedTreeNodeId)
  const projectFolderLink = resolveOpenProjectFolderLink(selectedFileId, selectedTreeNodeId, podBaseUrl)

  const openCompactTree = () => {
    treeNodeAtOpenRef.current = selectedTreeNodeId
    setCompactTreeOpen(true)
  }

  useEffect(() => {
    if (compactTreeOpen && treeNodeAtOpenRef.current !== selectedTreeNodeId) {
      setCompactTreeOpen(false)
    }
  }, [compactTreeOpen, selectedTreeNodeId])

  useEffect(() => {
    const applyRoute = (route: ReturnType<typeof structuredSubjectRouteFromBrowser>) => {
      if (route) {
        restoreStructuredSubjectRoute(route)
        return
      }
      if (useFilesStore.getState().structuredSubjectReturnContext) {
        returnToStructuredSubject()
      }
    }

    if (filesRouteBridge) {
      applyRoute(structuredSubjectRouteFromSearchObject(filesRouteBridge.search))
      return
    }

    const restoreFromBrowserRoute = () => {
      applyRoute(structuredSubjectRouteFromBrowser())
    }

    restoreFromBrowserRoute()
    window.addEventListener('popstate', restoreFromBrowserRoute)
    return () => window.removeEventListener('popstate', restoreFromBrowserRoute)
  }, [filesRouteBridge, restoreStructuredSubjectRoute, returnToStructuredSubject])

  const renderDetailSurface = (className?: string) => (
    <section
      className={cn('relative min-h-0 min-w-0 flex-1 flex-col bg-background', className)}
      aria-label="文件工作区"
    >
      {entryScope === 'chat-files' ? (
        <div className="flex min-h-9 shrink-0 items-center gap-2 border-b border-border/30 bg-muted/20 px-3 text-xs">
          <span className="font-medium text-foreground">聊天文件</span>
        </div>
      ) : null}
      {projectFolderLink && onOpenProjectOverview ? (
        <div
          data-testid="files-project-overview-banner"
          className="flex min-h-9 shrink-0 items-center justify-between gap-2 border-b border-border/40 bg-muted/20 px-3 text-xs"
        >
          <span className="min-w-0 truncate text-muted-foreground">
            项目文件夹：{projectFolderLink.name}
          </span>
          <button
            type="button"
            onClick={() => onOpenProjectOverview(projectFolderLink.uri)}
            className="inline-flex shrink-0 items-center rounded px-2 py-1 font-medium text-primary hover:bg-primary/10 [@media(pointer:coarse)]:min-h-10"
          >
            查看此项目的进度与跟进 →
          </button>
        </div>
      ) : null}
      <Suspense fallback={<PaneFallback />}>
        {isGrantsViewUri(selectedFileId) ? <FilesGrantsView /> : <FileDetailPane compact={compact} />}
      </Suspense>
    </section>
  )

  if (!compact) {
    return (
      <div className="flex h-full min-h-0 min-w-0 bg-background">
        {renderDetailSurface('flex')}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-background">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border/30 bg-background px-2 md:hidden">
        {compactDetailActive ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 gap-1 rounded-md px-2 text-xs max-md:min-h-11 max-md:min-w-11"
            onClick={() => navigateFilesBack({ compact, selectFile })}
            aria-label="返回文件列表"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            <span>列表</span>
          </Button>
        ) : null}
        {!compactDetailActive ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 max-md:min-h-11 max-md:min-w-11"
            onClick={openCompactTree}
            aria-label="浏览文件夹"
            title="浏览文件夹"
          >
            <FolderTree className="h-4 w-4" aria-hidden="true" />
          </Button>
        ) : null}
        <span className="min-w-0 flex-1 truncate px-1 text-xs font-medium text-foreground">
          {compactFilesHeaderLabel(selectedFileId, selectedTreeNodeId, entryScope)}
        </span>
        {compactDetailActive ? (
          <div data-compact-file-actions="true" className="flex shrink-0 items-center gap-0.5" />
        ) : null}
        {!compactDetailActive ? compactNavigation : null}
      </div>
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1">
      <section
        className={cn(
          'min-h-0 border-r border-border/40 bg-layout-list-item',
          compactDetailActive ? 'max-md:hidden' : 'max-md:flex max-md:flex-col',
        )}
        aria-label="文件列表"
      >
        <FilesListPane theme={theme} compact={compact} />
      </section>
      {compactDetailActive ? renderDetailSurface('max-md:flex') : null}
      </div>
      <Dialog open={compactTreeOpen} onOpenChange={setCompactTreeOpen}>
        <DialogContent variant="sheet-left" className="md:hidden">
          <DialogHeader className="h-12 shrink-0 justify-center border-b border-border/40 px-4 pr-12 text-left">
            <DialogTitle className="text-sm">文件夹</DialogTitle>
            <DialogDescription className="sr-only">选择要浏览的文件夹。</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-hidden">
            {compactTreeOpen ? (
              <Suspense fallback={<PaneFallback />}>
                <FilesTreePane theme={theme} forceExpanded />
              </Suspense>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function FilesWorkspacePane(props: FilesWorkspacePaneProps) {
  return (
    <>
      <FilesWorkspacePaneContent {...props} />
      <FilesPrivateCloudBenchmark />
    </>
  )
}

export default FilesWorkspacePane
