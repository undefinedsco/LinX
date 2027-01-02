import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  LINX_DEFAULT_SECRETARY,
  useChatList,
  useChatMutations,
  useLinxDefaultSecretaryBootstrapSettling,
  useThreadList,
} from '../../collections'
import { useChatStore } from '../../store'
import type { ChatDraftScope } from '../../draft-store'
import { pickSendThread } from '../../domain/chat-threads'
import { chatThreadRefsMatch, readActiveBranchSelections } from '../../domain/thread-selection'
import { isSharedRoomChatRow } from '../../data/shared-room-runtime'
import { resolveIsMultiSessionWorkerChat } from '../host-sessions/is-multi-session-worker'
import {
  buildHostHarnessCatalogChats,
  findHostHarnessCatalogThread,
  isCatalogOnlyHostHarnessChat,
  readChatHarnessId,
  useHostSessionsCatalog,
} from '../host-sessions/host-harness-catalog'
import {
  draftHostSessionToThreadRow,
  promotedHostSessionToThreadRow,
  useDraftHostSessionStore,
} from '../host-sessions/draft-host-session'
import { useSecretaryDraft } from './useSecretaryDraft'

interface ScopedError { message: string; scopeKey: string; chatId: string }

interface UseSecretaryChatControllerOptions {
  databaseScopeKey: string
  webId?: string
  isReady: boolean
}

export function useSecretaryChatController({ databaseScopeKey, webId, isReady }: UseSecretaryChatControllerOptions) {
  const selectedChatId = useChatStore((state) => state.selectedChatId)
  const selectedThreadId = useChatStore((state) => state.selectedThreadId)
  const selectThread = useChatStore((state) => state.selectThread)
  const chatsQuery = useChatList()
  const hostCatalog = useHostSessionsCatalog()
  const chats = useMemo(() => {
    const podChats = chatsQuery.data ?? []
    const catalogChats = buildHostHarnessCatalogChats(hostCatalog.entries, podChats)
    return catalogChats.length > 0 ? [...podChats, ...catalogChats] : podChats
  }, [chatsQuery.data, hostCatalog.entries])
  const activeChat = useMemo(
    () => (selectedChatId ? chats.find((chat) => chat.id === selectedChatId) ?? null : null),
    [chats, selectedChatId],
  )
  const isActiveCatalogOnly = isCatalogOnlyHostHarnessChat(activeChat)
  const activeCatalogHarnessId = isActiveCatalogOnly ? readChatHarnessId(activeChat) : null
  const activeHarnessCatalog = useHostSessionsCatalog({
    harness: activeCatalogHarnessId,
    enabled: Boolean(activeCatalogHarnessId),
  })
  const threadsQuery = useThreadList(selectedChatId || '', {
    enabled: Boolean(selectedChatId) && !isActiveCatalogOnly,
  })
  const refetchThreadsRef = useRef(threadsQuery.refetch)
  refetchThreadsRef.current = threadsQuery.refetch
  const mutations = useChatMutations()
  const isDefaultSecretarySettling = useLinxDefaultSecretaryBootstrapSettling()
  const isSecretary = selectedChatId === LINX_DEFAULT_SECRETARY.chatId
  const scopeKey = `${databaseScopeKey}:${webId ?? 'logged-out'}`
  const draftScope: ChatDraftScope = useMemo(() => ({ accountScope: scopeKey, chatId: LINX_DEFAULT_SECRETARY.chatId }), [scopeKey])
  const activeScopeRef = useRef(scopeKey)
  const activeChatRef = useRef(selectedChatId)
  activeScopeRef.current = scopeKey
  activeChatRef.current = selectedChatId

  const isCreatingThreadRef = useRef(false)
  const lastAutoCreateChatRef = useRef<string | null>(null)
  const creationAttemptRef = useRef(0)
  const [creationFailure, setCreationFailure] = useState<ScopedError | null>(null)
  const [creationRetryKey, setCreationRetryKey] = useState(0)
  const creationError = creationFailure?.scopeKey === scopeKey && creationFailure.chatId === selectedChatId ? creationFailure.message : null
  const retryThreadCreation = useCallback(() => {
    lastAutoCreateChatRef.current = null
    setCreationFailure(null)
    setCreationRetryKey((current) => current + 1)
  }, [])
  const draftController = useSecretaryDraft({
    scopeKey,
    draftScope,
    selectedChatId,
    webId,
    onSubmit: retryThreadCreation,
  })
  useEffect(() => {
    lastAutoCreateChatRef.current = null
    isCreatingThreadRef.current = false
    creationAttemptRef.current += 1
  }, [selectedChatId])

  const threads = useMemo(() => threadsQuery.data ?? [], [threadsQuery.data])
  // Shared rooms carry the owner's canonical thread IRI; they must not get a
  // fabricated local Thread row from the auto-create path. Use the same validated
  // reader as the rest of the app: after a reload the row's metadata comes back
  // from the Pod in its serialized shape.
  const isSharedRoom = Boolean(activeChat && isSharedRoomChatRow(activeChat))
  const isMultiSessionWorker = isActiveCatalogOnly
    || resolveIsMultiSessionWorkerChat(activeChat, threads, { isSecretary })
  const draftSession = useDraftHostSessionStore((state) => (selectedThreadId ? state.drafts[selectedThreadId] ?? null : null))
  const promotedSession = useDraftHostSessionStore((state) => (selectedThreadId ? state.promoted[selectedThreadId] ?? null : null))
  const activeThread = useMemo(() => {
    if (!selectedThreadId) return null
    if (draftSession) return draftHostSessionToThreadRow(draftSession)
    const podThread = threads.find((thread) => chatThreadRefsMatch(thread.id, selectedThreadId))
    if (podThread) return podThread
    if (!isActiveCatalogOnly) return null
    const catalogThread = findHostHarnessCatalogThread(
      activeHarnessCatalog.entries,
      selectedChatId,
      selectedThreadId,
      activeChat,
    ) ?? findHostHarnessCatalogThread(
      hostCatalog.entries,
      selectedChatId,
      selectedThreadId,
      activeChat,
    )
    if (catalogThread) return catalogThread
    return promotedSession ? promotedHostSessionToThreadRow(promotedSession) : null
  }, [activeChat, activeHarnessCatalog.entries, draftSession, hostCatalog.entries, isActiveCatalogOnly, promotedSession, selectedChatId, selectedThreadId, threads])
  const persistedActiveBranchByParent = useMemo(() => readActiveBranchSelections(activeThread?.metadata), [activeThread?.metadata])

  useEffect(() => {
    const hasExplicitSecretaryDraft = isSecretary && Boolean(draftController.activePendingDraft)
    if (isSharedRoom || isMultiSessionWorker) return
    if (!selectedChatId || (!isReady && !hasExplicitSecretaryDraft) || (!activeChat && !isSecretary)
      || (!isSecretary && (chatsQuery.isLoading || threadsQuery.isLoading || chatsQuery.error || threadsQuery.error))) return
    const normalizedThreads = threads.map((thread) => ({ ...thread, _id: thread.id })).filter((thread) => Boolean(thread._id))
    // A persisted thread id can outlive its chat (or be recorded under the
    // wrong chat by an older client). Only keep it when the scoped thread
    // query confirms ownership; otherwise recover to a valid thread below.
    if (selectedThreadId && activeThread) return
    if (normalizedThreads.length > 0) {
      setCreationFailure(null)
      selectThread(pickSendThread(normalizedThreads)?._id ?? normalizedThreads[0]._id)
      return
    }
    // R5-A: the default thread is created eagerly, even while the welcome
    // bootstrap is still settling, so the welcome shows on the same full
    // conversation surface (tools, `/` menu, dialogs) instead of a simplified
    // composer. This is safe because the secretary's thread has a fixed key:
    // creating it again is a no-op, and the remote lookup below still adopts
    // any thread that already exists.
    if (isCreatingThreadRef.current || mutations.createThread.isPending || lastAutoCreateChatRef.current === selectedChatId) return

    isCreatingThreadRef.current = true
    lastAutoCreateChatRef.current = selectedChatId
    const creationScope = scopeKey
    const creationChatId = selectedChatId
    const creationAttempt = ++creationAttemptRef.current
    // The live collection can be ready with an empty pre-authentication cache
    // while the Pod rebind is still fetching. Confirm remote emptiness before
    // creating anything, otherwise every refresh can create a blank thread.
    // An explicit welcome-page submission is different: the user has already
    // asked to start a conversation, so a slow historical refetch must not
    // leave the pending draft and disabled button hanging forever.
    const restoreBeforeCreate = hasExplicitSecretaryDraft
      ? Promise.resolve([])
      : Promise.resolve().then(() => refetchThreadsRef.current?.())
    void restoreBeforeCreate.then((restored) => {
      if (activeScopeRef.current !== creationScope || activeChatRef.current !== creationChatId || creationAttemptRef.current !== creationAttempt) return
      const restoredThreads = Array.isArray(restored) ? restored : []
      const existing = restoredThreads.find((thread) => chatThreadRefsMatch(thread.id, selectedThreadId)) ?? pickSendThread(restoredThreads)
      if (existing?.id) {
        selectThread(existing.id)
        isCreatingThreadRef.current = false
        return
      }
      mutations.createThread.mutate({
        chatId: selectedChatId,
        title: '默认话题',
        ...(isSecretary ? { threadId: LINX_DEFAULT_SECRETARY.threadKey } : {}),
      }, {
        onSuccess: (thread) => {
          if (activeScopeRef.current !== creationScope || activeChatRef.current !== creationChatId || creationAttemptRef.current !== creationAttempt) return
          setCreationFailure(null)
          if (thread.id) {
            selectThread(thread.id)
            void mutations.ensureThreadWorkspace.mutateAsync({ threadId: thread.id, title: '默认话题' })
              .catch((error) => console.error('Bind default Pod workspace failed:', error))
          }
          isCreatingThreadRef.current = false
        },
        onError: (error) => {
          if (activeScopeRef.current !== creationScope || activeChatRef.current !== creationChatId || creationAttemptRef.current !== creationAttempt) return
          setCreationFailure({ message: error instanceof Error ? error.message : '准备聊天失败', scopeKey: creationScope, chatId: creationChatId })
          isCreatingThreadRef.current = false
        },
      })
    }).catch((error) => {
      if (activeScopeRef.current !== creationScope || activeChatRef.current !== creationChatId || creationAttemptRef.current !== creationAttempt) return
      setCreationFailure({ message: error instanceof Error ? error.message : '恢复聊天失败', scopeKey: creationScope, chatId: creationChatId })
      isCreatingThreadRef.current = false
    })
  }, [activeChat, activeThread, chatsQuery.error, chatsQuery.isLoading, creationRetryKey, draftController.activePendingDraft, isMultiSessionWorker, isReady, isSecretary, isSharedRoom, mutations.createThread, mutations.ensureThreadWorkspace, scopeKey, selectThread, selectedChatId, selectedThreadId, threads, threadsQuery.error, threadsQuery.isLoading])

  return {
    selectedChatId,
    selectedThreadId,
    chats,
    threads,
    activeChat,
    activeThread,
    persistedActiveBranchByParent,
    isSecretary,
    isMultiSessionWorker,
    isDefaultSecretarySettling,
    isChatsLoading: chatsQuery.isLoading,
    isThreadsLoading: threadsQuery.isLoading,
    chatError: chatsQuery.error,
    threadError: threadsQuery.error,
    refetchChats: chatsQuery.refetch,
    refetchThreads: threadsQuery.refetch,
    isCreatingThread: mutations.createThread.isPending,
    ...draftController,
    creationError,
    retryThreadCreation,
  }
}
