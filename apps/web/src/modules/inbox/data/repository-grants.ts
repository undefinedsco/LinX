import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from '@tanstack/react-db'
import { repositoryResource, type GrantRow, type RepositoryRow } from '@undefineds.co/models'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { queryClient } from '@/providers/query-provider'
import { grantCollection, inboxOps, repositoryCollection } from './collections'
import { useGrantRows } from './auto-judge'
import { useInboxCollectionsReadState } from './query-state'
import {
  evaluateRepositoryGrant,
  REPOSITORY_OPERATIONS,
  type RepositoryGrantRow,
  type RepositoryGrantState,
  type RepositoryOperation,
  type RepositoryOperationKey,
} from '../domain/repository-grants'

export interface RepositoryGrantItem {
  id: string
  title: string
  defaultBranch: string | null
  /** The repository resource a grant names; null when it cannot be resolved (nothing can be granted). */
  iri: string | null
  operations: Array<{ operation: RepositoryOperation; state: RepositoryGrantState }>
}

export type RepositoryGrantsStatus = 'loading' | 'error' | 'ready'

/** Pages one extra window beyond the first so old `deny` rows are not missed; more than the collection keeps resident counts as unread. */
const EXTRA_PAGES = 2

type PagedCollection = {
  window?: { hasNextPage: boolean; loadNextPage: () => Promise<unknown> }
}

async function loadRemainingPages(collection: PagedCollection): Promise<boolean> {
  const window = collection.window
  for (let page = 0; window?.hasNextPage && page < EXTRA_PAGES; page += 1) await window.loadNextPage()
  return !window?.hasNextPage
}

function useAllPagesLoaded(collection: PagedCollection, rows: number, enabled: boolean): 'loading' | 'complete' | 'incomplete' {
  const [state, setState] = useState<'loading' | 'complete' | 'incomplete'>('loading')
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    loadRemainingPages(collection)
      .then((complete) => { if (!cancelled) setState(complete ? 'complete' : 'incomplete') })
      .catch(() => { if (!cancelled) setState('incomplete') })
    return () => { cancelled = true }
  }, [collection, rows, enabled])
  return enabled ? state : 'loading'
}

/**
 * Registered repositories with, for each, what the owner's Pod says about the
 * three operations. A read that failed or did not finish is `error` / `loading`,
 * never an empty list or "off".
 */
export function useRepositoryGrants() {
  const { session } = useSession()
  const { db } = useSolidDatabase()
  const ownerWebId = session.info.webId ?? null
  const repositoryQuery = useLiveQuery(repositoryCollection)
  const { all: grants } = useGrantRows()
  const readState = useInboxCollectionsReadState(['grants', 'repositories'])
  const readable = !readState.isError && !readState.isPending
  const repositories = useMemo(() => (repositoryQuery.data ?? []) as RepositoryRow[], [repositoryQuery.data])
  // Repositories are registered from a computer, not from this app: look again each time the page opens.
  useEffect(() => { void queryClient.invalidateQueries({ queryKey: ['inbox', 'repositories'] }) }, [])
  const grantPages = useAllPagesLoaded(grantCollection, grants.length, readable)
  const repositoryPages = useAllPagesLoaded(repositoryCollection, repositories.length, readable)

  const status: RepositoryGrantsStatus = !db || !ownerWebId ? 'loading'
    : readState.isError || grantPages === 'incomplete' || repositoryPages === 'incomplete' ? 'error'
      : readState.isPending || grantPages === 'loading' || repositoryPages === 'loading' ? 'loading' : 'ready'

  const items = useMemo<RepositoryGrantItem[]>(() => {
    if (status !== 'ready' || !db || !ownerWebId) return []
    return repositories.map((repository) => {
      let iri: string | null = null
      try {
        iri = db.resolveRowIri(repositoryResource as any, { id: repository.id } as any)
      } catch {
        iri = null
      }
      return {
        id: repository.id ?? '',
        title: repository.title || repository.id || '',
        defaultBranch: repository.defaultBranch ?? null,
        iri,
        operations: REPOSITORY_OPERATIONS.map((operation) => ({
          operation,
          state: iri
            ? evaluateRepositoryGrant(grants as RepositoryGrantRow[], { repositoryIri: iri, operation, ownerWebId })
            : { status: 'off' as const, active: [] },
        })),
      }
    })
  }, [db, grants, ownerWebId, repositories, status])

  const retry = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['inbox', 'grants'] })
    void queryClient.invalidateQueries({ queryKey: ['inbox', 'repositories'] })
  }, [])

  return { status, items, retry, ownerWebId }
}

export interface RepositoryToggleInput {
  item: RepositoryGrantItem
  operation: RepositoryOperationKey
  on: boolean
}

/**
 * Turns one operation on (writes a grant unless the runtime already accepts
 * one) or off (revokes every accepted grant; nothing is deleted). Each switch
 * keeps its previous position while its write is pending, and goes back to the
 * Pod's answer if the write fails.
 */
export function useRepositoryGrantToggle(ownerWebId: string | null) {
  /** Pending writes by `repository:operation`, valued with the position the switch keeps meanwhile. */
  const [pending, setPending] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const inFlight = useRef(new Set<string>())

  const toggle = useCallback(async ({ item, operation, on }: RepositoryToggleInput) => {
    const key = `${item.id}:${operation}`
    const definition = REPOSITORY_OPERATIONS.find((candidate) => candidate.key === operation)
    if (!ownerWebId || !item.iri || !definition || inFlight.current.has(key)) return
    inFlight.current.add(key)
    setErrors((current) => {
      const { [key]: _removed, ...rest } = current
      return rest
    })
    // The switch stays where it was shown until the write has gone through.
    setPending((current) => ({ ...current, [key]: !on }))
    try {
      // Decide from the collection as it is now, not from what was on screen when the switch was pressed.
      const current = evaluateRepositoryGrant([...grantCollection.state.values()] as RepositoryGrantRow[], {
        repositoryIri: item.iri, operation: definition, ownerWebId,
      })
      if (on) {
        if (current.status === 'denied') throw new Error('你把这项设成了不允许')
        if (current.status !== 'allowed') {
          await inboxOps.createRepositoryGrant({
            repositoryIri: item.iri, repositoryTitle: item.title, operation, userWebId: ownerWebId,
          })
        }
      } else {
        for (const row of current.active) await inboxOps.revokeGrant({ grant: row as GrantRow })
      }
    } catch (error) {
      const detail = error instanceof Error && error.message ? error.message : ''
      setErrors((currentErrors) => ({ ...currentErrors, [key]: detail }))
    } finally {
      inFlight.current.delete(key)
      setPending((currentPending) => {
        const { [key]: _done, ...rest } = currentPending
        return rest
      })
    }
  }, [ownerWebId])

  return { toggle, pending, errors }
}
