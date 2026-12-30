import { useEffect, useMemo, useRef } from 'react'
import type { ChatRow, ThreadRow } from '@undefineds.co/models'
import { resolveThreadChatId } from '@/lib/data/resource-identity'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import {
  LINX_DEFAULT_SECRETARY,
  useChatList,
  useThreadIndex,
} from '../../collections'
import {
  LINX_ASSISTANT_DEFAULT_AVATAR_URL,
  displayAssistantName,
  orderChatListEntries,
  projectChatListEntry,
  type ChatListEntry,
} from '../../domain/chat-list-model'
import { listTimeValue } from '../../domain/list-time'
import { pickHeadlineTopic, type TopicStatus } from '../../domain/topic-status'
import { isHideableWorkerChat, resolveHostHarnessIconUrl } from '../conversation/host-harness-conversation'
import {
  buildHostHarnessCatalogChats,
  isCatalogOnlyHostHarnessChat,
  useHostSessionsCatalog,
} from '../host-sessions/host-harness-catalog'
import { resolveIsMultiSessionWorkerChat } from '../host-sessions/is-multi-session-worker'
import { identityOf, isSecretaryChat, useContactLookup } from '../identity/useChatIdentity'
import { useTopicStatuses } from '../threads/useTopicStatuses'
import { readChatListCache, writeChatListCache } from './chat-list-cache'

export interface ChatListEntriesResult {
  entries: ChatListEntry[]
  isLoading: boolean
  isError: boolean
  /** The Pod refused to list conversations (no permission), as opposed to a failed refresh. */
  isForbidden: boolean
  refetch: () => void
}

function isForbiddenError(error: unknown): boolean {
  if (!error) return false
  const status = (error as { status?: number; statusCode?: number }).status ?? (error as { statusCode?: number }).statusCode
  if (status === 401 || status === 403) return true
  return /\b(401|403)\b|forbidden|unauthori[sz]ed/iu.test(error instanceof Error ? error.message : String(error))
}

function projectChatRowToEntry(
  chat: ChatRow,
  lookup: ReturnType<typeof useContactLookup>,
  selfWebId: string | null | undefined,
  threadsByChat: Map<string, ThreadRow[]>,
  topicStatuses: ReturnType<typeof useTopicStatuses>,
): ChatListEntry {
  const identity = identityOf(chat, lookup, selfWebId)
  const chatThreads = threadsByChat.get(chat.id) ?? []
  const topics = chatThreads.map((thread) => ({
    title: thread.title?.trim() || '新话题',
    status: topicStatuses.byThread.get(thread.id) ?? null,
    updatedAt: listTimeValue(thread.updatedAt ?? thread.createdAt),
  }))
  const headline = identity.kind === 'assistant' ? pickHeadlineTopic(topics) : null
  const chatStatus: TopicStatus | null = topicStatuses.byChat.get(chat.id) ?? null
  const isProtected = isSecretaryChat(chat)
  const isCatalogOnly = isCatalogOnlyHostHarnessChat(chat)
  const isMultiSessionWorker = isCatalogOnly
    || resolveIsMultiSessionWorkerChat(chat, chatThreads, { isSecretary: isProtected })
  const defaultAvatarUrl = isProtected
    ? LINX_ASSISTANT_DEFAULT_AVATAR_URL
    : isMultiSessionWorker
      ? resolveHostHarnessIconUrl({ metadata: chat.metadata, title: identity.name })
      : null
  const projected = projectChatListEntry({
    id: chat.id,
    title: identity.name,
    kind: identity.kind,
    avatarUrl: identity.avatarUrl || defaultAvatarUrl,
    preview: chatStatus && !headline ? chatStatus.label : chat.lastMessagePreview,
    lastActiveAt: chat.lastActiveAt ?? chat.updatedAt,
    starred: isProtected || Boolean(chat.starred),
    muted: Boolean(chat.muted),
    unreadCount: Number(chat.unreadCount ?? 0),
    isProtected,
    hideableAsWorker: isHideableWorkerChat(chat),
    isMultiSessionWorker,
    headlineTopic: headline?.status ? { title: headline.title, status: headline.status } : null,
  })
  return isCatalogOnly
    ? { ...projected, canDelete: false, canLeave: false }
    : projected
}

/** The chat list: one row per assistant, person or group, LinX 助手 first, then 收藏. */
export function useChatListEntries(): ChatListEntriesResult {
  const { session } = useSession()
  const { status: dbStatus } = useSolidDatabase()
  const chatQuery = useChatList()
  const catalog = useHostSessionsCatalog()
  const { data: threads = [] } = useThreadIndex()
  const lookup = useContactLookup()
  const topicStatuses = useTopicStatuses()
  const selfWebId = session.info.webId
  const cachedEntries = useMemo(() => readChatListCache(selfWebId), [selfWebId])
  const liveRows = (chatQuery.data ?? []) as ChatRow[]
  const hasLiveRows = liveRows.length > 0
  const isCollectionReady = Boolean((chatQuery as { isReady?: boolean }).isReady)
  const isRebinding = Boolean((chatQuery as { isRebinding?: boolean }).isRebinding)
  const isFetching = Boolean((chatQuery as { isFetching?: boolean }).isFetching)
  const hasExplicitFetchedFlag = typeof (chatQuery as { hasFetchedFromPod?: unknown }).hasFetchedFromPod === 'boolean'
  const hasFetchedFromPod = hasExplicitFetchedFlag
    ? Boolean((chatQuery as { hasFetchedFromPod?: boolean }).hasFetchedFromPod)
    : (!chatQuery.isLoading && isCollectionReady)
  const hasOnlyPlaceholderSecretary = hasLiveRows && liveRows.every((row) => isSecretaryChat(row))
  const isWaitingForInitialPodSync = dbStatus !== 'ready'
    || Boolean(chatQuery.isLoading)
    || (!hasFetchedFromPod && (!hasLiveRows || hasOnlyPlaceholderSecretary))
    || (!hasLiveRows && !isCollectionReady)

  const lastConfirmedPodRowsRef = useRef<{ webId: string | null | undefined; rows: ChatRow[] }>({
    webId: selfWebId,
    rows: [],
  })
  if (lastConfirmedPodRowsRef.current.webId !== selfWebId) {
    lastConfirmedPodRowsRef.current = { webId: selfWebId, rows: [] }
  }
  const canConfirmPodRows = dbStatus === 'ready'
    && !chatQuery.isLoading
    && !isRebinding
    && !chatQuery.isError
    && hasFetchedFromPod
    && (hasLiveRows || isCollectionReady)
  const isTransientEmptyDrop = hasOnlyPlaceholderSecretary || !hasLiveRows
  const hasPreviousNonSecretaryRows = lastConfirmedPodRowsRef.current.rows.some((row) => !isSecretaryChat(row))
  const shouldKeepConfirmedRows = isWaitingForInitialPodSync
    || isRebinding
    || Boolean(chatQuery.isError)
    || (isFetching && isTransientEmptyDrop && hasPreviousNonSecretaryRows)
    || (isTransientEmptyDrop && hasPreviousNonSecretaryRows && isRebinding)

  if (canConfirmPodRows && (!isTransientEmptyDrop || (!isFetching && !hasPreviousNonSecretaryRows))) {
    lastConfirmedPodRowsRef.current = { webId: selfWebId, rows: liveRows }
  }

  const effectivePodRows = shouldKeepConfirmedRows && lastConfirmedPodRowsRef.current.rows.length > 0
    ? lastConfirmedPodRowsRef.current.rows
    : liveRows

  const threadsByChat = useMemo(() => {
    const map = new Map<string, ThreadRow[]>()
    for (const thread of threads as ThreadRow[]) {
      const chatId = resolveThreadChatId(thread as never)
      if (!thread.id || !chatId) continue
      const list = map.get(chatId) ?? []
      list.push(thread)
      map.set(chatId, list)
    }
    return map
  }, [threads])

  const catalogChats = useMemo(
    () => buildHostHarnessCatalogChats(catalog.entries, effectivePodRows),
    [catalog.entries, effectivePodRows],
  )

  const catalogEntries = useMemo(
    () => catalogChats.map((chat) => projectChatRowToEntry(chat, lookup, selfWebId, threadsByChat, topicStatuses)),
    [catalogChats, lookup, selfWebId, threadsByChat, topicStatuses],
  )

  const liveEntries = useMemo(() => {
    const projected = [...effectivePodRows, ...catalogChats]
      .filter((chat) => typeof chat.id === 'string' && chat.status !== 'deleted')
      .map((chat) => projectChatRowToEntry(chat, lookup, selfWebId, threadsByChat, topicStatuses))

    // LinX 助手 is always there, even before its Pod record finishes loading.
    if (!projected.some((entry) => entry.isProtected)) {
      projected.push(projectChatListEntry({
        id: LINX_DEFAULT_SECRETARY.chatId,
        title: displayAssistantName(lookup.secretaryName),
        kind: 'assistant',
        avatarUrl: LINX_ASSISTANT_DEFAULT_AVATAR_URL,
        preview: '你好，我是你的助手',
        starred: true,
        muted: false,
        unreadCount: 0,
        isProtected: true,
        hideableAsWorker: false,
      }))
    }

    return orderChatListEntries(projected)
  }, [catalogChats, effectivePodRows, lookup, selfWebId, threadsByChat, topicStatuses])

  const useCachedPodSnapshot = Boolean(
    (isWaitingForInitialPodSync || isRebinding)
    && lastConfirmedPodRowsRef.current.rows.length === 0
    && cachedEntries
    && cachedEntries.length > 0,
  )

  const entries = useMemo(() => {
    if (!useCachedPodSnapshot) return liveEntries
    // Combine cached Pod entries with live/cached catalog harness entries so
    // harness entries appear at 0ms and refresh at ~188ms without waiting on Pod SPARQL.
    if (catalogEntries.length === 0) return cachedEntries!
    const cachedById = new Set(cachedEntries!.map((entry) => entry.id))
    const catalogIds = new Set(catalogEntries.map((entry) => entry.id))
    const catalogTitles = new Set(
      catalogChats.map((chat) => (chat.title ?? '').trim().toLowerCase()).filter(Boolean),
    )
    const preserved = cachedEntries!.filter((entry) => {
      if (catalogIds.has(entry.id)) return false
      if (entry.isMultiSessionWorker && !cachedById.has(entry.id)) return false
      if (entry.isMultiSessionWorker && catalogTitles.has(entry.title.trim().toLowerCase())) return false
      return true
    })
    return orderChatListEntries([...preserved, ...catalogEntries])
  }, [cachedEntries, catalogChats, catalogEntries, liveEntries, useCachedPodSnapshot])

  useEffect(() => {
    if (!selfWebId || dbStatus !== 'ready' || chatQuery.isLoading || isRebinding || isFetching || chatQuery.isError) return
    if (!hasFetchedFromPod) return
    if (!hasLiveRows && !isCollectionReady) return
    if (hasOnlyPlaceholderSecretary && hasPreviousNonSecretaryRows) return
    const nextEntries = (() => {
      if ((!catalog.isLoading && !catalog.isError) || !cachedEntries) return liveEntries
      const existingIds = new Set(liveEntries.map((entry) => entry.id))
      const preservedHarness = cachedEntries.filter(
        (entry) => entry.isMultiSessionWorker && !existingIds.has(entry.id),
      )
      return preservedHarness.length > 0
        ? orderChatListEntries([...liveEntries, ...preservedHarness])
        : liveEntries
    })()
    writeChatListCache(selfWebId, nextEntries)
  }, [
    cachedEntries,
    catalog.isError,
    catalog.isLoading,
    chatQuery.isError,
    chatQuery.isLoading,
    dbStatus,
    hasFetchedFromPod,
    hasLiveRows,
    hasOnlyPlaceholderSecretary,
    hasPreviousNonSecretaryRows,
    isCollectionReady,
    isFetching,
    isRebinding,
    liveEntries,
    selfWebId,
  ])

  return {
    entries,
    isLoading: useCachedPodSnapshot ? false : Boolean(chatQuery.isLoading && catalogEntries.length === 0),
    isError: Boolean(chatQuery.isError),
    isForbidden: isForbiddenError((chatQuery as { error?: unknown }).error),
    refetch: () => {
      void chatQuery.refetch()
      catalog.refetch()
    },
  }
}
