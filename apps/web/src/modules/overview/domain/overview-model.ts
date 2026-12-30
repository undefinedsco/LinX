import type { ProjectTrackRow, ProjectTrackStage, ProjectTrackStatus } from '../data/project-track-schema'

export interface TrackStageSpec {
  id: ProjectTrackStage
  label: string
  order: number
}

export const TRACK_STAGES: readonly TrackStageSpec[] = [
  { id: 'planned', label: '计划', order: 0 },
  { id: 'in_progress', label: '进行中', order: 1 },
  { id: 'review', label: '待确认', order: 2 },
  { id: 'done', label: '已完成', order: 3 },
] as const

export const TRACK_STAGE_MAP = new Map<string, TrackStageSpec>(
  TRACK_STAGES.map((stage) => [stage.id, stage]),
)

export function getTrackStageSpec(
  stage: string | null | undefined,
  customLabels?: Partial<Record<ProjectTrackStage, string>>,
): TrackStageSpec {
  const base = (stage && TRACK_STAGE_MAP.get(stage)) || TRACK_STAGES[0]
  const custom = customLabels?.[base.id]?.trim()
  return custom ? { ...base, label: custom } : base
}

export function normalizeContainerUri(value: string | null | undefined): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return ''
  return raw.endsWith('/') ? raw : `${raw}/`
}

/**
 * Turns a user-entered project name into a clean, safe single-segment URL slug
 * suitable for `/projects/<slug>/`.
 */
export function sanitizeProjectSlug(input: string): string {
  const trimmed = input.trim().toLowerCase()
  if (!trimmed) return ''
  return trimmed
    .replace(/[\\/?#%]+/gu, '-')
    .replace(/\s+/gu, '-')
    .replace(/[^a-z0-9\u4e00-\u9fff._-]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/^[.-]+|[.-]+$/gu, '')
}

export function buildProjectFolderUri(podBaseUrl: string, slug: string): string {
  const base = normalizeContainerUri(podBaseUrl)
  const cleanSlug = sanitizeProjectSlug(slug)
  if (!base || !cleanSlug) {
    throw new Error('项目文件夹地址需要有效的空间地址和项目名称')
  }
  return `${base}projects/${encodeURIComponent(cleanSlug)}/`
}

/**
 * Extracts the project folder segment name from any `/projects/<name>/...` URI.
 * Returns null for URIs outside `/projects/`.
 */
export function extractProjectFolderName(workspaceUri: string | null | undefined): string | null {
  const raw = typeof workspaceUri === 'string' ? workspaceUri.trim() : ''
  if (!raw) return null

  let pathname = raw
  try {
    pathname = new URL(raw).pathname
  } catch {
    pathname = raw.split(/[?#]/u)[0] ?? raw
  }

  const match = pathname.match(/(?:^|\/)projects\/([^/]+)/iu)
  if (!match?.[1]) return null
  try {
    const decoded = decodeURIComponent(match[1]).trim()
    return decoded || null
  } catch {
    return match[1].trim() || null
  }
}

/**
 * Checks whether a workspace URI points inside the given Pod's `/projects/` container
 * (or any `/projects/<name>/` path when `podBaseUrl` is omitted).
 */
export function isProjectsFolderWorkspaceUri(
  workspaceUri: string | null | undefined,
  podBaseUrl?: string | null,
): boolean {
  const raw = typeof workspaceUri === 'string' ? workspaceUri.trim() : ''
  if (!raw) return false
  if (!extractProjectFolderName(raw)) return false

  if (!podBaseUrl) return true
  const base = normalizeContainerUri(podBaseUrl)
  if (!base) return true
  try {
    const baseUrl = new URL(base)
    const targetUrl = new URL(raw)
    if (baseUrl.origin !== targetUrl.origin) return false
    return targetUrl.pathname.startsWith(`${baseUrl.pathname}projects/`)
  } catch {
    return false
  }
}

export interface ProjectTrackStatusSummary {
  total: number
  planned: number
  inProgress: number
  review: number
  done: number
  blocked: number
  pendingDecision: number
}

export function projectTrackStatusSummary(
  tracks: ReadonlyArray<Pick<ProjectTrackRow, 'trackStage' | 'status'>>,
): ProjectTrackStatusSummary {
  const summary: ProjectTrackStatusSummary = {
    total: tracks.length,
    planned: 0,
    inProgress: 0,
    review: 0,
    done: 0,
    blocked: 0,
    pendingDecision: 0,
  }
  for (const track of tracks) {
    if (track.status === 'blocked') summary.blocked += 1
    if (track.status === 'pending_decision') summary.pendingDecision += 1
    switch (track.trackStage) {
      case 'planned':
        summary.planned += 1
        break
      case 'in_progress':
        summary.inProgress += 1
        break
      case 'review':
        summary.review += 1
        break
      case 'done':
        summary.done += 1
        break
      default:
        summary.planned += 1
        break
    }
  }
  return summary
}

export function collectProjectTags(tracks: ReadonlyArray<{ tags?: readonly string[] | null }>): string[] {
  const set = new Set<string>()
  for (const track of tracks) {
    if (!Array.isArray(track.tags)) continue
    for (const raw of track.tags) {
      const tag = typeof raw === 'string' ? raw.trim() : ''
      if (tag) set.add(tag)
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b))
}

export interface OverviewThreadLike {
  id: string
  title?: string | null
  workspace?: string | null
  updatedAt?: unknown
}

export interface OverviewTaskLike {
  id: string
  title?: string | null
  status?: string | null
  workspace?: string | null
  updatedAt?: unknown
}

export interface OverviewApprovalLike {
  id: string
  title?: string | null
  workspace?: string | null
  target?: string | null
  context?: string | null
  status?: string | null
  createdAt?: unknown
}

export interface ProjectFolderInput {
  uri: string
  name?: string | null
}

export interface ProjectFolderBucket<
  TTrack extends Pick<ProjectTrackRow, 'id' | 'workspace' | 'trackStage' | 'status'> = ProjectTrackRow,
  TThread extends OverviewThreadLike = OverviewThreadLike,
  TTask extends OverviewTaskLike = OverviewTaskLike,
  TApproval extends OverviewApprovalLike = OverviewApprovalLike,
> {
  uri: string
  name: string
  pathLabel: string
  tracks: TTrack[]
  threads: TThread[]
  tasks: TTask[]
  pendingApprovals: TApproval[]
  autoDecisions: TApproval[]
  summary: ProjectTrackStatusSummary
  lastActiveAt: number
}

export interface UncategorizedWorkBucket<
  TThread extends OverviewThreadLike = OverviewThreadLike,
  TTask extends OverviewTaskLike = OverviewTaskLike,
  TApproval extends OverviewApprovalLike = OverviewApprovalLike,
> {
  threads: TThread[]
  tasks: TTask[]
  pendingApprovals: TApproval[]
  autoDecisions: TApproval[]
}

export interface GroupedProjectWork<
  TTrack extends Pick<ProjectTrackRow, 'id' | 'workspace' | 'trackStage' | 'status'> = ProjectTrackRow,
  TThread extends OverviewThreadLike = OverviewThreadLike,
  TTask extends OverviewTaskLike = OverviewTaskLike,
  TApproval extends OverviewApprovalLike = OverviewApprovalLike,
> {
  projects: Array<ProjectFolderBucket<TTrack, TThread, TTask, TApproval>>
  uncategorized: UncategorizedWorkBucket<TThread, TTask, TApproval>
}

function toTimestampMs(value: unknown): number {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : 0
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function resolveCandidateWorkspaceUri(item: { workspace?: string | null; target?: string | null; context?: string | null }): string | null {
  if (item.workspace?.trim()) return item.workspace.trim()
  if (item.target?.trim() && isProjectsFolderWorkspaceUri(item.target)) return item.target.trim()
  if (typeof item.context === 'string' && item.context.trim()) {
    try {
      const parsed = JSON.parse(item.context) as Record<string, unknown>
      const candidate = [parsed.workspace, parsed.workspaceUri, parsed.cwd]
        .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
      if (candidate) return candidate.trim()
    } catch {
      // Non-JSON context cannot carry a structured workspace URI.
    }
  }
  return null
}

function canonicalProjectUriFor(
  workspaceUri: string | null | undefined,
  podBaseUrl?: string | null,
): string | null {
  if (!isProjectsFolderWorkspaceUri(workspaceUri, podBaseUrl)) return null
  const name = extractProjectFolderName(workspaceUri)
  if (!name) return null
  const raw = workspaceUri!.trim()
  try {
    const url = new URL(raw)
    const match = url.pathname.match(/^(.*\/projects\/[^/]+)/iu)
    if (match?.[1]) return `${url.origin}${match[1]}/`
  } catch {
    // Fall through to relative form.
  }
  return `/projects/${encodeURIComponent(name)}/`
}

/**
 * Aggregates Pod `/projects/<name>/` folders, progress tracks, conversations,
 * background tasks, pending approvals, and AI auto-decisions into one row per
 * project folder plus an `uncategorized` bucket for temporary conversations and
 * global approvals.
 */
export function groupWorkByProjectFolder<
  TTrack extends Pick<ProjectTrackRow, 'id' | 'workspace' | 'trackStage' | 'status' | 'updatedAt'> = ProjectTrackRow,
  TThread extends OverviewThreadLike = OverviewThreadLike,
  TTask extends OverviewTaskLike = OverviewTaskLike,
  TApproval extends OverviewApprovalLike = OverviewApprovalLike,
>(input: {
  folders: ReadonlyArray<ProjectFolderInput>
  tracks: ReadonlyArray<TTrack>
  threads: ReadonlyArray<TThread>
  tasks: ReadonlyArray<TTask>
  pendingApprovals: ReadonlyArray<TApproval>
  autoDecisions: ReadonlyArray<TApproval>
  podBaseUrl?: string | null
}): GroupedProjectWork<TTrack, TThread, TTask, TApproval> {
  const byKey = new Map<string, {
    uri: string
    name: string
    tracks: TTrack[]
    threads: TThread[]
    tasks: TTask[]
    pendingApprovals: TApproval[]
    autoDecisions: TApproval[]
    lastActiveAt: number
  }>()

  const ensureBucket = (rawUri: string, explicitName?: string | null) => {
    const canonicalUri = canonicalProjectUriFor(rawUri, input.podBaseUrl) ?? normalizeContainerUri(rawUri)
    const name = explicitName?.trim() || extractProjectFolderName(canonicalUri) || canonicalUri
    const key = name.toLocaleLowerCase()
    const existing = byKey.get(key)
    if (existing) {
      if (canonicalUri && !existing.uri) existing.uri = canonicalUri
      return existing
    }
    const created = {
      uri: canonicalUri,
      name,
      tracks: [] as TTrack[],
      threads: [] as TThread[],
      tasks: [] as TTask[],
      pendingApprovals: [] as TApproval[],
      autoDecisions: [] as TApproval[],
      lastActiveAt: 0,
    }
    byKey.set(key, created)
    return created
  }

  for (const folder of input.folders) {
    if (!folder.uri?.trim()) continue
    ensureBucket(folder.uri, folder.name)
  }

  for (const track of input.tracks) {
    const canonical = canonicalProjectUriFor(track.workspace, input.podBaseUrl)
    if (!canonical) continue
    const bucket = ensureBucket(canonical)
    bucket.tracks.push(track)
    bucket.lastActiveAt = Math.max(bucket.lastActiveAt, toTimestampMs(track.updatedAt))
  }

  const uncategorized: UncategorizedWorkBucket<TThread, TTask, TApproval> = {
    threads: [],
    tasks: [],
    pendingApprovals: [],
    autoDecisions: [],
  }

  for (const thread of input.threads) {
    const canonical = canonicalProjectUriFor(thread.workspace, input.podBaseUrl)
    if (!canonical) {
      uncategorized.threads.push(thread)
      continue
    }
    const bucket = ensureBucket(canonical)
    bucket.threads.push(thread)
    bucket.lastActiveAt = Math.max(bucket.lastActiveAt, toTimestampMs(thread.updatedAt))
  }

  for (const task of input.tasks) {
    const canonical = canonicalProjectUriFor(task.workspace, input.podBaseUrl)
    if (!canonical) {
      uncategorized.tasks.push(task)
      continue
    }
    const bucket = ensureBucket(canonical)
    bucket.tasks.push(task)
    bucket.lastActiveAt = Math.max(bucket.lastActiveAt, toTimestampMs(task.updatedAt))
  }

  for (const approval of input.pendingApprovals) {
    const canonical = canonicalProjectUriFor(resolveCandidateWorkspaceUri(approval), input.podBaseUrl)
    if (!canonical) {
      uncategorized.pendingApprovals.push(approval)
      continue
    }
    const bucket = ensureBucket(canonical)
    bucket.pendingApprovals.push(approval)
    bucket.lastActiveAt = Math.max(bucket.lastActiveAt, toTimestampMs(approval.createdAt))
  }

  for (const decision of input.autoDecisions) {
    const canonical = canonicalProjectUriFor(resolveCandidateWorkspaceUri(decision), input.podBaseUrl)
    if (!canonical) {
      uncategorized.autoDecisions.push(decision)
      continue
    }
    const bucket = ensureBucket(canonical)
    bucket.autoDecisions.push(decision)
    bucket.lastActiveAt = Math.max(bucket.lastActiveAt, toTimestampMs(decision.createdAt))
  }

  const projects: Array<ProjectFolderBucket<TTrack, TThread, TTask, TApproval>> = [...byKey.values()]
    .map((bucket) => ({
      uri: bucket.uri,
      name: bucket.name,
      pathLabel: `/projects/${bucket.name}/`,
      tracks: bucket.tracks,
      threads: bucket.threads,
      tasks: bucket.tasks,
      pendingApprovals: bucket.pendingApprovals,
      autoDecisions: bucket.autoDecisions,
      summary: projectTrackStatusSummary(bucket.tracks),
      lastActiveAt: bucket.lastActiveAt,
    }))
    .sort((left, right) => (
      right.pendingApprovals.length - left.pendingApprovals.length
      || right.lastActiveAt - left.lastActiveAt
      || left.name.localeCompare(right.name)
    ))

  return { projects, uncategorized }
}

export function isProjectTrackStatus(value: string): value is ProjectTrackStatus {
  return (
    value === 'pending_decision'
    || value === 'active'
    || value === 'blocked'
    || value === 'done'
    || value === 'archived'
  )
}

export function isProjectTrackStage(value: string): value is ProjectTrackStage {
  return TRACK_STAGE_MAP.has(value)
}
