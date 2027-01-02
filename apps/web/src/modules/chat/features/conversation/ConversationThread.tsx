import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { WelcomeIntroStatic, type InlineWelcome } from './welcome/WelcomeConversation'
import { useOptionalConversationIdentity } from './ConversationContext'
import { ThreadPrimitive, useAui, useAuiState } from '@assistant-ui/react'
import { ArrowDown, Loader2 } from 'lucide-react'
import { useChatStore } from '../../store'
import type { PendingComposerDraft } from '../../domain/conversation-workbench'
import { TailDecisions } from './cards/TailDecisions'
import { Composer } from './ui/Composer'
import { AssistantMessage, SystemMessage, UserMessage } from './ui/Messages'
import { useAskLinxIntoComposer } from './useAskLinxIntoComposer'
import { useConversationDraft } from './useConversationDraft'
import { loadChatDraft, type ChatDraftScope } from '../../draft-store'
import { resolveHostDraftScope, type HostDraftIdentity } from './host-draft-scope'
import type { HostHarnessConversationApi, HostHistoryPageState } from './host-harness-conversation'
import { CONVERSATION_STREAM_CLASS } from './ui/wechat-styles'

const EMPTY_HISTORY_PAGE: HostHistoryPageState = { hasOlder: false, isLoadingOlder: false, error: null, isLatestVerified: false, uncertainMirrors: false }
const emptyHistorySubscribe = () => () => undefined
const emptyHistorySnapshot = () => EMPTY_HISTORY_PAGE

/** Scrolls to a message the person jumped to from search, then lets go of the anchor. */
function useMessageAnchor() {
  const anchor = useChatStore((state) => state.messageAnchorId)
  const clear = useChatStore((state) => state.clearMessageAnchor)
  useEffect(() => {
    if (!anchor) return
    const timer = window.setTimeout(() => {
      const target = Array.from(document.querySelectorAll<HTMLElement>('[data-message-id]'))
        .find((element) => element.dataset.messageId === anchor || element.dataset.messageId?.endsWith(`#${anchor}`))
      target?.scrollIntoView({ block: 'center' })
      clear()
    }, 300)
    return () => window.clearTimeout(timer)
  }, [anchor, clear])
}

export function ConversationThread({
  chatId,
  threadId,
  sendDisabled,
  disabledReason = '空间连接恢复后可继续发送',
  placeholder,
  composerTopSlot,
  onInterceptSend,
  isLoadingHistory = false,
  pendingComposerDraft,
  onComposerDraftApplied,
  welcome,
  draftAccountScope,
  historyPagination,
  hostDraftIdentity,
}: {
  chatId: string
  threadId: string
  sendDisabled: boolean
  disabledReason?: string
  placeholder?: string
  composerTopSlot?: ReactNode
  onInterceptSend?: (text: string) => void
  isLoadingHistory?: boolean
  pendingComposerDraft: PendingComposerDraft | null
  onComposerDraftApplied: (draft: PendingComposerDraft) => void
  welcome?: InlineWelcome
  draftAccountScope?: string
  hostDraftIdentity?: HostDraftIdentity | null
  historyPagination?: Pick<HostHarnessConversationApi, 'subscribe' | 'getHistoryPageState' | 'loadOlder' | 'retryHistory'> | null
}) {
  const aui = useAui()
  const identity = useOptionalConversationIdentity()
  const messageCount = useAuiState((state) => state.thread.messages.length)
  const composerText = useAuiState((state) => state.composer.text)
  const composerHasAttachments = useAuiState((state) => state.composer.attachments.length > 0)
  const composerDictating = useAuiState((state) => state.composer.dictation != null)
  const pageState = useSyncExternalStore(historyPagination?.subscribe ?? emptyHistorySubscribe,
    historyPagination?.getHistoryPageState ?? emptyHistorySnapshot, emptyHistorySnapshot)
  const upwardIntent = useRef(false)
  const touchStartY = useRef<number | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => { upwardIntent.current = false; touchStartY.current = null }, [threadId])
  const requestOlderAtTop = (viewport: HTMLDivElement) => {
    if (!upwardIntent.current || viewport.scrollTop > 4) return
    upwardIntent.current = false
    if (pageState.hasOlder && !pageState.isLoadingOlder) void historyPagination?.loadOlder()
  }
  const prevMessageCountRef = useRef(0)
  const [showHistorySpinner, setShowHistorySpinner] = useState(false)
  const loadingEmptyHistory = isLoadingHistory && messageCount === 0
  useEffect(() => {
    if (!loadingEmptyHistory) {
      setShowHistorySpinner(false)
      return undefined
    }
    // Delay spinner reveal so cached/fast loads never flash a second loading state.
    const timer = window.setTimeout(() => setShowHistorySpinner(true), 200)
    return () => window.clearTimeout(timer)
  }, [loadingEmptyHistory])
  const welcomeActive = Boolean(welcome) && messageCount === 0
  const welcomeStarted = welcome?.onStarted
  useEffect(() => {
    if (welcomeStarted && messageCount > 0) welcomeStarted()
  }, [welcomeStarted, messageCount])
  useEffect(() => {
    const previous = prevMessageCountRef.current
    prevMessageCountRef.current = messageCount
    // When historical messages first populate an empty thread, jump directly
    // to the latest messages at the bottom rather than staying at the top intro.
    if (previous === 0 && messageCount > 0) {
      const rafId = window.requestAnimationFrame(() => {
        const viewport = viewportRef.current
        if (viewport && typeof viewport.scrollTo === 'function') {
          viewport.scrollTop = viewport.scrollHeight
        }
      })
      return () => window.cancelAnimationFrame(rafId)
    }
    return undefined
  }, [messageCount])
  useMessageAnchor()
  const legacyDraftScope = draftAccountScope ? { accountScope: draftAccountScope, chatId, threadId } : null
  const hostDraftKey = hostDraftIdentity && legacyDraftScope ? JSON.stringify([legacyDraftScope, hostDraftIdentity.podBaseUrl, hostDraftIdentity.deviceId, hostDraftIdentity.harnessId, hostDraftIdentity.nativeSessionId, hostDraftIdentity.sessionKey]) : null
  const previousHostDraftKey = useRef(hostDraftKey)
  useEffect(() => {
    if (previousHostDraftKey.current && previousHostDraftKey.current !== hostDraftKey) aui.composer().setText('')
    previousHostDraftKey.current = hostDraftKey
  }, [aui, hostDraftKey])
  const [resolvedDraft, setResolvedDraft] = useState<{ key: string; scope: ChatDraftScope | null; legacyUnverified: boolean } | null>(null)
  useEffect(() => {
    if (!hostDraftKey || !legacyDraftScope || !hostDraftIdentity) return
    let active = true
    void resolveHostDraftScope(legacyDraftScope, hostDraftIdentity).then((result) => {
      if (active) setResolvedDraft({ key: hostDraftKey, ...result })
    })
    return () => { active = false }
  }, [hostDraftKey])
  const resolvingHostDraft = Boolean(hostDraftKey && resolvedDraft?.key !== hostDraftKey)
  const draftScope = hostDraftKey ? (resolvingHostDraft ? null : resolvedDraft?.scope ?? null) : legacyDraftScope
  const hasUnverifiedLegacyDraft = Boolean(hostDraftKey && !resolvingHostDraft && resolvedDraft?.legacyUnverified && legacyDraftScope && loadChatDraft(legacyDraftScope))
  useConversationDraft({
    scope: draftScope,
    text: composerText,
    setText: (value) => aui.composer().setText(value),
    suspended: Boolean(pendingComposerDraft) || composerHasAttachments || composerDictating,
  })
  const citation = useAskLinxIntoComposer(chatId)
  const handledDraft = useRef<PendingComposerDraft | null>(null)
  useEffect(() => {
    if (!pendingComposerDraft || handledDraft.current === pendingComposerDraft) return
    handledDraft.current = pendingComposerDraft
    aui.composer().setText(pendingComposerDraft.text)
    // W0: the welcome composer already asked to send, so one press is enough.
    if (pendingComposerDraft.autoSend && !sendDisabled) aui.composer().send()
    onComposerDraftApplied(pendingComposerDraft)
  }, [aui, onComposerDraftApplied, pendingComposerDraft, sendDisabled])

  return (
    <ThreadPrimitive.Root className="relative flex h-full min-h-0 flex-col bg-background" data-testid="conversation-surface">
      {hasUnverifiedLegacyDraft ? <div role="status" className="absolute bottom-20 left-2 right-2 z-10 rounded bg-background/95 px-2 py-1 text-center text-xs text-muted-foreground shadow-sm">存在身份无法确认的旧草稿，请在原设备查看。</div> : null}
      {pageState.uncertainMirrors ? <div role="status" className="pointer-events-none absolute left-2 right-2 top-2 z-10 rounded bg-background/95 px-2 py-1 text-center text-xs text-muted-foreground shadow-sm">部分旧记录缺少消息标识，可能重复</div> : null}
      <ThreadPrimitive.Viewport ref={viewportRef} data-testid="history-viewport" className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => requestOlderAtTop(event.currentTarget)}
        onWheel={(event) => { upwardIntent.current = event.deltaY < 0; if (upwardIntent.current) requestOlderAtTop(event.currentTarget) }}
        onTouchStart={(event) => { touchStartY.current = event.touches[0]?.clientY ?? null }}
        onTouchMove={(event) => {
          const y = event.touches[0]?.clientY
          if (y !== undefined && touchStartY.current !== null && y > touchStartY.current + 8) {
            upwardIntent.current = true
            requestOlderAtTop(event.currentTarget)
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Home' || event.key === 'PageUp' || event.key === 'ArrowUp') {
            upwardIntent.current = true
            requestOlderAtTop(event.currentTarget)
          }
        }}>

        <div className={CONVERSATION_STREAM_CLASS}>
          {historyPagination && !pageState.isLatestVerified && !pageState.error && messageCount > 0 ?
            <div role="status" className="py-2 text-center text-xs text-muted-foreground">正在确认最新消息…</div> : null}
          {historyPagination && pageState.isLatestVerified ? <div data-testid="host-history-top" className="flex h-9 items-center justify-center">
            {pageState.hasOlder ? <button type="button" disabled={pageState.isLoadingOlder} onClick={() => { void historyPagination.loadOlder() }}
              className="text-xs text-muted-foreground disabled:opacity-50">
              {pageState.isLoadingOlder ? '正在读取历史消息…' : '加载更早消息'}
            </button> : <span className="text-xs text-muted-foreground">暂无更早消息</span>}
          </div> : null}
          {pageState.error ? <div role="status" className="py-2 text-center text-xs text-muted-foreground">
            {pageState.error} <button type="button" onClick={() => { void historyPagination?.retryHistory() }}>重试</button>
          </div> : null}
          {loadingEmptyHistory ? (
            showHistorySpinner ? (
              <div role="status" className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>正在读取历史消息…</span>
              </div>
            ) : null
          ) : welcome && welcomeActive ? welcome.content((prompt) => {
            if (sendDisabled) return
            aui.composer().setText(prompt)
            aui.composer().send()
          }) : identity?.isSecretary ? <WelcomeIntroStatic name={identity.agentName} /> : null}
          <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage, SystemMessage }} />
          <TailDecisions chatId={chatId} threadId={threadId} />
        </div>
      </ThreadPrimitive.Viewport>
      <div className="relative">
        <ThreadPrimitive.ScrollToBottom
          aria-label="回到最新消息"
          className="absolute -top-12 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1 rounded-full border bg-background px-3 py-1 text-xs shadow-sm hover:bg-muted disabled:hidden"
        >
          <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />新消息
        </ThreadPrimitive.ScrollToBottom>
      </div>
      {composerTopSlot}
      <Composer disabled={sendDisabled || resolvingHostDraft} disabledReason={disabledReason} placeholder={placeholder} citation={citation} onInterceptSend={onInterceptSend} />
    </ThreadPrimitive.Root>
  )
}
