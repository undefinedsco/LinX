import { useEffect, useState } from 'react'
import { extractChatThreadRef } from '@undefineds.co/models'
import type { InboxItem } from '@/modules/inbox/domain/inbox-item'
import { isActionableInboxItem } from '@/modules/inbox/utils'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { PodWorkerTasksClient } from '@/modules/tasks/pod-worker-tasks'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'

const RETRY_MS = 15_000
const NO_CHATS: ReadonlyMap<string, string> = new Map()

/** The execution Task whose thread raised this request, when a device did. */
export function workerTaskKey(item: Pick<InboxItem, 'thread'>): string | null {
  const key = item.thread?.match(/\/task\/([^/#]+)\/index\.ttl(?:#|$)/u)?.[1]
  return key ? decodeURIComponent(key) : null
}

/** Chat id by execution Task, read only while a device's request waits that is not placed yet. */
export function useWorkerTaskChats(items: readonly InboxItem[]): ReadonlyMap<string, string> {
  const { session } = useSession()
  const { db } = useSolidDatabase()
  const authFetch = session?.fetch
  const podUrl = db ? resolveCurrentPodBaseUrl(db) : null
  const [chats, setChats] = useState(NO_CHATS)
  const waiting = [...new Set(items.filter(isActionableInboxItem).flatMap((item) => workerTaskKey(item) ?? []))]
    .filter((key) => !chats.has(key)).sort().join('\n')

  useEffect(() => {
    if (!waiting || !podUrl || !authFetch) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const sources = await new PodWorkerTasksClient({ podUrl, authFetch }).listExecutionSources()
        if (cancelled) return
        const found = [...sources].flatMap(([key, source]) => {
          const { chatId } = extractChatThreadRef(source)
          return chatId ? [[key, chatId] as const] : []
        })
        if (found.length > 0) setChats((current) => new Map([...current, ...found]))
      } catch {
        // The request stays answerable in the inbox meanwhile.
      }
      // Placing every waiting request ends this effect; one nobody asked for in a chat stays in the inbox only.
      if (!cancelled) timer = setTimeout(() => { void read() }, RETRY_MS)
    }
    void read()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [authFetch, podUrl, waiting])
  return chats
}
