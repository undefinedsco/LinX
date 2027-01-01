import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Session } from '@inrupt/solid-client-authn-browser'
import type { Attachment, ThreadItem } from '@/lib/vendor/xpod-chatkit'
import { requestSessionRecovery } from '@/modules/login/login-utils'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { projectChatSummary, useThreadList } from '../../collections'
import {
  createLocalChatKitFetch,
  unavailableResponse,
  type LocalChatKitFetch,
} from '../../services/chatkit-local/fetch-handler'
import { getLocalChatKitRuntimeCache } from '../../services/chatkit-local/runtime-cache'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { usePodInterfaceAccess } from '@/lib/matrix/usePodInterfaceAccess'
import { useLiveQuery } from '@tanstack/react-db'
import { chatCollection } from '../../collections'
import { isSharedRoomChatRow, sharedRoomReferenceForSelection } from '../../data/shared-room-runtime'
import { readMatrixRoomId } from '../../data/matrix-service'
import {
  HOST_HARNESS_READONLY_SEND_MESSAGE,
  HostHarnessContinuationError,
  createHostHarnessConversation,
  getHostHarnessControlCapabilities,
  isHostHarnessThread,
  type HostHarnessContinuationMode,
} from './host-harness-conversation'
import { readHostHarnessRecord } from '../../domain/host-session-chat'
import type { HostTransportMode } from '../../data/host-session-transport'
import { useQueryClient } from '@tanstack/react-query'
import {
  HOST_SESSIONS_CATALOG_QUERY_KEY,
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
import { useChatStore } from '../../store'
import {
  createSharedRoomConversation,
  SharedRoomAuthorizationRequiredError,
  type SharedRoomConversation,
} from './shared-room-conversation'
import { MatrixInterfaceAuthorizeUnavailableError, type MatrixInterfaceAccess } from '@/lib/matrix/pod-interface-access'

export type ReconnectStatus = 'idle' | 'syncing' | 'error'

interface UseLocalChatRuntimeOptions {
  session: Session
  selectedThreadId: string
  selectedChatId: string
  selectedThreadTitle?: string
  persistedActiveBranchByParent?: Record<string, string>
  sendDisabled: boolean
  onRequestError?: (message: string) => void
  onMatrixAuthorized?: () => Promise<void> | void
  onForkedThreadCreated?: (forkedThreadId: string, forkedThreadIri?: string) => void
}

function createUnavailableFetch(): LocalChatKitFetch {
  const unavailableFetch = (async () => unavailableResponse()) as unknown as LocalChatKitFetch
  unavailableFetch.refreshThreadItems = async () => undefined
  unavailableFetch.seedKnownThreads = () => undefined
  unavailableFetch.interrupt = () => undefined
  unavailableFetch.ensureAiServiceAccess = async () => { throw new Error('当前空间连接尚未恢复') }
  unavailableFetch.loadAttachmentObjectUrl = async () => { throw new Error('当前空间连接尚未恢复') }
  unavailableFetch.prepareAttachmentForReuse = async () => { throw new Error('当前空间连接尚未恢复') }
  unavailableFetch.saveArtifactVersion = async () => { throw new Error('当前空间连接尚未恢复') }
  unavailableFetch.conversation = {
    load: async () => { throw new Error('当前空间连接尚未恢复') },
    resolveItemUri: (itemId) => itemId,
    uploadAttachment: async () => { throw new Error('当前空间连接尚未恢复') },
    run: async function* () { throw new Error('当前空间连接尚未恢复') },
  }
  unavailableFetch.dispose = () => undefined
  return unavailableFetch
}

export function useLocalChatRuntime({
  session,
  selectedThreadId,
  selectedChatId,
  selectedThreadTitle,
  persistedActiveBranchByParent,
  sendDisabled,
  onRequestError,
  onMatrixAuthorized,
  onForkedThreadCreated,
}: UseLocalChatRuntimeOptions) {
  const { db } = useSolidDatabase()
  const sessionFetch = session.fetch
  const sessionWebId = session.info.webId
  const [threadAttachments, setThreadAttachments] = useState<Attachment[]>([])
  const [threadItems, setThreadItems] = useState<ThreadItem[]>([])
  const [isGenerating, setIsGenerating] = useState(false)
  const [reconnectStatus, setReconnectStatus] = useState<ReconnectStatus>('idle')
  const [serviceAccessRequired, setServiceAccessRequired] = useState(false)
  const [serviceAccessError, setServiceAccessError] = useState<string | null>(null)
  const [isGrantingServiceAccess, setIsGrantingServiceAccess] = useState(false)
  const [matrixAuthorizationRequired, setMatrixAuthorizationRequired] = useState(false)
  const [matrixAuthorizationError, setMatrixAuthorizationError] = useState<string | null>(null)
  const [matrixNativeGrantRequired, setMatrixNativeGrantRequired] = useState(false)
  const [isAuthorizingMatrix, setIsAuthorizingMatrix] = useState(false)
  const [hostSessionContinuationError, setHostSessionContinuationError] = useState<HostHarnessContinuationError | null>(null)
  const [hostSessionOfflineNotice, setHostSessionOfflineNotice] = useState<string | null>(null)
  const [hostSessionTransportMode, setHostSessionTransportMode] = useState<HostTransportMode | null>(null)
  const [retryingHostSessionMode, setRetryingHostSessionMode] = useState<HostHarnessContinuationMode | null>(null)
  const pendingContinuationModeRef = useRef<HostHarnessContinuationMode | null>(null)
  const queryClient = useQueryClient()
  const matrixAccess = usePodInterfaceAccess()
  const chatQuery = useLiveQuery(chatCollection)
  const hostCatalog = useHostSessionsCatalog()
  const { entriesForChat, isDiscoveredForChat } = hostCatalog
  const draftSession = useDraftHostSessionStore((state) => (selectedThreadId ? state.drafts[selectedThreadId] ?? null : null))
  const promotedSession = useDraftHostSessionStore((state) => (selectedThreadId ? state.promoted[selectedThreadId] ?? null : null))
  const podChats = useMemo(
    () => (chatQuery.data ?? []) as Array<{ id: string; title?: string | null; metadata?: Record<string, unknown> | null }>,
    [chatQuery.data],
  )
  const catalogEntries = useMemo(
    () => entriesForChat(selectedChatId),
    [entriesForChat, selectedChatId],
  )
  const selectedChatRow = useMemo(() => {
    const podChat = podChats.find((chat) => chat.id === selectedChatId)
    if (podChat) return podChat
    return buildHostHarnessCatalogChats(catalogEntries, podChats as never).find(
      (chat) => chat.id === selectedChatId,
    ) as { id: string; title?: string | null; metadata?: Record<string, unknown> | null } | undefined
  }, [catalogEntries, podChats, selectedChatId])
  const isCatalogOnly = isCatalogOnlyHostHarnessChat(selectedChatRow)
  const isSharedRoom = Boolean(selectedChatRow && isSharedRoomChatRow(selectedChatRow))
  const isOwnerMatrixGroup = Boolean(selectedChatRow && !isSharedRoom && readMatrixRoomId(selectedChatRow.metadata))
  const threadsQuery = useThreadList(selectedChatId, {
    enabled: Boolean(selectedChatId) && !isSharedRoom && !isCatalogOnly,
  })
  const selectedThreadRow = useMemo(() => {
    if (draftSession) return draftHostSessionToThreadRow(draftSession) as { id?: string; metadata?: Record<string, unknown> | string | null }
    const podThread = (threadsQuery.data ?? []).find(
      (thread: { id?: string }) => thread.id === selectedThreadId,
    ) as { id?: string; metadata?: Record<string, unknown> | string | null } | undefined
    if (podThread) return podThread
    if (!isCatalogOnly && !readChatHarnessId(selectedChatRow) && !isDiscoveredForChat(selectedChatId, selectedThreadId)) return undefined
    const catalogThread = findHostHarnessCatalogThread(
      catalogEntries,
      selectedChatId,
      selectedThreadId,
      selectedChatRow,
    ) as { id?: string; metadata?: Record<string, unknown> | string | null } | undefined
    if (catalogThread) return catalogThread
    return promotedSession ? promotedHostSessionToThreadRow(promotedSession) as { id?: string; metadata?: Record<string, unknown> | string | null } : undefined
  }, [catalogEntries, draftSession, isCatalogOnly, isDiscoveredForChat, promotedSession, selectedChatId, selectedChatRow, selectedThreadId, threadsQuery.data])
  const isHostHarness = Boolean(!isSharedRoom && (draftSession || isHostHarnessThread(selectedThreadRow, selectedChatRow)))
  const isUnresolvedSelection = Boolean(selectedChatId && selectedThreadId && !selectedChatRow && !selectedThreadRow && !draftSession)
  const hostSessionCapabilities = useMemo(
    () => getHostHarnessControlCapabilities(selectedThreadRow, selectedChatRow),
    [selectedChatRow, selectedThreadRow],
  )
  const hostSessionKey = useMemo(() => {
    const rawKey = readHostHarnessRecord(selectedThreadRow?.metadata)?.sessionKey
    return typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : selectedThreadId
  }, [selectedThreadId, selectedThreadRow?.metadata])
  const hostSessionDeviceMeta = useMemo(() => {
    const threadProto = readHostHarnessRecord(selectedThreadRow?.metadata)
    const chatProto = readHostHarnessRecord(selectedChatRow?.metadata)
    const pick = (key: string): string | null => {
      const raw = threadProto?.[key] ?? chatProto?.[key]
      return typeof raw === 'string' && raw.trim() ? raw.trim() : null
    }
    const rawWebrtc = threadProto?.webrtcSupported ?? chatProto?.webrtcSupported
    return {
      deviceId: pick('deviceId'),
      harnessId: pick('harnessId'),
      nativeSessionId: pick('nativeSessionId'),
      cwd: pick('cwd'),
      directBaseUrl: pick('directBaseUrl'),
      webrtcSupported: rawWebrtc === true || rawWebrtc === 'true',
    }
  }, [selectedChatRow?.metadata, selectedThreadRow?.metadata])
  // A promoted draft can temporarily carry sessionKey as a compatibility fallback,
  // which is suitable for routing but cannot prove the native session identity.
  const hostNativeIdentityVerified = !(promotedSession && promotedSession.sessionKey === selectedThreadId
    && promotedSession.nativeSessionId === promotedSession.sessionKey)
  const hostSessionReadOnly = Boolean(isHostHarness && hostSessionCapabilities.isReadOnly)
  const podBaseUrl = useMemo(() => (db ? resolveCurrentPodBaseUrl(db) : null), [db])
  const knownThreadsRef = useRef(threadsQuery.data)
  knownThreadsRef.current = threadsQuery.data
  const sharedReference = useMemo(
    () => sharedRoomReferenceForSelection(selectedChatRow),
    [selectedChatRow],
  )
  // Session/credential objects can be recreated by their providers; hold them
  // in refs so the conversation (and its polling timer) is not rebuilt every
  // render. Only the canonical reference identity recreates it.
  const sharedSessionRef = useRef(session)
  sharedSessionRef.current = session
  const matrixAccessRef = useRef(matrixAccess)
  matrixAccessRef.current = matrixAccess
  // Stable delegating facade so OIDC/DPoP session refreshes that recreate the
  // matrixAccess object never rebuild `localFetch` and abort an active AI stream.
  const stableMatrixAccess = useMemo<MatrixInterfaceAccess>(() => ({
    get: () => matrixAccessRef.current?.get() ?? null,
    authorize: () => {
      const current = matrixAccessRef.current
      if (!current) return Promise.reject(new Error('当前空间或账号尚未就绪，请稍后重试。'))
      return current.authorize()
    },
    importAuthorization: (input) => {
      const current = matrixAccessRef.current
      if (!current) return Promise.reject(new Error('当前空间或账号尚未就绪，请稍后重试。'))
      return current.importAuthorization(input)
    },
    accountOrigin: () => matrixAccessRef.current?.accountOrigin() ?? '',
    release: () => matrixAccessRef.current?.release() ?? Promise.resolve(),
  }), [])
  const hasMatrixAccess = Boolean(matrixAccess)
  // Create sharedConversation inside the effect that disposes it so React
  // StrictMode (mount -> cleanup -> remount) never reuses a disposed instance.
  const [sharedConversation, setSharedConversation] = useState<SharedRoomConversation | null>(null)
  const pendingSharedConversation = useMemo<LocalChatKitFetch['conversation'] | null>(() => {
    if (!sharedReference) return null
    return {
      load: async (threadId: string) => ({
        thread: { id: threadId, status: { type: 'active' as const }, created_at: 0, updated_at: 0 },
        threadUri: sharedReference.threadIri,
        items: [],
      }),
      resolveItemUri: (itemId) => itemId,
      uploadAttachment: async () => { throw new Error('共享群聊正在初始化，请稍后重试。') },
      run: async function* () { throw new Error('共享群聊正在初始化，请稍后重试。') },
    }
  }, [sharedReference])
  useEffect(() => {
    if (!sharedReference) {
      setSharedConversation(null)
      return undefined
    }
    const conversation = createSharedRoomConversation({
      session: sharedSessionRef.current,
      reference: sharedReference,
      matrixAccess: stableMatrixAccess,
      onError: (error) => {
        if (cancelled) return
        if (error instanceof SharedRoomAuthorizationRequiredError) {
          setMatrixAuthorizationRequired(true)
          setMatrixAuthorizationError(null)
          return
        }
        // True read/permission reason for the banner; never a logout.
        setMatrixAuthorizationError(error.message)
        if (/\b403\b|forbidden|没有.*权限|unauthori[sz]ed/iu.test(error.message)) {
          setMatrixAuthorizationRequired(true)
        }
      },
    })
    let cancelled = false
    setSharedConversation(conversation)
    // Reading uses Bob's WebID login, so a missing Matrix credential never hides
    // the history; the banner comes from a real permission failure here, or from
    // a send without a credential.
    void conversation.load().then((loaded) => {
      if (cancelled) return
      setThreadItems(loaded.items.map((entry) => entry.item))
      setMatrixAuthorizationRequired(false)
      setMatrixAuthorizationError(null)
    }).catch((cause) => {
      if (cancelled) return
      if (cause instanceof SharedRoomAuthorizationRequiredError) {
        setMatrixAuthorizationRequired(true)
        setMatrixAuthorizationError(null)
        return
      }
      if (cause instanceof Error) {
        setMatrixAuthorizationError(cause.message)
        if (/\b403\b|forbidden|没有.*权限|unauthori[sz]ed/iu.test(cause.message)) {
          setMatrixAuthorizationRequired(true)
        }
      }
    })
    // One poll owner: the surface subscribes for imports; this hook only tracks
    // the timeline for the welcome/empty heuristics.
    const unsubscribe = conversation.subscribe(() => {
      void conversation.load().then((loaded) => {
        if (cancelled) return
        setThreadItems(loaded.items.map((entry) => entry.item))
      }).catch(() => undefined)
    })
    return () => {
      cancelled = true
      unsubscribe()
      conversation.dispose()
      setSharedConversation((current) => (current === conversation ? null : current))
    }
  }, [sharedReference, stableMatrixAccess])
  const abortGenerationRef = useRef<(() => void) | null>(null)
  const sendAvailableRef = useRef(!sendDisabled)
  const selectedThreadTitleRef = useRef(selectedThreadTitle)
  const persistedActiveBranchByParentRef = useRef(persistedActiveBranchByParent)
  const sessionFetchRef = useRef(sessionFetch)
  const onRequestErrorRef = useRef(onRequestError)
  sendAvailableRef.current = !sendDisabled
  selectedThreadTitleRef.current = selectedThreadTitle
  persistedActiveBranchByParentRef.current = persistedActiveBranchByParent
  onRequestErrorRef.current = onRequestError
  sessionFetchRef.current = sessionFetch
  const hasSessionFetch = Boolean(sessionFetch)

  const authFetch = useCallback(async (input: RequestInfo | URL, init?: RequestInit) => {
    const currentSessionFetch = sessionFetchRef.current
    if (!currentSessionFetch) throw new Error('当前空间连接尚未恢复')
    const response = await currentSessionFetch(input, init)
    if (response.status === 401) requestSessionRecovery()
    return response
  }, [])

  const localFetch = useMemo(() => {
    // A shared room never gets a local ChatKit/AI backend: all reads and sends
    // go through the owner-room conversation adapter below.
    if (!db || !sessionWebId || !hasSessionFetch || isSharedRoom) return createUnavailableFetch()
    return createLocalChatKitFetch({
      db,
      webId: sessionWebId,
      authFetch,
      initialThread: {
        id: selectedThreadId,
        title: selectedThreadTitleRef.current,
        status: { type: 'active' },
        created_at: Math.floor(Date.now() / 1000),
        updated_at: Math.floor(Date.now() / 1000),
        metadata: {
          chat_id: selectedChatId,
          ...(persistedActiveBranchByParentRef.current
            ? { active_branch_by_parent: persistedActiveBranchByParentRef.current }
            : {}),
        },
      },
      knownThreads: knownThreadsRef.current as unknown as readonly Record<string, unknown>[],
      isAvailable: () => sendAvailableRef.current && !isSharedRoom,
      // The 附件 dialog lists the whole chat itself (ConversationDialogs); the
      // store only ever reports the last thread it happened to load.
      onRequestError: (message) => onRequestErrorRef.current?.(message),
      onStreamingChange: ({ active, abort }) => {
        abortGenerationRef.current = abort ?? null
        setIsGenerating(active)
      },
      onThreadItemsChange: setThreadItems,
      ...(hasMatrixAccess ? { matrixAccess: stableMatrixAccess } : {}),
      onMatrixAuthorizationRequired: () => {
        setMatrixAuthorizationRequired(true)
        setMatrixAuthorizationError(null)
      },
      onServiceAccessRequired: () => {
        setServiceAccessRequired(true)
        setReconnectStatus('idle')
      },
      onServiceAccessRecovered: () => {
        setServiceAccessRequired(false)
        setServiceAccessError(null)
      },
      onChatSummaryChange: ({ messageId, content, createdAt }) => {
        // Optimistically updates chatCollection synchronously; do not block
        // sending the message to the AI while waiting for the secondary Pod PATCH.
        void projectChatSummary(selectedChatId, {
          lastMessageId: messageId,
          lastMessagePreview: content.slice(0, 100),
          lastActiveAt: createdAt,
          updatedAt: createdAt,
        }).catch(() => undefined)
      },
    })
  }, [authFetch, db, hasMatrixAccess, hasSessionFetch, isSharedRoom, selectedChatId, selectedThreadId, sessionWebId, stableMatrixAccess])

  const liveSession = useMemo<Session>(() => ({
    get info() {
      return sharedSessionRef.current.info
    },
    fetch: (input: RequestInfo | URL, init?: RequestInit) => sharedSessionRef.current.fetch(input, init),
  } as Session), [])
  const takeContinuationModeOverride = useCallback(() => {
    const pending = pendingContinuationModeRef.current
    pendingContinuationModeRef.current = null
    return pending ?? undefined
  }, [])
  const handleContinuationSettled = useCallback(() => {
    setRetryingHostSessionMode(null)
    pendingContinuationModeRef.current = null
  }, [])
  const rollbackHostSessionContinuationRetry = useCallback(() => {
    setRetryingHostSessionMode(null)
    pendingContinuationModeRef.current = null
  }, [])
  const handleContinuationFailure = useCallback((error: HostHarnessContinuationError) => {
    setHostSessionContinuationError(error)
    setRetryingHostSessionMode(null)
  }, [])
  const handleContinuationSuccess = useCallback(() => {
    setHostSessionContinuationError(null)
    setRetryingHostSessionMode(null)
  }, [])
  const handleForkedThreadCreated = useCallback((forkedThreadId: string, forkedThreadIri?: string) => {
    if (onForkedThreadCreated) {
      onForkedThreadCreated(forkedThreadId, forkedThreadIri)
      return
    }
    if (!forkedThreadId) return
    useChatStore.getState().selectThread(forkedThreadId)
  }, [onForkedThreadCreated])
  const requestReadOnlyHostSessionFork = useCallback((prompt: string) => {
    const trimmed = prompt.trim()
    if (!trimmed) return
    setHostSessionContinuationError(new HostHarnessContinuationError({
      code: 'session_readonly',
      prompt: trimmed,
      canFork: hostSessionCapabilities.canFork,
      canTakeover: false,
      message: hostSessionCapabilities.readonlyReason ?? HOST_HARNESS_READONLY_SEND_MESSAGE,
    }))
  }, [hostSessionCapabilities.canFork, hostSessionCapabilities.readonlyReason])
  const dismissHostSessionContinuationError = useCallback(() => {
    setHostSessionContinuationError(null)
    setRetryingHostSessionMode(null)
    pendingContinuationModeRef.current = null
  }, [])
  const prepareHostSessionContinuationRetry = useCallback((mode: HostHarnessContinuationMode): string | null => {
    if (!hostSessionContinuationError?.prompt) return null
    pendingContinuationModeRef.current = mode
    setRetryingHostSessionMode(mode)
    return hostSessionContinuationError.prompt
  }, [hostSessionContinuationError])

  useEffect(() => {
    setHostSessionContinuationError(null)
    setHostSessionOfflineNotice(null)
    setHostSessionTransportMode(null)
    setRetryingHostSessionMode(null)
    pendingContinuationModeRef.current = null
  }, [selectedChatId, selectedThreadId])

  const handleDraftStarted = useCallback((result: {
    sessionKey: string
    nativeSessionId: string
    prompt: string
    replyText: string
  }) => {
    if (!draftSession) return
    useDraftHostSessionStore.getState().promoteDraft(draftSession.draftId, {
      sessionKey: result.sessionKey,
      chatId: draftSession.chatId,
      harnessId: draftSession.harnessId,
      harnessName: draftSession.harnessName,
      nativeSessionId: result.nativeSessionId,
      deviceId: draftSession.deviceId,
      hostName: draftSession.hostName,
      cwd: draftSession.cwd,
      title: result.prompt.slice(0, 60) || `新会话 · ${draftSession.harnessName}`,
      ...(draftSession.webrtcSupported !== undefined ? { webrtcSupported: draftSession.webrtcSupported } : {}),
      ...(draftSession.directBaseUrl ? { directBaseUrl: draftSession.directBaseUrl } : {}),
      updatedAt: new Date().toISOString(),
    })
    void queryClient.invalidateQueries({ queryKey: HOST_SESSIONS_CATALOG_QUERY_KEY })
    useChatStore.getState().selectThread(result.sessionKey)
  }, [draftSession, queryClient])

  const hostHistoryScope = useMemo(() => ({ localFetch, active: true, controller: null as AbortController | null }), [localFetch])
  const currentHostHistoryScope = useRef(hostHistoryScope)
  currentHostHistoryScope.current = hostHistoryScope
  useEffect(() => {
    hostHistoryScope.active = true
    const cancelHiddenRead = () => {
      if (document.visibilityState === 'hidden') hostHistoryScope.controller?.abort()
    }
    document.addEventListener('visibilitychange', cancelHiddenRead)
    return () => {
      // StrictMode reattaches the same scope immediately. A real departure is
      // rejected by the live scope guard before any cache mutation.
      hostHistoryScope.active = false
      document.removeEventListener('visibilitychange', cancelHiddenRead)
    }
  }, [hostHistoryScope])
  const hostBaseConversation = useMemo(() => {
    if (!isHostHarness || !db || !sessionWebId) return { ...localFetch.conversation, refreshHistory: async () => undefined }
    const cache = getLocalChatKitRuntimeCache(db, sessionWebId)
    const key = JSON.stringify([selectedChatId, selectedThreadId])
    // Snapshot eligibility now: a cold load completing in this attachment must
    // not turn ordinary renders/loads into additional Pod reads.
    const warm = cache.threadItemsByThreadId.has(selectedThreadId)
    let attempted = false
    let usedPodHistory = false
    let initialRead: Promise<void> | undefined
    const isAttached = () => hostHistoryScope.active
      && currentHostHistoryScope.current === hostHistoryScope
      && liveSession.info.webId === sessionWebId && liveSession.info.isLoggedIn !== false
    const isCurrent = () => isAttached() && document.visibilityState !== 'hidden'
    const assertAttached = () => {
      if (!isAttached()) throw new DOMException('Host history attachment changed', 'AbortError')
    }
    return {
      ...localFetch.conversation,
      refreshHistory: async () => {
        // Explicit UI retry only affects a Pod-backed attachment. Live host
        // history retains its existing direct transport and refresh behavior.
        if (!usedPodHistory) return
        assertAttached()
        const controller = new AbortController()
        hostHistoryScope.controller = controller
        try {
          await localFetch.refreshThreadItems(selectedThreadId, { readFromPod: true, signal: controller.signal, isCurrent })
          cache.blockedHostHistoryReads.delete(key)
        } finally {
          if (hostHistoryScope.controller === controller) hostHistoryScope.controller = null
        }
      },
      load: async (requestedThreadId: string, chatId?: string) => {
        assertAttached()
        usedPodHistory = true
        if (!attempted && requestedThreadId === selectedThreadId && isCurrent()) {
          attempted = true
          if (warm && !cache.blockedHostHistoryReads.has(key)) {
            // Claim before starting. Failed/cancelled reads stay blocked across
            // remounts; an explicit refresh can still read without this gate.
            cache.blockedHostHistoryReads.add(key)
            const controller = new AbortController()
            hostHistoryScope.controller = controller
            initialRead = localFetch.refreshThreadItems(selectedThreadId, { readFromPod: true, signal: controller.signal, isCurrent })
              .then(() => { cache.blockedHostHistoryReads.delete(key) })
              .finally(() => { if (hostHistoryScope.controller === controller) hostHistoryScope.controller = null })
          }
        }
        const reading = initialRead
        if (reading) {
          try { await reading } finally { if (initialRead === reading) initialRead = undefined }
        }
        assertAttached()
        const loaded = await localFetch.conversation.load(requestedThreadId, chatId)
        assertAttached()
        return loaded
      },
    }
  }, [db, hostHistoryScope, isHostHarness, liveSession, localFetch, selectedChatId, selectedThreadId, sessionWebId])

  const hostHarnessConversation = useMemo(() => {
    if (!isHostHarness || !podBaseUrl || !selectedThreadId || (!selectedThreadRow && !draftSession)) return null
    return createHostHarnessConversation({
      baseConversation: hostBaseConversation,
      session: liveSession,
      threadId: selectedThreadId,
      sessionKey: hostSessionKey,
      deviceId: hostSessionDeviceMeta.deviceId,
      harnessId: hostSessionDeviceMeta.harnessId,
      nativeSessionId: hostSessionDeviceMeta.nativeSessionId,
      cacheIdentityVerified: hostNativeIdentityVerified,
      cwd: hostSessionDeviceMeta.cwd,
      webrtcSupported: hostSessionDeviceMeta.webrtcSupported,
      directBaseUrl: hostSessionDeviceMeta.directBaseUrl,
      podBaseUrl,
      isReadOnly: hostSessionReadOnly,
      readonlyReason: hostSessionCapabilities.readonlyReason,
      canFork: hostSessionCapabilities.canFork,
      matrixAccess: stableMatrixAccess,
      takeModeOverride: takeContinuationModeOverride,
      onContinuationFailure: handleContinuationFailure,
      onContinuationSuccess: handleContinuationSuccess,
      onContinuationSettled: handleContinuationSettled,
      onForkedThreadCreated: handleForkedThreadCreated,
      onOfflineNotice: setHostSessionOfflineNotice,
      onTransportModeChange: setHostSessionTransportMode,
      ...(draftSession
        ? {
            draftSession: {
              draftId: draftSession.draftId,
              harnessId: draftSession.harnessId,
              harnessName: draftSession.harnessName,
              deviceId: draftSession.deviceId,
              cwd: draftSession.cwd,
            },
            onDraftStarted: handleDraftStarted,
          }
        : {}),
    })
  }, [draftSession, handleContinuationFailure, handleContinuationSettled, handleContinuationSuccess, handleDraftStarted, handleForkedThreadCreated, hostSessionCapabilities.canFork, hostSessionCapabilities.readonlyReason, hostSessionDeviceMeta.cwd, hostSessionDeviceMeta.deviceId, hostSessionDeviceMeta.directBaseUrl, hostSessionDeviceMeta.harnessId, hostSessionDeviceMeta.nativeSessionId, hostSessionDeviceMeta.webrtcSupported, hostSessionKey, hostSessionReadOnly, hostNativeIdentityVerified, isHostHarness, liveSession, hostBaseConversation, podBaseUrl, selectedThreadId, selectedThreadRow, stableMatrixAccess, takeContinuationModeOverride])

  useEffect(() => {
    if (threadsQuery.data.length > 0) {
      localFetch.seedKnownThreads?.(selectedChatId, threadsQuery.data as unknown as readonly Record<string, unknown>[])
    }
  }, [localFetch, selectedChatId, threadsQuery.data])

  useEffect(() => {
    if (!db || !sessionWebId || !hasSessionFetch || isSharedRoom || isHostHarness || isUnresolvedSelection) return
    void localFetch.conversation.warmup?.(selectedThreadId)
  }, [db, hasSessionFetch, isHostHarness, isUnresolvedSelection, isSharedRoom, localFetch, selectedThreadId, sessionWebId])

  useEffect(() => {
    setThreadAttachments([])
    return () => localFetch.dispose?.()
  }, [localFetch])
  const interrupt = useCallback(() => {
    // Abort every active ChatKit stream. Custom actions such as regenerate or
    // edit can briefly overlap a refresh stream, so retaining only the latest
    // callback can leave the actual model request running.
    localFetch.interrupt()
    abortGenerationRef.current?.()
  }, [localFetch])
  const authorizeMatrixAccess = useCallback(async () => {
    if (!matrixAccess) {
      setMatrixAuthorizationError('当前空间或账号尚未就绪，请稍后重试。')
      return
    }
    setIsAuthorizingMatrix(true)
    setMatrixAuthorizationError(null)
    setMatrixNativeGrantRequired(false)
    try {
      await matrixAccess.authorize()
      await onMatrixAuthorized?.()
      setMatrixAuthorizationRequired(false)
    } catch (error) {
      if (error instanceof MatrixInterfaceAuthorizeUnavailableError) {
        // No dead-end "login expired" copy: guide the native account page.
        setMatrixNativeGrantRequired(true)
      } else {
        setMatrixAuthorizationError(error instanceof Error ? error.message : '群聊授权没有完成，请重试。')
      }
      throw error
    } finally {
      setIsAuthorizingMatrix(false)
    }
  }, [matrixAccess, onMatrixAuthorized])

  const importMatrixAccess = useCallback(async (input: {
    apiKey?: string
    clientId?: string
    clientSecret?: string
  }) => {
    if (!matrixAccess) {
      setMatrixAuthorizationError('当前空间或账号尚未就绪，请稍后重试。')
      return
    }
    setIsAuthorizingMatrix(true)
    setMatrixAuthorizationError(null)
    try {
      await matrixAccess.importAuthorization(input)
      await onMatrixAuthorized?.()
      setMatrixNativeGrantRequired(false)
      setMatrixAuthorizationRequired(false)
    } catch (error) {
      setMatrixAuthorizationError(error instanceof Error ? error.message : '访问凭据没有生效，请检查后重试。')
      throw error
    } finally {
      setIsAuthorizingMatrix(false)
    }
  }, [matrixAccess, onMatrixAuthorized])

  const dismissMatrixNativeGrant = useCallback(() => {
    // Cancelling creates nothing and sends nothing; the consent prompt can be
    // reopened later from the same banner.
    setMatrixNativeGrantRequired(false)
    setMatrixAuthorizationError(null)
  }, [])

  const grantServiceAccess = useCallback(async () => {
    setIsGrantingServiceAccess(true)
    setServiceAccessError(null)
    try {
      await localFetch.ensureAiServiceAccess()
      setServiceAccessRequired(false)
    } catch (error) {
      setServiceAccessError(error instanceof Error ? error.message : 'AI 服务授权失败，请重试。')
      throw error
    } finally {
      setIsGrantingServiceAccess(false)
    }
  }, [localFetch])

  const unresolvedHostConversation = useMemo(() => {
    if (!isUnresolvedSelection && (!isHostHarness || selectedThreadRow || draftSession)) return null
    return {
      ...localFetch.conversation,
      load: async () => { throw new Error('会话身份尚未确认，请返回列表重试。') },
      async *run() { throw new Error('会话身份尚未确认，请返回列表重试。') },
    }
  }, [isHostHarness, isUnresolvedSelection, selectedThreadRow, draftSession, localFetch])

  return {
    db,
    localFetch,
    hostDraftIdentity: isHostHarness && !draftSession ? { podBaseUrl, ...hostSessionDeviceMeta, nativeSessionId: hostNativeIdentityVerified ? hostSessionDeviceMeta.nativeSessionId : null, sessionKey: hostSessionKey } : null,
    hostHistory: !draftSession && !sharedConversation && !pendingSharedConversation ? hostHarnessConversation : null,
    /** Shared-room or host-harness backend for the same AG-UI surface; local ChatKit for normal chats. */
    conversation: sharedConversation ?? pendingSharedConversation ?? hostHarnessConversation ?? unresolvedHostConversation ?? localFetch.conversation,
    isSharedRoom,
    isOwnerMatrixGroup,
    isHostHarness,
    refreshHostHistory: hostBaseConversation.refreshHistory,
    hostSessionCapabilities,
    hostSessionReadOnly,
    hostSessionOfflineNotice,
    hostSessionTransportMode,
    requestReadOnlyHostSessionFork,
    hostSessionContinuationError,
    retryingHostSessionMode,
    dismissHostSessionContinuationError,
    prepareHostSessionContinuationRetry,
    rollbackHostSessionContinuationRetry,
    authFetch,
    threadAttachments,
    setThreadAttachments,
    threadItems,
    isGenerating,
    reconnectStatus,
    setReconnectStatus,
    serviceAccessRequired,
    serviceAccessError,
    isGrantingServiceAccess,
    grantServiceAccess,
    matrixAuthorizationRequired,
    matrixAuthorizationError,
    matrixNativeGrantRequired,
    matrixAccountOrigin: matrixAccess?.accountOrigin() ?? null,
    importMatrixAccess,
    dismissMatrixNativeGrant,
    isAuthorizingMatrix,
    authorizeMatrixAccess,
    interrupt,
  }
}
