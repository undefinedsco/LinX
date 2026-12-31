/**
 * `pending` and `done` are the two views people switch between; `audit` is the
 * activity log reached from the bottom of the list. `all` is for data callers.
 */
export type InboxFilter = 'all' | 'pending' | 'done' | 'audit' | 'review'

export interface ActionableInboxItemLike {
  kind: 'approval' | 'input_request' | 'audit'
  category: 'approval' | 'input_request' | 'auth_required' | 'audit'
  status?: string
  /** Auto-judge phase of an approval (`waiting` / `due` / `auto-approved` …). */
  autoPhase?: string | null
  /** The assistant is judging a worker's request, or counting down to its decision. */
  assistantHandling?: boolean
}

/** LinX is waiting to approve it ("LinX 会自动通过"): not the person's to-do. */
export function isAutoWaitingInboxItem(item: ActionableInboxItemLike): boolean {
  if (item.assistantHandling) return true
  return item.kind === 'approval' && item.status === 'pending' && (item.autoPhase === 'waiting' || item.autoPhase === 'due')
}

/** Approved by LinX on the person's behalf ("LinX 自动通过的"). */
export function isAutoApprovedInboxItem(item: ActionableInboxItemLike): boolean {
  return item.kind === 'approval' && item.autoPhase === 'auto-approved'
}

export function isActionableInboxItem(item: ActionableInboxItemLike): boolean {
  if (isAutoWaitingInboxItem(item)) return false
  if (item.category === 'auth_required') {
    // A sign-in carried by an approval can also be given up, expire or be replaced.
    return item.kind === 'approval' ? item.status === 'pending' : item.status !== 'resolved'
  }
  if (item.kind === 'input_request') {
    return item.status === 'pending' || item.status === 'handling'
  }
  return item.kind === 'approval' && item.status === 'pending'
}

export function filterInboxItems<T extends ActionableInboxItemLike>(items: T[], filter: InboxFilter): T[] {
  switch (filter) {
    case 'pending':
      return items.filter(isActionableInboxItem)
    case 'done':
      // Login requests are stored as audit rows, but once handled they are still "done" work.
      return items.filter((item) => (
        (item.kind !== 'audit' || item.category === 'auth_required')
        && !isActionableInboxItem(item)
        && !isAutoWaitingInboxItem(item)
      ))
    case 'review':
      return items.filter(isAutoApprovedInboxItem)
    case 'audit':
      return items.filter((item) => item.kind === 'audit')
    default:
      return items
  }
}

export function countActionableInboxItems<T extends ActionableInboxItemLike>(items: T[]): number {
  return items.filter(isActionableInboxItem).length
}

export function countAutoWaitingInboxItems<T extends ActionableInboxItemLike>(items: T[]): number {
  return items.filter(isAutoWaitingInboxItem).length
}

/** Requests whose title, description or question contains every word; the activity log is searched in its own view. */
export function searchInboxItems<T extends ActionableInboxItemLike & { title: string; description: string; approval?: { context?: string | null } }>(items: T[], query: string): T[] {
  const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  return items.filter((item) => {
    if (item.kind === 'audit' && item.category !== 'auth_required') return false
    const text = `${item.title} ${item.description} ${readableContext(item.approval?.context)}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

/** The plain-language parts of a worker's request, not its raw record. */
function readableContext(context: string | null | undefined): string {
  if (!context) return ''
  try {
    const state = (JSON.parse(context) as { assistantDecision?: Record<string, unknown> } | null)?.assistantDecision
    return ['why', 'action', 'kindLabel', 'reason'].map((key) => state?.[key]).filter((value) => typeof value === 'string').join(' ')
  } catch {
    return ''
  }
}
