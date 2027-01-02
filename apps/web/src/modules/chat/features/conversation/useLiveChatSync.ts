/**
 * Live merge of the chat's other internal threads.
 *
 * The timeline shows every internal thread of the chat, but the surface only
 * sends into one of them. A message that lands elsewhere (a scheduled run, a
 * coding run, a reconciler reply in a group) reaches the Pod and, through Pod
 * notifications, the live message collection (`useChatMessageRows`). This hook
 * notices rows the agent has not seen and asks the surface to merge the Pod
 * state into the running thread (`refresh` → `thread.import`), never while a
 * run of our own is in flight.
 */
import { useEffect, useRef } from 'react'
import type { LocalConversationApi } from '../../services/chatkit-local/fetch-handler'
import type { LinxConversationAgent } from './ag-ui/agent'

interface LiveRow { id?: string | null }

export function useLiveChatSync({ agent, rows, ready, refresh }: {
  agent: Pick<LinxConversationAgent, 'messageKnower' | 'whenIdle'>
  rows: readonly LiveRow[]
  /** The first history load finished; before that everything is "new". */
  ready: boolean
  refresh: () => Promise<void>
}) {
  // Rows that stayed unknown after a refresh (not shown as messages, e.g. tool
  // bookkeeping) must not trigger another refresh forever.
  const settledRef = useRef(new Set<string>())
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  useEffect(() => { settledRef.current = new Set() }, [agent])

  useEffect(() => {
    if (!ready) return
    const unseen = (known: (rowId: string) => boolean) => rows.flatMap((row) => (
      row.id && !known(row.id) && !settledRef.current.has(row.id) ? [row.id] : []
    ))
    if (unseen(agent.messageKnower()).length === 0) return
    let cancelled = false
    void (async () => {
      // Our own run writes its rows before the agent has registered them.
      await agent.whenIdle()
      if (cancelled || unseen(agent.messageKnower()).length === 0) return
      try {
        await refreshRef.current()
      } catch {
        return // the next change (or the reconnect probe) tries again
      }
      const known = agent.messageKnower()
      for (const row of rows) if (row.id && !known(row.id)) settledRef.current.add(row.id)
    })()
    return () => { cancelled = true }
  }, [agent, ready, rows])
}

/** A room or secretary subscription can deliver a reply while the surface
 * is streaming. Keep the subscription through initial history hydration. */
export function useConversationUpdates(
  conversation: Pick<LocalConversationApi, 'subscribe'>,
  agent: Pick<LinxConversationAgent, 'whenIdle'>,
  refresh: () => Promise<void>,
  refreshOnAttach: boolean,
) {
  const onAttach = useRef(refreshOnAttach)
  onAttach.current = refreshOnAttach
  useEffect(() => {
    if (!conversation.subscribe) return
    let active = true
    const importWhenIdle = async () => {
      await agent.whenIdle()
      if (active) await refresh().catch(() => undefined)
    }
    if (onAttach.current) void importWhenIdle()
    const unsubscribe = conversation.subscribe(() => { void importWhenIdle() })
    return () => {
      active = false
      unsubscribe()
    }
  }, [agent, conversation, refresh])
}

export const OWNER_MATRIX_GROUP_POLL_INTERVAL_MS = 3_000

/**
 * Visibility-aware polling for owner Matrix group rooms, which read through
 * LocalChatKitStore without a Matrix /sync subscription. Pauses while hidden
 * or while the agent has a local run in flight so optimistic turns are safe.
 */
export function useConversationPoll({
  agent,
  enabled,
  intervalMs = OWNER_MATRIX_GROUP_POLL_INTERVAL_MS,
  onPoll,
}: {
  agent: Pick<LinxConversationAgent, 'whenIdle'>
  enabled: boolean
  intervalMs?: number
  onPoll: () => Promise<void>
}) {
  const onPollRef = useRef(onPoll)
  onPollRef.current = onPoll
  useEffect(() => {
    if (!enabled || intervalMs <= 0) return
    let active = true
    let inFlight = false
    const tick = async () => {
      if (!active || inFlight) return
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      inFlight = true
      try {
        await agent.whenIdle()
        if (!active) return
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
        await onPollRef.current()
      } catch {
        // Retry on the next visible poll tick.
      } finally {
        inFlight = false
      }
    }
    const timer = window.setInterval(() => { void tick() }, intervalMs)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [agent, enabled, intervalMs])
}
