import { useEffect, useMemo, useState } from 'react'
import { useInboxReadState } from './query-state'
import { useSession } from '@/providers/solid-session-context'
import { useLiveQuery } from '@tanstack/react-db'
import { useMutation } from '@tanstack/react-query'
import {
  approvalResource,
  auditResource,
  grantResource,
  extractApprovalIdFromApprovalRef,
  extractAuditIdFromAuditRef,
  extractChatThreadRef,
  extractInputRequestIdFromInputRequestRef,
  extractRuntimeSessionId as extractRuntimeSessionIdFromRef,
  inboxNotificationResource,
  inputRequestResource,
  repositoryResource,
  type ApprovalInsert,
  type ApprovalRow,
  type AuditInsert,
  type AuditRow,
  type GrantInsert,
  type GrantRow,
  type InboxNotificationInsert,
  type InboxNotificationRow,
  type InputRequestInsert,
  type InputRequestRow,
  type RepositoryInsert,
  type RepositoryRow,
  type SolidDatabase,
} from '@undefineds.co/models'
import { updateExactRecord } from '@/lib/data/exact-records'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { assertInsertValuesBelongToCurrentPod, assertUpdateValuesBelongToCurrentPod } from '@/lib/data/pod-write-guard'
import { createPodCollection } from '@/lib/data/pod-collection'
import { queryClient } from '@/providers/query-provider'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import type { InboxFilter } from '../domain/utils'
import { countActionableInboxItems, countAutoWaitingInboxItems, filterInboxItems, isAutoApprovedInboxItem } from '../domain/utils'
import { buildAuditPresentation, createResolvedAuthTimestampsIndex } from '../domain/presentation'
import {
  AUTO_JUDGE_AUDIT_ACTION,
  AUTO_JUDGE_POLICY_VERSION,
  buildAutoJudgeApprovePatch,
  buildAutoJudgeReviewedPatch,
  buildAutoJudgeTakeOverPatch,
  assessAutoJudgeConfidence,
  buildAutoJudgeReturnedPatch,
  buildAutoJudgeWaitingPatch,
  encodeAutoJudgeGrantTags,
  isAutoJudgeDue,
  needsAutoJudgePlan,
  planAutoJudge,
  toAutoJudgeGrant,
  type AutoJudgeWindows,
} from '@linx/agent-runtime/auto-judge'
import { grantAppliesToAgent, writeGrantAgentContext } from '../domain/grant-agent'
import { buildRepositoryGrant, REPOSITORY_OPERATIONS, type RepositoryOperationKey } from '../domain/repository-grants'
import { grantShapeForApproval, isFileEditApproval, isGrantableApproval, proposalResourceOfApproval, readProposalFileTarget } from '../domain/grant-shape'
import { describeSignInStatus, isAgentSignInAction, readAgentSignIn, signInExpiry, signInStatus } from '../domain/agent-sign-in'
import { DEVICE_PERMISSION_NOTICE, devicePermissionTitle, isDevicePermission } from '../domain/device-permission'
import { approvalAutoPhase } from '../domain/auto-judge-view'
import { isRequestExpired } from '../domain/request-state'
import type { InboxItem, InboxItemCategory, InboxItemKind } from '../domain/inbox-item'

export type { InboxItem, InboxItemCategory, InboxItemKind }

let dbGetter: (() => SolidDatabase | null) | null = null

/** Re-reads approvals and input requests from the Pod (used when a request is opened). */
export function refreshInboxRequests() {
  void queryClient.invalidateQueries({ queryKey: ['inbox', 'approvals'] })
  void queryClient.invalidateQueries({ queryKey: ['inbox', 'inputRequests'] })
}

export function setInboxDatabaseGetter(getter: () => SolidDatabase | null) {
  const previous = getDb()
  dbGetter = getter
  if (previous === getDb()) return
  // Cancel before clearing so a superseded fetch cannot restore the old cache.
  // No new reads here: chat/auth boots keep their existing lazy-read contract.
  void queryClient.cancelQueries({ queryKey: ['inbox'] })
  for (const collection of [approvalCollection, auditCollection, grantCollection, repositoryCollection, inboxNotificationCollection, inputRequestCollection]) {
    if (collection.isReady()) {
      const keys = Array.from(collection.keys())
      if (keys.length) collection.utils.writeDelete(keys)
    }
  }
}

export function isInboxDatabaseCurrent(db: SolidDatabase | null): boolean {
  return db !== null && db === getDb()
}

function getDb(): SolidDatabase | null {
  return dbGetter?.() ?? null
}

export const approvalCollection = createPodCollection<typeof approvalResource, ApprovalRow, ApprovalInsert>({
  resource: approvalResource,
  queryKey: ['inbox', 'approvals'],
  queryClient,
  getDb,
  orderBy: { column: 'createdAt', direction: 'desc' },
  window: {
    limit: 100,
    orderBy: [{ column: 'createdAt', direction: 'desc' }],
    maxResidentPages: 3,
  },
  getKey: (item) => {
    if (!item.id) throw new Error('Approval record is missing id')
    return item.id
  },
})

export const auditCollection = createPodCollection<typeof auditResource, AuditRow, AuditInsert>({
  resource: auditResource,
  queryKey: ['inbox', 'audit'],
  queryClient,
  getDb,
  orderBy: { column: 'createdAt', direction: 'desc' },
  window: {
    limit: 100,
    orderBy: [{ column: 'createdAt', direction: 'desc' }],
    maxResidentPages: 3,
  },
  getKey: (item) => {
    if (!item.id) throw new Error('Audit record is missing id')
    return item.id
  },
})

/** Grants (/settings/autonomy/grants/): what LinX may decide for the person. */
export const grantCollection = createPodCollection<typeof grantResource, GrantRow, GrantInsert>({
  resource: grantResource,
  queryKey: ['inbox', 'grants'],
  queryClient,
  getDb,
  orderBy: { column: 'createdAt', direction: 'desc' },
  window: {
    limit: 100,
    orderBy: [{ column: 'createdAt', direction: 'desc' }],
    maxResidentPages: 3,
  },
  getKey: (item) => {
    if (!item.id) throw new Error('Grant record is missing id')
    return item.id
  },
})

/** Repositories the person registered with `xpod worker repo add` (/.data/repositories/); read-only here. */
export const repositoryCollection = createPodCollection<typeof repositoryResource, RepositoryRow, RepositoryInsert>({
  resource: repositoryResource,
  queryKey: ['inbox', 'repositories'],
  queryClient,
  getDb,
  orderBy: { column: 'createdAt', direction: 'desc' },
  window: {
    limit: 100,
    orderBy: [{ column: 'createdAt', direction: 'desc' }],
    maxResidentPages: 3,
  },
  getKey: (item) => {
    if (!item.id) throw new Error('Repository record is missing id')
    return item.id
  },
})

export const inboxNotificationCollection = createPodCollection<typeof inboxNotificationResource, InboxNotificationRow, InboxNotificationInsert>({
  resource: inboxNotificationResource,
  queryKey: ['inbox', 'notifications'],
  queryClient,
  getDb,
  orderBy: { column: 'createdAt', direction: 'desc' },
  window: {
    limit: 100,
    orderBy: [{ column: 'createdAt', direction: 'desc' }],
    maxResidentPages: 3,
  },
  getKey: (item) => {
    if (!item.id) throw new Error('Inbox notification record is missing id')
    return item.id
  },
})

export const inputRequestCollection = createPodCollection<typeof inputRequestResource, InputRequestRow, InputRequestInsert>({
  resource: inputRequestResource,
  queryKey: ['inbox', 'inputRequests'],
  queryClient,
  getDb,
  orderBy: { column: 'createdAt', direction: 'desc' },
  window: {
    limit: 100,
    orderBy: [{ column: 'createdAt', direction: 'desc' }],
    maxResidentPages: 3,
  },
  getKey: (item) => {
    if (!item.id) throw new Error('InputRequest record is missing id')
    return item.id
  },
})

export function initializeInboxCollections(db: SolidDatabase | null) {
  setInboxDatabaseGetter(() => db)
}

export function useInboxInit() {
  const { db } = useSolidDatabase()
  return { db, isReady: !!db }
}

function formatTimestamp(value: unknown): number {
  if (!value) return 0
  const time = new Date(String(value)).getTime()
  return Number.isFinite(time) ? time : 0
}

function resolveApprovalIri(db: SolidDatabase, approval: ApprovalRow): string {
  if (!approval.id) {
    throw new Error('Approval row is missing id.')
  }
  return db.resolveRowIri(approvalResource as any, {
    id: approval.id,
    createdAt: approval.createdAt ?? new Date(),
  } as any)
}

function findLinkedApproval(approvals: ApprovalRow[], audit: AuditRow): ApprovalRow | null {
  if (!audit.approval) return null
  const approvalId = extractApprovalIdFromApprovalRef(audit.approval)
  return approvalId
    ? approvals.find((item) => item.id === approvalId) ?? null
    : null
}

export function findLatestApprovalByTarget(approvals: ApprovalRow[], target: string | null | undefined): ApprovalRow | null {
  const normalizedTarget = target?.trim()
  if (!normalizedTarget) return null
  return approvals
    .filter((approval) => approval.target === normalizedTarget)
    .sort((a, b) => formatTimestamp(b.resolvedAt ?? b.createdAt) - formatTimestamp(a.resolvedAt ?? a.createdAt))[0] ?? null
}

async function updateApprovalByIri(
  db: SolidDatabase,
  approval: ApprovalRow,
  patch: Record<string, unknown>,
): Promise<void> {
  assertUpdateValuesBelongToCurrentPod(db, approval)
  await updateExactRecord(db, approvalResource as any, resolveApprovalIri(db, approval), patch)
}

async function updateResolvedApproval(
  db: SolidDatabase,
  approval: ApprovalRow,
  patch: Record<string, unknown>,
): Promise<void> {
  if (!approval.id) {
    throw new Error('Approval row is missing id.')
  }
  if (approvalCollection.state.has(approval.id)) {
    const tx = approvalCollection.update(approval.id, (draft: ApprovalRow) => {
      Object.assign(draft, patch)
    })
    await tx.isPersisted.promise
    return
  }
  await updateApprovalByIri(db, approval, patch)
}

function resolveInputRequestIri(db: SolidDatabase, inputRequest: InputRequestRow): string {
  if (!inputRequest.id) {
    throw new Error('InputRequest row is missing id.')
  }
  return db.resolveRowIri(inputRequestResource as any, {
    id: inputRequest.id,
    createdAt: inputRequest.createdAt ?? new Date(),
  } as any)
}

async function updateResolvedInputRequest(
  db: SolidDatabase,
  inputRequest: InputRequestRow,
  patch: Record<string, unknown>,
): Promise<void> {
  if (!inputRequest.id) {
    throw new Error('InputRequest row is missing id.')
  }
  if (inputRequestCollection.state.has(inputRequest.id)) {
    const tx = inputRequestCollection.update(inputRequest.id, (draft: InputRequestRow) => {
      Object.assign(draft, patch)
    })
    await tx.isPersisted.promise
    return
  }
  assertUpdateValuesBelongToCurrentPod(db, inputRequest)
  await updateExactRecord(db, inputRequestResource as any, resolveInputRequestIri(db, inputRequest), patch)
}

function resolveGrantIri(db: SolidDatabase, grant: GrantRow): string {
  if (!grant.id) throw new Error('Grant row is missing id.')
  return db.resolveRowIri(grantResource as any, {
    id: grant.id,
    createdAt: grant.createdAt ?? new Date(),
  } as any)
}

function readAutoJudgeGrantId(approval: ApprovalRow): string | null {
  try {
    const parsed = JSON.parse(approval.context ?? '') as { linxAutoJudge?: { grantId?: unknown } }
    const grantId = parsed?.linxAutoJudge?.grantId
    return typeof grantId === 'string' ? grantId : null
  } catch {
    return null
  }
}

function makeAuditUri(db: SolidDatabase, auditId: string, createdAt: Date | string | number = new Date()): string {
  const podBaseUrl = resolveCurrentPodBaseUrl(db)
  if (!podBaseUrl) {
    throw new Error('Cannot build audit resource IRI without a current SP Pod URL.')
  }
  return auditResource.buildIri(podBaseUrl, { id: auditId, createdAt } as any)
}

function extractApprovalRuntimeThreadId(approval: ApprovalRow): string | null {
  return extractChatThreadRef(approval.thread || approval.target).threadId
}

export function buildRuntimeToolResponse(decision: 'approved' | 'rejected', reason?: string): string {
  return JSON.stringify({
    decision,
    reason: reason?.trim() || null,
    source: 'linx-inbox',
  })
}

function buildApprovalDescription(approval: ApprovalRow): string {
  if (approval.status === 'pending' && isDevicePermission(approval.action)) return DEVICE_PERMISSION_NOTICE
  if (approval.status === 'approved') return `已批准 · ${approval.risk} 风险`
  if (approval.status === 'rejected') return `已拒绝 · ${approval.risk} 风险`
  return `等待授权 · ${approval.risk} 风险`
}

function extractApprovalChatThreadRef(approval: ApprovalRow): { chatId: string | null; threadId: string | null } {
  const threadRef = extractChatThreadRef(approval.thread || approval.target)
  const chatRef = extractChatThreadRef(approval.chat)

  return {
    chatId: threadRef.chatId ?? chatRef.chatId,
    threadId: threadRef.threadId,
  }
}

function extractInputRequestChatThreadRef(inputRequest: InputRequestRow): { chatId: string | null; threadId: string | null } {
  const threadRef = extractChatThreadRef(inputRequest.thread || inputRequest.run || inputRequest.task)
  const chatRef = extractChatThreadRef(inputRequest.chat)

  return {
    chatId: threadRef.chatId ?? chatRef.chatId,
    threadId: threadRef.threadId,
  }
}

function buildInputRequestDescription(inputRequest: InputRequestRow): string {
  if (inputRequest.status === 'resolved') return '已回答'
  if (inputRequest.status === 'expired') return '已过期'
  if (inputRequest.status === 'cancelled') return '已取消'
  if (inputRequest.status === 'handling') return '正在处理'
  return '等待输入'
}

function buildApprovalItem(approval: ApprovalRow, approvals: ApprovalRow[], now: number): InboxItem {
  const threadRef = extractApprovalChatThreadRef(approval)
  const item: InboxItem = {
    id: `approval:${approval.id}`,
    kind: 'approval',
    category: 'approval',
    title: devicePermissionTitle(approval.action) ?? approval.toolName,
    description: buildApprovalDescription(approval),
    timestamp: String(approval.resolvedAt ?? approval.createdAt ?? ''),
    status: approval.status,
    autoPhase: approvalAutoPhase(approval),
    approval,
    chatId: threadRef.chatId,
    threadId: threadRef.threadId,
    thread: approval.thread || approval.target,
    about: approval.target,
    approvalId: approval.id,
  }
  const signIn = readAgentSignIn(approval)
  // The device stops waiting at the deadline and need not come back to say so.
  if (!signIn) return isRequestExpired(approval, new Date(now)) ? { ...item, status: 'expired' } : item
  const status = signInStatus(approval, approvals, now)
  return {
    ...item,
    category: 'auth_required',
    title: `重新登录 ${signIn.agentName}`,
    description: describeSignInStatus(status) ?? (signIn.request?.message || '登录后任务会继续'),
    status,
    autoPhase: null,
    signIn,
  }
}

export function buildInboxItems(
  notifications: InboxNotificationRow[],
  approvals: ApprovalRow[],
  inputRequests: InputRequestRow[],
  audits: AuditRow[],
  now: number = Date.now(),
): InboxItem[] {
  const approvalById = new Map(approvals.map((item) => [item.id, item]))
  const inputRequestById = new Map(inputRequests.map((item) => [item.id, item]))
  const auditById = new Map(audits.map((item) => [item.id, item]))
  const resolvedAuthTimestampsByKey = createResolvedAuthTimestampsIndex(audits)
  const seen = new Set<string>()
  const items: InboxItem[] = []

  for (const notification of notifications) {
    const approvalId = extractApprovalIdFromApprovalRef(notification.object)
    const approval = approvalId ? approvalById.get(approvalId) : null
    if (approval) {
      const itemId = `approval:${approval.id}`
      if (seen.has(itemId)) continue
      seen.add(itemId)
      items.push({
        ...buildApprovalItem(approval, approvals, now),
        timestamp: String(notification.createdAt ?? approval.resolvedAt ?? approval.createdAt ?? ''),
        notification,
      })
      continue
    }

    const inputRequestId = extractInputRequestIdFromInputRequestRef(notification.object)
    const inputRequest = inputRequestId ? inputRequestById.get(inputRequestId) : null
    if (inputRequest) {
      const itemId = `input:${inputRequest.id}`
      if (seen.has(itemId)) continue
      seen.add(itemId)
      const threadRef = extractInputRequestChatThreadRef(inputRequest)
      items.push({
        id: itemId,
        kind: 'input_request',
        category: 'input_request',
        title: inputRequest.prompt || '需要输入',
        description: buildInputRequestDescription(inputRequest),
        timestamp: String(notification.createdAt ?? inputRequest.resolvedAt ?? inputRequest.createdAt ?? ''),
        status: inputRequest.status,
        inputRequest,
        notification,
        chatId: threadRef.chatId,
        threadId: threadRef.threadId,
        thread: inputRequest.thread || inputRequest.run || inputRequest.task,
        about: inputRequest.run || inputRequest.task || inputRequest.session,
      })
      continue
    }

    const auditId = extractAuditIdFromAuditRef(notification.object)
    const audit = auditId ? auditById.get(auditId) : null
    if (audit) {
      const itemId = `audit:${audit.id}`
      if (seen.has(itemId)) continue
      seen.add(itemId)
      const linkedApproval = findLinkedApproval(approvals, audit)
      const presentation = buildAuditPresentation(audit, resolvedAuthTimestampsByKey, linkedApproval)
      items.push({
        id: itemId,
        kind: 'audit',
        category: presentation.category,
        title: presentation.title,
        description: presentation.description,
        timestamp: String(notification.createdAt ?? audit.createdAt ?? ''),
        status: presentation.status,
        audit,
        approval: linkedApproval ?? undefined,
        notification,
        chatId: presentation.chatId,
        threadId: presentation.threadId,
        thread: presentation.thread,
        about: presentation.about,
        approvalId: linkedApproval?.id ?? extractApprovalIdFromApprovalRef(audit.approval),
        authUrl: presentation.authUrl,
        authMethod: presentation.authMethod,
        authMessage: presentation.authMessage,
      })
    }
  }

  for (const approval of approvals) {
    const itemId = `approval:${approval.id}`
    if (seen.has(itemId)) continue
    items.push(buildApprovalItem(approval, approvals, now))
  }

  for (const inputRequest of inputRequests) {
    const itemId = `input:${inputRequest.id}`
    if (seen.has(itemId)) continue
    const threadRef = extractInputRequestChatThreadRef(inputRequest)
    items.push({
      id: itemId,
      kind: 'input_request',
      category: 'input_request',
      title: inputRequest.prompt || '需要输入',
      description: buildInputRequestDescription(inputRequest),
      timestamp: String(inputRequest.resolvedAt ?? inputRequest.createdAt ?? ''),
      status: inputRequest.status,
      inputRequest,
      chatId: threadRef.chatId,
      threadId: threadRef.threadId,
      thread: inputRequest.thread || inputRequest.run || inputRequest.task,
      about: inputRequest.run || inputRequest.task || inputRequest.session,
    })
  }

  for (const audit of audits) {
    const itemId = `audit:${audit.id}`
    if (seen.has(itemId)) continue
    const linkedApproval = findLinkedApproval(approvals, audit)
    const presentation = buildAuditPresentation(audit, resolvedAuthTimestampsByKey, linkedApproval)
    items.push({
      id: itemId,
      kind: 'audit',
      category: presentation.category,
      title: presentation.title,
      description: presentation.description,
      timestamp: String(audit.createdAt ?? ''),
      status: presentation.status,
      audit,
      approval: linkedApproval ?? undefined,
      chatId: presentation.chatId,
      threadId: presentation.threadId,
      thread: presentation.thread,
      about: presentation.about,
      approvalId: linkedApproval?.id ?? extractApprovalIdFromApprovalRef(audit.approval),
      authUrl: presentation.authUrl,
      authMethod: presentation.authMethod,
      authMessage: presentation.authMessage,
    })
  }

  return items.sort((a, b) => formatTimestamp(b.timestamp) - formatTimestamp(a.timestamp))
}

export const inboxOps = {
  async subscribeToPod(): Promise<() => void> {
    const db = getDb()
    if (!db) return () => {}
    const unsubscribes = await Promise.all([
      approvalCollection.subscribeToPod(db),
      auditCollection.subscribeToPod(db),
      grantCollection.subscribeToPod(db),
      inboxNotificationCollection.subscribeToPod(db),
      inputRequestCollection.subscribeToPod(db),
    ])
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe()
    }
  },

  async readApprovals() {
    return approvalCollection.fetch()
  },
  async resolveApproval(input: {
    approval: ApprovalRow
    decision: 'approved' | 'rejected'
    actorWebId: string
    reason?: string
  }) {
    const db = getDb()
    if (!db) {
      throw new Error('Database not connected')
    }

    const now = new Date()
    const auditId = crypto.randomUUID()
    const auditUri = makeAuditUri(db, auditId, now)

    const { filesProposalApplicationCollection } = await import('@/modules/files/data/proposal/proposal-application-collection')
    await filesProposalApplicationCollection.applyApprovalDecision({
      db,
      approval: input.approval,
      decision: input.decision,
    })

    await updateResolvedApproval(db, input.approval, {
      status: input.decision,
      decisionBy: input.actorWebId,
      decisionRole: 'human',
      reason: input.reason?.trim() || null,
      resolvedAt: now,
      policyVersion: input.approval.policyVersion || 'phase4-inbox-v1',
    })

    const auditPayload = {
      id: auditId,
      action: `inbox.approval.${input.decision}`,
      actor: input.actorWebId,
      actorRole: 'human',
      session: input.approval.session,
      chat: input.approval.chat,
      thread: input.approval.thread,
      toolCallId: input.approval.toolCallId,
      approval: resolveApprovalIri(db, input.approval),
      toolName: input.approval.toolName,
      entry: input.approval.thread || input.approval.target,
      policyVersion: input.approval.policyVersion || 'phase4-inbox-v1',
      createdAt: now,
    }
    assertInsertValuesBelongToCurrentPod(db, auditPayload)
    const auditTx = auditCollection.insert(auditPayload as AuditRow)
    await auditTx.isPersisted.promise

    const notificationPayload = {
      id: crypto.randomUUID(),
      actor: input.actorWebId,
      object: auditUri,
      createdAt: now,
    }
    assertInsertValuesBelongToCurrentPod(db, notificationPayload)
    const notificationTx = inboxNotificationCollection.insert(notificationPayload as InboxNotificationRow)
    await notificationTx.isPersisted.promise
  },

  /**
   * The wait elapsed and nobody acted: LinX approves on the person's behalf.
   * Records who decided (`decisionBy` = the LinX assistant, `decisionRole` =
   * secretary, `onBehalfOf` = the person) and a reviewable audit entry.
   * Returns false when the request was already handled or is not due.
   */
  async autoApproveApproval(input: { approval: ApprovalRow; userWebId: string; now?: Date }): Promise<boolean> {
    const db = getDb()
    if (!db) throw new Error('Database not connected')
    const now = input.now ?? new Date()
    // Re-read: a person may have acted since the sweep picked this up.
    const approval = (input.approval.id ? approvalCollection.state.get(input.approval.id) : null) ?? input.approval
    if (approval.status !== 'pending' || !isAutoJudgeDue(approval, now)) return false
    const agentIri = approval.assignedTo
    if (!agentIri) return false
    const patch = buildAutoJudgeApprovePatch({ approval, agentIri, userWebId: input.userWebId, now })
    if (!patch) return false

    const { filesProposalApplicationCollection } = await import('@/modules/files/data/proposal/proposal-application-collection')
    await filesProposalApplicationCollection.applyApprovalDecision({ db, approval, decision: 'approved' })
    await updateResolvedApproval(db, approval, { ...patch })

    const auditId = crypto.randomUUID()
    const auditUri = makeAuditUri(db, auditId, now)
    const grantId = readAutoJudgeGrantId(approval)
    const grantRow = grantId ? grantCollection.state.get(grantId) : null
    const grantIri = grantRow ? resolveGrantIri(db, grantRow) : undefined
    const auditPayload = {
      id: auditId,
      action: AUTO_JUDGE_AUDIT_ACTION,
      actor: agentIri,
      actorRole: 'secretary',
      onBehalfOf: input.userWebId,
      session: approval.session,
      chat: approval.chat,
      thread: approval.thread,
      toolCallId: approval.toolCallId,
      approval: resolveApprovalIri(db, approval),
      toolName: approval.toolName,
      entry: approval.thread || approval.target,
      ...(grantIri ? { policy: grantIri } : {}),
      policyVersion: AUTO_JUDGE_POLICY_VERSION,
      createdAt: now,
    }
    assertInsertValuesBelongToCurrentPod(db, auditPayload)
    await auditCollection.insert(auditPayload as AuditRow).isPersisted.promise

    const notificationPayload = { id: crypto.randomUUID(), actor: agentIri, object: auditUri, createdAt: now }
    assertInsertValuesBelongToCurrentPod(db, notificationPayload)
    await inboxNotificationCollection.insert(notificationPayload as InboxNotificationRow).isPersisted.promise
    return true
  },

  /**
   * Plans a pending request nobody has looked at yet: a grant of this
   * assistant covers it -> LinX waits by confidence (the person's three waits,
   * read from the Pod) and then approves; otherwise it stays with the person
   * (and is marked returned when a grant covered it but LinX is not sure).
   * Returns the mode that was applied, or null when nothing was planned.
   */
  async planApprovalAutoJudge(input: {
    approval: ApprovalRow
    grants: readonly GrantRow[]
    windows: AutoJudgeWindows
    agentIri: string
    userWebId: string
    podBaseUrl?: string | null
    now?: Date
  }): Promise<'auto' | 'returned' | null> {
    const db = getDb()
    if (!db) throw new Error('Database not connected')
    const now = input.now ?? new Date()
    // Re-read: a person may have acted since the sweep picked this up.
    const approval = (input.approval.id ? approvalCollection.state.get(input.approval.id) : null) ?? input.approval
    if (!needsAutoJudgePlan(approval)) return null
    const grantRows = input.grants.filter((grant) => grantAppliesToAgent(grant, [input.agentIri]))
    const grants = grantRows.flatMap((row) => {
      const grant = toAutoJudgeGrant(row)
      return grant ? [grant] : []
    })
    const request = { target: approval.target, action: approval.action, risk: approval.risk }
    const plan = planAutoJudge({
      request,
      grants,
      confidence: assessAutoJudgeConfidence({ request, podBaseUrl: input.podBaseUrl }),
      now,
      windows: input.windows,
    })
    const grantRow = 'grantId' in plan && plan.grantId ? grantRows.find((row) => row.id === plan.grantId) : undefined
    const grantIri = grantRow ? resolveGrantIri(db, grantRow) : undefined
    if (plan.mode === 'auto') {
      await updateResolvedApproval(db, approval, { ...buildAutoJudgeWaitingPatch({ approval, plan, agentIri: input.agentIri, grantIri, now }) })
      return 'auto'
    }
    const returned = buildAutoJudgeReturnedPatch({
      approval,
      plan,
      confidence: assessAutoJudgeConfidence({ request, podBaseUrl: input.podBaseUrl }),
      userWebId: input.userWebId,
      grantIri,
      now,
    })
    if (!returned) return null
    await updateResolvedApproval(db, approval, { ...returned })
    return 'returned'
  },

  /** "我来判断": the request goes back to the person, with no timer. */
  async takeOverApproval(input: { approval: ApprovalRow; userWebId: string }) {
    const db = getDb()
    if (!db) throw new Error('Database not connected')
    const patch = buildAutoJudgeTakeOverPatch({ approval: input.approval, userWebId: input.userWebId, now: new Date() })
    if (!patch) return
    await updateResolvedApproval(db, input.approval, { ...patch })
  },

  /** "没问题" in the review: remember the person looked at it. */
  async markAutoApprovalReviewed(input: { approval: ApprovalRow; userWebId: string }) {
    const db = getDb()
    if (!db) throw new Error('Database not connected')
    const patch = buildAutoJudgeReviewedPatch({ approval: input.approval, userWebId: input.userWebId, now: new Date() })
    if (!patch) return
    await updateResolvedApproval(db, input.approval, { ...patch })
  },

  /**
   * "以后这类交给 LinX 判断": a grant for this kind of request. The grant covers
   * the whole document the request touches (not just one fragment). Spending,
   * deleting and sending out are tagged as confirmed separately.
   */
  async createGrantFromApproval(input: {
    approval: ApprovalRow
    userWebId: string
    highImpactConfirmed: boolean
    agentIri?: string | null
    /** The file a file-edit approval touches, when the caller knows it (see domain/grant-shape.ts). */
    fileTarget?: string | null
  }): Promise<GrantRow> {
    const db = getDb()
    if (!db) throw new Error('Database not connected')
    if (!isGrantableApproval(input.approval)) throw new Error('This request cannot be granted')
    const now = new Date()
    const shape = grantShapeForApproval(input.approval, input.fileTarget)
    const target = shape.target.split('#', 1)[0] || shape.target
    const payload = {
      id: crypto.randomUUID(),
      target,
      action: shape.action,
      effect: 'allow',
      title: input.approval.toolName,
      riskCeiling: input.approval.risk,
      tags: encodeAutoJudgeGrantTags([], input.highImpactConfirmed),
      // Which assistant this was given to (see domain/grant-agent.ts).
      ...(input.agentIri ? { context: writeGrantAgentContext(null, input.agentIri) } : {}),
      decisionBy: input.userWebId,
      decisionRole: 'human',
      onBehalfOf: input.userWebId,
      createdAt: now,
    }
    assertInsertValuesBelongToCurrentPod(db, payload)
    await grantCollection.insert(payload as GrantRow).isPersisted.promise
    return payload as GrantRow
  },

  /**
   * 仓库授权: the person lets the AI on their computer do one operation in a
   * registered repository without asking. The row is written as the runtime
   * expects it (see domain/repository-grants.ts). Callers check first that no
   * accepted row exists yet (data/repository-grants.ts).
   */
  async createRepositoryGrant(input: {
    repositoryIri: string
    repositoryTitle: string
    operation: RepositoryOperationKey
    userWebId: string
  }): Promise<GrantRow> {
    const db = getDb()
    if (!db) throw new Error('Database not connected')
    const operation = REPOSITORY_OPERATIONS.find((candidate) => candidate.key === input.operation)
    if (!operation) throw new Error('Unknown repository operation')
    const payload = buildRepositoryGrant({
      id: crypto.randomUUID(),
      repositoryIri: input.repositoryIri,
      repositoryTitle: input.repositoryTitle,
      operation,
      ownerWebId: input.userWebId,
      now: new Date(),
    })
    assertInsertValuesBelongToCurrentPod(db, payload)
    await grantCollection.insert(payload as GrantRow).isPersisted.promise
    return payload as GrantRow
  },

  /** 收回: LinX stops deciding this kind of request; what it already did stays. */
  async revokeGrant(input: { grant: GrantRow }) {
    const db = getDb()
    if (!db) throw new Error('Database not connected')
    if (!input.grant.id) throw new Error('Grant row is missing id.')
    const patch = { revokedAt: new Date() }
    if (grantCollection.state.has(input.grant.id)) {
      await grantCollection.update(input.grant.id, (draft: GrantRow) => {
        Object.assign(draft, patch)
      }).isPersisted.promise
      return
    }
    assertUpdateValuesBelongToCurrentPod(db, input.grant)
    await updateExactRecord(db, grantResource as any, resolveGrantIri(db, input.grant), patch)
  },

  /**
   * Answers an InputRequest on its own resource. The waiting runtime owns
   * continuation: it observes the resolved status and response on the same
   * request, so the inbox never replays the run or creates a new one.
   */
  async resolveInputRequest(input: {
    inputRequest: InputRequestRow
    response: string
    actorWebId: string
  }) {
    const db = getDb()
    if (!db) {
      throw new Error('Database not connected')
    }
    const response = input.response.trim()
    if (!response) {
      throw new Error('Input response is empty')
    }

    const now = new Date()
    await updateResolvedInputRequest(db, input.inputRequest, {
      status: 'resolved',
      response,
      answeredBy: input.actorWebId,
      resolvedAt: now,
    })

    const auditPayload = {
      id: crypto.randomUUID(),
      action: 'inbox.input_request.resolved',
      actor: input.actorWebId,
      actorRole: 'human',
      session: input.inputRequest.session,
      chat: input.inputRequest.chat,
      thread: input.inputRequest.thread,
      entry: input.inputRequest.thread || input.inputRequest.run || input.inputRequest.task || resolveInputRequestIri(db, input.inputRequest),
      createdAt: now,
    }
    assertInsertValuesBelongToCurrentPod(db, auditPayload)
    const auditTx = auditCollection.insert(auditPayload as AuditRow)
    await auditTx.isPersisted.promise
  },
}

/** The current time, renewed whenever a pending approval or sign-in runs out. */
function useApprovalClock(approvals: readonly ApprovalRow[] | undefined, enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return
    const expiries = (approvals ?? []).flatMap((approval) => {
      if (approval.status !== 'pending') return []
      const expiresAt = signInExpiry(approval)
      return expiresAt !== null && expiresAt > now ? [expiresAt] : []
    })
    if (expiries.length === 0) return
    const next = Math.min(...expiries)
    // Browsers fire at once for delays past 32 bits; waking early only re-arms the timer.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, next - Date.now()), 2 ** 31 - 1))
    return () => clearTimeout(timer)
  }, [approvals, enabled, now])
  return now
}

export function useInboxItems(filter: InboxFilter = 'all', options?: { enabled?: boolean }) {
  const { db } = useSolidDatabase()
  const readState = useInboxReadState()
  const approvals = useLiveQuery(approvalCollection)
  const audits = useLiveQuery(auditCollection)
  const notifications = useLiveQuery(inboxNotificationCollection)
  const inputRequests = useLiveQuery(inputRequestCollection)
  // During the provider's render-before-binding interval, never project the
  // previous account's cache under the new identity. Binding clears it first.
  const enabled = (options?.enabled ?? true) && isInboxDatabaseCurrent(db)
  const now = useApprovalClock(approvals.data as ApprovalRow[] | undefined, enabled)
  const data = useMemo(() => {
    if (!enabled) return []
    return filterInboxItems(buildInboxItems(
      (notifications.data ?? []) as InboxNotificationRow[],
      (approvals.data ?? []) as ApprovalRow[],
      (inputRequests.data ?? []) as InputRequestRow[],
      (audits.data ?? []) as AuditRow[],
      now,
    ), filter)
  }, [approvals.data, audits.data, enabled, filter, inputRequests.data, notifications.data, now])

  return {
    data,
    isLoading: enabled && [approvals, audits, notifications, inputRequests].some((query) => query.isLoading),
    isError: enabled && (readState.isError || [approvals, audits, notifications, inputRequests].some((query) => query.isError)),
    error: null,
  }
}

export function useApprovalByTarget(target: string | null | undefined, options?: { enabled?: boolean }) {
  const normalizedTarget = target?.trim() || null
  const query = useLiveQuery(approvalCollection)
  const enabled = !!normalizedTarget && (options?.enabled ?? true)
  const data = useMemo(() => enabled
    ? findLatestApprovalByTarget((query.data ?? []) as ApprovalRow[], normalizedTarget)
    : null, [enabled, normalizedTarget, query.data])
  return { ...query, data }
}

export function useInboxSummary() {
  const { data: items = [] } = useInboxItems('all')

  return useMemo(() => ({
    total: items.length,
    pending: countActionableInboxItems(items),
    audit: items.filter((item) => item.kind === 'audit').length,
    autoWaiting: countAutoWaitingInboxItems(items),
    autoApproved: items.filter(isAutoApprovedInboxItem).length,
  }), [items])
}

export function useResolveInboxInputRequest() {
  const { session } = useSession()

  return useMutation({
    mutationFn: async (input: { inputRequest: InputRequestRow; response: string }) => {
      const actorWebId = session.info.webId
      if (!actorWebId) {
        throw new Error('Solid session is not ready')
      }
      await inboxOps.resolveInputRequest({
        inputRequest: input.inputRequest,
        response: input.response,
        actorWebId,
      })
    },
  })
}

/** Lets a waiting runtime tool call continue once its approval is decided (service mode only). */
export async function continueRuntimeAfterApproval(input: {
  approval: ApprovalRow
  decision: 'approved' | 'rejected'
  reason?: string
  db: SolidDatabase | null
  webId: string
  authFetch?: typeof fetch
}): Promise<void> {
  // The device that asked reads the answer itself; the sealed code goes nowhere else.
  if (isAgentSignInAction(input.approval.action)) return
  const runtimeSessionId = extractRuntimeSessionIdFromRef(input.approval.session)
  const threadId = extractApprovalRuntimeThreadId(input.approval)
  const isServiceMode = typeof window !== 'undefined' && !!(window as Window & { __LINX_SERVICE__?: boolean }).__LINX_SERVICE__
  if (!(runtimeSessionId && threadId && isServiceMode && input.approval.toolCallId && input.db && input.authFetch)) return
  try {
    const { continueRuntimeToolCallFromInbox } = await import('@/modules/chat/services/chatkit-local/runtime-tool-response')
    await continueRuntimeToolCallFromInbox({
      db: input.db,
      webId: input.webId,
      authFetch: input.authFetch,
      threadId,
      toolCallId: input.approval.toolCallId,
      output: buildRuntimeToolResponse(input.decision, input.reason),
    })
    await queryClient.invalidateQueries({ queryKey: ['threads', threadId, 'messages'] })
  } catch (error) {
    console.warn('[Inbox] Failed to resume runtime tool call:', error)
  }
}

/** The file a proposal approval is about, read from the stored proposal; null when unknown. */
export async function readApprovalFileTarget(approval: ApprovalRow, authFetch: typeof fetch): Promise<string | null> {
  if (!isFileEditApproval(approval)) return null
  const proposal = proposalResourceOfApproval(approval)
  if (!proposal) return null
  try {
    const response = await authFetch(proposal, { headers: { Accept: 'text/turtle' } })
    return response.ok ? readProposalFileTarget(await response.text()) : null
  } catch {
    return null
  }
}

export function useResolveInboxApproval() {
  const { session } = useSession()
  const { db } = useSolidDatabase()

  return useMutation({
    mutationFn: async (input: {
      approval: ApprovalRow
      decision: 'approved' | 'rejected'
      reason?: string
      /** "以后这类交给 LinX 判断": also grant this kind of request. */
      grant?: {
        highImpactConfirmed: boolean
        /** Assistant the grant is for; defaults to the one handling the request. */
        agentIri?: string | null
        /** The file a file-edit approval touches; read from the proposal when omitted. */
        fileTarget?: string | null
      }
    }) => {
      const actorWebId = session.info.webId
      if (!actorWebId) {
        throw new Error('Solid session is not ready')
      }

      await inboxOps.resolveApproval({
        approval: input.approval,
        decision: input.decision,
        actorWebId,
        reason: input.reason,
      })

      if (input.grant && input.decision === 'approved') {
        const fileTarget = input.grant.fileTarget ?? await readApprovalFileTarget(input.approval, session.fetch)
        await inboxOps.createGrantFromApproval({
          fileTarget,
          approval: input.approval,
          userWebId: actorWebId,
          highImpactConfirmed: input.grant.highImpactConfirmed,
          agentIri: input.grant.agentIri ?? (input.approval.assignedTo && input.approval.assignedTo !== actorWebId ? input.approval.assignedTo : null),
        })
      }

      await continueRuntimeAfterApproval({
        approval: input.approval,
        decision: input.decision,
        reason: input.reason,
        db,
        webId: actorWebId,
        authFetch: session.fetch,
      })
    },
  })
}
export { grantShapeForApproval } from '../domain/grant-shape'
