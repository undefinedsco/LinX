import { useEffect, useRef, useState, type ReactNode } from 'react'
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
import { CONVERSATION_STREAM_CLASS } from './ui/wechat-styles'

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
}) {
  const aui = useAui()
  const identity = useOptionalConversationIdentity()
  const messageCount = useAuiState((state) => state.thread.messages.length)
  const composerText = useAuiState((state) => state.composer.text)
  const composerHasAttachments = useAuiState((state) => state.composer.attachments.length > 0)
  const composerDictating = useAuiState((state) => state.composer.dictation != null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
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
  const draftScope = draftAccountScope ? { accountScope: draftAccountScope, chatId, threadId } : null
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
    <ThreadPrimitive.Root className="flex h-full min-h-0 flex-col bg-background" data-testid="conversation-surface">
      <ThreadPrimitive.Viewport ref={viewportRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className={CONVERSATION_STREAM_CLASS}>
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
      <Composer disabled={sendDisabled} disabledReason={disabledReason} placeholder={placeholder} citation={citation} onInterceptSend={onInterceptSend} />
    </ThreadPrimitive.Root>
  )
}
