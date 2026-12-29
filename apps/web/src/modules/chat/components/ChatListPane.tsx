/**
 * ChatListPane - S1 / S0b / S1b / S1c: the conversation list.
 *
 * One row per identity (assistant, person, group), flat 64px rows, 标星 first.
 * Search covers conversations, topics, contacts and file names; ⌘K focuses it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Check, Eye, EyeOff, ListFilter, Loader2, Plus, Search, ShieldAlert, User, Users, WifiOff, X } from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import type { MicroAppPaneProps } from '@/modules/layout/micro-app-registry'
import { useSettingsStore } from '@/modules/settings/store'
import { ContactPickerDialog } from '@/modules/contacts/features/picker/ContactPickerDialog'
import { useBrowserOnline } from '@/lib/use-browser-online'
import { useToast } from '@/components/ui/use-toast'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useChatStore } from '../store'
import { navigateChatBack, readIsCompactViewport } from '../app/useChatHistorySync'
import {
  LINX_DEFAULT_SECRETARY,
  chatOps,
  isLinxDefaultSecretaryChat,
  useChatInit,
  useChatList,
  useChatMutations,
  useThreadIndex,
  useThreadList,
} from '../collections'
import { resolveThreadChatId } from '@/lib/data/resource-identity'
import { avatarTextFor, deleteChatCopy, type ChatListEntry } from '../domain/chat-list-model'
import { resolveIsMultiSessionWorkerChat } from '../features/host-sessions/is-multi-session-worker'
import { useHostSessionThreads } from '../features/host-sessions/direct-chat-threads'
import { useChatListEntries } from '../features/list/useChatListEntries'
import { GlobalSearchResults } from '../features/search/GlobalSearchResults'
import { ChatListRow } from '../ui/ChatListRow'
import { AddChatDialog } from './AddChatDialog'
import { HostSessionListView } from './HostSessionListView'

type ListFilter = 'all' | 'unread'

export interface ChatListPaneProps extends MicroAppPaneProps {}

export function ChatListPane(props: ChatListPaneProps) {
  useChatInit()
  const navigate = useNavigate()
  const { toast } = useToast()
  const search = useChatStore((state) => state.search)
  const setSearch = useChatStore((state) => state.setSearch)
  const searchRequest = useChatStore((state) => state.searchRequest)
  const selectedChatId = useChatStore((state) => state.selectedChatId)
  const selectedThreadId = useChatStore((state) => state.selectedThreadId)
  const selectChat = useChatStore((state) => state.selectChat)
  const selectThread = useChatStore((state) => state.selectThread)
  const openAddDialog = useChatStore((state) => state.openAddDialog)
  const [filter, setFilter] = useState<ListFilter>('all')
  const [hideWorkers, setHideWorkers] = useState(false)
  const [debouncedSearch, setDebouncedSearch] = useState(search)
  const [isContactPickerOpen, setIsContactPickerOpen] = useState(false)
  const optionRefs = useRef<Array<HTMLDivElement | null>>([])
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const lastSearchRequest = useRef(searchRequest)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 120)
    return () => window.clearTimeout(timer)
  }, [search])

  // ⌘K (wired by the shell) asks the list column to start searching.
  useEffect(() => {
    if (searchRequest === lastSearchRequest.current) return
    lastSearchRequest.current = searchRequest
    searchInputRef.current?.focus()
    searchInputRef.current?.select()
  }, [searchRequest])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const isOnline = useBrowserOnline()
  const mutations = useChatMutations()
  const { entries, isLoading, isError, isForbidden, refetch } = useChatListEntries()
  const { data: chats = [] } = useChatList()
  const { data: allThreads = [] } = useThreadIndex()
  const threadsQuery = useThreadList(selectedChatId || '', { enabled: Boolean(selectedChatId) })

  const activeEntry = useMemo(
    () => (selectedChatId ? entries.find((entry) => entry.id === selectedChatId) ?? null : null),
    [entries, selectedChatId],
  )
  const activeChat = useMemo(
    () => (selectedChatId ? chats.find((chat) => chat.id === selectedChatId) ?? null : null),
    [chats, selectedChatId],
  )
  const isActiveSecretary = Boolean(
    selectedChatId === LINX_DEFAULT_SECRETARY.chatId
    || activeEntry?.isProtected
    || isLinxDefaultSecretaryChat(activeChat),
  )
  const isActiveMultiSessionWorker = Boolean(
    selectedChatId
    && !isActiveSecretary
    && (
      activeEntry?.isMultiSessionWorker
      || resolveIsMultiSessionWorkerChat(activeChat, threadsQuery.data, { isSecretary: isActiveSecretary })
    ),
  )
  const hostSessionThreads = useHostSessionThreads({
    chatId: selectedChatId,
    activeChat,
    fallbackThreads: threadsQuery.data ?? [],
    fallbackLoading: Boolean(threadsQuery.isLoading),
    enabled: isActiveMultiSessionWorker && Boolean(selectedChatId),
  })

  const visible = useMemo(
    () => entries.filter((entry) => {
      if (hideWorkers && entry.hideableAsWorker) return false
      if (filter === 'unread' && entry.unreadCount <= 0) return false
      return true
    }),
    [entries, filter, hideWorkers],
  )
  const pinnedEntries = useMemo(() => visible.filter((entry) => entry.isProtected), [visible])
  const scrollableEntries = useMemo(() => visible.filter((entry) => !entry.isProtected), [visible])
  const orderedVisible = useMemo(() => [...pinnedEntries, ...scrollableEntries], [pinnedEntries, scrollableEntries])
  const selectedIndex = orderedVisible.findIndex((entry) => entry.id === selectedChatId)

  const openChatEntry = useCallback((entry: {
    id: string
    kind?: ChatListEntry['kind']
    isProtected?: boolean
    isMultiSessionWorker?: boolean
  }) => {
    const liveChat = chats.find((chat) => chat.id === entry.id) ?? null
    const chatThreads = allThreads.filter((thread) => resolveThreadChatId(thread as never) === entry.id)
    const shouldResetThread = entry.isMultiSessionWorker === true
      || resolveIsMultiSessionWorkerChat(liveChat, chatThreads, { isSecretary: entry.isProtected })
      || (entry.isMultiSessionWorker === undefined && !entry.isProtected && entry.kind === 'assistant')
    if (shouldResetThread) selectChat(entry.id, { resetThread: true })
    else selectChat(entry.id)
  }, [allThreads, chats, selectChat])

  const onItemKeyDown = useCallback((index: number, event: KeyboardEvent<HTMLDivElement>) => {
    let next: number
    if (event.key === 'ArrowDown') next = Math.min(index + 1, orderedVisible.length - 1)
    else if (event.key === 'ArrowUp') next = Math.max(index - 1, 0)
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = orderedVisible.length - 1
    else return
    event.preventDefault()
    openChatEntry(orderedVisible[next])
    optionRefs.current[next]?.focus()
  }, [openChatEntry, orderedVisible])

  const updateFlag = useCallback(async (chatId: string, values: { starred?: boolean; muted?: boolean; unreadCount?: number }) => {
    try {
      await mutations.updateChat.mutateAsync({ id: chatId, ...values })
    } catch (error) {
      console.error('Update chat failed:', error)
      toast({ description: '没能保存，请稍后再试。', variant: 'destructive' })
    }
  }, [mutations.updateChat, toast])

  const [pendingRemoveId, setPendingRemoveId] = useState<string | null>(null)
  const pendingRemove = pendingRemoveId ? entries.find((entry) => entry.id === pendingRemoveId) ?? null : null
  const pendingTopicCount = pendingRemoveId ? chatOps.getThreads(pendingRemoveId).length : 0

  const requestRemove = useCallback((chatId: string) => {
    const entry = entries.find((item) => item.id === chatId)
    if (!entry) return
    if (entry.isProtected) {
      toast({ description: 'LinX 助手不能删除。' })
      return
    }
    // Let the menu close and hand focus back before the dialog traps it.
    window.setTimeout(() => setPendingRemoveId(chatId), 0)
  }, [entries, toast])

  const confirmRemove = useCallback(async () => {
    const chatId = pendingRemoveId
    if (!chatId) return
    try {
      await mutations.deleteChat.mutateAsync(chatId)
      if (selectedChatId === chatId) selectChat(null)
      setPendingRemoveId(null)
    } catch (error) {
      console.error('Remove chat failed:', error)
      toast({ description: '没能删除这个会话，请稍后再试。', variant: 'destructive' })
    }
  }, [mutations.deleteChat, pendingRemoveId, selectChat, selectedChatId, toast])

  const removeCopy = pendingRemove
    ? pendingRemove.kind === 'group'
      ? { title: `退出“${pendingRemove.title}”？`, description: '退出后不再收到这个群的消息，群里的文件不受影响。' }
      : deleteChatCopy(pendingRemove, pendingTopicCount)
    : { title: '删除这个会话？', description: '聊天记录会被删除，不能恢复。' }

  const searching = debouncedSearch.trim().length > 0
  const isCompact = props.compact === true
  const unreadFilterLabel = filter === 'unread' ? '显示全部对话' : '只看未读'
  const workerToggleLabel = hideWorkers ? '显示后台助手' : '隐藏后台助手'
  const activeFilterSummary: string[] = []
  if (filter === 'unread') activeFilterSummary.push('只看未读')
  if (hideWorkers) activeFilterSummary.push('已隐藏后台助手')
  const filterMenuLabel = activeFilterSummary.length > 0
    ? `筛选对话（${activeFilterSummary.join('，')}）`
    : '筛选对话'

  const handleOpenSpaceSettings = () => {
    const settingsStore = useSettingsStore.getState()
    if (isCompact) settingsStore.showSectionList()
    else settingsStore.selectSection('space')
    void navigate({ to: '/$microAppId', params: { microAppId: 'settings' } })
  }

  const handleToggleThreadStar = useCallback(async (threadId: string, currentStarred: boolean) => {
    if (!selectedChatId) return
    const nextStarred = !currentStarred
    hostSessionThreads.applyLocalStar(threadId, nextStarred)
    try {
      await mutations.toggleThreadStar.mutateAsync({ id: threadId, chatId: selectedChatId, currentStarred })
      hostSessionThreads.commitLocalStar(threadId, nextStarred)
    } catch (error) {
      hostSessionThreads.clearLocalStar(threadId)
      console.error('Toggle thread star failed:', error)
      toast({ description: '没能保存收藏，请稍后再试。', variant: 'destructive' })
    }
  }, [hostSessionThreads, mutations.toggleThreadStar, selectedChatId, toast])

  if (isActiveMultiSessionWorker && selectedChatId) {
    const level2Title = activeEntry?.title ?? activeChat?.title ?? '会话列表'
    const level2AvatarKind = activeEntry?.kind ?? 'assistant'
    const level2AvatarText = activeEntry?.avatarText ?? avatarTextFor(level2AvatarKind, level2Title)
    return (
      <HostSessionListView
        chatTitle={level2Title}
        avatarKind={level2AvatarKind}
        avatarText={level2AvatarText}
        avatarUrl={activeEntry?.avatarUrl ?? null}
        threads={hostSessionThreads.threads}
        selectedThreadId={selectedThreadId}
        isLoading={hostSessionThreads.isLoading}
        isCompact={isCompact}
        compactNavigation={props.compactNavigation}
        searchInputRef={searchInputRef}
        onBack={() => {
          navigateChatBack({
            isCompact: props.compact ?? readIsCompactViewport(),
            selectChat,
            selectThread,
          })
        }}
        onSelectThread={selectThread}
        onToggleStar={(threadId, currentStarred) => {
          void handleToggleThreadStar(threadId, currentStarred)
        }}
      />
    )
  }

  const renderRow = (entry: ChatListEntry, index: number) => {
    const tabbable = selectedChatId === entry.id || (selectedIndex < 0 && index === 0)
    return (
      <ChatListRow
        key={entry.id}
        entry={entry}
        isActive={selectedChatId === entry.id}
        tabIndex={tabbable ? 0 : -1}
        itemRef={(node) => { optionRefs.current[index] = node }}
        onRovingKeyDown={(event) => onItemKeyDown(index, event)}
        onOpen={() => openChatEntry(entry)}
        onToggleStar={() => { void updateFlag(entry.id, { starred: !entry.starred }) }}
        onMarkUnread={() => { void updateFlag(entry.id, { unreadCount: 1 }) }}
        onToggleMute={() => { void updateFlag(entry.id, { muted: !entry.muted }) }}
        onDelete={() => requestRemove(entry.id)}
        onLeave={() => requestRemove(entry.id)}
      />
    )
  }

  return (
    <div className="flex h-full w-full min-w-0 flex-1 flex-col bg-layout-list-item">
      <div data-testid="chat-list-header" className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border bg-layout-list-header px-2 sm:gap-2 sm:px-3">
        <div className="relative min-w-0 flex-1">
          <Search strokeWidth={1.5} className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            ref={searchInputRef}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') setSearch('') }}
            placeholder="搜索"
            aria-label="搜索"
            className="h-8 rounded-sm border-0 bg-muted/50 pl-8 pr-8 text-xs transition-colors hover:bg-muted/80 focus:bg-background focus-visible:ring-1 sm:pr-14"
          />
          {search ? (
            <button
              type="button"
              aria-label="清除搜索"
              onClick={() => setSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 hover:bg-muted-foreground/20 max-md:right-0 max-md:flex max-md:h-11 max-md:w-11 max-md:items-center max-md:justify-center max-md:hover:bg-transparent"
            >
              <X strokeWidth={1.5} className="h-3 w-3 text-muted-foreground" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded bg-background/70 px-1 text-[10px] text-muted-foreground sm:inline-block">⌘K</kbd>
          )}
        </div>

        {isCompact ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                title={filterMenuLabel}
                aria-label={filterMenuLabel}
                className={cn(
                  'h-8 w-8 shrink-0 rounded-sm max-md:h-11 max-md:w-11',
                  activeFilterSummary.length > 0 ? 'bg-primary/10 text-primary' : 'bg-muted/50 text-muted-foreground hover:bg-muted/80',
                )}
              >
                <ListFilter strokeWidth={1.5} className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onSelect={() => setFilter((current) => (current === 'unread' ? 'all' : 'unread'))}>
                <Check strokeWidth={1.75} className={cn('mr-2 h-4 w-4', filter === 'unread' ? 'opacity-100' : 'opacity-0')} />
                <span>只看未读</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setHideWorkers((current) => !current)}>
                {hideWorkers
                  ? <Eye strokeWidth={1.5} className="mr-2 h-4 w-4" />
                  : <EyeOff strokeWidth={1.5} className="mr-2 h-4 w-4" />}
                <span>{workerToggleLabel}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <>
            <Button
              size="icon"
              variant="ghost"
              title={unreadFilterLabel}
              aria-label={unreadFilterLabel}
              aria-pressed={filter === 'unread'}
              onClick={() => setFilter((current) => (current === 'unread' ? 'all' : 'unread'))}
              className={cn('h-8 w-8 shrink-0 rounded-sm', filter !== 'all' ? 'bg-primary/10 text-primary' : 'bg-muted/50 text-muted-foreground hover:bg-muted/80')}
            >
              <ListFilter strokeWidth={1.5} className="h-4 w-4" />
            </Button>

            <Button
              size="icon"
              variant="ghost"
              title={workerToggleLabel}
              aria-label={workerToggleLabel}
              aria-pressed={hideWorkers}
              data-icon={hideWorkers ? 'eye-off' : 'eye'}
              onClick={() => setHideWorkers((current) => !current)}
              className={cn('h-8 w-8 shrink-0 rounded-sm', hideWorkers ? 'bg-primary/10 text-primary' : 'bg-muted/50 text-muted-foreground hover:bg-muted/80')}
            >
              {hideWorkers ? <EyeOff strokeWidth={1.5} className="h-4 w-4" /> : <Eye strokeWidth={1.5} className="h-4 w-4" />}
            </Button>
          </>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" title="新建聊天" aria-label="新建聊天" className="h-8 w-8 shrink-0 rounded-sm bg-muted/50 hover:bg-muted/80 max-md:h-11 max-md:w-11">
              <Plus strokeWidth={1.5} className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem onClick={() => setIsContactPickerOpen(true)}>
              <User strokeWidth={1.5} className="mr-2 h-4 w-4" />
              <span>找人聊天</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => openAddDialog('group')}>
              <Users strokeWidth={1.5} className="mr-2 h-4 w-4" />
              <span>发起群聊</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {isCompact ? props.compactNavigation : null}
      </div>

      {!isOnline ? (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/60 px-4 py-2 text-xs text-muted-foreground">
          <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          网络不可用，显示的是上次的内容
        </div>
      ) : isForbidden ? (
        <div role="status" className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/60 px-4 py-2 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-2">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>没有权限读取你的对话，请到设置里检查空间授权</span>
          </span>
          <button
            type="button"
            onClick={handleOpenSpaceSettings}
            className="shrink-0 font-medium text-primary hover:underline max-md:min-h-[44px] max-md:px-1"
          >
            打开设置
          </button>
        </div>
      ) : isError ? (
        <div role="status" className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/60 px-4 py-2 text-xs text-muted-foreground">
          会话列表没有更新成功
          <button type="button" className="text-primary hover:underline" onClick={refetch}>重试</button>
        </div>
      ) : null}

      {searching ? (
        <GlobalSearchResults query={debouncedSearch} />
      ) : isLoading && entries.length === 0 ? (
        <div className="flex animate-fade-in items-center justify-center gap-2 px-4 py-8 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          正在加载...
        </div>
      ) : orderedVisible.length === 0 ? (
        <div className="animate-fade-in px-4 py-12 text-center text-sm text-muted-foreground">
          {filter === 'unread'
            ? '没有未读会话'
            : hideWorkers && entries.length > 0
              ? '暂时没有其他对话'
              : '还没有会话'}
        </div>
      ) : (
        <div role="listbox" aria-label="聊天" aria-orientation="vertical" className="flex min-h-0 flex-1 flex-col">
          {pinnedEntries.length > 0 ? (
            <div
              data-testid="chat-list-pinned"
              className="shrink-0 divide-y divide-border/30 border-b border-border/70 bg-layout-list-item"
            >
              {pinnedEntries.map((entry, index) => renderRow(entry, index))}
            </div>
          ) : null}
          <ScrollArea className="min-h-0 flex-1">
            <div className="animate-fade-in divide-y divide-border/30">
              {scrollableEntries.map((entry, offset) => renderRow(entry, pinnedEntries.length + offset))}
            </div>
          </ScrollArea>
        </div>
      )}

      <AddChatDialog />
      <ContactPickerDialog
        open={isContactPickerOpen}
        onOpenChange={setIsContactPickerOpen}
        onChatReady={(chatId) => selectChat(chatId)}
        onAddFriend={() => openAddDialog('friend')}
      />
      <ConfirmDialog
        open={pendingRemoveId !== null}
        onOpenChange={(open) => { if (!open) setPendingRemoveId(null) }}
        title={removeCopy.title}
        description={removeCopy.description}
        confirmLabel={pendingRemove?.kind === 'group' ? '退出' : '删除'}
        destructive
        busy={mutations.deleteChat.isPending}
        onConfirm={() => { void confirmRemove() }}
      />
    </div>
  )
}

export default ChatListPane
