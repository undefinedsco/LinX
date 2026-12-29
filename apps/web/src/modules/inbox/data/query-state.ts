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
