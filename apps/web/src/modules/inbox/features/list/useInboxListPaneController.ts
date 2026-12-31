import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { usePodInterfaceAccess } from '@/lib/matrix/usePodInterfaceAccess'
import { useBrowserOnline } from '@/lib/use-browser-online'
import { useInboxStore } from '../../app/store'
import { useInboxItems, useInboxSummary, useResolveInboxApproval } from '../../data/collections'
import { useInboxVisibility } from '../../data/use-inbox-visibility'
import { useAutoJudgeActions } from '../../data/auto-judge'
import { useInboxAutoJudgeSweep } from '../../app/auto-judge-sweep'
import {
  AUTO_JUDGE_CONFIDENCE_LABEL,
  autoJudgeRemaining,
  autoJudgeStateOf,
  formatAutoJudgeRemaining,
} from '../../domain/auto-judge-view'
import {
  decidedByAssistant,
  decisionVerdict,
  describeAssistantState,
  readAssistantDecision,
} from '../../domain/assistant-decision'
import { useAssistantIdentity, useGiveBackKind, useTakenBackKinds } from '../../data/assistant-decision'
import { useDecisionClock } from '../../ui/AssistantDecision'
import type { InboxAutoWaitingView, InboxListItemView } from '../../domain/inbox-item'
import { isAutoWaitingInboxItem, searchInboxItems } from '../../domain/utils'
import { isRequestExpired } from '../../domain/request-state'

function formatTimeLabel(value: string) {
  if (!value) return '刚刚'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '刚刚'
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function useInboxListPaneController({ compact = false }: { compact?: boolean } = {}) {
  const navigate = useNavigate()
  const filter = useInboxStore((state) => state.filter)
  const setFilter = useInboxStore((state) => state.setFilter)
  const selectedItemId = useInboxStore((state) => state.selectedItemId)
  const selectItem = useInboxStore((state) => state.selectItem)
  const { data: viewItems = [], isLoading, isError } = useInboxItems(filter)
  const visibility = useInboxVisibility()
  const summary = useInboxSummary()
  const { data: allItems = [] } = useInboxItems('all')
  const [search, setSearch] = useState('')
  const items = useMemo(
    () => (search.trim() && (filter === 'pending' || filter === 'done') ? searchInboxItems(allItems, search) : viewItems),
    [allItems, filter, search, viewItems],
  )
  const resolveApproval = useResolveInboxApproval()
  const { takeOver } = useAutoJudgeActions()
  const [now, setNow] = useState(() => new Date())
  const online = useBrowserOnline()
  const matrixAccess = usePodInterfaceAccess()
  const [showMatrixAuth, setShowMatrixAuth] = useState(false)
  const [matrixAuthorized, setMatrixAuthorized] = useState(() => Boolean(matrixAccess?.get()))

  useEffect(() => {
    const authorized = Boolean(matrixAccess?.get())
    setMatrixAuthorized(authorized)
    if (!matrixAccess || authorized) {
      setShowMatrixAuth(false)
    }
  }, [matrixAccess])

  useInboxAutoJudgeSweep()
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(timer)
  }, [])

  const { name: assistantName } = useAssistantIdentity()
  const takenBackKinds = useTakenBackKinds()
  const giveBack = useGiveBackKind()
  const onGiveBackKind = useCallback((id: string) => {
    const grant = takenBackKinds.find((row) => row.id === id)
    if (grant) void giveBack(grant).catch(() => undefined)
  }, [giveBack, takenBackKinds])
  const clock = useDecisionClock(allItems.some((item) => item.assistantHandling))
  const autoWaiting = useMemo<InboxAutoWaitingView[]>(
    () => allItems.filter(isAutoWaitingInboxItem).flatMap((item) => {
      if (item.approval && item.assistantHandling) {
        return [{
          id: item.id, title: item.title, detail: '', remainingLabel: '', confidenceLabel: '',
          assistantLine: describeAssistantState(item.approval, assistantName, clock),
        }]
      }
      const state = autoJudgeStateOf(item.approval)
      if (!item.approval || !state) return []
      return [{
        id: item.id,
        title: item.title,
        detail: item.approval.target.split('#')[0]?.split('/').filter(Boolean).pop() ?? '',
        remainingLabel: formatAutoJudgeRemaining(autoJudgeRemaining(item.approval, now)),
        confidenceLabel: AUTO_JUDGE_CONFIDENCE_LABEL[state.confidence],
      }]
    }),
    [allItems, assistantName, clock, now],
  )
  const decideWaiting = useCallback((id: string, decision: 'approved' | 'rejected') => {
    const approval = allItems.find((item) => item.id === id)?.approval
    if (approval) resolveApproval.mutate({ approval, decision })
  }, [allItems, resolveApproval])
  const takeOverWaiting = useCallback((id: string) => {
    const approval = allItems.find((item) => item.id === id)?.approval
    if (approval) takeOver.mutate(approval)
  }, [allItems, takeOver])

  // A worker's request stays open while the assistant decides it and after it is decided, whichever list it is in.
  const keepsSelection = Boolean(selectedItemId) && allItems.some((item) => (
    item.id === selectedItemId && !item.signIn && readAssistantDecision(item.approval) !== null
  ))
  useEffect(() => {
    if (keepsSelection) return
    if (items.length === 0) {
      if (selectedItemId) selectItem(null)
      return
    }

    if (compact) {
      if (selectedItemId && !items.some((item) => item.id === selectedItemId)) {
        selectItem(null)
      }
      return
    }

    if (!selectedItemId || !items.some((item) => item.id === selectedItemId)) {
      selectItem(items[0].id)
    }
  }, [compact, items, keepsSelection, selectItem, selectedItemId])

  const listItems = useMemo<InboxListItemView[]>(
    () => items.map((item) => {
      const decision = item.approval && !item.signIn ? readAssistantDecision(item.approval) : null
      const verdict = decision && item.approval ? decisionVerdict(item.approval) : null
      return {
      id: item.id,
      title: item.title,
      description: decision && item.approval ? describeAssistantState(item.approval, assistantName, 0) : item.description,
      assistant: decision !== null,
      stamp: verdict && item.approval ? { verdict, assistantName: decidedByAssistant(item.approval) ? assistantName : null } : null,
      formattedTime: formatTimeLabel(item.timestamp),
      kind: item.kind,
      category: item.category,
      status: item.status,
      approvalTarget: item.approval?.target ?? null,
      autoApproved: item.autoPhase === 'auto-approved',
      expired: item.kind !== 'audit' && isRequestExpired(item.approval ?? item.inputRequest, now),
      }
    }),
    [assistantName, items, now],
  )

  const selectedIndex = listItems.findIndex((item) => item.id === selectedItemId)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const registerItemRef = useCallback((index: number, node: HTMLButtonElement | null) => {
    optionRefs.current[index] = node
  }, [])
  const onItemKeyDown = useCallback((index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    let nextIndex: number
    if (event.key === 'ArrowDown') nextIndex = Math.min(index + 1, listItems.length - 1)
    else if (event.key === 'ArrowUp') nextIndex = Math.max(index - 1, 0)
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = listItems.length - 1
    else return
    event.preventDefault()
    const target = listItems[nextIndex]
    if (!target) return
    selectItem(target.id)
    optionRefs.current[nextIndex]?.focus()
  }, [listItems, selectItem])

  const openGroupChat = useCallback(() => {
    void navigate({ to: '/$microAppId', params: { microAppId: 'chat' } })
  }, [navigate])

  const onEnableGroupInvites = useCallback(() => {
    setShowMatrixAuth(true)
  }, [])

  const onDismissMatrixAuth = useCallback(() => {
    setShowMatrixAuth(false)
  }, [])

  const onMatrixAuthorized = useCallback(() => {
    setMatrixAuthorized(true)
    setShowMatrixAuth(false)
  }, [])

  const canEnableGroupInvites = Boolean(matrixAccess) && !matrixAuthorized && !showMatrixAuth

  return {
    filter,
    setFilter,
    selectedItemId,
    selectItem,
    items: listItems,
    search,
    onSearchChange: setSearch,
    compact,
    isLoading,
    ...visibility,
    isError: isError || visibility.isError,
    offline: !online,
    summary,
    autoWaiting,
    onApproveWaiting: (id: string) => decideWaiting(id, 'approved'),
    onRejectWaiting: (id: string) => decideWaiting(id, 'rejected'),
    onTakeOverWaiting: takeOverWaiting,
    assistantName,
    takenBackKinds: takenBackKinds.map((grant) => ({ id: grant.id, label: grant.title?.trim() || '一类事' })),
    onGiveBackKind,
    onOpenGroupChat: openGroupChat,
    hideMatrixAuthBanner: !showMatrixAuth,
    onEnableGroupInvites: canEnableGroupInvites ? onEnableGroupInvites : undefined,
    onDismissMatrixAuth,
    onMatrixAuthorized,
    selectedIndex,
    onItemKeyDown,
    registerItemRef,
  }
}
