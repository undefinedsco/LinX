/**
 * ChatContentPane - AI 聊天内容面板
 *
 * 对话界面是 assistant-ui + AG-UI（features/conversation）。
 * Pod 负责留档；本地聊天回路把 assistant 响应流式返回给 AG-UI agent。
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useSession } from '@/providers/solid-session-context'
import { useAskLinx } from '@/lib/ask-linx'
import { Bot, UserPlus } from 'lucide-react'
import type { MicroAppPaneProps } from '@/modules/layout/micro-app-registry'
import { Button } from '@/components/ui/button'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { LINX_DEFAULT_SECRETARY, useChatInit, useChatMessageRows, useMessageList } from '../collections'
import { useChatStore } from '../store'
import { ChatListPane } from './ChatListPane'
import { projectChatContentState, type ChatContentState, type ChatContentStateKind } from '../domain/chat-content-state'
import type { SecretaryStarterAction } from '../ui/SecretaryWelcome'
import { RuntimeSessionToolbar } from '../features/runtime/RuntimeSessionToolbar'
import { ConversationSurface } from '../features/conversation/ConversationSurface'
import { InlineWelcomeHost, WelcomeConversation, type InlineWelcome } from '../features/conversation/welcome/WelcomeConversation'
import { useSecretaryChatController } from '../features/secretary/useSecretaryChatController'
import { isSharedRoomChatRow, sharedRoomReferenceFromChatRow } from '../data/shared-room-runtime'
import { readMatrixRoomId } from '../data/matrix-service'
import { hasMemberRoles } from '../domain/chat-identity'
import { toStringArray } from '@/lib/utils'
import { hasChatHistoryCache } from '../features/conversation/chat-history-cache'
import { InviteJoinBanner } from '../features/invite/InviteJoinBanner'
import { threadRepository } from '@undefineds.co/models'

export { chatThreadRefsMatch, readActiveBranchSelections } from '../domain/thread-selection'

export interface ChatContentPaneProps extends MicroAppPaneProps {}

const SECRETARY_STARTER_ACTIONS: readonly SecretaryStarterAction[] = [
  { id: 'organize', label: '整理今天的工作', prompt: '帮我整理今天需要推进的工作' },
  { id: 'find', label: '查找空间中的资料', prompt: '帮我查找当前空间中的相关资料' },
  { id: 'plan', label: '规划下一步', prompt: '根据当前上下文规划下一步' },
]

const CONTENT_FAILURE_COPY: Partial<Record<ChatContentStateKind, { title: string; description: string }>> = {
  forbidden: {
    title: '无法读取当前空间中的聊天',
    description: '当前账号没有读取这个空间的权限。权限更新后可以重试。',
  },
  timeout: {
    title: '读取聊天超时',
    description: '当前空间没有在限定时间内响应。请检查连接后重试。',
  },
  'not-found': {
    title: '找不到这个聊天',
    description: '当前空间中没有匹配的聊天记录。可以重新读取或从列表选择其他聊天。',
  },
  unavailable: {
    title: '无法读取聊天',
    description: '读取当前空间时发生错误。请检查连接后重试。',
  },
}

const LOGIN_REQUIRED_RETRY_DELAY_MS = 250
const LOGIN_REQUIRED_GRACE_MS = 2000

function EmptyState({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center bg-muted/30">
      <div className="max-w-sm px-6 text-center">
        <Bot className="mx-auto mb-4 h-16 w-16 text-muted-foreground/20" />
        <p className="mb-2 font-medium text-foreground">{title}</p>
        <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
        {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
      </div>
    </div>
  )
}

export function ChatContentPane(props: ChatContentPaneProps) {
  const compact = props.compact === true
  const { session } = useSession()
  const {
    db,
    status: databaseStatus,
    error: databaseError,
    retry: retryDatabase,
    scopeKey: databaseScopeKey,
  } = useSolidDatabase()
  const { isReady } = useChatInit()
  const selectChat = useChatStore((state) => state.selectChat)
  const requestInviteLinks = useChatStore((state) => state.requestInviteLinks)
  // 问 LinX from elsewhere: open the LinX 助手 chat; its composer takes the prompt.
  const hasPendingAsk = useAskLinx((state) => state.pending !== null)
  useEffect(() => {
    if (hasPendingAsk) selectChat(LINX_DEFAULT_SECRETARY.chatId)
  }, [hasPendingAsk, selectChat])
  const secretary = useSecretaryChatController({
    databaseScopeKey,
    webId: session.info.webId,
    isReady,
  })
  const {
    selectedChatId,
    selectedThreadId,
    activeChat,
    activeThread,
    persistedActiveBranchByParent,
    isSecretary,
    isMultiSessionWorker,
    isDefaultSecretarySettling,
    isChatsLoading,
    isThreadsLoading,
    chatError,
    threadError,
    refetchChats,
    refetchThreads,
    isCreatingThread,
    draft: secretaryDraft,
    activePendingDraft: activePendingSecretaryDraft,
    creationError: threadCreationError,
    updateDraft: updateSecretaryDraft,
    submitDraft: submitSecretaryDraft,
    retryThreadCreation,
    completeDraftHandoff: completeSecretaryDraftHandoff,
  } = secretary
  // A shared room has no local Thread row: its selection is the owner's
  // canonical thread IRI from the verified binding, so the surface can mount
  // without fabricating a local thread.
  const sharedRoomThreadId = activeChat && isSharedRoomChatRow(activeChat)
    ? sharedRoomReferenceFromChatRow(activeChat)?.threadIri ?? null
    : null
  const hasCachedSecretaryHistory = isSecretary
    && !sharedRoomThreadId
    && hasChatHistoryCache(session.info.webId, selectedChatId)
  const fallbackCachedSecretaryThreadId = hasCachedSecretaryHistory && !selectedThreadId
    ? threadRepository.idForChat(LINX_DEFAULT_SECRETARY.chatKey, LINX_DEFAULT_SECRETARY.threadKey)
    : null
  const effectiveThreadId = sharedRoomThreadId ?? selectedThreadId ?? fallbackCachedSecretaryThreadId
  // Shared rooms are read from the owner's Pod by their own conversation
  // adapter; only LinX助手 needs empty-chat detection for the inline welcome.
  const isSharedRoomChat = Boolean(sharedRoomThreadId)
  const needsEmptyCheck = isSecretary && !isSharedRoomChat && !hasCachedSecretaryHistory
  const messagesQuery = useMessageList(needsEmptyCheck ? selectedChatId : null, effectiveThreadId)
  // The chat is one timeline across its internal threads: it is "empty" only when all of them are.
  const chatMessageRows = useChatMessageRows(needsEmptyCheck ? selectedChatId : null)
  const isThreadEmpty = needsEmptyCheck && !messagesQuery.isLoading && messagesQuery.data.length === 0 && chatMessageRows.length === 0
  // The conversation surface is keyed by the thread it was opened on. When the
  // runtime itself moves new messages to a successor thread (too long / idle),
  // the surface stays mounted: composer draft and scroll position survive.
  const rolledToRef = useRef<string | null>(null)
  const surfaceRef = useRef<{ chatId: string; threadId: string } | null>(null)
  const selectThread = useChatStore((state) => state.selectThread)
  // W0: the welcome shows in LinX 助手's selected topic as
  // long as welcome.ttl is absent (checked inside WelcomeConversation) and the
  // topic has no messages yet, whether or not the default topic already exists.
  const showInlineWelcome = isSecretary && Boolean(effectiveThreadId) && isThreadEmpty
  // Keep the welcome wrapper mounted for this topic once it started, so the
  // conversation underneath is not remounted when the first message arrives.
  const [welcomeThreadId, setWelcomeThreadId] = useState<string | null>(null)
  if (showInlineWelcome && selectedThreadId && welcomeThreadId !== selectedThreadId) setWelcomeThreadId(selectedThreadId)
  const keepInlineWelcome = isSecretary && Boolean(effectiveThreadId) && welcomeThreadId === effectiveThreadId
  const retryContentQueries = useCallback(() => {
    if (databaseStatus !== 'ready' || !db) {
      retryDatabase()
      return
    }
    void Promise.all([refetchChats(), refetchThreads()])
  }, [databaseStatus, db, refetchChats, refetchThreads, retryDatabase])
  const isStagedSecretaryWelcome = isSecretary && !activeThread
  const isWaitingForChat = isChatsLoading && !activeChat
  const isWaitingForThread = isThreadsLoading && !effectiveThreadId && !isMultiSessionWorker

  const isAuthenticated = Boolean(session.info.webId && session.fetch)
  const rawContentState = projectChatContentState({
    isAuthenticated,
    isLoading: !isReady
      || !db
      || isWaitingForChat
      || isWaitingForThread
      || (!isSecretary && !isMultiSessionWorker && !effectiveThreadId && !threadCreationError),
    isChatLoading: !db || databaseStatus === 'initializing' || isWaitingForChat,
    error: databaseStatus === 'error'
      ? databaseError ?? new Error('Solid database initialization failed.')
      : isStagedSecretaryWelcome ? null : chatError ?? threadError,
    activeChat,
    isSecretary,
    hasThread: Boolean(isMultiSessionWorker || (effectiveThreadId && (activeThread || sharedRoomThreadId || (!chatError && !threadError)))),
  })
  const isErrorDerivedLoginRequired = rawContentState.kind === 'login-required' && isAuthenticated
  const [loginRequiredGraceExpired, setLoginRequiredGraceExpired] = useState(false)

  useEffect(() => {
    if (!isErrorDerivedLoginRequired) {
      setLoginRequiredGraceExpired(false)
      return
    }
    const retryTimer = window.setTimeout(() => retryContentQueries(), LOGIN_REQUIRED_RETRY_DELAY_MS)
    const graceTimer = window.setTimeout(() => setLoginRequiredGraceExpired(true), LOGIN_REQUIRED_GRACE_MS)
    return () => {
      window.clearTimeout(retryTimer)
      window.clearTimeout(graceTimer)
    }
  }, [isErrorDerivedLoginRequired, retryContentQueries])

  const contentState: ChatContentState = isErrorDerivedLoginRequired && !loginRequiredGraceExpired
    ? { kind: 'loading', recoverable: true }
    : rawContentState
  const readyWarning = contentState.kind === 'ready' && databaseStatus === 'error'
    ? {
        title: '当前空间连接已失效',
        description: '当前显示缓存内容。恢复空间连接后才能继续发送。',
        actionLabel: '重试连接',
      }
    : contentState.kind === 'ready' && (databaseStatus !== 'ready' || !db)
      ? {
          title: '正在恢复当前空间连接',
          description: '当前显示缓存内容。空间连接恢复前暂时不能发送。',
          actionLabel: '重试连接',
        }
      : contentState.kind === 'ready' && (chatError || threadError) && !isStagedSecretaryWelcome
      ? {
          title: '聊天同步失败，当前显示缓存内容',
          description: '可以继续查看和输入；重试后会刷新当前聊天。',
          actionLabel: '重试同步',
        }
      : null

  if (!selectedChatId) {
    if (compact) {
      return (
        <div className="flex min-h-0 flex-1" aria-label="聊天列表">
          <ChatListPane {...props} />
        </div>
      )
    }
    return (
      <div className="flex min-h-0 flex-1">
        <EmptyState
          title="选择或创建一个聊天"
          description="想做点什么？直接和助手聊聊，或者从左边选一个会话。"
          action={(
            <Button size="sm" onClick={() => selectChat(LINX_DEFAULT_SECRETARY.chatId)}>
              和助手聊聊
            </Button>
          )}
        />
      </div>
    )
  }

  if (contentState.kind === 'login-required') {
    return <EmptyState title="登录未完成" description="请先完成登录，再开始聊天。" />
  }

  const buildWelcomeProps = (starterActions: readonly SecretaryStarterAction[], onStarterAction: (action: SecretaryStarterAction) => void) => {
    const composerStatus: string | undefined = threadCreationError
      ? '聊天暂时没准备好，草稿已保留。重试后可以继续。'
      : activePendingSecretaryDraft
        ? '草稿已保留，将在聊天准备好后填入输入框。'
      : isDefaultSecretarySettling || !isReady || !db || isChatsLoading || isThreadsLoading
        ? '可以立即开始；对话记录会在空间准备好后同步。'
        : undefined
    return {
      starterActions,
      composerValue: secretaryDraft,
      composerStatus: composerStatus,
      onStarterAction,
      onComposerValueChange: updateSecretaryDraft,
      onSubmit: () => submitSecretaryDraft({ autoSend: true }),
      isSubmitting: isCreatingThread || Boolean(activePendingSecretaryDraft),
      retryLabel: threadCreationError ? '重试' : undefined,
      onRetry: threadCreationError ? retryThreadCreation : undefined,
    }
  }

  if (contentState.kind === 'welcome') {
    const welcomeProps = buildWelcomeProps(SECRETARY_STARTER_ACTIONS, (action) => {
      submitSecretaryDraft({ text: action.prompt, autoSend: true })
    })
    return <WelcomeConversation {...welcomeProps} chatId={selectedChatId} />
  }

  if (threadCreationError && !effectiveThreadId) {
    return (
      <EmptyState
        title="聊天暂时无法准备"
        description={`${threadCreationError}。请检查当前空间后重试。`}
        action={<Button variant="outline" size="sm" onClick={retryThreadCreation}>重试</Button>}
      />
    )
  }

  if (contentState.kind === 'loading') {
    if (!isReady) {
      return <EmptyState title="正在连接空间" description="正在准备账号和数据访问，请稍等。" />
    }
    if (!db) {
      return <EmptyState title="数据还没准备好" description="正在准备当前空间的数据访问。" />
    }
    return <EmptyState title="正在加载聊天" description="正在从当前空间读取聊天内容。" />
  }

  if (contentState.kind !== 'ready') {
    const copy = CONTENT_FAILURE_COPY[contentState.kind] ?? CONTENT_FAILURE_COPY.unavailable!
    return (
      <EmptyState
        title={copy.title}
        description={copy.description}
        action={contentState.recoverable
          ? <Button variant="outline" size="sm" onClick={retryContentQueries}>重试</Button>
          : undefined}
      />
    )
  }

  if (isMultiSessionWorker && activeChat && !effectiveThreadId) {
    if (compact) {
      return (
        <div className="flex min-h-0 flex-1" aria-label="会话列表">
          <ChatListPane {...props} />
        </div>
      )
    }
    return (
      <EmptyState
        title="选择一个会话"
        description="从左侧选择一个会话，查看并继续对话。"
      />
    )
  }

  if (!effectiveThreadId || !activeChat) {
    return <EmptyState title="正在加载聊天" description="正在同步当前聊天。" />
  }

  const surfaceChatId = selectedChatId ?? activeChat.id
  if (
    !surfaceRef.current
    || surfaceRef.current.chatId !== surfaceChatId
    || (surfaceRef.current.threadId !== effectiveThreadId && rolledToRef.current !== effectiveThreadId)
  ) surfaceRef.current = { chatId: surfaceChatId, threadId: effectiveThreadId }
  const surfaceKey = `${surfaceRef.current.chatId}:${surfaceRef.current.threadId}`

  const renderConversation = (welcome: InlineWelcome | undefined) => (
    <ConversationSurface
      key={surfaceKey}
      onSendThreadChanged={(threadId) => {
        rolledToRef.current = threadId
        selectThread(threadId)
      }}
      session={session}
      selectedThreadId={effectiveThreadId}
      selectedChatId={selectedChatId}
      selectedThreadTitle={activeThread?.title}
      persistedActiveBranchByParent={persistedActiveBranchByParent}
      pendingComposerDraft={isSecretary
        && activePendingSecretaryDraft?.chatId === selectedChatId
        ? activePendingSecretaryDraft
        : null}
      onComposerDraftApplied={completeSecretaryDraftHandoff}
      sendDisabled={databaseStatus !== 'ready' || !db}
      mergeChatThreads={!isMultiSessionWorker}
      welcome={welcome}
    />
  )

  const activeParticipants = activeChat
    ? Array.from(new Set(toStringArray(activeChat.participants)))
    : []
  const showOwnerInviteCta = Boolean(
    activeChat
    && !isSharedRoomChat
    && readMatrixRoomId(activeChat.metadata)
    && (hasMemberRoles(activeChat.metadata) || activeParticipants.length <= 1)
    && activeParticipants.filter((participant) => participant && participant !== session.info.webId).length === 0,
  )

  return (
    <div className="flex h-full flex-1 overflow-hidden bg-background">
      <div data-testid="chat-workspace-surface" className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <RuntimeSessionToolbar
          threadId={effectiveThreadId}
          threadTitle={activeThread?.title ?? '默认话题'}
          workspaceUri={activeThread?.workspace}
        />
        <InviteJoinBanner chatId={selectedChatId} />
        {showOwnerInviteCta ? (
          <div
            data-testid="solo-group-invite-cta"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/15 bg-primary/5 px-4 py-2.5 text-xs"
          >
            <p className="min-w-0 flex-1 leading-relaxed text-foreground">
              当前只有你一人，生成邀请链接或二维码即可拉人进群（无账号也能注册加入）。
            </p>
            <Button
              type="button"
              size="sm"
              className="h-8 shrink-0 gap-1.5 text-xs max-md:min-h-11 max-md:px-3"
              onClick={requestInviteLinks}
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              邀请进群
            </Button>
          </div>
        ) : null}
        {readyWarning ? (
          <div role="alert" className="flex items-center justify-between gap-3 border-b border-warning/20 bg-warning/5 px-4 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{readyWarning.title}</p>
              <p className="mt-1 text-xs text-muted-foreground">{readyWarning.description}</p>
            </div>
            <Button variant="outline" size="sm" className="h-8 shrink-0" onClick={retryContentQueries}>
              {readyWarning.actionLabel}
            </Button>
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-hidden">
          {/* LinX 助手 always goes through the same wrapper, so the conversation is not remounted
              (losing what the person already typed) when the welcome turns out to be due. */}
          {isSecretary ? (
            <InlineWelcomeHost active={keepInlineWelcome} render={renderConversation} />
          ) : renderConversation(undefined)}
        </div>
      </div>
    </div>
  )
}
