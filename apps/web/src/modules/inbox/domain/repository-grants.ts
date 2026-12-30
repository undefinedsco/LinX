import { WorkerAction } from '@undefineds.co/models'
import { readGrantAgent } from './grant-agent'

/**
 * 仓库授权: what the person lets the AI on their computer do inside a registered
 * repository without asking each time.
 *
 * The three operations are `grantResource` rows whose `target` is the
 * repository resource and whose `action` is a `WorkerAction` from
 * `@undefineds.co/models`. The runtime (xpod `WorkerPodGrants`) only skips the
 * question for a row that satisfies every condition below, so this file writes
 * exactly such rows and reads the same way: a row that fails a condition is
 * never shown as "已允许".
 */
export type RepositoryOperationKey = 'read' | 'edit' | 'test'
export type RepositoryRisk = 'low' | 'medium' | 'high'

export interface RepositoryOperation {
  key: RepositoryOperationKey
  /** `grantResource.action` */
  action: string
  /** The risk the operation carries; written as the grant's `riskCeiling`. */
  risk: RepositoryRisk
  label: string
  /** What stops being asked once it is on. */
  effect: string
}

export const REPOSITORY_OPERATIONS: readonly RepositoryOperation[] = [
  { key: 'read', action: WorkerAction.READ, risk: 'low', label: '读取', effect: '在副本里查看文件' },
  { key: 'edit', action: WorkerAction.EDIT, risk: 'medium', label: '编辑', effect: '在副本里修改文件' },
  // Running the project's own tests executes code from the workspace, so it carries the same risk as editing.
  { key: 'test', action: WorkerAction.TEST, risk: 'medium', label: '运行测试', effect: '运行项目自带的测试和类型检查' },
]

const RISK_ORDER: readonly RepositoryRisk[] = ['low', 'medium', 'high']

export const REPOSITORY_GRANT_ALLOW = 'allow'
export const REPOSITORY_GRANT_DENY = 'deny'
export const REPOSITORY_GRANT_HUMAN_ROLE = 'human'

/** The fields of a grant row this view reads; a `GrantRow` satisfies it. */
export interface RepositoryGrantRow {
  id?: string | null
  target?: string | null
  action?: string | null
  effect?: string | null
  decisionBy?: string | null
  decisionRole?: string | null
  riskCeiling?: string | null
  context?: string | null
  revokedAt?: Date | string | null
}

/** Whether the row is about one of the three operations (so it belongs here, not in the judged-by-LinX table). */
export function isRepositoryOperationGrant(row: { action?: string | null }): boolean {
  return REPOSITORY_OPERATIONS.some((operation) => operation.action === row.action)
}

/**
 * What the Pod says about one operation on one repository.
 * - `allowed`: a row the runtime accepts exists; nothing is asked.
 * - `off`: no row speaks about it.
 * - `denied`: an unrevoked `deny` exists; the runtime never skips the question.
 * - `agent-only`: the only allowing rows were given to one named assistant.
 * - `unmatched`: allowing rows exist but fail a runtime condition (decided by someone else, not in person, or a ceiling that is too low).
 */
export type RepositoryGrantStatus = 'allowed' | 'off' | 'denied' | 'agent-only' | 'unmatched'

export interface RepositoryGrantState {
  status: RepositoryGrantStatus
  /** The allowing rows the runtime accepts: the ones turning it off must revoke. */
  active: RepositoryGrantRow[]
}

function isRevoked(row: RepositoryGrantRow): boolean {
  return row.revokedAt !== null && row.revokedAt !== undefined && row.revokedAt !== ''
}

function withinCeiling(ceiling: string | null | undefined, risk: RepositoryRisk): boolean {
  if (ceiling === null || ceiling === undefined || ceiling === '') return true
  const allowed = RISK_ORDER.indexOf(ceiling as RepositoryRisk)
  return allowed >= 0 && allowed >= RISK_ORDER.indexOf(risk)
}

/** Mirrors the runtime's matching: exact target, unrevoked, human decision by the owner, general (no named assistant), enough ceiling. */
export function evaluateRepositoryGrant(
  rows: readonly RepositoryGrantRow[],
  input: { repositoryIri: string; operation: RepositoryOperation; ownerWebId: string },
): RepositoryGrantState {
  const { repositoryIri, operation, ownerWebId } = input
  const named = rows.filter((row) => !isRevoked(row) && row.action === operation.action && row.target === repositoryIri)
  if (named.some((row) => row.effect === REPOSITORY_GRANT_DENY)) return { status: 'denied', active: [] }
  const allowing = named.filter((row) => row.effect === REPOSITORY_GRANT_ALLOW)
  const active = allowing.filter((row) => !readGrantAgent(row)
    && row.decisionBy === ownerWebId
    && row.decisionRole === REPOSITORY_GRANT_HUMAN_ROLE
    && withinCeiling(row.riskCeiling, operation.risk))
  if (active.length > 0) return { status: 'allowed', active }
  if (allowing.length === 0) return { status: 'off', active: [] }
  return { status: allowing.every((row) => readGrantAgent(row)) ? 'agent-only' : 'unmatched', active: [] }
}

/** The row to write when the person turns an operation on. */
export function buildRepositoryGrant(input: {
  id: string
  repositoryIri: string
  repositoryTitle: string
  operation: RepositoryOperation
  ownerWebId: string
  now: Date
}) {
  const { id, repositoryIri, repositoryTitle, operation, ownerWebId, now } = input
  return {
    id,
    target: repositoryIri,
    action: operation.action,
    effect: REPOSITORY_GRANT_ALLOW,
    title: `${operation.label} · ${repositoryTitle}`,
    riskCeiling: operation.risk,
    decisionBy: ownerWebId,
    decisionRole: REPOSITORY_GRANT_HUMAN_ROLE,
    onBehalfOf: ownerWebId,
    createdAt: now,
  }
}

export const REPOSITORY_STATUS_NOTE: Record<Exclude<RepositoryGrantStatus, 'allowed' | 'off'>, string> = {
  denied: '你设成了不允许，仍会询问',
  'agent-only': '只授权给了某个助手，仍会询问',
  unmatched: '已有的授权不符合条件，仍会询问',
}
