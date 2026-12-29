import { useEffect, useMemo } from 'react'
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

/** The chat list: one row per assistant, person or group, LinX 助手 first, then 标星. */
export function useChatListEntries(): ChatListEntriesResult {
  const { session } = useSession()
  const { status: dbStatus } = useSolidDatabase()
  const chatQuery = useChatList()
  const { data: threads = [] } = useThreadIndex()
  const lookup = useContactLookup()
  const topicStatuses = useTopicStatuses()
  const selfWebId = session.info.webId
  const cachedEntries = useMemo(() => readChatListCache(selfWebId), [selfWebId])
  const liveRows = (chatQuery.data ?? []) as ChatRow[]
  const hasLiveRows = liveRows.length > 0
  const isCollectionReady = Boolean((chatQuery as { isReady?: boolean }).isReady)
  const hasExplicitFetchedFlag = typeof (chatQuery as { hasFetchedFromPod?: unknown }).hasFetchedFromPod === 'boolean'
  const hasFetchedFromPod = hasExplicitFetchedFlag
    ? Boolean((chatQuery as { hasFetchedFromPod?: boolean }).hasFetchedFromPod)
    : (!chatQuery.isLoading && isCollectionReady)
  const hasOnlyPlaceholderSecretary = hasLiveRows && liveRows.every((row) => isSecretaryChat(row))
  const isWaitingForInitialPodSync = dbStatus !== 'ready'
    || Boolean(chatQuery.isLoading)
    || (!hasFetchedFromPod && (!hasLiveRows || hasOnlyPlaceholderSecretary))
    || (!hasLiveRows && !isCollectionReady)

  const liveEntries = useMemo(() => {
    const threadsByChat = new Map<string, ThreadRow[]>()
    for (const thread of threads as ThreadRow[]) {
      const chatId = resolveThreadChatId(thread as never)
      if (!thread.id || !chatId) continue
      const list = threadsByChat.get(chatId) ?? []
      list.push(thread)
      threadsByChat.set(chatId, list)
    }

    const projected = liveRows
      .filter((chat) => typeof chat.id === 'string' && chat.status !== 'deleted')
      .map((chat) => {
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
        const isMultiSessionWorker = resolveIsMultiSessionWorkerChat(chat, chatThreads, { isSecretary: isProtected })
        const defaultAvatarUrl = isProtected
          ? LINX_ASSISTANT_DEFAULT_AVATAR_URL
          : isMultiSessionWorker
            ? resolveHostHarnessIconUrl({ metadata: chat.metadata, title: identity.name })
            : null
        return projectChatListEntry({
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
      })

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
  }, [liveRows, lookup, selfWebId, threads, topicStatuses])

  const useCachedSnapshot = Boolean(isWaitingForInitialPodSync && cachedEntries && cachedEntries.length > 0)
  const entries = useCachedSnapshot ? cachedEntries! : liveEntries

  useEffect(() => {
    if (!selfWebId || dbStatus !== 'ready' || chatQuery.isLoading || chatQuery.isError) return
    if (!hasFetchedFromPod) return
    if (!hasLiveRows && !isCollectionReady) return
    writeChatListCache(selfWebId, liveEntries)
  }, [chatQuery.isError, chatQuery.isLoading, dbStatus, hasFetchedFromPod, hasLiveRows, isCollectionReady, liveEntries, selfWebId])

  return {
    entries,
    isLoading: useCachedSnapshot ? false : Boolean(chatQuery.isLoading),
    isError: Boolean(chatQuery.isError),
    isForbidden: isForbiddenError((chatQuery as { error?: unknown }).error),
    refetch: () => { void chatQuery.refetch() },
  }
}
