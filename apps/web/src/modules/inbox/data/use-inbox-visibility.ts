import { useCallback, useEffect, useRef, useState } from 'react'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import type { Query } from '@tanstack/react-query'
import { queryClient } from '@/providers/query-provider'
import { approvalCollection, inputRequestCollection, isInboxDatabaseCurrent, refreshInboxRequests } from './collections'
import { inboxReadQueryFilter, useInboxReadState } from './query-state'

/** Without live updates a request, and the countdown on it, would only show after a manual refresh. */
const FALLBACK_REFRESH_MS = 4_000

/** Own only the two actionable request channels while the inbox is mounted. */
export function useInboxVisibility() {
  const { db } = useSolidDatabase()
  const readState = useInboxReadState()
  const [connection, setConnection] = useState({ db, unavailable: false })
  const control = useRef<{ db: typeof db; refresh: () => void; retry: () => void } | null>(null)
  const liveUnavailable = connection.db === db && connection.unavailable
  const onRefresh = useCallback(() => {
    if (!db) return
    if (control.current?.db === db) {
      control.current.refresh()
      control.current.retry()
    }
  }, [db])

  useEffect(() => {
    if (!db) return
    let cancelled = false
    const queues = new Map<string, { requested: boolean; running: boolean }>()
    const releases: Array<Awaited<ReturnType<typeof approvalCollection.subscribeToPod>>> = []
    const current = () => !cancelled && isInboxDatabaseCurrent(db)
    const refreshQuery = (query: Query) => {
      let queue = queues.get(query.queryHash)
      if (!queue) { queue = { requested: false, running: false }; queues.set(query.queryHash, queue) }
      queue.requested = true
      if (queue.running) return
      queue.running = true
      const state = queue
      const drain = async () => {
        try {
          while (state.requested && current()) {
            // Only this query's older snapshot must settle. A slow audit read
            // must not hold up an otherwise idle approval/input request read.
            if (query.state.fetchStatus !== 'idle') await query.promise?.catch(() => undefined)
            if (!current()) return
            state.requested = false
            await queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false })
          }
        } finally {
          state.running = false
        }
      }
      queueMicrotask(() => { void drain() })
    }
    const refresh = () => {
      if (!current()) return
      for (const query of queryClient.getQueryCache().findAll(inboxReadQueryFilter)) refreshQuery(query)
    }
    control.current = { db, refresh, retry: () => {
      for (const release of releases) void release.retry()
    } }
    const unavailable = new Set<number>()
    const statuses = new Map<number, boolean>()
    const statusChanged = (index: number, available: boolean) => {
      if (cancelled || statuses.get(index) === available) return
      statuses.set(index, available)
      if (available) unavailable.delete(index)
      else unavailable.add(index)
      setConnection({ db, unavailable: unavailable.size > 0 })
      if (available) refresh()
    }
    // Child passive effects run before bootstrap binds the database. Acquire
    // only after that binding, and never acquire for a cancelled/old mount.
    queueMicrotask(() => {
      if (!current()) return
      for (const [index, collection] of [approvalCollection, inputRequestCollection].entries()) {
        void collection.subscribeToPod(db, { onStatusChange: available => statusChanged(index, available) })
          .then(release => {
            if (cancelled) { void release(); return }
            releases.push(release)
            // Current status callbacks, not a historical ready promise, own availability.
          }).catch(() => statusChanged(index, false))
      }
      refresh()
    })
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      cancelled = true
      if (control.current?.db === db) control.current = null
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
      for (const release of releases) void release()
    }
  }, [db])

  useEffect(() => {
    if (!db || !liveUnavailable) return undefined
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshInboxRequests()
    }, FALLBACK_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [db, liveUnavailable])

  return { onRefresh, isRefreshing: readState.isRefreshing, liveUnavailable,
    isError: readState.isError }
}
