import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from '@tanstack/react-db'
import { agentResource, approvalResource, type ApprovalRow, type GrantRow } from '@undefineds.co/models'
import { assistantShortName } from '@/lib/assistant-name'
import { findExactRecord, updateExactRecord } from '@/lib/data/exact-records'
import { assertInsertValuesBelongToCurrentPod } from '@/lib/data/pod-write-guard'
import { agentResourceId } from '@/lib/data/resource-identity'
import { useEntity } from '@/lib/data/use-entity'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import {
  ATTENDED_WAIT_MS,
  decisionKindAction,
  decisionRemainingMs,
  isPendingDecision,
  readAssistantDecision,
  takenBackGrants,
  type DecisionVerdict,
} from '../domain/assistant-decision'
import { grantCollection, refreshInboxRequests, useResolveInboxApproval } from './collections'

const ASSISTANT_ID = agentResourceId('__secretary__')

/** How often an open request on screen is read again: its state changes every few seconds. */
const OPEN_REQUEST_REFRESH_MS = 2_000

/** The assistant's IRI in this Pod and the name the person gave it. */
export function useAssistantIdentity(): { iri: string | null; name: string } {
  const { db } = useSolidDatabase()
  const iri = useMemo(() => {
    if (!db) return null
    try {
      return String(db.resolveRowIri(agentResource as never, { id: ASSISTANT_ID } as never))
    } catch {
      return null
    }
  }, [db])
  const { data: agent } = useEntity(agentResource, iri)
  return { iri, name: assistantShortName(typeof agent?.name === 'string' ? agent.name : null) }
}

export function useTakenBackKinds(): GrantRow[] {
  const grants = useLiveQuery(grantCollection)
  return useMemo(() => takenBackGrants((grants.data ?? []) as GrantRow[]), [grants.data])
}

type DecisionBusy = DecisionVerdict | 'hand-over' | 'kind' | null

/** Everything the person can do about one request a worker stopped to ask. */
export function useAssistantDecision(approval: ApprovalRow, { attended = false }: { attended?: boolean } = {}) {
  const { db } = useSolidDatabase()
  const { session } = useSession()
  const webId = session.info.webId
  const assistant = useAssistantIdentity()
  const resolveApproval = useResolveInboxApproval()
  const takenBack = useTakenBackKinds()
  const [busy, setBusy] = useState<DecisionBusy>(null)
  const [error, setError] = useState<string | null>(null)
  const state = readAssistantDecision(approval)
  const iri = useMemo(() => db
    ? String(db.resolveRowIri(approvalResource as never, { id: approval.id, createdAt: approval.createdAt ?? new Date() } as never))
    : null, [approval.createdAt, approval.id, db])

  const run = useCallback(async (kind: DecisionBusy, action: () => Promise<void>) => {
    setBusy(kind)
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof AlreadyDecidedError ? cause.message : '没提交成功，请再试一次。')
    } finally {
      setBusy(null)
    }
  }, [])

  /** The list can lag behind: never write over a decision that was made meanwhile. */
  const ensureOpen = useCallback(async () => {
    if (!db || !iri) throw new Error('空间还没准备好')
    const latest = await findExactRecord(db, approvalResource as never, iri) as ApprovalRow | null
    if (latest && !isPendingDecision(latest)) {
      refreshInboxRequests()
      throw new AlreadyDecidedError()
    }
    return { db, iri }
  }, [db, iri])

  const decide = useCallback((decision: DecisionVerdict) => run(decision, async () => {
    await ensureOpen()
    await resolveApproval.mutateAsync({ approval, decision })
  }), [approval, ensureOpen, resolveApproval, run])

  const handOver = useCallback(() => run('hand-over', async () => {
    const target = await ensureOpen()
    if (!assistant.iri) throw new Error('助理还没准备好')
    await updateExactRecord(target.db, approvalResource as never, target.iri, { assignedTo: assistant.iri })
    refreshInboxRequests()
  }), [assistant.iri, ensureOpen, run])

  const kindGrant = state?.kind ? takenBack.find((grant) => grant.action === decisionKindAction(state.kind!)) ?? null : null

  const giveBack = useGiveBackKind()
  const toggleKind = useCallback(() => run('kind', async () => {
    if (!state?.kind || !webId || !assistant.iri || !db) throw new Error('空间还没准备好')
    if (kindGrant) return giveBack(kindGrant)
    const payload = {
      id: crypto.randomUUID(), target: assistant.iri, action: decisionKindAction(state.kind), effect: 'deny',
      title: state.kindLabel ?? state.kind, source: 'assistant-decision',
      decisionBy: webId, decisionRole: 'human', onBehalfOf: webId, createdAt: new Date(),
    }
    assertInsertValuesBelongToCurrentPod(db, payload)
    await grantCollection.insert(payload as unknown as GrantRow).isPersisted.promise
  }), [assistant.iri, db, giveBack, kindGrant, run, state?.kind, state?.kindLabel, webId])

  const following = attended && isPendingDecision(approval)
  useEffect(() => {
    if (!following) return undefined
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshInboxRequests()
    }, OPEN_REQUEST_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [following])

  // The person is looking at it, so the long wait for an absent person is not needed.
  const broughtForward = useRef<string | null>(null)
  const longWait = attended && state?.phase === 'counting' && state.confidence === 'medium' && busy === null
  useEffect(() => {
    if (!longWait || !db || !iri || broughtForward.current === iri) return undefined
    const bringForward = () => {
      const now = Date.now()
      if (document.visibilityState !== 'visible' || broughtForward.current === iri) return
      if ((decisionRemainingMs(approval, now) ?? 0) <= ATTENDED_WAIT_MS) return
      broughtForward.current = iri
      void updateExactRecord(db, approvalResource as never, iri, { leaseExpiresAt: new Date(now + ATTENDED_WAIT_MS) })
        .then(() => refreshInboxRequests())
        .catch(() => { broughtForward.current = null })
    }
    bringForward()
    document.addEventListener('visibilitychange', bringForward)
    return () => document.removeEventListener('visibilitychange', bringForward)
  }, [approval, db, iri, longWait])

  return { iri, state, name: assistant.name, busy, error, decide, handOver, toggleKind, kindTakenBack: kindGrant !== null }
}

/** Lets the assistant decide a kind again. */
export function useGiveBackKind(): (grant: GrantRow) => Promise<void> {
  return useCallback(async (grant: GrantRow) => {
    if (!grant.id) throw new Error('这条记录读不到了')
    await grantCollection.update(grant.id, (draft: GrantRow) => {
      Object.assign(draft, { revokedAt: new Date() })
    }).isPersisted.promise
  }, [])
}

class AlreadyDecidedError extends Error {
  constructor() {
    super('这件事刚刚已经定了。')
  }
}
