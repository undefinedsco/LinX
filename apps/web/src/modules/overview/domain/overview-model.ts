import type { ProjectFeatureRow, ProjectFeatureStage, ProjectFeatureStatus } from '../data/project-feature-schema'

export interface RoadmapStageSpec {
  id: ProjectFeatureStage
  label: string
  shortLabel: string
  order: number
}

export const ROADMAP_STAGES: readonly RoadmapStageSpec[] = [
  { id: 'design', label: '设计', shortLabel: '设计', order: 0 },
  { id: 'dev', label: '开发', shortLabel: '开发', order: 1 },
  { id: 'verify', label: '验收', shortLabel: '验收', order: 2 },
  { id: 'staging', label: 'staging', shortLabel: 'staging', order: 3 },
  { id: 'live', label: '上线', shortLabel: '上线', order: 4 },
] as const

export const ROADMAP_STAGE_MAP = new Map<string, RoadmapStageSpec>(
  ROADMAP_STAGES.map((stage) => [stage.id, stage]),
)

export function getRoadmapStageSpec(stage: string | null | undefined): RoadmapStageSpec {
  if (stage && ROADMAP_STAGE_MAP.has(stage)) {
    return ROADMAP_STAGE_MAP.get(stage)!
  }
  return ROADMAP_STAGES[0]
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
  const normalized = trimmed
    .replace(/[\\/?#%]+/gu, '-')
    .replace(/\s+/gu, '-')
    .replace(/[^a-z0-9\u4e00-\u9fff._-]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/^[.-]+|[.-]+$/gu, '')
  return normalized
}

export function buildProjectFolderUri(podBaseUrl: string, slug: string): string {
  const base = normalizeContainerUri(podBaseUrl)
  const cleanSlug = sanitizeProjectSlug(slug)
  if (!base || !cleanSlug) {
    throw new Error('项目文件夹地址需要有效的 Pod 根地址和项目标识')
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
  const folderName = extractProjectFolderName(raw)
  if (!folderName) return false

  if (!podBaseUrl) return true
  const base = normalizeContainerUri(podBaseUrl)
  if (!base) return true
  try {
    const baseUrl = new URL(base)
    const targetUrl = new URL(raw)
    if (baseUrl.origin !== targetUrl.origin) return false
    const expectedPrefix = `${baseUrl.pathname}projects/`
    return targetUrl.pathname.startsWith(expectedPrefix)
  } catch {
    return false
  }
}

export interface ProjectFeatureStatusSummary {
  total: number
  design: number
  dev: number
  verify: number
  staging: number
  live: number
  blocked: number
  done: number
}

export function projectFeatureStatusSummary(
  features: ReadonlyArray<Pick<ProjectFeatureRow, 'roadmapStage' | 'status'>>,
): ProjectFeatureStatusSummary {
  const summary: ProjectFeatureStatusSummary = {
    total: features.length,
    design: 0,
    dev: 0,
    verify: 0,
    staging: 0,
    live: 0,
    blocked: 0,
    done: 0,
  }
  for (const feature of features) {
    if (feature.status === 'blocked') summary.blocked += 1
    if (feature.status === 'done' || feature.roadmapStage === 'live') summary.done += 1
    switch (feature.roadmapStage) {
      case 'design':
        summary.design += 1
        break
      case 'dev':
        summary.dev += 1
        break
      case 'verify':
        summary.verify += 1
        break
      case 'staging':
        summary.staging += 1
        break
      case 'live':
        summary.live += 1
        break
      default:
        summary.design += 1
        break
    }
  }
  return summary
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
  TFeature extends Pick<ProjectFeatureRow, 'id' | 'workspace' | 'roadmapStage' | 'status'> = ProjectFeatureRow,
  TThread extends OverviewThreadLike = OverviewThreadLike,
  TTask extends OverviewTaskLike = OverviewTaskLike,
  TApproval extends OverviewApprovalLike = OverviewApprovalLike,
> {
  uri: string
  name: string
  pathLabel: string
  features: TFeature[]
  threads: TThread[]
  tasks: TTask[]
  pendingApprovals: TApproval[]
  autoDecisions: TApproval[]
  summary: ProjectFeatureStatusSummary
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
  TFeature extends Pick<ProjectFeatureRow, 'id' | 'workspace' | 'roadmapStage' | 'status'> = ProjectFeatureRow,
  TThread extends OverviewThreadLike = OverviewThreadLike,
  TTask extends OverviewTaskLike = OverviewTaskLike,
  TApproval extends OverviewApprovalLike = OverviewApprovalLike,
> {
  projects: Array<ProjectFolderBucket<TFeature, TThread, TTask, TApproval>>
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
 * Aggregates Pod `/projects/<name>/` folders, roadmap features, threads,
 * background tasks, pending approvals, and AI auto-decisions into one row per
 * project folder plus an `uncategorized` bucket for temporary sessions and
 * global approvals.
 */
export function groupWorkByProjectFolder<
  TFeature extends Pick<ProjectFeatureRow, 'id' | 'workspace' | 'roadmapStage' | 'status' | 'updatedAt'> = ProjectFeatureRow,
  TThread extends OverviewThreadLike = OverviewThreadLike,
  TTask extends OverviewTaskLike = OverviewTaskLike,
  TApproval extends OverviewApprovalLike = OverviewApprovalLike,
>(input: {
  folders: ReadonlyArray<ProjectFolderInput>
  features: ReadonlyArray<TFeature>
  threads: ReadonlyArray<TThread>
  tasks: ReadonlyArray<TTask>
  pendingApprovals: ReadonlyArray<TApproval>
  autoDecisions: ReadonlyArray<TApproval>
  podBaseUrl?: string | null
}): GroupedProjectWork<TFeature, TThread, TTask, TApproval> {
  const byKey = new Map<string, {
    uri: string
    name: string
    features: TFeature[]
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
      features: [] as TFeature[],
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

  for (const feature of input.features) {
    const canonical = canonicalProjectUriFor(feature.workspace, input.podBaseUrl)
    if (!canonical) continue
    const bucket = ensureBucket(canonical)
    bucket.features.push(feature)
    bucket.lastActiveAt = Math.max(bucket.lastActiveAt, toTimestampMs(feature.updatedAt))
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

  const projects: Array<ProjectFolderBucket<TFeature, TThread, TTask, TApproval>> = [...byKey.values()]
    .map((bucket) => ({
      uri: bucket.uri,
      name: bucket.name,
      pathLabel: `/projects/${bucket.name}/`,
      features: bucket.features,
      threads: bucket.threads,
      tasks: bucket.tasks,
      pendingApprovals: bucket.pendingApprovals,
      autoDecisions: bucket.autoDecisions,
      summary: projectFeatureStatusSummary(bucket.features),
      lastActiveAt: bucket.lastActiveAt,
    }))
    .sort((left, right) => (
      right.pendingApprovals.length - left.pendingApprovals.length
      || right.lastActiveAt - left.lastActiveAt
      || left.name.localeCompare(right.name)
    ))

  return { projects, uncategorized }
}

export function isProjectFeatureStatus(value: string): value is ProjectFeatureStatus {
  return value === 'active' || value === 'blocked' || value === 'done' || value === 'archived'
}

export function isProjectFeatureStage(value: string): value is ProjectFeatureStage {
  return ROADMAP_STAGE_MAP.has(value)
}
