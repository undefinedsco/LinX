import { useSyncExternalStore } from 'react'
import { queryClient } from '@/providers/query-provider'

const visibleCollections = new Set(['approvals', 'audit', 'notifications', 'inputRequests'])
export const inboxReadQueryFilter = {
  predicate: (query: { queryKey: readonly unknown[] }) => query.queryKey[0] === 'inbox'
    && visibleCollections.has(String(query.queryKey[1])),
}
const subscribe = (notify: () => void) => queryClient.getQueryCache().subscribe(notify)
const snapshot = () => queryClient.getQueryCache().findAll(inboxReadQueryFilter)
  .reduce((state, query) => state | (query.state.status === 'error' ? 1 : 0)
    | (query.state.fetchStatus === 'fetching' ? 2 : 0), 0)

/** Query collections markReady even after a failed read; observe the source cache. */
export function useInboxReadState() {
  const state = useSyncExternalStore(subscribe, snapshot, snapshot)
  return { isError: Boolean(state & 1), isRefreshing: Boolean(state & 2) }
}

/**
 * Read state of named inbox collections (`['inbox', name]` queries), for views
 * that must tell "could not read" from "nothing there" (e.g. repository grants).
 * `isError`: a read failed and has not recovered. `isPending`: a named query
 * has not answered yet, or has not started.
 */
export function useInboxCollectionsReadState(names: readonly string[]) {
  const read = () => {
    const wanted = new Set(names)
    const queries = queryClient.getQueryCache().findAll({
      predicate: (query) => query.queryKey[0] === 'inbox' && wanted.has(String(query.queryKey[1])),
    })
    let state = 0
    const seen = new Set<string>()
    for (const query of queries) {
      seen.add(String(query.queryKey[1]))
      if (query.state.status === 'error') state |= 1
      else if (query.state.status === 'pending') state |= 2
    }
    if (seen.size < wanted.size) state |= 2
    return state
  }
  const state = useSyncExternalStore(subscribe, read, read)
  return { isError: Boolean(state & 1), isPending: Boolean(state & 2) }
}
