import type { IssueRow, IssueStatus, TaskRow, TaskStatusType } from '@undefineds.co/models'
import type {
  ProjectTrackMetadata,
  ProjectTrackRow,
  ProjectTrackStage,
  ProjectTrackStatus,
  TrackSessionHealth,
} from '../data/project-track-schema'
import { extractProjectFolderName, normalizeContainerUri } from './overview-model'

export type RoadmapItemSource = 'issue' | 'legacy_track'

export interface RoadmapTaskMetadata extends ProjectTrackMetadata {
  trackStage?: ProjectTrackStage
  ownerSessionRef?: string | null
  ownerSessionLabel?: string | null
  ownerSessionHealth?: TrackSessionHealth | string | null
  reviewerSessionRef?: string | null
  reviewerSessionLabel?: string | null
  handoffSummary?: string | null
  legacyTrackId?: string | null
}

/**
 * Unified Roadmap projection backed primarily by canonical `@undefineds.co/models`
 * Symphony `issueResource` + `taskResource`, with non-destructive read-fallback
 * for legacy `project-tracks` rows during migration.
 */
export interface RoadmapItem {
  id: string
  workspace: string
  title: string
  description?: string | null
  trackStage: string
  status: string
  tags?: string[] | null
  ownerSessionRef?: string | null
  ownerSessionLabel?: string | null
  ownerSessionHealth?: string | null
  reviewerSessionRef?: string | null
  reviewerSessionLabel?: string | null
  handoffSummary?: string | null
  metadata?: Record<string, unknown> | null
  createdAt: Date
  updatedAt: Date
  source: RoadmapItemSource
  issueId?: string | null
  taskId?: string | null
  issue?: IssueRow | null
  task?: TaskRow | null
  legacyTrack?: ProjectTrackRow | null
}

export interface MergedRoadmapResult {
  items: RoadmapItem[]
  canonicalCount: number
  legacyItems: RoadmapItem[]
}

const VALID_STAGES = new Set<ProjectTrackStage>(['planned', 'in_progress', 'review', 'done'])

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return {}
    }
  }
  return {}
}

export function readRoadmapTaskMetadata(task: Pick<TaskRow, 'metadata'> | null | undefined): RoadmapTaskMetadata {
  return asRecord(task?.metadata) as RoadmapTaskMetadata
}

export function buildRoadmapTaskMetadata(
  existing: unknown,
  patch: Partial<RoadmapTaskMetadata>,
): RoadmapTaskMetadata {
  return {
    ...(asRecord(existing) as RoadmapTaskMetadata),
    ...patch,
  }
}

export function normalizeTrackStage(value: unknown): ProjectTrackStage | null {
  if (typeof value !== 'string') return null
  return VALID_STAGES.has(value as ProjectTrackStage) ? (value as ProjectTrackStage) : null
}

/**
 * Extracts a comparable canonical key from either an absolute Pod IRI or a
 * base-relative resource id (e.g. `issue-1.ttl` or `index.ttl#task-1`).
 */
export function extractResourceKey(ref: string | null | undefined): string {
  const raw = typeof ref === 'string' ? ref.trim() : ''
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    if (parsed.hash && parsed.hash.length > 1) {
      return parsed.hash.slice(1)
    }
    const lastSegment = parsed.pathname.split('/').filter(Boolean).pop() ?? ''
    return lastSegment || parsed.href
  } catch {
    const hashIdx = raw.indexOf('#')
    if (hashIdx >= 0 && hashIdx < raw.length - 1) {
      return raw.slice(hashIdx + 1)
    }
    return raw.split('/').filter(Boolean).pop() ?? raw
  }
}

function toTimestamp(value: unknown): number {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : 0
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function toDateOrNow(value: unknown): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value
  const ms = toTimestamp(value)
  return ms > 0 ? new Date(ms) : new Date()
}

function sameWorkspace(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false
  const normLeft = normalizeContainerUri(left)
  const normRight = normalizeContainerUri(right)
  if (normLeft && normRight && normLeft === normRight) return true
  const leftFolder = extractProjectFolderName(left)?.toLocaleLowerCase()
  const rightFolder = extractProjectFolderName(right)?.toLocaleLowerCase()
  return Boolean(leftFolder && rightFolder && leftFolder === rightFolder)
}

/**
 * Lossless mapping from Roadmap 4-stage / 5-status UX to canonical
 * `@undefineds.co/models` `IssueStatus` and `TaskStatus`.
 */
export function stageAndStatusToIssueTaskStatus(
  trackStage: ProjectTrackStage | string | null | undefined,
  status: ProjectTrackStatus | string | null | undefined,
): { issueStatus: IssueStatus; taskStatus: TaskStatusType } {
  if (status === 'blocked') {
    return { issueStatus: 'blocked', taskStatus: 'blocked' }
  }
  if (status === 'archived') {
    return { issueStatus: 'closed', taskStatus: 'cancelled' }
  }
  if (status === 'done' || trackStage === 'done') {
    return { issueStatus: 'closed', taskStatus: 'completed' }
  }
  if (status === 'pending_decision') {
    return { issueStatus: 'triaging', taskStatus: 'open' }
  }
  switch (trackStage) {
    case 'review':
      return { issueStatus: 'resolved', taskStatus: 'ready' }
    case 'in_progress':
      return { issueStatus: 'in_progress', taskStatus: 'active' }
    case 'planned':
    default:
      return { issueStatus: 'open', taskStatus: 'open' }
  }
}

export function issueTaskToStageAndStatus(
  issue: Pick<IssueRow, 'status'> | null | undefined,
  task: Pick<TaskRow, 'status' | 'metadata'> | null | undefined,
): { trackStage: ProjectTrackStage; status: ProjectTrackStatus } {
  const metadata = readRoadmapTaskMetadata(task)
  const hintStage = normalizeTrackStage(metadata.trackStage)
  const issueStatus = issue?.status ?? null
  const taskStatus = task?.status ?? null

  if (taskStatus === 'cancelled') {
    return { trackStage: hintStage ?? 'done', status: 'archived' }
  }
  if (issueStatus === 'closed' || taskStatus === 'completed') {
    return { trackStage: 'done', status: 'done' }
  }
  if (issueStatus === 'blocked' || taskStatus === 'blocked' || taskStatus === 'failed') {
    return { trackStage: hintStage ?? 'in_progress', status: 'blocked' }
  }
  if (issueStatus === 'resolved' || taskStatus === 'ready') {
    return { trackStage: 'review', status: 'active' }
  }
  if (issueStatus === 'in_progress' || taskStatus === 'active') {
    return { trackStage: hintStage === 'review' ? 'review' : 'in_progress', status: 'active' }
  }
  if (issueStatus === 'triaging') {
    return { trackStage: hintStage ?? 'planned', status: 'pending_decision' }
  }
  return { trackStage: hintStage ?? 'planned', status: 'active' }
}

function linkTasksForIssue(issue: IssueRow, tasks: ReadonlyArray<TaskRow>): TaskRow[] {
  const issueKey = extractResourceKey(issue.id)
  const referencedTaskKeys = new Set(
    (Array.isArray(issue.tasks) ? issue.tasks : []).map((ref: string) => extractResourceKey(ref)).filter(Boolean),
  )

  return tasks
    .filter((task) => {
      const taskIssueKey = extractResourceKey(task.issue)
      const taskKey = extractResourceKey(task.id)
      return (Boolean(issueKey && taskIssueKey && taskIssueKey === issueKey))
        || (Boolean(taskKey && referencedTaskKeys.has(taskKey)))
    })
    .sort((left, right) => toTimestamp(right.updatedAt) - toTimestamp(left.updatedAt))
}

function resolveIssueWorkspace(issue: IssueRow, linkedTasks: ReadonlyArray<TaskRow>): string | null {
  for (const task of linkedTasks) {
    if (typeof task.workspace === 'string' && task.workspace.trim()) {
      return normalizeContainerUri(task.workspace)
    }
  }
  if (typeof issue.document === 'string' && issue.document.trim()) {
    const folder = extractProjectFolderName(issue.document)
    if (folder) {
      try {
        const parsed = new URL(issue.document)
        const match = parsed.pathname.match(/^(.*\/projects\/[^/]+)/iu)
        if (match?.[1]) return `${parsed.origin}${match[1]}/`
      } catch {
        return `/projects/${encodeURIComponent(folder)}/`
      }
    }
  }
  return null
}

export function projectIssueTaskToRoadmapItem(input: {
  issue: IssueRow
  task: TaskRow | null
  workspace: string
}): RoadmapItem {
  const { issue, task, workspace } = input
  const metadata = readRoadmapTaskMetadata(task)
  const { trackStage, status } = issueTaskToStageAndStatus(issue, task)
  const ownerSessionRef = metadata.ownerSessionRef ?? issue.thread ?? null
  const updatedAt = toTimestamp(issue.updatedAt) >= toTimestamp(task?.updatedAt)
    ? toDateOrNow(issue.updatedAt)
    : toDateOrNow(task?.updatedAt)

  return {
    id: issue.id,
    workspace: normalizeContainerUri(workspace),
    title: issue.title || task?.title || issue.id,
    description: issue.description ?? task?.notes ?? task?.instruction ?? undefined,
    trackStage,
    status,
    tags: Array.isArray(issue.labels) ? issue.labels : undefined,
    ownerSessionRef: ownerSessionRef ?? undefined,
    ownerSessionLabel: metadata.ownerSessionLabel ?? undefined,
    ownerSessionHealth: metadata.ownerSessionHealth ?? undefined,
    reviewerSessionRef: metadata.reviewerSessionRef ?? undefined,
    reviewerSessionLabel: metadata.reviewerSessionLabel ?? undefined,
    handoffSummary: metadata.handoffSummary ?? undefined,
    metadata,
    createdAt: toDateOrNow(issue.createdAt ?? task?.createdAt),
    updatedAt,
    source: 'issue',
    issueId: issue.id,
    taskId: task?.id ?? null,
    issue,
    task,
    legacyTrack: null,
  }
}

export function projectOrphanTaskToRoadmapItem(task: TaskRow): RoadmapItem {
  const metadata = readRoadmapTaskMetadata(task)
  const { trackStage, status } = issueTaskToStageAndStatus(null, task)
  return {
    id: task.id,
    workspace: normalizeContainerUri(task.workspace),
    title: task.title || task.instruction || task.id,
    description: task.notes ?? task.instruction ?? undefined,
    trackStage,
    status,
    tags: undefined,
    ownerSessionRef: metadata.ownerSessionRef ?? undefined,
    ownerSessionLabel: metadata.ownerSessionLabel ?? undefined,
    ownerSessionHealth: metadata.ownerSessionHealth ?? undefined,
    reviewerSessionRef: metadata.reviewerSessionRef ?? undefined,
    reviewerSessionLabel: metadata.reviewerSessionLabel ?? undefined,
    handoffSummary: metadata.handoffSummary ?? undefined,
    metadata,
    createdAt: toDateOrNow(task.createdAt),
    updatedAt: toDateOrNow(task.updatedAt),
    source: 'issue',
    issueId: null,
    taskId: task.id,
    issue: null,
    task,
    legacyTrack: null,
  }
}

export function projectLegacyTrackToRoadmapItem(track: ProjectTrackRow): RoadmapItem {
  return {
    ...track,
    workspace: normalizeContainerUri(track.workspace),
    source: 'legacy_track',
    issueId: null,
    taskId: null,
    issue: null,
    task: null,
    legacyTrack: track,
  }
}

function normalizeTitleKey(title: string | null | undefined, workspace: string | null | undefined): string {
  const folder = extractProjectFolderName(workspace)?.toLocaleLowerCase() ?? normalizeContainerUri(workspace).toLocaleLowerCase()
  const text = (title ?? '').trim().toLocaleLowerCase()
  return folder && text ? `${folder}::${text}` : ''
}

/**
 * Merges canonical Symphony `Issue`/`Task` items with non-archived legacy
 * `project-tracks` rows. Migrated legacy items (matched by `metadata.legacyTrackId`
 * or same-project normalized title) are deduplicated so users never see doubles.
 */
export function mergeCanonicalAndLegacyRoadmapItems(input: {
  issues: ReadonlyArray<IssueRow>
  tasks: ReadonlyArray<TaskRow>
  legacyTracks: ReadonlyArray<ProjectTrackRow>
  workspaceUri?: string | null
}): MergedRoadmapResult {
  const targetWorkspace = input.workspaceUri ? normalizeContainerUri(input.workspaceUri) : null
  const activeIssues: IssueRow[] = []
  const deletedIssueKeys = new Set<string>()
  const deletedTaskKeys = new Set<string>()

  for (const issue of input.issues) {
    if (issue.deletedAt) {
      const issueKey = extractResourceKey(issue.id)
      if (issueKey) deletedIssueKeys.add(issueKey)
      for (const ref of Array.isArray(issue.tasks) ? issue.tasks : []) {
        const taskKey = extractResourceKey(ref)
        if (taskKey) deletedTaskKeys.add(taskKey)
      }
      continue
    }
    activeIssues.push(issue)
  }

  const claimedTaskIds = new Set<string>()
  for (const task of input.tasks) {
    if (!task.id) continue
    const taskKey = extractResourceKey(task.id)
    const taskIssueKey = extractResourceKey(task.issue)
    if ((taskKey && deletedTaskKeys.has(taskKey)) || (taskIssueKey && deletedIssueKeys.has(taskIssueKey))) {
      claimedTaskIds.add(task.id)
    }
  }

  const canonicalItems: RoadmapItem[] = []
  const migratedLegacyIds = new Set<string>()
  const canonicalTitleKeys = new Set<string>()

  for (const issue of activeIssues) {
    const linkedTasks = linkTasksForIssue(issue, input.tasks)
    const workspace = resolveIssueWorkspace(issue, linkedTasks)
    if (!workspace) continue
    for (const task of linkedTasks) {
      if (task.id) claimedTaskIds.add(task.id)
    }
    if (targetWorkspace && !sameWorkspace(workspace, targetWorkspace)) continue

    const primaryTask = linkedTasks[0] ?? null
    const item = projectIssueTaskToRoadmapItem({ issue, task: primaryTask, workspace })
    if (item.status === 'archived') continue
    canonicalItems.push(item)

    const meta = readRoadmapTaskMetadata(primaryTask)
    if (typeof meta.legacyTrackId === 'string' && meta.legacyTrackId.trim()) {
      migratedLegacyIds.add(meta.legacyTrackId.trim())
    }
    const titleKey = normalizeTitleKey(item.title, item.workspace)
    if (titleKey) canonicalTitleKeys.add(titleKey)
  }

  for (const task of input.tasks) {
    if (!task.id || claimedTaskIds.has(task.id)) continue
    if (!task.workspace || !task.workspace.trim()) continue
    if (targetWorkspace && !sameWorkspace(task.workspace, targetWorkspace)) continue
    const item = projectOrphanTaskToRoadmapItem(task)
    if (item.status === 'archived') continue
    canonicalItems.push(item)

    const meta = readRoadmapTaskMetadata(task)
    if (typeof meta.legacyTrackId === 'string' && meta.legacyTrackId.trim()) {
      migratedLegacyIds.add(meta.legacyTrackId.trim())
    }
    const titleKey = normalizeTitleKey(item.title, item.workspace)
    if (titleKey) canonicalTitleKeys.add(titleKey)
  }

  const legacyItems: RoadmapItem[] = []
  for (const track of input.legacyTracks) {
    if (track.status === 'archived') continue
    if (targetWorkspace && !sameWorkspace(track.workspace, targetWorkspace)) continue
    if (track.id && migratedLegacyIds.has(track.id.trim())) continue
    const titleKey = normalizeTitleKey(track.title, track.workspace)
    if (titleKey && canonicalTitleKeys.has(titleKey)) continue
    legacyItems.push(projectLegacyTrackToRoadmapItem(track))
  }

  const items = [...canonicalItems, ...legacyItems].sort(
    (left, right) => toTimestamp(right.updatedAt) - toTimestamp(left.updatedAt),
  )

  return {
    items,
    canonicalCount: canonicalItems.length,
    legacyItems,
  }
}
