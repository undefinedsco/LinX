/**
 * The AG-UI + assistant-ui conversation (spec §3.1): the chat UI.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Session } from '@inrupt/solid-client-authn-browser'
import { AssistantRuntimeProvider, WebSpeechDictationAdapter, type ThreadHistoryAdapter } from '@assistant-ui/react'
import { useLinxConversationRuntime, type LinxConversationRuntime } from './ag-ui/runtime'
import { selectConversationBanner } from './conversation-banner'
import { ConversationBanner } from './ConversationBanner'
import { HostSessionSendChoiceCard } from './HostSessionControlBar'
import type { HostHarnessContinuationMode } from './host-harness-conversation'
import { describeConversationLoadError } from '../../domain/conversation-load-error'
import { useToast } from '@/components/ui/use-toast'
import type { PendingComposerDraft } from '../../domain/conversation-workbench'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { useSendThreadRollover } from './useSendThreadRollover'
import { useConversationPoll, useConversationUpdates, useLiveChatSync } from './useLiveChatSync'
import { usePodWorkerResults } from './usePodWorkerResults'
import { useHasConnectedRemoteHost } from './useHasConnectedRemoteHost'
import { HOST_TRANSPORT_MODE_LABELS } from '../../data/host-session-transport'
import { useLocalChatRuntime } from './useLocalChatRuntime'
import { useChatConnectivity } from './useChatConnectivity'
import { LinxConversationAgent } from './ag-ui/agent'
import { loadedToRepository } from './ag-ui/repository'
import { ConversationProvider, useResolveConversationIdentity } from './ConversationContext'
import { ConversationThread } from './ConversationThread'
import { localAttachmentAdapter } from './local-attachments'
import { createFeedbackAdapter } from './ui/message-actions/feedback'
import type { InlineWelcome } from './welcome/WelcomeConversation'
import { ConversationDialogs } from './ConversationDialogs'
import { usePersistVersionChoice } from './usePersistVersionChoice'
import { useWorkbenchDialogs } from './workbench-dialogs'
import { ComposerToolsContext } from './ui/composer-tools'
import { StopStateContext } from './ui/run-state'
import { readChatHistoryCache, writeChatHistoryCache } from './chat-history-cache'

export interface ConversationSurfaceProps {
  session: Session
  selectedThreadId: string
  selectedChatId: string
  selectedThreadTitle?: string
  persistedActiveBranchByParent?: Record<string, string>
  pendingComposerDraft: PendingComposerDraft | null
  onComposerDraftApplied: (draft: PendingComposerDraft) => void
  sendDisabled: boolean
  /** When false, loads only `selectedThreadId` and isolates cache per thread. */
  mergeChatThreads?: boolean
  welcome?: InlineWelcome
  /** The runtime moved new messages to a successor internal thread (see chat-threads.ts). */
  onSendThreadChanged?: (threadId: string) => void
  /** Account scope for the local composer draft; omitted disables draft persistence. */
  draftAccountScope?: string
}

export function ConversationSurface(props: ConversationSurfaceProps) {
  const { toast } = useToast()
  const [anchorThreadId] = useState(props.selectedThreadId)
  const mergeChatThreads = props.mergeChatThreads ?? true
  const { chatRows, prepareSendThread } = useSendThreadRollover(props.selectedChatId, props.onSendThreadChanged, { enabled: mergeChatThreads })
  const refreshFromPodRef = useRef<(() => Promise<void>) | null>(null)
  const runtime = useLocalChatRuntime({
    session: props.session,
    selectedThreadId: anchorThreadId,
    selectedChatId: props.selectedChatId,
    selectedThreadTitle: props.selectedThreadTitle,
    persistedActiveBranchByParent: props.persistedActiveBranchByParent,
    sendDisabled: props.sendDisabled,
    onRequestError: useCallback((message: string) => toast({ variant: 'destructive', description: message }), [toast]),
    onMatrixAuthorized: useCallback(async () => {
      await refreshFromPodRef.current?.().catch(() => undefined)
    }, []),
  })
  const { localFetch, refreshHostHistory } = runtime
  const cacheThreadId = mergeChatThreads ? undefined : anchorThreadId
  const sessionFetch = props.session.fetch
  const podBaseUrl = useMemo(() => runtime.db ? resolveCurrentPodBaseUrl(runtime.db) : null, [runtime.db])
  const [tool, setTool] = useState<'web_search' | 'image_generation' | null>(null)
  const toolRef = useRef(tool)
  toolRef.current = tool
  const takeInferenceOptions = useCallback(() => {
    if (!toolRef.current) return undefined
    return { tool_choice: { id: toolRef.current } }
  }, [])
  const composerTools = useMemo(() => ({
    webSearch: tool === 'web_search',
    setWebSearch: (on: boolean) => setTool(on ? 'web_search' : null),
    imageGeneration: tool === 'image_generation',
    setImageGeneration: (on: boolean) => setTool(on ? 'image_generation' : null),
  }), [tool])
  useEffect(() => () => useWorkbenchDialogs.getState().close(), [])
  const isSharedRoom = runtime.isSharedRoom
  const agent = useMemo(
    () => new LinxConversationAgent({
      localThreadId: anchorThreadId,
      threadUri: anchorThreadId,
      chatId: mergeChatThreads ? props.selectedChatId : undefined,
      backend: runtime.conversation,
      ...(isSharedRoom ? {} : { takeInferenceOptions, ...(mergeChatThreads ? { prepareSendThread } : {}) }),
    }),
    [isSharedRoom, mergeChatThreads, localFetch.conversation, runtime.conversation, anchorThreadId, props.selectedChatId, takeInferenceOptions, prepareSendThread],
  )
  const webId = props.session.info.webId
  const selectedChatId = props.selectedChatId
  const readScope = useMemo(() => ({ agent, webId, chatId: selectedChatId, active: true, request: 0 }), [agent, webId, selectedChatId])
  const readScopeRef = useRef(readScope)
  readScopeRef.current = readScope
  useEffect(() => {
    readScope.active = true
    return () => { readScope.active = false }
  }, [readScope])
  const readSurfaceCache = useCallback(() => {
    // Host previews use the fully scoped host cache, not chat snapshots that
    // lack device and native-session identity.
    if (isSharedRoom || runtime.isHostHarness) return null
    return readChatHistoryCache(webId, selectedChatId, undefined, cacheThreadId)
  }, [cacheThreadId, isSharedRoom, runtime.isHostHarness, selectedChatId, webId])
  const initialCached = useMemo(readSurfaceCache, [readSurfaceCache])
  const [loadError, setLoadError] = useState(false)
  const [loadErrorMessage, setLoadErrorMessage] = useState<string | null>(null)
  const [threadUri, setThreadUri] = useState<string | null>(() => initialCached?.threadUri ?? null)
  const [stopState, setStopState] = useState<'idle' | 'stopping'>('idle')
  useEffect(() => agent.onStopRequested(setStopState), [agent])

  const toRepository = loadedToRepository

  const [firstLoadDone, setFirstLoadDone] = useState(() => Boolean(initialCached))
  // assistant-ui loads the history once; later Pod updates merge in place without remounting.
  const runtimeRef = useRef<LinxConversationRuntime | null>(null)
  const refreshFromPod = useCallback(async () => {
    const request = ++readScope.request
    const current = () => readScopeRef.current === readScope && readScope.active && request === readScope.request
    try {
      const loaded = await agent.loadSettled({ waitForActiveRun: runtime.isHostHarness })
      if (!current()) return
      setThreadUri(agent.threadId)
      runtimeRef.current?.importHistory(toRepository(loaded), { preserveLocal: runtime.isHostHarness })
      if (!isSharedRoom && !runtime.isHostHarness) writeChatHistoryCache(webId, selectedChatId, loaded, agent.threadId, undefined, cacheThreadId)
      setLoadError(false)
      setLoadErrorMessage(null)
    } catch (error) {
      if (current()) {
        setLoadError(true)
        setLoadErrorMessage(describeConversationLoadError(error))
      }
      throw error
    }
  }, [agent, cacheThreadId, isSharedRoom, readScope, runtime.isHostHarness, selectedChatId, toRepository, webId])
  refreshFromPodRef.current = refreshFromPod

  const history = useMemo<ThreadHistoryAdapter>(() => ({
    load: async () => {
      const current = () => readScopeRef.current === readScope && readScope.active
      if (!current()) return { messages: [] }
      const cached = readSurfaceCache()
      if (cached) {
        if (cached.threadUri) setThreadUri(cached.threadUri)
        setLoadError(false)
        setFirstLoadDone(true)
        void refreshFromPodRef.current?.().catch(() => undefined)
        return toRepository(cached.loaded)
      }
      try {
        const loaded = await agent.loadSettled({ waitForActiveRun: runtime.isHostHarness })
        if (!current()) return { messages: [] }
        setThreadUri(agent.threadId)
        if (!isSharedRoom && !runtime.isHostHarness) writeChatHistoryCache(webId, selectedChatId, loaded, agent.threadId, undefined, cacheThreadId)
        setLoadError(false)
        return toRepository(loaded)
      } catch (error) {
        if (current()) {
          setLoadError(true)
          setLoadErrorMessage(describeConversationLoadError(error))
        }
        return { messages: [] }
      } finally {
        if (current()) setFirstLoadDone(true)
      }
    },
    append: async () => undefined,
  }), [agent, cacheThreadId, isSharedRoom, readScope, readSurfaceCache, runtime.isHostHarness, selectedChatId, toRepository, webId])

  useConversationUpdates(runtime.conversation, agent, refreshFromPod, (isSharedRoom || runtime.isHostHarness) && firstLoadDone)
  const { isOnline: online, synchronize } = useChatConnectivity({
    podBaseUrl,
    sessionFetch,
    localFetch,
    selectedThreadId: props.selectedThreadId,
    setReconnectStatus: runtime.setReconnectStatus,
    refreshSurface: refreshFromPod,
  })
  const pollOwnerMatrixGroup = useCallback(async () => {
    await localFetch.refreshThreadItems(agent.sendThreadId, { force: true })
    await refreshFromPod()
  }, [agent, localFetch, refreshFromPod])
  useConversationPoll({ agent, enabled: runtime.isOwnerMatrixGroup && firstLoadDone && online, onPoll: pollOwnerMatrixGroup })

  const refreshExplicitly = useCallback(async (sync = false) => {
    const current = () => readScopeRef.current === readScope && readScope.active
    try {
      if (runtime.isHostHarness) await refreshHostHistory()
      if (!current()) return
      if (sync) await synchronize(true)
      else await refreshFromPod()
    } catch (error) {
      if (current()) {
        setLoadError(true)
        setLoadErrorMessage(describeConversationLoadError(error))
      }
    }
  }, [readScope, refreshFromPod, runtime.isHostHarness, refreshHostHistory, synchronize])

  const dictation = useMemo(
    () => (WebSpeechDictationAdapter.isSupported() ? new WebSpeechDictationAdapter({ language: 'zh-CN', continuous: true, interimResults: true }) : undefined),
    [],
  )
  const assistantRuntime = useLinxConversationRuntime({
    agent,
    adapters: { history, attachments: localAttachmentAdapter, dictation, feedback: createFeedbackAdapter(agent) },
    onError: (error, meta) => {
      if (meta?.inlineRendered) return
      toast({ variant: 'destructive', description: error.message || '这次没有完成，可以重试。' })
    },
  })
  runtimeRef.current = assistantRuntime
  useLiveChatSync({ agent, rows: chatRows, ready: mergeChatThreads && firstLoadDone, refresh: refreshFromPod })
  usePodWorkerResults({ agent, runtime, podBaseUrl, chatId: selectedChatId, webId, ready: mergeChatThreads && firstLoadDone && online, messageCount: chatRows.length, refresh: refreshFromPod })
  usePersistVersionChoice(
    assistantRuntime,
    agent,
    useCallback(() => toast({ variant: 'destructive', description: '没能保存所选的版本，刷新后可能会回到之前的版本。' }), [toast]),
  )
  const identity = useResolveConversationIdentity({ chatId: props.selectedChatId, threadId: props.selectedThreadId, threadUri })
  const hasConnectedRemoteHost = useHasConnectedRemoteHost({ enabled: identity.isSecretary && !isSharedRoom && online, podBaseUrl, authFetch: runtime.authFetch })
  const resolvedIdentity = useMemo(() => ({ ...identity, hasConnectedRemoteHost: identity.hasConnectedRemoteHost ?? hasConnectedRemoteHost }), [hasConnectedRemoteHost, identity])
  const banner = selectConversationBanner({ serviceAccessRequired: runtime.serviceAccessRequired, matrixAuthorizationRequired: runtime.matrixAuthorizationRequired, online, loadError, hostSessionContinuationError: false, hostSessionReadOnly: false, reconnectStatus: runtime.reconnectStatus })
  const retryHostContinuation = useCallback((mode: HostHarnessContinuationMode) => {
    const append = (runtimeRef.current as unknown as { thread?: { append?: (text: string) => void } } | null)?.thread?.append
    if (typeof append !== 'function') return
    const prompt = runtime.prepareHostSessionContinuationRetry?.(mode)
    if (!prompt) return
    try { append(prompt) } catch { runtime.rollbackHostSessionContinuationRetry?.(); toast({ variant: 'destructive', description: '暂时无法重试续聊，请稍后重试。' }) }
  }, [runtime, toast])
  const composerTopSlot = runtime.hostSessionContinuationError ? <HostSessionSendChoiceCard error={runtime.hostSessionContinuationError} retryingMode={runtime.retryingHostSessionMode} onChooseMode={retryHostContinuation} onKeepReadOnly={() => runtime.dismissHostSessionContinuationError?.()} /> : null
  const onInterceptSend = runtime.isHostHarness && runtime.hostSessionReadOnly ? runtime.requestReadOnlyHostSessionFork : undefined

  return (
    <div data-testid="conversation-surface-host" className="relative flex h-full flex-1 flex-col overflow-hidden">
      <ConversationBanner kind={banner} runtime={runtime} loadErrorMessage={loadErrorMessage} onRetryLoad={() => { void refreshExplicitly() }} onSynchronize={() => refreshExplicitly(true)} onRetryHostSessionContinuation={retryHostContinuation} />
      {runtime.hostSessionOfflineNotice || (runtime.isHostHarness && runtime.hostSessionTransportMode) ? <div className="mx-3 mt-2 flex shrink-0 items-center justify-between gap-2">{runtime.hostSessionOfflineNotice ? <div role="status" data-testid="host-session-offline-notice" className="min-w-0 flex-1 rounded-lg border border-border/60 bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">{runtime.hostSessionOfflineNotice}</div> : <span />}{runtime.isHostHarness && runtime.hostSessionTransportMode ? <span data-testid="host-session-transport-mode" className="shrink-0 rounded-full border border-border/50 bg-muted/40 px-2 py-0.5 text-[11px] leading-none text-muted-foreground">{HOST_TRANSPORT_MODE_LABELS[runtime.hostSessionTransportMode]}</span> : null}</div> : null}
      <div className="min-h-0 flex-1">
      <ConversationProvider value={resolvedIdentity}>
        <StopStateContext.Provider value={stopState}>
          <ComposerToolsContext.Provider value={composerTools}>
          <AssistantRuntimeProvider runtime={assistantRuntime}>
            <ConversationThread hostDraftIdentity={runtime.hostDraftIdentity} historyPagination={runtime.hostHistory} chatId={props.selectedChatId} threadId={props.selectedThreadId} draftAccountScope={props.draftAccountScope} sendDisabled={props.sendDisabled} composerTopSlot={composerTopSlot} onInterceptSend={onInterceptSend} isLoadingHistory={!firstLoadDone} welcome={props.welcome} pendingComposerDraft={props.pendingComposerDraft} onComposerDraftApplied={props.onComposerDraftApplied} />
            <ConversationDialogs
              session={props.session}
              db={runtime.db}
              podBaseUrl={podBaseUrl}
              localFetch={localFetch}
              authFetch={runtime.authFetch}
              chatId={props.selectedChatId}
              threadId={props.selectedThreadId}
              threadTitle={props.selectedThreadTitle}
              sendDisabled={props.sendDisabled}
              threadAttachments={runtime.threadAttachments}
              setThreadAttachments={runtime.setThreadAttachments}
              refresh={() => { void refreshFromPod().catch(() => undefined) }}
            />
          </AssistantRuntimeProvider>
          </ComposerToolsContext.Provider>
        </StopStateContext.Provider>
      </ConversationProvider>
      </div>
    </div>
  )
}
