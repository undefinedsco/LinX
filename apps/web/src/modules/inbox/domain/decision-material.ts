import type { ApprovalRow } from '@undefineds.co/models'
import { decidedByAssistant, decisionVerdict, readAssistantDecision } from './assistant-decision'

/**
 * What a worker's request was decided on, as the computer kept it
 * (`DecisionMaterial` in xpod, `docs/decision-material-and-precedents.md`).
 */
export interface DecisionMaterial {
  command: string | null
  files: string[]
  changes: { path: string | null; text: string }[]
  /** The worker's own words, which nobody checked. */
  claim: string | null
  redacted: boolean
  truncated: boolean
}

export type DecisionReviewOutcome = 'upheld' | 'overturned'
export interface DecisionReview { outcome: DecisionReviewOutcome; why: string | null }

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
const list = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.map(record) : []
const text = (value: unknown): string | null => typeof value === 'string' && value ? value : null

export function readDecisionMaterial(value: unknown): DecisionMaterial | null {
  const material = record(value)
  if (material.v !== 1) return null
  const request = record(material.request)
  const command = record(request.command)
  const changes = list(request.changes)
  return {
    command: text(command.line),
    files: list(request.files).flatMap((file) => text(file.path) ?? []),
    changes: changes.flatMap((change) => {
      const body = text(change.diff) ?? text(change.text)
      return body ? [{ path: text(change.path), text: body }] : []
    }),
    claim: text(material.claim),
    redacted: material.redacted === true,
    truncated: Boolean(command.truncated || request.filesTruncated || request.changesTruncated || changes.some((change) => change.truncated)),
  }
}

/** The person decided otherwise than the assistant would have. Worth a word about why, if they like. */
export function isDisagreement(approval: ApprovalRow): boolean {
  const verdict = decisionVerdict(approval)
  const lean = readAssistantDecision(approval)?.lean
  return Boolean(verdict && lean && lean !== verdict && !decidedByAssistant(approval))
}

interface EvidenceLike { evidenceKind?: string | null; outcome?: string | null; summary?: string | null; createdAt?: string | Date | null }

/** Reviews are only ever added, so the last one counts. */
export function latestDecisionReview(rows: readonly EvidenceLike[], kind: string): DecisionReview | null {
  const at = (row: EvidenceLike) => new Date(String(row.createdAt ?? '')).getTime() || 0
  const [last] = rows
    .filter((row) => row.evidenceKind === kind && (row.outcome === 'upheld' || row.outcome === 'overturned'))
    .sort((a, b) => at(b) - at(a))
  return last ? { outcome: last.outcome as DecisionReviewOutcome, why: text(last.summary) } : null
}
