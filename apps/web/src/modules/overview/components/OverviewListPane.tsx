import { useMemo, useState, type ReactNode } from 'react'
import { AlertCircle, Folder, FolderPlus, Inbox, Loader2, Plus, RefreshCw, X } from 'lucide-react'
import {
  LIST_PANE_HEADER_ICON_BUTTON_CLASS,
  ListPaneSearchHeader,
} from '@/components/layout/ListPaneSearchHeader'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import { useThreadIndex } from '@/modules/chat'
import { useOverviewStore } from '../app/store'
import {
  useOverviewAutonomy,
  useOverviewLiveSubscriptions,
  usePodProjectFolders,
  useProjectTracks,
} from '../data/overview-collections'
import { groupWorkByProjectFolder, type OverviewTaskLike, type OverviewThreadLike } from '../domain/overview-model'

export interface OverviewListPaneProps {
  tasks?: ReadonlyArray<OverviewTaskLike>
  onSelectProject?: (uri: string) => void
  onSelectUncategorized?: () => void
  compactNavigation?: ReactNode
  className?: string
}

export function OverviewListPane({
  tasks = [],
  onSelectProject,
  onSelectUncategorized,
  compactNavigation,
  className,
}: OverviewListPaneProps) {
  const selectedProjectUri = useOverviewStore((state) => state.selectedProjectUri)
  const compactLevel = useOverviewStore((state) => state.compactLevel)
  const selectProject = useOverviewStore((state) => state.selectProject)
  const selectUncategorized = useOverviewStore((state) => state.selectUncategorized)

  useOverviewLiveSubscriptions()

  const {
    data: tracks = [],
    isLoading: tracksLoading,
    isError: tracksError,
    refetch: refetchTracks,
  } = useProjectTracks()
  const { data: rawThreads = [] } = useThreadIndex()
  const autonomy = useOverviewAutonomy()

  const extraWorkspaceUris = useMemo(() => [
    ...tracks.map((track) => track.workspace),
    ...rawThreads.map((thread) => thread.workspace),
    ...tasks.map((task) => task.workspace),
  ], [rawThreads, tasks, tracks])

  const {
    podBaseUrl,
    folders,
    isLoading: foldersLoading,
    isError: foldersError,
    refetch: refetchFolders,
    createProjectFolder,
    isCreatingFolder,
  } = usePodProjectFolders(extraWorkspaceUris)

  const threads: OverviewThreadLike[] = useMemo(
    () => rawThreads.map((thread) => ({
      id: thread.id,
      title: thread.title,
      workspace: thread.workspace,
      updatedAt: thread.updatedAt,
    })),
    [rawThreads],
  )

  const pendingApprovals = useMemo(
    () => autonomy.pendingDecisions.map((approval) => ({
      id: approval.id,
      title: approval.toolName || approval.action,
      target: approval.target,
      context: approval.context,
      status: approval.status,
      createdAt: approval.createdAt,
    })),
    [autonomy.pendingDecisions],
  )

  const autoDecisions = useMemo(
    () => autonomy.aiDecisions.map((item) => ({
      id: item.id,
      title: item.title,
      workspace: item.workspace,
      target: item.approval.target,
      context: item.approval.context,
      status: item.approval.status,
      createdAt: item.decidedAt ?? item.approval.createdAt,
    })),
    [autonomy.aiDecisions],
  )

  const grouped = useMemo(
    () => groupWorkByProjectFolder({
      folders,
      tracks,
      threads,
      tasks,
      pendingApprovals,
      autoDecisions,
      podBaseUrl,
    }),
    [autoDecisions, folders, pendingApprovals, podBaseUrl, tasks, threads, tracks],
  )

  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [folderName, setFolderName] = useState('')
  const [createError, setCreateError] = useState<string | null>(null)

  const searchQuery = search.trim().toLocaleLowerCase()
  const isSearching = searchQuery.length > 0

  const filteredProjects = useMemo(() => {
    if (!isSearching) return grouped.projects
    return grouped.projects.filter((project) => {
      const candidates = [
        project.name,
        project.pathLabel,
        project.uri,
        ...project.tracks.flatMap((track) => [track.title, track.description]),
        ...project.threads.map((thread) => thread.title),
        ...project.tasks.map((task) => task.title),
        ...project.pendingApprovals.map((approval) => approval.title),
        ...project.autoDecisions.map((decision) => decision.title),
      ]
      return candidates.some((candidate) => (
        typeof candidate === 'string' && candidate.toLocaleLowerCase().includes(searchQuery)
      ))
    })
  }, [grouped.projects, isSearching, searchQuery])

  const showUncategorizedRow = useMemo(() => {
    if (!isSearching) return true
    const candidates = [
      '未归类',
      '临时对话与待确认',
      ...grouped.uncategorized.threads.map((thread) => thread.title),
      ...grouped.uncategorized.tasks.map((task) => task.title),
      ...grouped.uncategorized.pendingApprovals.map((approval) => approval.title),
      ...grouped.uncategorized.autoDecisions.map((decision) => decision.title),
    ]
    return candidates.some((candidate) => (
      typeof candidate === 'string' && candidate.toLocaleLowerCase().includes(searchQuery)
    ))
  }, [grouped.uncategorized, isSearching, searchQuery])

  const handleCreate = async () => {
    const trimmed = folderName.trim()
    if (!trimmed) return
    setCreateError(null)
    try {
      const created = await createProjectFolder(trimmed)
      setFolderName('')
      setCreating(false)
      selectProject(created.uri)
      onSelectProject?.(created.uri)
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : '没能新建项目文件夹')
    }
  }

  const isUncategorizedActive = compactLevel === 'uncategorized' && !selectedProjectUri
  const isLoading = foldersLoading || tracksLoading
  const hasLoadError = Boolean(foldersError || tracksError)
  const handleRetryLoad = () => {
    void refetchFolders?.()
    void refetchTracks?.()
  }
  const uncategorizedCount = grouped.uncategorized.threads.length
    + grouped.uncategorized.tasks.length
    + grouped.uncategorized.pendingApprovals.length

  return (
    <div
      data-testid="overview-list-pane"
      className={cn('flex h-full w-full min-w-0 flex-1 flex-col bg-layout-list-item', className)}
    >
      <ListPaneSearchHeader
        testId="overview-list-header"
        value={search}
        onChange={setSearch}
        placeholder="搜索项目"
        clearLabel="清除搜索"
        actions={(
          <>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="新建项目"
              title="新建项目"
              onClick={() => {
                setCreating((current) => !current)
                setCreateError(null)
              }}
              className={LIST_PANE_HEADER_ICON_BUTTON_CLASS}
            >
              {creating ? <X strokeWidth={1.5} className="h-4 w-4" /> : <Plus strokeWidth={1.5} className="h-4 w-4" />}
            </Button>
            {compactNavigation}
          </>
        )}
      />

      {creating ? (
        <div className="shrink-0 space-y-2 border-b border-border bg-muted/25 px-3 py-2.5">
          <div className="flex items-center gap-1.5">
            <Input
              value={folderName}
              onChange={(event) => setFolderName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void handleCreate()
                } else if (event.key === 'Escape') {
                  setCreating(false)
                }
              }}
              placeholder="输入项目名（自动建文件夹）"
              aria-label="项目名称"
              className="h-8 text-xs"
            />
            <Button
              type="button"
              size="sm"
              disabled={!folderName.trim() || isCreatingFolder}
              onClick={() => void handleCreate()}
              className="h-8 shrink-0 gap-1 px-2.5 text-xs"
            >
              {isCreatingFolder ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderPlus className="h-3.5 w-3.5" />}
              创建
            </Button>
          </div>
          {createError ? <p role="alert" className="text-[11px] text-destructive">{createError}</p> : null}
        </div>
      ) : null}

      <ScrollArea className="min-h-0 flex-1">
        {hasLoadError ? (
          <div
            role="alert"
            data-testid="overview-list-error"
            className="mx-3 my-2 flex items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {foldersError && tracksError
                  ? '没能读取项目与进度'
                  : foldersError
                    ? '没能读取项目文件夹'
                    : '没能读取项目进度'}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 shrink-0 gap-1 px-2 text-xs [@media(pointer:coarse)]:min-h-10"
              onClick={handleRetryLoad}
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              重试
            </Button>
          </div>
        ) : null}
        {isLoading && grouped.projects.length === 0 ? (
          <div className="flex items-center justify-center gap-2 px-4 py-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在读取项目...
          </div>
        ) : (
          <div role="listbox" aria-label="项目列表" className="divide-y divide-border/30">
            {filteredProjects.length === 0 ? (
              hasLoadError ? null : isSearching ? (
                showUncategorizedRow ? null : (
                  <div className="space-y-2 px-4 py-8 text-center text-xs text-muted-foreground">
                    <p>没找到匹配的项目</p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs"
                      onClick={() => setSearch('')}
                    >
                      清除搜索
                    </Button>
                  </div>
                )
              ) : (
                <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                  还没有项目，点右上角 + 建一个吧
                </div>
              )
            ) : (
              filteredProjects.map((project) => {
                const isActive = selectedProjectUri === project.uri
                return (
                  <button
                    key={project.uri}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-testid="overview-project-row"
                    onClick={() => {
                      selectProject(project.uri)
                      onSelectProject?.(project.uri)
                    }}
                    className={cn(
                      'relative flex h-16 w-full cursor-pointer select-none items-center gap-2.5 px-3 text-left outline-none transition-colors duration-150',
                      'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50',
                      isActive
                        ? 'bg-layout-list-selected shadow-[inset_2px_0_0_hsl(var(--primary))]'
                        : 'hover:bg-layout-list-hover',
                    )}
                  >
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                      <Folder className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                          {project.name}
                        </span>
                        {project.pendingApprovals.length > 0 ? (
                          <span
                            aria-label={`${project.pendingApprovals.length} 项等你拍板`}
                            className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-medium text-destructive-foreground"
                          >
                            {project.pendingApprovals.length > 99 ? '99+' : project.pendingApprovals.length}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                          {project.pathLabel}
                        </span>
                        <span className="shrink-0 tabular-nums">{project.tracks.length} 项</span>
                        {project.autoDecisions.length > 0 ? (
                          <span className="shrink-0 rounded-sm bg-muted/70 px-1 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                            AI 代决 {project.autoDecisions.length}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                )
              })
            )}

            {showUncategorizedRow ? (
              <button
                type="button"
                role="option"
                aria-selected={isUncategorizedActive}
                data-testid="overview-uncategorized-row"
                onClick={() => {
                  selectUncategorized()
                  onSelectUncategorized?.()
                }}
                className={cn(
                  'relative flex h-16 w-full cursor-pointer select-none items-center gap-2.5 px-3 text-left outline-none transition-colors duration-150',
                  'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50',
                  isUncategorizedActive
                    ? 'bg-layout-list-selected shadow-[inset_2px_0_0_hsl(var(--primary))]'
                    : 'hover:bg-layout-list-hover',
                )}
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-muted/70 text-muted-foreground">
                  <Inbox className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                      未归类
                    </span>
                    {grouped.uncategorized.pendingApprovals.length > 0 ? (
                      <span
                        aria-label={`${grouped.uncategorized.pendingApprovals.length} 项全局待拍板`}
                        className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-medium text-destructive-foreground"
                      >
                        {grouped.uncategorized.pendingApprovals.length > 99
                          ? '99+'
                          : grouped.uncategorized.pendingApprovals.length}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="min-w-0 flex-1 truncate">临时对话与待确认</span>
                    <span className="shrink-0 tabular-nums">{uncategorizedCount}</span>
                  </div>
                </div>
              </button>
            ) : null}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
