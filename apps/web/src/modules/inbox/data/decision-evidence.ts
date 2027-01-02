import { useCallback, useEffect, useState } from 'react'
import { eq } from '@undefineds.co/drizzle-solid'
import { approvalResource, EvidenceKind, evidenceResource, type ApprovalRow, type EvidenceRow } from '@undefineds.co/models'
import { updateExactRecord } from '@/lib/data/exact-records'
import { assertInsertValuesBelongToCurrentPod } from '@/lib/data/pod-write-guard'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import {
  latestDecisionReview,
  readDecisionMaterial,
  type DecisionMaterial,
  type DecisionReview,
  type DecisionReviewOutcome,
} from '../domain/decision-material'
import { refreshInboxRequests } from './collections'

/** What one request was decided on, and what the person said about it afterwards. */
export function useDecisionEvidence(approval: ApprovalRow, iri: string | null, { material: withMaterial = false } = {}) {
  const { db } = useSolidDatabase()
  const { session } = useSession()
  const webId = session.info.webId
  const [material, setMaterial] = useState<DecisionMaterial | null>(null)
  const [review, setReview] = useState<DecisionReview | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setMaterial(null)
    setReview(null)
    setFailed(false)
    if (!db || !iri || !withMaterial) return undefined
    let current = true
    void (async () => {
      const rows = await db.select().from(evidenceResource).where(eq(evidenceResource.about, iri)).execute() as EvidenceRow[]
      if (!current) return
      setReview(latestDecisionReview(rows, EvidenceKind.USER_VALIDATION))
      const source = rows.find((row) => row.evidenceKind === EvidenceKind.DECISION_MATERIAL)?.source
      const response = source ? await session.fetch(source, { headers: { Accept: 'application/json' } }) : null
      const found = response?.ok ? readDecisionMaterial(await response.json()) : null
      if (current) setMaterial(found)
      // Requests from older workers have none; the page then simply does without.
    })().catch(() => undefined)
    return () => { current = false }
  }, [db, iri, session, withMaterial])

  const save = useCallback(async (action: () => Promise<void>) => {
    setSaving(true)
    setFailed(false)
    try {
      await action()
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }, [])

  /** Says whether the assistant decided well. What was already done stays done. */
  const saveReview = useCallback((outcome: DecisionReviewOutcome, why?: string) => save(async () => {
    if (!db || !iri || !webId) throw new Error('空间还没准备好')
    const createdAt = new Date()
    const values = {
      id: evidenceResource.buildId({ id: `review_${crypto.randomUUID()}`, createdAt }),
      evidenceKind: EvidenceKind.USER_VALIDATION, about: iri, actor: webId, outcome, createdAt, ...(why ? { summary: why } : {}),
    }
    assertInsertValuesBelongToCurrentPod(db, values)
    await db.insert(evidenceResource).values(values as never).execute()
    setReview({ outcome, why: why ?? null })
  }), [db, iri, save, webId])

  /** Why the person decided as they did. */
  const saveReason = useCallback((reason: string) => save(async () => {
    if (!db || !iri) throw new Error('空间还没准备好')
    await updateExactRecord(db, approvalResource as never, iri, { reason })
    refreshInboxRequests()
  }), [db, iri, save])

  return { material, review, reason: approval.reason ?? null, saving, failed, saveReview, saveReason }
}
