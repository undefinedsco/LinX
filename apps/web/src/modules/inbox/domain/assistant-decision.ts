import type { ApprovalRow } from '@undefineds.co/models'
import { withAssistantName } from '@/lib/assistant-name'

/**
 * What a worker on the person's computer stopped to ask, and what the
 * assistant thinks of it. The computer judges, counts down and decides
 * (`DelegatedApproval` in xpod); LinX shows it and lets the person step in.
 * The contract is in xpod `docs/worker-workspace-and-permissions.md` §3.3.
 */
export type AssistantDecisionPhase = 'judging' | 'switching' | 'down' | 'counting' | 'asking' | 'decided'
export type AssistantDecisionProblem = 'sign-in' | 'quota' | 'unreachable' | 'unusable-answer'
export type DecisionVerdict = 'approved' | 'rejected'
export type DecisionConfidence = 'high' | 'medium' | 'low'

export interface AssistantDecisionState {
  phase: AssistantDecisionPhase
  problem?: AssistantDecisionProblem
  question?: string
  why?: string
  action?: string
  kind?: string
  kindLabel?: string
  lean?: DecisionVerdict
  confidence?: DecisionConfidence
  reason?: string
  switched?: boolean
  takenBack?: boolean
  how?: 'waited' | 'handed-over'
}

const PHASES: readonly string[] = ['judging', 'switching', 'down', 'counting', 'asking', 'decided']
const LEASE_OWNER = 'linx:auto-judge'
const KIND_ACTION_PREFIX = 'urn:xpod:decision-kind:'

/** With the request on screen, a medium-confidence decision waits this long instead of the full wait. */
export const ATTENDED_WAIT_MS = 60_000

export const VERDICT_LABEL: Record<DecisionVerdict, string> = { approved: '同意', rejected: '不同意' }
export const DECISION_CONFIDENCE_LABEL: Record<DecisionConfidence, string> = { high: '把握高', medium: '把握中', low: '把握低' }

const PROBLEM_NOTE: Record<AssistantDecisionProblem, string> = {
  'sign-in': '模型连接的登录失效了，请到 设置 › 模型连接 重新登录。',
  quota: '模型额度用完了，请到 设置 › 模型连接 换一个或充值。',
  unreachable: '所有模型都连不上，请到 设置 › 模型连接 看一下。',
  'unusable-answer': '模型的回答看不懂，请到 设置 › 模型连接 换一个试试。',
}

type DecisionApproval = Pick<ApprovalRow, 'context' | 'status'> & Partial<Pick<ApprovalRow, 'leaseOwner' | 'leaseExpiresAt' | 'decisionRole'>>

/** Null when no worker's request is judged by the assistant here (older workers, and requests from chats). */
export function readAssistantDecision(approval: Pick<ApprovalRow, 'context'> | null | undefined): AssistantDecisionState | null {
  if (!approval?.context) return null
  try {
    const state = (JSON.parse(approval.context) as { assistantDecision?: AssistantDecisionState } | null)?.assistantDecision
    return state && typeof state === 'object' && PHASES.includes(state.phase) ? state : null
  } catch {
    return null
  }
}

export function isPendingDecision(approval: Pick<ApprovalRow, 'status'>): boolean {
  return approval.status === 'pending' || approval.status === 'handling'
}

/** The assistant is on it, so it is not the person's to-do yet. */
export function isAssistantHandling(approval: DecisionApproval | null | undefined): boolean {
  const state = readAssistantDecision(approval)
  return Boolean(approval && state && isPendingDecision(approval) && ['judging', 'switching', 'counting'].includes(state.phase))
}

export function decidedByAssistant(approval: Partial<Pick<ApprovalRow, 'decisionRole'>>): boolean {
  return approval.decisionRole === 'secretary'
}

export function decisionVerdict(approval: Pick<ApprovalRow, 'status'>): DecisionVerdict | null {
  return approval.status === 'approved' || approval.status === 'rejected' ? approval.status : null
}

/** Milliseconds until the assistant decides; null when it does not count down. */
export function decisionRemainingMs(approval: DecisionApproval, now: number): number | null {
  if (!isPendingDecision(approval) || readAssistantDecision(approval)?.phase !== 'counting' || approval.leaseOwner !== LEASE_OWNER) return null
  const at = new Date(String(approval.leaseExpiresAt ?? '')).getTime()
  return Number.isFinite(at) ? Math.max(0, at - now) : null
}

export function formatDecisionCountdown(ms: number): string {
  const seconds = Math.ceil(ms / 1_000)
  if (seconds <= 0) return '马上'
  return seconds <= 90 ? `${seconds} 秒` : `${Math.ceil(seconds / 60)} 分钟`
}

/** One line about where the request stands. */
export function describeAssistantState(approval: DecisionApproval, name: string, now: number): string {
  const state = readAssistantDecision(approval)
  if (!state) return ''
  const lean = state.lean ? VERDICT_LABEL[state.lean] : ''
  const verdict = decisionVerdict(approval)
  if (verdict) return decidedByAssistant(approval) ? state.reason ?? '' : describeOwnDecision(state, verdict, name)
  if (!isPendingDecision(approval)) return '没有等到决定，任务已经结束'
  switch (state.phase) {
    case 'judging': return withAssistantName('{名}正在看', name)
    case 'switching': return '原来的模型没有回应，正在换一个继续判'
    case 'down': return PROBLEM_NOTE[state.problem ?? 'unreachable'] ?? PROBLEM_NOTE.unreachable
    case 'counting': {
      const left = decisionRemainingMs(approval, now)
      return `倾向${lean}${left === null ? '' : ` · ${left <= 0 ? '马上定' : `还有 ${formatDecisionCountdown(left)}`}`}`
    }
    default: return state.takenBack ? '你说过这类要问你' : withAssistantName(`{名}拿不准，偏向${lean}`, name)
  }
}

function describeOwnDecision(state: AssistantDecisionState, verdict: DecisionVerdict, name: string): string {
  if (state.takenBack) return '这类只问你'
  if (!state.lean) return ''
  return withAssistantName(`{名}${state.lean === verdict ? '也' : '原本'}倾向${VERDICT_LABEL[state.lean]}`, name)
}

/** What happened, in order, for the detail page. */
export function decisionSteps(approval: DecisionApproval, name: string): string[] {
  const state = readAssistantDecision(approval)
  if (!state) return []
  const verdict = decisionVerdict(approval)
  const mine = verdict !== null && !decidedByAssistant(approval)
  return [
    '电脑上的 AI 停下来问',
    ...(state.switched ? [withAssistantName('原来的模型没有回应，{名}换了一个继续判', name)] : []),
    ...(state.lean ? [withAssistantName(`{名}判断：${VERDICT_LABEL[state.lean]}${state.confidence ? `，${DECISION_CONFIDENCE_LABEL[state.confidence]}` : ''}。${state.reason ?? ''}`, name)] : []),
    ...(state.takenBack ? [`你说过“${state.kindLabel ?? '这类'}”要问你，所以没有替你定`] : []),
    ...(mine ? [`你定了：${VERDICT_LABEL[verdict]}`] : []),
    ...(verdict && !mine ? [state.how === 'handed-over' ? withAssistantName('你点了让{名}定', name) : '倒数结束，你没有插手'] : []),
    ...(verdict ? [verdict === 'approved' ? '电脑上的 AI 照着继续做' : '电脑上的 AI 换别的办法'] : []),
  ]
}

export interface TakenBackGrant {
  id?: string | null
  action?: string | null
  effect?: string | null
  revokedAt?: string | Date | null
  title?: string | null
}

export function decisionKindAction(kind: string): string {
  return KIND_ACTION_PREFIX + kind
}

/** Kinds the person took back: an unrevoked `deny` for the kind. */
export function takenBackGrants<T extends TakenBackGrant>(grants: readonly T[]): T[] {
  return grants.filter((grant) => grant.effect === 'deny' && !grant.revokedAt && Boolean(grant.action?.startsWith(KIND_ACTION_PREFIX)))
}
