/**
 * Secondary session list view for multi-session host-harness worker chats.
 *
 * Driven purely by `threads` metadata — ZERO message queries are executed
 * until the user clicks into a specific session thread.
 */
import { useMemo, useState } from 'react'
import { ArrowLeft, Folder, GitBranch, Loader2, MessageSquare, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import {
  HOST_SESSION_STATUS_LABELS,
  filterHostSessionThreads,
  formatHostSessionRelativeTime,
  listHostSessionThreads,
  parseHostSessionThreadMeta,
  type HostSessionMetadataCandidate,
  type HostSessionStatus,
} from '../domain/host-session-chat'

const SEARCH_THRESHOLD = 8

const STATUS_BADGE_CLASSES: Record<HostSessionStatus, string> = {
  active: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  waiting_input: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  completed: 'border-border bg-muted/60 text-muted-foreground',
}

export interface HostSessionListViewProps {
  chatTitle?: string | null
  threads: ReadonlyArray<HostSessionMetadataCandidate>
  isLoading?: boolean
  onSelectThread: (threadId: string) => void
}

export function HostSessionListView({
  chatTitle,
  threads,
  isLoading = false,
  onSelectThread,
}: HostSessionListViewProps) {
  const [query, setQuery] = useState('')
  const sessions = useMemo(() => listHostSessionThreads(threads), [threads])
  const showSearch = sessions.length > SEARCH_THRESHOLD
  const filtered = useMemo(
    () => (showSearch ? filterHostSessionThreads(sessions, query) : sessions),
    [query, sessions, showSearch],
  )

  return (
    <div
      data-testid="host-session-list-view"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <div className="flex shrink-0 flex-col gap-3 border-b border-border px-4 py-3 sm:px-6">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-medium text-foreground">
              {chatTitle?.trim() || '会话列表'}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              共 {sessions.length} 个会话，点击任意会话单独加载
            </p>
          </div>
        </div>
        {showSearch ? (
          <div className="relative">
            <Search
              strokeWidth={1.5}
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索会话标题、目录或分支"
              aria-label="搜索会话"
              className="h-8 rounded-sm bg-muted/40 pl-8 pr-8 text-xs focus-visible:ring-1"
            />
            {query ? (
              <button
                type="button"
                aria-label="清除会话搜索"
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 hover:bg-muted-foreground/20"
              >
                <X strokeWidth={1.5} className="h-3 w-3 text-muted-foreground" />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {isLoading && sessions.length === 0 ? (
          <div className="flex items-center justify-center gap-2 px-4 py-12 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在读取会话列表...
          </div>
        ) : sessions.length === 0 ? (
          <div
            data-testid="host-session-list-empty"
            className="flex flex-col items-center justify-center px-6 py-16 text-center"
          >
            <MessageSquare className="mb-3 h-10 w-10 text-muted-foreground/30" aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">暂无会话记录</p>
            <p className="mt-1 text-xs text-muted-foreground">宿主机同步会话后会显示在这里</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-muted-foreground">
            没有匹配的会话
          </div>
        ) : (
          <div role="list" aria-label="会话列表" className="divide-y divide-border/50">
            {filtered.map((session) => {
              const relativeTime = formatHostSessionRelativeTime(session.updatedAt)
              return (
                <button
                  key={session.id}
                  type="button"
                  role="listitem"
                  data-testid="host-session-row"
                  onClick={() => onSelectThread(session.id)}
                  className="flex w-full flex-col gap-1.5 px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none sm:px-6"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-sm font-medium text-foreground">
                      {session.title}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      <span
                        className={cn(
                          'inline-flex items-center rounded-sm border px-1.5 py-0.5 text-[10px] font-medium leading-none',
                          STATUS_BADGE_CLASSES[session.status],
                        )}
                      >
                        {HOST_SESSION_STATUS_LABELS[session.status]}
                      </span>
                      {relativeTime ? (
                        <span className="text-[11px] tabular-nums text-muted-foreground">
                          {relativeTime}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {session.lastMessagePreview ? (
                    <p className="line-clamp-1 text-xs text-muted-foreground">
                      {session.lastMessagePreview}
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {session.folderName ? (
                      <span
                        title={session.cwd ?? session.folderName}
                        className="inline-flex max-w-[180px] items-center gap-1 rounded-sm bg-muted/60 px-1.5 py-0.5 text-[11px] text-muted-foreground"
                      >
                        <Folder className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{session.folderName}</span>
                      </span>
                    ) : null}
                    {session.gitBranch ? (
                      <span className="inline-flex max-w-[180px] items-center gap-1 rounded-sm bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                        <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{session.gitBranch}</span>
                      </span>
                    ) : null}
                    {session.messageCount !== null ? (
                      <span className="inline-flex items-center gap-1 text-[11px] tabular-nums text-muted-foreground">
                        {session.messageCount} 条消息
                      </span>
                    ) : null}
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}

export interface HostSessionHeaderBarProps {
  sessionCount: number
  thread?: HostSessionMetadataCandidate | null
  onBack: () => void
}

/** Compact single-line header bar rendered above a single isolated host session. */
export function HostSessionHeaderBar({ sessionCount, thread, onBack }: HostSessionHeaderBarProps) {
  const meta = useMemo(() => (thread ? parseHostSessionThreadMeta(thread) : null), [thread])

  return (
    <div
      data-testid="host-session-header-bar"
      className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-muted/20 px-2 sm:px-3"
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
        onClick={onBack}
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        <span>会话列表 ({sessionCount})</span>
      </Button>
      <span className="h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
        {meta?.title ?? '会话详情'}
      </span>
      {meta?.folderName || meta?.gitBranch ? (
        <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
          {meta.folderName ? (
            <span
              title={meta.cwd ?? meta.folderName}
              className="inline-flex max-w-[140px] items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
            >
              <Folder className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{meta.folderName}</span>
            </span>
          ) : null}
          {meta.gitBranch ? (
            <span className="inline-flex max-w-[140px] items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{meta.gitBranch}</span>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
