import { useEffect, type RefObject } from 'react'
import type { LinxConversationAgent } from './ag-ui/agent'
import type { useLocalChatRuntime } from './useLocalChatRuntime'

/**
 * The room adapter and local relay both notify only after reading new
 * items. Never import a snapshot over a run that is still streaming.
 */
export function useConversationUpdates({ agent, conversation, isSharedRoom, loadedRef, refresh }: {
  agent: LinxConversationAgent
  conversation: ReturnType<typeof useLocalChatRuntime>['conversation']
  isSharedRoom: boolean
  loadedRef: RefObject<boolean>
  refresh: () => Promise<void>
}) {
  useEffect(() => {
    if (!conversation.subscribe) return
    let active = true
    const refreshWhenIdle = async () => {
      await agent.whenIdle()
      if (active) await refresh().catch(() => undefined)
    }
    if (isSharedRoom && loadedRef.current) void refreshWhenIdle()
    const unsubscribe = conversation.subscribe(() => { void refreshWhenIdle() })
    return () => { active = false; unsubscribe() }
  }, [agent, conversation, isSharedRoom, loadedRef, refresh])
}
