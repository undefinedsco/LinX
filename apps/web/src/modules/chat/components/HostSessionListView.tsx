/**
 * WeChat-style Level 2 session list for multi-session host-harness chats.
 *
 * Rendered inside `ChatListPane` itself (on desktop left pane and on mobile
 * full screen) using the exact same flat 64px row grammar as Level 1.
 * Driven purely by `threads` metadata — ZERO message queries are executed
 * until the user clicks into a specific session thread.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode, RefObject } from 'react'
import { ChevronLeft, Loader2, MessageSquare, Plus, Search, Star, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { cn } from '@/lib/utils'
import {
  HOST_SESSION_STATUS_LABELS,
  filterHostSessionThreads,
  formatHostSessionRelativeTime,
  listHostSessionThreads,
  readHostHarnessRecord,
  type HostSessionMetadataCandidate,
  type HostSessionStatus,
} from '../domain/host-session-chat'
import { chatThreadRefsMatch } from '../domain/thread-selection'
import { getHostHarnessControlCapabilities, getHostHarnessStatusBadgeKind } from '../features/conversation/host-harness-conversation'
import { HostSessionStatusBadge } from '../features/conversation/HostSessionControlBar'

const STATUS_DOT_CLASSES: Partial<Record<HostSessionStatus, string>> = {
  active: 'bg-emerald-500',
  waiting_input: 'bg-amber-500',
}

export type HostSessionLookupPageState =
  | 'initial'
  | 'more'
  | 'end'
  | 'legacy'
  | 'restart'
  | 'unsupported'

export interface HostSessionListViewProps {
  chatTitle?: string | null
  threads: ReadonlyArray<HostSessionMetadataCandidate>
  selectedThreadId?: string | null
  isLoading?: boolean
  isCompact?: boolean
  /** Accepted for interface compatibility; Level-2 never renders global root navigation. */
  compactNavigation?: ReactNode
  searchInputRef?: RefObject<HTMLInputElement | null>
  searchOpenRequest?: number
  onBack: () => void
  onSelectThread: (threadId: string) => void
  onNewSession?: () => void
  onFindMoreSessions?: () => void
  lookupStatus?: 'idle' | 'loading' | 'done' | 'error'
  lookupPageState?: HostSessionLookupPageState
  onToggleStar?: (threadId: string, currentStarred: boolean) => void
}

export function HostSessionListView({
  chatTitle,
  threads,
  selectedThreadId = null,
  isLoading = false,
  searchInputRef,
  searchOpenRequest = 0,
  onBack,
  onSelectThread,
  onNewSession,
  onFindMoreSessions,
  lookupStatus = 'idle',
  lookupPageState = 'initial',
  onToggleStar,
}: HostSessionListViewProps) {
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const localSearchInputRef = useRef<HTMLInputElement | null>(null)
  const resolvedSearchInputRef = searchInputRef ?? localSearchInputRef
  const lastSearchOpenRequestRef = useRef(searchOpenRequest)
  const optionRefs = useRef<Array<HTMLDivElement | null>>([])

  const openSearch = useCallback(() => {
    setSearchOpen(true)
    window.setTimeout(() => {
      resolvedSearchInputRef.current?.focus()
      resolvedSearchInputRef.current?.select()
    }, 0)
  }, [resolvedSearchInputRef])

  useEffect(() => {
    if (searchOpenRequest === lastSearchOpenRequestRef.current) return
    lastSearchOpenRequestRef.current = searchOpenRequest
    openSearch()
  }, [openSearch, searchOpenRequest])

  useEffect(() => {
    if (!searchOpen) return
    resolvedSearchInputRef.current?.focus()
  }, [resolvedSearchInputRef, searchOpen])
  const sessions = useMemo(() => listHostSessionThreads(threads), [threads])
  const rawThreadById = useMemo(
    () => new Map(threads.map((thread) => [thread.id ?? '', thread])),
    [threads],
  )
  const filtered = useMemo(
    () => filterHostSessionThreads(sessions, query),
    [query, sessions],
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
  const resolvedLookupPageState = lookupPageState ?? 'initial'
  const isLookupLoading = lookupStatus === 'loading'
  const canQueryLookup = resolvedLookupPageState === 'initial'
    || resolvedLookupPageState === 'more'
    || resolvedLookupPageState === 'restart'

  let lookupStatusText: string
  if (resolvedLookupPageState === 'unsupported') {
    lookupStatusText = '当前服务不支持查询更早的会话。'
  } else if (resolvedLookupPageState === 'restart') {
    lookupStatusText = isLookupLoading ? '正在从最近重新查询会话…' : '查询位置已失效，请从最近重新查询。'
  } else if (lookupStatus === 'error') {
    lookupStatusText = '查询失败，请重试。'
  } else if (resolvedLookupPageState === 'end') {
    lookupStatusText = isLookupLoading ? '正在查询会话…' : '已读完当前可见的目录。'
  } else if (resolvedLookupPageState === 'legacy') {
    lookupStatusText = '已载入有限范围的会话，当前服务无法继续查询更早会话。'
  } else if (resolvedLookupPageState === 'more') {
    lookupStatusText = isLookupLoading ? '正在查询更早的会话…' : '仍有更早会话，可继续查询。'
  } else if (isLookupLoading) {
    lookupStatusText = '正在查询最近 200 个会话…'
  } else if (lookupStatus === 'done') {
    lookupStatusText = '已查询最近 200 个，仍可能有更早会话。'
  } else {
    lookupStatusText = '搜索当前已加载的会话，较早会话可能未显示。'
  }

  const lookupActionLabel = resolvedLookupPageState === 'more'
    ? '查询更早会话'
    : resolvedLookupPageState === 'restart'
      ? '从最近重新查询'
      : '查询此类型最近 200 个会话'
  const showLookupAction = Boolean(onFindMoreSessions) && canQueryLookup

  return (
    <div
      data-testid="host-session-list-view"
      className="flex h-full w-full min-w-0 flex-1 flex-col bg-layout-list-item"
    >
      <div
        data-testid="host-session-list-header"
        className="flex h-12 shrink-0 items-center gap-1 border-b border-border bg-layout-list-header px-2 sm:gap-1.5 sm:px-3"
      >
        <button
          type="button"
          aria-label="返回聊天列表"
          onClick={onBack}
          className="-ml-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground max-md:h-11 max-md:w-11"
        >
          <ChevronLeft strokeWidth={1.75} className="h-4 w-4 shrink-0" aria-hidden="true" />
        </button>

        {searchOpen ? (
          <div className="relative min-w-0 flex-1">
            <Search
              strokeWidth={1.5}
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              ref={resolvedSearchInputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setQuery('')
                  setSearchOpen(false)
                }
              }}
              onBlur={() => {
                if (!query.trim()) setSearchOpen(false)
              }}
              placeholder="搜索会话"
              aria-label="搜索会话"
              className="h-8 rounded-sm border-0 bg-muted/50 pl-8 pr-8 text-xs transition-colors hover:bg-muted/80 focus:bg-background focus-visible:ring-1"
            />
            <button
              type="button"
              aria-label={query ? '清除会话搜索' : '收起搜索'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setQuery('')
                setSearchOpen(false)
              }}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full p-1 hover:bg-muted-foreground/20 max-md:right-0 max-md:flex max-md:h-11 max-md:w-11 max-md:items-center max-md:justify-center max-md:hover:bg-transparent"
            >
              <X strokeWidth={1.5} className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div data-testid="host-session-breadcrumb" className="flex min-w-0 flex-1 items-baseline gap-1.5 px-0.5">
            <span className="min-w-0 truncate text-sm font-medium text-foreground">
              {displayTitle}
            </span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground" aria-label={`已加载 ${sessions.length} 个会话`}>
              {sessions.length}
            </span>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-0.5">
          {!searchOpen ? (
            <button
              type="button"
              aria-label="搜索会话"
              title="搜索会话"
              onClick={openSearch}
              className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground max-md:h-11 max-md:w-11"
            >
              <Search strokeWidth={1.5} className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
          {onNewSession ? (
            <button
              type="button"
              aria-label="新建会话"
              title="新建会话"
              onClick={onNewSession}
              className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground max-md:h-11 max-md:w-11"
            >
              <Plus strokeWidth={1.5} className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {searchOpen ? (
        <div className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
          <div
            role="status"
            aria-live="polite"
            aria-atomic="true"
            aria-busy={isLookupLoading}
            data-testid="host-session-lookup-status"
          >
            {lookupStatusText}
          </div>
          {showLookupAction ? (
            <button
              type="button"
              className="mt-1 inline-flex min-h-6 items-center underline max-md:min-h-11 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={isLookupLoading}
              onMouseDown={(event) => event.preventDefault()}
              onClick={onFindMoreSessions}
            >
              {lookupActionLabel}
            </button>
          ) : null}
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
              const rawThread = rawThreadById.get(session.id)
              const deviceOffline = readHostHarnessRecord(rawThread?.metadata)?.deviceOnline === false
              const capabilities = getHostHarnessControlCapabilities(rawThread)
              const badgeKind = getHostHarnessStatusBadgeKind(capabilities)
              const toggleLabel = session.starred ? '取消收藏' : '收藏'

              const row = (
                <div
                  key={session.id}
                  ref={(node) => { optionRefs.current[index] = node }}
                  role="option"
                  aria-label={session.title}
                  aria-selected={isActive}
                  tabIndex={tabbable ? 0 : -1}
                  data-testid="host-session-row"
                  data-thread-id={session.id}
                  data-starred={session.starred ? 'true' : undefined}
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
                    'group relative flex h-16 cursor-pointer select-none items-center gap-2.5 px-3 outline-none transition-colors duration-150',
                    'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50',
                    isActive
                      ? 'bg-layout-list-selected shadow-[inset_2px_0_0_hsl(var(--primary))]'
                      : 'hover:bg-layout-list-hover',
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                        {session.title}
                      </span>
                      {!onToggleStar && session.starred ? (
                        <Star
                          data-testid="starred-session-indicator"
                          aria-label="已收藏"
                          className="h-3.5 w-3.5 shrink-0 fill-primary text-primary"
                        />
                      ) : null}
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
                      {deviceOffline ? (
                        <span
                          data-testid="host-session-offline-badge"
                          className="inline-flex shrink-0 items-center rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground"
                        >
                          离线
                        </span>
                      ) : null}
                      {badgeKind ? (
                        <HostSessionStatusBadge kind={badgeKind} reason={capabilities.readonlyReason} />
                      ) : statusDotClass ? (
                        <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                          <span
                            aria-hidden="true"
                            className={cn('h-1.5 w-1.5 shrink-0 rounded-full', statusDotClass)}
                          />
                          <span>{HOST_SESSION_STATUS_LABELS[session.status]}</span>
                        </span>
                      ) : null}
                      {onToggleStar ? (
                        <button
                          type="button"
                          data-testid="host-session-star-button"
                          aria-label={toggleLabel}
                          aria-pressed={session.starred}
                          title={toggleLabel}
                          onClick={(event) => {
                            event.stopPropagation()
                            onToggleStar(session.id, session.starred)
                          }}
                          onKeyDown={(event) => event.stopPropagation()}
                          className={cn(
                            'shrink-0 rounded-sm p-1 transition-opacity hover:bg-muted/80 max-md:flex max-md:h-8 max-md:w-8 max-md:items-center max-md:justify-center',
                            session.starred
                              ? 'text-primary opacity-100'
                              : 'text-muted-foreground/60 hover:text-foreground max-md:opacity-75 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 md:focus-visible:opacity-100',
                          )}
                        >
                          <Star
                            data-testid={session.starred ? 'starred-session-indicator' : undefined}
                            strokeWidth={1.75}
                            className={cn('h-3.5 w-3.5', session.starred && 'fill-primary text-primary')}
                            aria-hidden="true"
                          />
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              )

              if (!onToggleStar) return row

              return (
                <ContextMenu key={session.id}>
                  <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
                  <ContextMenuContent className="w-44">
                    <ContextMenuItem onSelect={() => onToggleStar(session.id, session.starred)}>
                      <Star className={cn('mr-2 h-4 w-4', session.starred && 'fill-primary text-primary')} aria-hidden="true" />
                      <span>{toggleLabel}</span>
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              )
            })}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
