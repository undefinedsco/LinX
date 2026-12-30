import type {
  ApprovalRow,
  AuditRow,
  InboxNotificationRow,
  InputRequestRow,
} from '@undefineds.co/models'
import type { AgentSignIn } from './agent-sign-in'
import type { AutoJudgePhase } from './auto-judge-view'
import type { DecisionVerdict } from './assistant-decision'

export type InboxItemKind = 'approval' | 'input_request' | 'audit'
export type InboxItemCategory = 'approval' | 'input_request' | 'auth_required' | 'audit'

export interface InboxItem {
  id: string
  kind: InboxItemKind
  category: InboxItemCategory
  title: string
  description: string
  timestamp: string
  status?: string
  /** Auto-judge phase of an approval; null/undefined when LinX never judged it. */
  autoPhase?: AutoJudgePhase | null
  /** The assistant is judging a worker's request, or counting down to its decision. */
  assistantHandling?: boolean
  approval?: ApprovalRow
  inputRequest?: InputRequestRow
  audit?: AuditRow
  notification?: InboxNotificationRow
  chatId?: string | null
  threadId?: string | null
  thread?: string | null
  about?: string | null
  approvalId?: string | null
  authUrl?: string | null
  authMethod?: string | null
  authMessage?: string | null
  /** Set when a device asks to sign an agent in again; `kind` is then `approval`. */
  signIn?: AgentSignIn | null
}

export interface InboxListItemView {
  id: string
  title: string
  description: string
  formattedTime: string
  kind: InboxItemKind
  category: InboxItemCategory
  status?: string
  approvalTarget?: string | null
  /** "LinX 替你批准" for requests LinX approved after the wait. */
  autoApproved?: boolean
  /** A worker's request: its description already says where it stands. */
  assistant?: boolean
  /** Set on a worker's request that was decided: the seal shown at the right. */
  stamp?: { verdict: DecisionVerdict; assistantName: string | null } | null
  /** Pending but past its expiry (W7b): shown as 已过期. */
  expired?: boolean
}

/** A request LinX is waiting to approve ("LinX 会自动通过"). */
export interface InboxAutoWaitingView {
  id: string
  title: string
  detail: string
  /** "9 分钟后" */
  remainingLabel: string
  /** "把握高" */
  confidenceLabel: string
  /** Where it stands, for a request the computer counts down; it is decided in the detail. */
  assistantLine?: string
}
