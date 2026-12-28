/**
 * WeChat-style Level 2 session list for multi-session host-harness chats.
 *
 * Rendered inside `ChatListPane` itself (on desktop left pane and on mobile
 * full screen) using the exact same flat 64px row grammar as Level 1.
 * Driven purely by `threads` metadata — ZERO message queries are executed
 * until the user clicks into a specific session thread.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { ChevronLeft, Loader2, MessageSquare, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import type { ChatIdentityKind } from '../domain/chat-list-model'
import {
  HOST_SESSION_STATUS_LABELS,
  filterHostSessionThreads,
  formatHostSessionRelativeTime,
  listHostSessionThreads,
  type HostSessionMetadataCandidate,
  type HostSessionStatus,
} from '../domain/host-session-chat'
import { chatThreadRefsMatch } from '../domain/thread-selection'
import { IdentityAvatar } from '../ui/IdentityAvatar'

const SEARCH_THRESHOLD = 8

const STATUS_DOT_CLASSES: Partial<Record<HostSessionStatus, string>> = {
  active: 'bg-emerald-500',
  waiting_input: 'bg-amber-500',
}

export interface HostSessionListViewProps {
  chatTitle?: string | null
  avatarKind?: ChatIdentityKind
  avatarText?: string
  avatarUrl?: string | null
  threads: ReadonlyArray<HostSessionMetadataCandidate>
  selectedThreadId?: string | null
  isLoading?: boolean
  onBack: () => void
  onSelectThread: (threadId: string) => void
}

export function HostSessionListView({
  chatTitle,
  avatarKind = 'assistant',
  avatarText = 'AI',
  avatarUrl = null,
  threads,
  selectedThreadId = null,
  isLoading = false,
  onBack,
  onSelectThread,
}: HostSessionListViewProps) {
  const [query, setQuery] = useState('')
  const optionRefs = useRef<Array<HTMLDivElement | null>>([])
  const sessions = useMemo(() => listHostSessionThreads(threads), [threads])
  const showSearch = sessions.length > SEARCH_THRESHOLD
  const filtered = useMemo(
    () => (showSearch ? filterHostSessionThreads(sessions, query) : sessions),
    [query, sessions, showSearch],
  )
  const selectedIndex = filtered.findIndex((session) => (
    selectedThreadId ? chatThreadRefsMatch(session.id, selectedThreadId) : false
  ))

  const onItemKeyDown = useCallback((index: number, event: KeyboardEvent<HTMLDivElement>) => {
    let next: number
    if (event.key === 'ArrowDown') next = Math.min(index + 1, filtered.length - 1)
    else if (event.key === 'ArrowUp') next = Math.max(index - 1, 0)
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = filtered.length - 1
    else return
    event.preventDefault()
    onSelectThread(filtered[next].id)
    optionRefs.current[next]?.focus()
  }, [filtered, onSelectThread])

  const displayTitle = chatTitle?.trim() || '会话列表'

  return (
    <div
      data-testid="host-session-list-view"
      className="flex h-full w-full min-w-0 flex-1 flex-col bg-layout-list-item"
    >
      <div
        data-testid="host-session-list-header"
        className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-layout-list-header px-3"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="返回聊天列表"
          onClick={onBack}
          className="h-8 w-8 shrink-0 rounded-sm text-muted-foreground hover:bg-muted/80 hover:text-foreground max-md:h-11 max-md:w-11"
        >
          <ChevronLeft strokeWidth={1.75} className="h-4 w-4" aria-hidden="true" />
        </Button>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {displayTitle}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground" aria-label={`共 ${sessions.length} 个会话`}>
          {sessions.length}
        </span>
      </div>

      {showSearch ? (
        <div className="shrink-0 border-b border-border/60 bg-layout-list-header px-3 py-2">
          <div className="relative min-w-0">
            <Search
              strokeWidth={1.5}
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Escape') setQuery('') }}
              placeholder="搜索会话"
              aria-label="搜索会话"
              className="h-8 rounded-sm border-0 bg-muted/50 pl-8 pr-8 text-xs transition-colors hover:bg-muted/80 focus:bg-background focus-visible:ring-1 max-md:h-11 max-md:pr-11 max-md:text-sm"
            />
            {query ? (
              <button
                type="button"
                aria-label="清除会话搜索"
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 hover:bg-muted-foreground/20 max-md:right-0 max-md:flex max-md:h-11 max-md:w-11 max-md:items-center max-md:justify-center"
              >
                <X strokeWidth={1.5} className="h-3 w-3 text-muted-foreground" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <ScrollArea className="min-h-0 flex-1">
        {isLoading && sessions.length === 0 ? (
          <div className="flex animate-fade-in items-center justify-center gap-2 px-4 py-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在读取会话列表...
          </div>
        ) : sessions.length === 0 ? (
          <div
            data-testid="host-session-list-empty"
            className="flex flex-col items-center justify-center px-4 py-12 text-center"
          >
            <MessageSquare className="mb-3 h-10 w-10 text-muted-foreground/30" aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">暂无会话记录</p>
            <p className="mt-1 text-xs text-muted-foreground">电脑上的对话同步后会显示在这里</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-4 py-12 text-center text-sm text-muted-foreground">
            没有匹配的会话
          </div>
        ) : (
          <div
            role="listbox"
            aria-label={`${displayTitle} 会话`}
            aria-orientation="vertical"
            className="animate-fade-in divide-y divide-border/30"
          >
            {filtered.map((session, index) => {
              const isActive = selectedThreadId ? chatThreadRefsMatch(session.id, selectedThreadId) : false
              const tabbable = isActive || (selectedIndex < 0 && index === 0)
              const relativeTime = formatHostSessionRelativeTime(session.updatedAt)
              const locationSubtitle = [session.folderName, session.gitBranch].filter(Boolean).join(' · ')
              const statusDotClass = STATUS_DOT_CLASSES[session.status]

              return (
                <div
                  key={session.id}
                  ref={(node) => { optionRefs.current[index] = node }}
                  role="option"
                  aria-label={session.title}
                  aria-selected={isActive}
                  tabIndex={tabbable ? 0 : -1}
                  data-testid="host-session-row"
                  data-thread-id={session.id}
                  onClick={() => onSelectThread(session.id)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onSelectThread(session.id)
                      return
                    }
                    onItemKeyDown(index, event)
                  }}
                  className={cn(
                    'relative flex h-16 cursor-pointer select-none items-center gap-2.5 px-3 outline-none transition-colors duration-150',
                    'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50',
                    isActive
                      ? 'bg-layout-list-selected shadow-[inset_2px_0_0_hsl(var(--primary))]'
                      : 'hover:bg-layout-list-hover',
                  )}
                >
                  <IdentityAvatar kind={avatarKind} text={avatarText} avatarUrl={avatarUrl} size="list" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                        {session.title}
                      </span>
                      {relativeTime ? (
                        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                          {relativeTime}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5">
                      <span
                        title={locationSubtitle || undefined}
                        className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                      >
                        {session.lastMessagePreview ? session.lastMessagePreview : session.folderName ? (
                          <>
                            <span>{session.folderName}</span>
                            {session.gitBranch ? (
                              <span className="text-[11px] text-muted-foreground/60"> · {session.gitBranch}</span>
                            ) : null}
                          </>
                        ) : session.gitBranch ? (
                          <span className="text-[11px] text-muted-foreground/60">{session.gitBranch}</span>
                        ) : '暂无消息'}
                      </span>
                      {statusDotClass ? (
                        <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                          <span
                            aria-hidden="true"
                            className={cn('h-1.5 w-1.5 shrink-0 rounded-full', statusDotClass)}
                          />
                          <span>{HOST_SESSION_STATUS_LABELS[session.status]}</span>
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
