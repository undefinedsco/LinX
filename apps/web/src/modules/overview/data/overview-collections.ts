import { useEffect, useMemo } from 'react'
import { useLiveQuery } from '@tanstack/react-db'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createContainerAt,
  getContainedResourceUrlAll,
  getSolidDataset,
} from '@inrupt/solid-client'
import {
  issueResource,
  taskResource,
  type ApprovalRow,
  type GrantRow,
  type IssueInsert,
  type IssueRow,
  type SolidDatabase,
  type TaskInsert,
  type TaskRow,
} from '@undefineds.co/models'
import {
  autoJudgePhase,
  encodeAutoJudgeGrantTags,
  readAutoJudgeState,
  type AutoJudgeState,
} from '@linx/agent-runtime/auto-judge'
import { createPodCollection } from '@/lib/data/pod-collection'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { rebindPodCollections } from '@/lib/data/pod-collection-rebind'
import { deleteExactRecord, updateExactRecord } from '@/lib/data/exact-records'
import { assertInsertValuesBelongToCurrentPod } from '@/lib/data/pod-write-guard'
import { queryClient } from '@/providers/query-provider'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { approvalCollection, grantCollection, useResolveInboxApproval } from '@/modules/inbox'
import { useAutoJudgeActions } from '@/modules/inbox/data/auto-judge'
import { emptyProjectContext, writeProjectContext } from '@/modules/chat/services/project-context'
import { symphonyIssueCollection, symphonyTaskCollection } from '@/modules/symphony/collections'
import {
  assignProjectTrackReviewerSession,
  projectTrackResource,
  rotateProjectTrackOwnerSession,
  type AssignReviewerSessionInput,
  type ProjectTrackInsert,
  type ProjectTrackRow,
  type ProjectTrackStage,
  type ProjectTrackStatus,
  type ProjectTrackUpdate,
  type RotateOwnerSessionInput,
} from './project-track-schema'
import {
  buildProjectFolderUri,
  extractProjectFolderName,
  isProjectsFolderWorkspaceUri,
  normalizeContainerUri,
  sanitizeProjectSlug,
  type ProjectFolderInput,
} from '../domain/overview-model'
import {
  buildRoadmapTaskMetadata,
  mergeCanonicalAndLegacyRoadmapItems,
  readRoadmapTaskMetadata,
  stageAndStatusToIssueTaskStatus,
  type RoadmapItem,
} from '../domain/roadmap-issue-model'

let dbGetter: (() => SolidDatabase | null) | null = null
let currentOverviewDatabase: SolidDatabase | null = null

export function setOverviewDatabaseGetter(getter: () => SolidDatabase | null) {
  dbGetter = getter
}

function getDb(): SolidDatabase | null {
  return dbGetter?.() ?? null
}

export const projectTrackCollection = createPodCollection<
  typeof projectTrackResource,
  ProjectTrackRow,
  ProjectTrackInsert
>({
  resource: projectTrackResource,
  queryKey: ['overview', 'project-tracks'],
  queryClient,
  getDb,
  orderBy: { column: 'updatedAt', direction: 'desc' },
  getKey: (item) => {
    if (!item.id) throw new Error('ProjectTrack record is missing id.')
    return item.id
  },
})

export async function initializeOverviewCollections(db: SolidDatabase | null): Promise<void> {
  if (currentOverviewDatabase === db) return
  currentOverviewDatabase = db
  setOverviewDatabaseGetter(() => db)
  try {
    await rebindPodCollections([
      {
        collection: projectTrackCollection,
        cancelInFlight: () => queryClient.cancelQueries({ queryKey: ['overview', 'project-tracks'], exact: true }),
      },
    ], Boolean(db))
  } catch (error) {
    if (currentOverviewDatabase === db) currentOverviewDatabase = null
    throw error
  }
}

/**
 * Acquires live Pod subscriptions for the Projects workspace (canonical Symphony
 * issues & tasks, approvals, grants, plus read-only legacy project tracks) only
 * while the Projects workspace is mounted. Ref-counted in `createPodCollection`,
 * so concurrent mounts share one channel and Chat boot never opens extra sockets.
 */
export function useOverviewLiveSubscriptions(): void {
  const { db } = useSolidDatabase()

  useEffect(() => {
    if (!db) return
    let cancelled = false
    const releases: Array<() => Promise<void> | void> = []

    for (const collection of [
      symphonyIssueCollection,
      symphonyTaskCollection,
      approvalCollection,
      grantCollection,
      projectTrackCollection,
    ]) {
      const subscribe = (collection as { subscribeToPod?: (targetDb: SolidDatabase) => Promise<() => Promise<void> | void> }).subscribeToPod
      if (typeof subscribe !== 'function') continue
      void subscribe(db)
        .then((release) => {
          if (cancelled) {
            void release()
            return
          }
          releases.push(release)
        })
        .catch(() => {
          // Collection query state surfaces load errors with retry UI.
        })
    }

    return () => {
      cancelled = true
      for (const release of releases) void release()
    }
  }, [db])
}

/**
 * Primary Roadmap read hook: reads canonical Symphony `issueResource` /
 * `taskResource` scoped by `workspace = /projects/<slug>/` with non-destructive
 * read-fallback for legacy `/.data/project-tracks/*.ttl` records.
 */
export function useProjectTracks(workspaceUri?: string | null) {
  const qc = useQueryClient()
  const issuesQuery = useLiveQuery(symphonyIssueCollection)
  const tasksQuery = useLiveQuery(symphonyTaskCollection)
  const legacyQuery = useLiveQuery(projectTrackCollection)

  const merged = useMemo(
    () => mergeCanonicalAndLegacyRoadmapItems({
      issues: (issuesQuery.data ?? []) as IssueRow[],
      tasks: (tasksQuery.data ?? []) as TaskRow[],
      legacyTracks: (legacyQuery.data ?? []) as ProjectTrackRow[],
      workspaceUri,
    }),
    [issuesQuery.data, legacyQuery.data, tasksQuery.data, workspaceUri],
  )

  const isLoading = Boolean(issuesQuery.isLoading || tasksQuery.isLoading)
  const isError = Boolean(
    (issuesQuery as { isError?: boolean }).isError
    || (tasksQuery as { isError?: boolean }).isError
    || (legacyQuery as { isError?: boolean }).isError,
  )
  const refetch = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['symphony', 'issues'] }),
    qc.invalidateQueries({ queryKey: ['symphony', 'tasks'] }),
    qc.invalidateQueries({ queryKey: ['overview', 'project-tracks'] }),
  ])

  return {
    data: merged.items,
    canonicalCount: merged.canonicalCount,
    legacyItems: merged.legacyItems,
    isLoading,
    isError,
    refetch,
  }
}

export interface CreateProjectTrackInput {
  workspace: string
  title: string
  description?: string | null
  trackStage?: ProjectTrackStage
  status?: ProjectTrackStatus
  tags?: string[]
  ownerSessionRef?: string | null
  ownerSessionLabel?: string | null
  ownerSessionHealth?: string | null
  reviewerSessionRef?: string | null
  reviewerSessionLabel?: string | null
  handoffSummary?: string | null
  metadata?: Record<string, unknown> | null
  legacyTrackId?: string | null
}

function buildCanonicalIri(
  resource: typeof issueResource | typeof taskResource,
  id: string,
  webId: string | undefined,
  podBaseUrl: string | null,
  fallbackPath: string,
): string {
  if (webId) {
    try {
      const key = id.includes('#') ? id.slice(id.indexOf('#') + 1) : id.replace(/\.ttl$/u, '')
      return resource.buildIri(webId, { id: key })
    } catch {
      // Fall through to podBaseUrl assembly below.
    }
  }
  if (podBaseUrl) {
    return `${normalizeContainerUri(podBaseUrl)}${fallbackPath}${id}`
  }
  return id
}

function isRoadmapItem(track: ProjectTrackRow | RoadmapItem): track is RoadmapItem {
  return 'source' in track
}

const migratingLegacyTrackIds = new Set<string>()

function buildLegacyMigrationKey(legacyTrackId: string): string {
  const cleaned = legacyTrackId
    .trim()
    .replace(/\.ttl$/iu, '')
    .replace(/[^a-zA-Z0-9_-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .toLowerCase()
  return `roadmap-legacy-${cleaned || 'item'}`
}

function collectExistingLegacyTrackIds(): Set<string> {
  const ids = new Set<string>()
  const state = (symphonyTaskCollection as { state?: Map<string, TaskRow> }).state
  if (state && typeof state.values === 'function') {
    for (const task of state.values()) {
      const legacyId = readRoadmapTaskMetadata(task).legacyTrackId
      if (typeof legacyId === 'string' && legacyId.trim()) {
        ids.add(legacyId.trim())
      }
    }
  }
  return ids
}

async function insertCanonicalIssueTask(input: {
  db: SolidDatabase
  webId: string | undefined
  data: CreateProjectTrackInput
}): Promise<RoadmapItem> {
  const { db, webId, data } = input
  const now = new Date()
  const key = data.legacyTrackId?.trim()
    ? buildLegacyMigrationKey(data.legacyTrackId)
    : `roadmap-${crypto.randomUUID().slice(0, 12)}`
  const issueId = issueResource.buildId({ id: key })
  const taskId = taskResource.buildId({ id: key })
  const podBaseUrl = resolveCurrentPodBaseUrl(db)
  const issueIri = buildCanonicalIri(issueResource, issueId, webId, podBaseUrl, '.data/issues/')
  const taskIri = buildCanonicalIri(taskResource, taskId, webId, podBaseUrl, '.data/task/')

  const stage: ProjectTrackStage = data.trackStage ?? 'planned'
  const status: ProjectTrackStatus = data.status ?? 'active'
  const { issueStatus, taskStatus } = stageAndStatusToIssueTaskStatus(stage, status)
  const workspace = normalizeContainerUri(data.workspace)
  const title = data.title.trim()
  const description = data.description?.trim() || undefined
  const tags = data.tags && data.tags.length > 0 ? data.tags : undefined

  const taskMetadata = buildRoadmapTaskMetadata(data.metadata, {
    trackStage: stage,
    ownerSessionRef: data.ownerSessionRef?.trim() || null,
    ownerSessionLabel: data.ownerSessionLabel?.trim() || null,
    ownerSessionHealth: data.ownerSessionHealth ?? null,
    reviewerSessionRef: data.reviewerSessionRef?.trim() || null,
    reviewerSessionLabel: data.reviewerSessionLabel?.trim() || null,
    handoffSummary: data.handoffSummary?.trim() || null,
    ...(data.legacyTrackId ? { legacyTrackId: data.legacyTrackId } : {}),
  })

  const issueRow: IssueInsert = {
    id: issueId,
    title,
    description,
    status: issueStatus,
    priority: 'medium',
    labels: tags,
    thread: data.ownerSessionRef?.trim() || undefined,
    tasks: [taskIri],
    createdBy: webId,
    createdAt: now,
    updatedAt: now,
    ...(issueStatus === 'closed' ? { closedAt: now } : {}),
  }

  const taskRow: TaskInsert = {
    id: taskId,
    title,
    instruction: description || title,
    notes: description,
    issue: issueIri,
    workspace,
    status: taskStatus,
    priority: 'medium',
    source: issueIri,
    metadata: taskMetadata,
    createdAt: now,
    updatedAt: now,
    ...(taskStatus === 'completed' ? { completedAt: now } : {}),
  }

  await db.insert(issueResource as any).values(issueRow as any).execute()
  try {
    await db.insert(taskResource as any).values(taskRow as any).execute()
  } catch (error) {
    // Best-effort rollback so a failed Task insert never leaves a dangling invisible Issue.
    await updateExactRecord(db, issueResource as any, issueId, {
      deletedAt: now,
      updatedAt: now,
    }).catch(() => undefined)
    throw error
  }

  return {
    id: issueId,
    workspace,
    title,
    description: description ?? undefined,
    trackStage: stage,
    status,
    tags: tags ?? undefined,
    ownerSessionRef: taskMetadata.ownerSessionRef ?? undefined,
    ownerSessionLabel: taskMetadata.ownerSessionLabel ?? undefined,
    ownerSessionHealth: taskMetadata.ownerSessionHealth ?? undefined,
    reviewerSessionRef: taskMetadata.reviewerSessionRef ?? undefined,
    reviewerSessionLabel: taskMetadata.reviewerSessionLabel ?? undefined,
    handoffSummary: taskMetadata.handoffSummary ?? undefined,
    metadata: taskMetadata,
    createdAt: now,
    updatedAt: now,
    source: 'issue',
    issueId,
    taskId,
    issue: issueRow as IssueRow,
    task: taskRow as TaskRow,
    legacyTrack: null,
  }
}

async function applyPatchToRoadmapItem(input: {
  db: SolidDatabase
  webId: string | undefined
  track: ProjectTrackRow | RoadmapItem
  patch: Partial<ProjectTrackUpdate>
}): Promise<RoadmapItem> {
  const { db, webId, track } = input
  const now = input.patch.updatedAt instanceof Date ? input.patch.updatedAt : new Date()
  const nextStage = (input.patch.trackStage ?? track.trackStage) as ProjectTrackStage
  const nextStatus = (input.patch.status ?? track.status) as ProjectTrackStatus
  const nextTitle = input.patch.title !== undefined ? input.patch.title : track.title
  const nextDescription = input.patch.description !== undefined ? input.patch.description : track.description
  const nextTags = input.patch.tags !== undefined ? input.patch.tags : track.tags
  const nextOwnerRef = input.patch.ownerSessionRef !== undefined ? input.patch.ownerSessionRef : track.ownerSessionRef
  const nextOwnerLabel = input.patch.ownerSessionLabel !== undefined ? input.patch.ownerSessionLabel : track.ownerSessionLabel
  const nextOwnerHealth = input.patch.ownerSessionHealth !== undefined ? input.patch.ownerSessionHealth : track.ownerSessionHealth
  const nextReviewerRef = input.patch.reviewerSessionRef !== undefined ? input.patch.reviewerSessionRef : track.reviewerSessionRef
  const nextReviewerLabel = input.patch.reviewerSessionLabel !== undefined ? input.patch.reviewerSessionLabel : track.reviewerSessionLabel
  const nextHandoff = input.patch.handoffSummary !== undefined ? input.patch.handoffSummary : track.handoffSummary
  const existingTask = isRoadmapItem(track) ? track.task : null
  const nextMetadata = buildRoadmapTaskMetadata(existingTask?.metadata ?? track.metadata, {
    ...(input.patch.metadata && typeof input.patch.metadata === 'object' ? input.patch.metadata : {}),
    trackStage: nextStage,
    ownerSessionRef: nextOwnerRef ?? null,
    ownerSessionLabel: nextOwnerLabel ?? null,
    ownerSessionHealth: nextOwnerHealth ?? null,
    reviewerSessionRef: nextReviewerRef ?? null,
    reviewerSessionLabel: nextReviewerLabel ?? null,
    handoffSummary: nextHandoff ?? null,
  })

  // Promote legacy project-tracks records into canonical Issue + Task on edit (never lose original).
  if (!isRoadmapItem(track) || track.source === 'legacy_track') {
    return insertCanonicalIssueTask({
      db,
      webId,
      data: {
        workspace: track.workspace,
        title: nextTitle,
        description: nextDescription,
        trackStage: nextStage,
        status: nextStatus,
        tags: Array.isArray(nextTags) ? nextTags : undefined,
        ownerSessionRef: nextOwnerRef,
        ownerSessionLabel: nextOwnerLabel,
        ownerSessionHealth: nextOwnerHealth,
        reviewerSessionRef: nextReviewerRef,
        reviewerSessionLabel: nextReviewerLabel,
        handoffSummary: nextHandoff,
        metadata: nextMetadata,
        legacyTrackId: track.id,
      },
    })
  }

  const { issueStatus, taskStatus } = stageAndStatusToIssueTaskStatus(nextStage, nextStatus)

  if (track.issueId) {
    await updateExactRecord(db, issueResource as any, track.issueId, {
      title: nextTitle,
      description: nextDescription ?? undefined,
      status: issueStatus,
      labels: Array.isArray(nextTags) ? nextTags : undefined,
      thread: nextOwnerRef ?? undefined,
      updatedAt: now,
      closedAt: issueStatus === 'closed' ? now : null,
    })
  }

  if (track.taskId) {
    await updateExactRecord(db, taskResource as any, track.taskId, {
      title: nextTitle,
      instruction: (nextDescription && nextDescription.trim()) || nextTitle,
      notes: nextDescription ?? undefined,
      status: taskStatus,
      metadata: nextMetadata,
      updatedAt: now,
      completedAt: taskStatus === 'completed' ? now : null,
    })
  }

  return {
    ...track,
    title: nextTitle,
    description: nextDescription ?? undefined,
    trackStage: nextStage,
    status: nextStatus,
    tags: nextTags ?? undefined,
    ownerSessionRef: nextOwnerRef ?? undefined,
    ownerSessionLabel: nextOwnerLabel ?? undefined,
    ownerSessionHealth: nextOwnerHealth ?? undefined,
    reviewerSessionRef: nextReviewerRef ?? undefined,
    reviewerSessionLabel: nextReviewerLabel ?? undefined,
    handoffSummary: nextHandoff ?? undefined,
    metadata: nextMetadata,
    updatedAt: now,
  }
}

export function useProjectTrackMutations() {
  const { session } = useSession()
  const qc = useQueryClient()
  const invalidate = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['symphony', 'issues'] }),
    qc.invalidateQueries({ queryKey: ['symphony', 'tasks'] }),
    qc.invalidateQueries({ queryKey: ['overview', 'project-tracks'] }),
  ])

  const createTrack = useMutation({
    mutationFn: async (input: CreateProjectTrackInput) => {
      const db = getDb()
      if (!db) throw new Error('当前空间尚未准备好')
      return insertCanonicalIssueTask({ db, webId: session.info.webId, data: input })
    },
    onSuccess: invalidate,
  })

  const updateTrack = useMutation({
    mutationFn: async (input: { track: ProjectTrackRow | RoadmapItem; patch: Partial<ProjectTrackUpdate> }) => {
      const db = getDb()
      if (!db) throw new Error('当前空间尚未准备好')
      return applyPatchToRoadmapItem({
        db,
        webId: session.info.webId,
        track: input.track,
        patch: input.patch,
      })
    },
    onSuccess: invalidate,
  })

  const rotateOwnerSession = useMutation({
    mutationFn: async (input: { track: ProjectTrackRow | RoadmapItem } & RotateOwnerSessionInput) => {
      const db = getDb()
      if (!db) throw new Error('当前空间尚未准备好')
      const patch = rotateProjectTrackOwnerSession(input.track, input)
      return applyPatchToRoadmapItem({
        db,
        webId: session.info.webId,
        track: input.track,
        patch,
      })
    },
    onSuccess: invalidate,
  })

  const assignReviewerSession = useMutation({
    mutationFn: async (input: { track: ProjectTrackRow | RoadmapItem } & AssignReviewerSessionInput) => {
      const db = getDb()
      if (!db) throw new Error('当前空间尚未准备好')
      const patch = assignProjectTrackReviewerSession(input.track, input)
      return applyPatchToRoadmapItem({
        db,
        webId: session.info.webId,
        track: input.track,
        patch,
      })
    },
    onSuccess: invalidate,
  })

  const deleteTrack = useMutation({
    mutationFn: async (target: string | ProjectTrackRow | RoadmapItem) => {
      const db = getDb()
      if (!db) throw new Error('当前空间尚未准备好')
      if (typeof target !== 'string' && isRoadmapItem(target) && target.source === 'issue') {
        const now = new Date()
        if (target.issueId) {
          await updateExactRecord(db, issueResource as any, target.issueId, {
            deletedAt: now,
            updatedAt: now,
          })
          if (target.taskId) {
            await updateExactRecord(db, taskResource as any, target.taskId, {
              status: 'cancelled',
              updatedAt: now,
            })
          }
          return target.issueId
        }
        if (target.taskId) {
          await deleteExactRecord(db, taskResource as any, target.taskId)
          return target.taskId
        }
      }
      const legacyId = typeof target === 'string' ? target : target.id
      await deleteExactRecord(db, projectTrackResource as any, legacyId)
      return legacyId
    },
    onSuccess: invalidate,
  })

  const migrateLegacyTracks = useMutation({
    mutationFn: async (legacyItems: ReadonlyArray<RoadmapItem>) => {
      const db = getDb()
      if (!db) throw new Error('当前空间尚未准备好')
      const existingLegacyIds = collectExistingLegacyTrackIds()
      const migrated: RoadmapItem[] = []
      for (const item of legacyItems) {
        if (item.source !== 'legacy_track') continue
        const legacyId = item.id?.trim()
        if (!legacyId || existingLegacyIds.has(legacyId) || migratingLegacyTrackIds.has(legacyId)) {
          continue
        }
        migratingLegacyTrackIds.add(legacyId)
        try {
          const created = await insertCanonicalIssueTask({
            db,
            webId: session.info.webId,
            data: {
              workspace: item.workspace,
              title: item.title,
              description: item.description,
              trackStage: item.trackStage as ProjectTrackStage,
              status: item.status as ProjectTrackStatus,
              tags: Array.isArray(item.tags) ? item.tags : undefined,
              ownerSessionRef: item.ownerSessionRef,
              ownerSessionLabel: item.ownerSessionLabel,
              ownerSessionHealth: item.ownerSessionHealth,
              reviewerSessionRef: item.reviewerSessionRef,
              reviewerSessionLabel: item.reviewerSessionLabel,
              handoffSummary: item.handoffSummary,
              metadata: readRoadmapTaskMetadata(item.task ?? { metadata: item.metadata }),
              legacyTrackId: legacyId,
            },
          })
          existingLegacyIds.add(legacyId)
          migrated.push(created)
        } finally {
          migratingLegacyTrackIds.delete(legacyId)
        }
      }
      return migrated
    },
    onSuccess: invalidate,
  })

  return {
    createTrack,
    updateTrack,
    rotateOwnerSession,
    assignReviewerSession,
    deleteTrack,
    migrateLegacyTracks,
  }
}

function isNotFoundError(error: unknown): boolean {
  const status = (error as { statusCode?: number; status?: number; response?: { status?: number } } | null)
  if (status?.statusCode === 404 || status?.status === 404 || status?.response?.status === 404) return true
  return /\b404\b/u.test(error instanceof Error ? error.message : String(error))
}

function isConflictError(error: unknown): boolean {
  const status = (error as { statusCode?: number; status?: number; response?: { status?: number } } | null)
  if (status?.statusCode === 409 || status?.status === 409 || status?.statusCode === 412 || status?.status === 412) {
    return true
  }
  return /\b(409|412)\b/u.test(error instanceof Error ? error.message : String(error))
}

export async function listPodProjectContainers(input: {
  podBaseUrl: string
  authFetch: typeof fetch
}): Promise<ProjectFolderInput[]> {
  const projectsUrl = `${normalizeContainerUri(input.podBaseUrl)}projects/`
  try {
    const dataset = await getSolidDataset(projectsUrl, { fetch: input.authFetch })
    return getContainedResourceUrlAll(dataset)
      .filter((url) => url.endsWith('/'))
      .map((url) => ({
        uri: normalizeContainerUri(url),
        name: extractProjectFolderName(url) ?? url,
      }))
  } catch (error) {
    if (isNotFoundError(error)) return []
    throw error
  }
}

export interface PodContainerEntry {
  url: string
  name: string
  isContainer: boolean
}

export async function listPodFolderContents(input: {
  containerUri: string
  authFetch: typeof fetch
}): Promise<PodContainerEntry[]> {
  const targetUrl = normalizeContainerUri(input.containerUri)
  if (!targetUrl) return []
  try {
    const dataset = await getSolidDataset(targetUrl, { fetch: input.authFetch })
    return getContainedResourceUrlAll(dataset)
      .map((url) => {
        const isContainer = url.endsWith('/')
        const clean = url.replace(/\/+$/u, '')
        const rawName = clean.slice(clean.lastIndexOf('/') + 1)
        let name = rawName
        try {
          name = decodeURIComponent(rawName)
        } catch {
          // Keep raw name when not percent-encoded.
        }
        return { url, name, isContainer }
      })
      .sort((left, right) => (
        Number(right.isContainer) - Number(left.isContainer)
        || left.name.localeCompare(right.name)
      ))
  } catch (error) {
    if (isNotFoundError(error)) return []
    throw error
  }
}

export function usePodProjectFolders(extraWorkspaceUris: ReadonlyArray<string | null | undefined> = []) {
  const { session } = useSession()
  const { db } = useSolidDatabase()
  const qc = useQueryClient()
  const podBaseUrl = db ? resolveCurrentPodBaseUrl(db) : null

  const query = useQuery({
    queryKey: ['overview', 'pod-project-folders', podBaseUrl],
    enabled: Boolean(podBaseUrl && session.fetch),
    queryFn: () => listPodProjectContainers({
      podBaseUrl: podBaseUrl!,
      authFetch: session.fetch,
    }),
  })

  const folders = useMemo(() => {
    const byName = new Map<string, ProjectFolderInput>()
    for (const folder of query.data ?? []) {
      const name = folder.name?.trim() || extractProjectFolderName(folder.uri)
      if (!name) continue
      byName.set(name.toLocaleLowerCase(), { uri: normalizeContainerUri(folder.uri), name })
    }
    for (const rawUri of extraWorkspaceUris) {
      if (!isProjectsFolderWorkspaceUri(rawUri, podBaseUrl)) continue
      const name = extractProjectFolderName(rawUri)
      if (!name || byName.has(name.toLocaleLowerCase())) continue
      const normalized = normalizeContainerUri(rawUri)
      try {
        const parsed = new URL(normalized)
        const match = parsed.pathname.match(/^(.*\/projects\/[^/]+)/iu)
        if (match?.[1]) {
          byName.set(name.toLocaleLowerCase(), { uri: `${parsed.origin}${match[1]}/`, name })
        }
      } catch {
        byName.set(name.toLocaleLowerCase(), { uri: normalized, name })
      }
    }
    return [...byName.values()]
  }, [extraWorkspaceUris, podBaseUrl, query.data])

  const createProjectFolderMutation = useMutation({
    mutationFn: async (name: string) => {
      if (!podBaseUrl || !session.fetch || !db) {
        throw new Error('当前空间未就绪，暂时不能创建项目文件夹')
      }
      const slug = sanitizeProjectSlug(name)
      if (!slug) {
        throw new Error('请输入有效的项目名称')
      }
      const folderUri = buildProjectFolderUri(podBaseUrl, slug)
      try {
        await createContainerAt(folderUri, { fetch: session.fetch })
      } catch (error) {
        if (!isConflictError(error)) throw error
      }
      const empty = emptyProjectContext(folderUri)
      await writeProjectContext({
        db,
        previous: empty,
        context: {
          ...empty,
          instructions: name.trim() !== slug ? `${name.trim()}\n` : '',
        },
      })
      return { uri: folderUri, name: slug }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['overview', 'pod-project-folders', podBaseUrl] }),
  })

  return {
    podBaseUrl,
    folders,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
    createProjectFolder: createProjectFolderMutation.mutateAsync,
    isCreatingFolder: createProjectFolderMutation.isPending,
  }
}

export interface OverviewAiDecisionItem {
  id: string
  approval: ApprovalRow
  state: AutoJudgeState
  grant: GrantRow | null
  title: string
  reason: string
  risk: string
  grantId: string | null
  reviewed: boolean
  decidedAt: string | null
  workspace: string | null
}

function resolveApprovalWorkspace(approval: ApprovalRow): string | null {
  if (typeof approval.target === 'string' && isProjectsFolderWorkspaceUri(approval.target)) {
    return approval.target
  }
  if (typeof approval.context === 'string' && approval.context.trim()) {
    try {
      const parsed = JSON.parse(approval.context) as Record<string, unknown>
      const candidate = [parsed.workspace, parsed.workspaceUri, parsed.cwd]
        .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
      if (candidate) return candidate.trim()
    } catch {
      return null
    }
  }
  return null
}

function matchesWorkspaceFilter(workspace: string | null, filterUri?: string | null): boolean {
  if (!filterUri) return true
  if (!workspace) return false
  const filterName = extractProjectFolderName(filterUri)?.toLocaleLowerCase()
  const itemName = extractProjectFolderName(workspace)?.toLocaleLowerCase()
  if (filterName && itemName) return filterName === itemName
  return normalizeContainerUri(workspace) === normalizeContainerUri(filterUri)
}

function readApprovalReasonText(approval: ApprovalRow): string {
  const raw = typeof approval.reason === 'string' ? approval.reason.trim() : ''
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw) as { note?: string; reason?: string }
    return parsed.note?.trim() || parsed.reason?.trim() || raw
  } catch {
    return raw
  }
}

export async function readPodTextFile(input: {
  url: string
  authFetch: typeof fetch
}): Promise<string | null> {
  const target = input.url.trim()
  if (!target) return null
  const response = await input.authFetch(target, {
    method: 'GET',
    headers: { Accept: 'text/markdown, text/plain, text/turtle, application/json;q=0.9, */*;q=0.5' },
  })
  if (response.status === 404) return null
  if (!response.ok) {
    throw new Error(`读取文件失败（HTTP ${response.status}）`)
  }
  return response.text()
}

export async function writePodMarkdownFile(input: {
  url: string
  content: string
  authFetch: typeof fetch
  parentContainerUri?: string
}): Promise<void> {
  if (input.parentContainerUri) {
    const normalizedParent = normalizeContainerUri(input.parentContainerUri)
    try {
      await createContainerAt(normalizedParent, { fetch: input.authFetch })
    } catch (error) {
      if (!isConflictError(error)) throw error
    }
  }
  const response = await input.authFetch(input.url, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
    body: input.content,
  })
  if (!response.ok) {
    throw new Error(`保存文件失败（HTTP ${response.status}）`)
  }
}

export interface ProjectWikiDocEntry {
  url: string
  name: string
  relativePath: string
  extension: '.md' | '.canvas' | '.ttl'
}

const WIKI_DOC_EXTENSIONS = ['.md', '.canvas', '.ttl'] as const

function matchWikiDocExtension(name: string): ProjectWikiDocEntry['extension'] | null {
  const lower = name.toLocaleLowerCase()
  for (const ext of WIKI_DOC_EXTENSIONS) {
    if (lower.endsWith(ext)) return ext
  }
  return null
}

/**
 * Lists readable knowledge documents (`.md`, `.canvas`, `.ttl`) inside a
 * project folder root and its optional `wiki/` sub-container.
 */
export async function listProjectWikiDocs(input: {
  workspaceUri: string
  authFetch: typeof fetch
}): Promise<ProjectWikiDocEntry[]> {
  const rootUri = normalizeContainerUri(input.workspaceUri)
  if (!rootUri) return []
  const [rootEntries, wikiEntries] = await Promise.all([
    listPodFolderContents({ containerUri: rootUri, authFetch: input.authFetch }),
    listPodFolderContents({ containerUri: `${rootUri}wiki/`, authFetch: input.authFetch }),
  ])

  const docs: ProjectWikiDocEntry[] = []
  const seen = new Set<string>()
  const pushDoc = (entry: PodContainerEntry, prefix: string) => {
    if (entry.isContainer) return
    const extension = matchWikiDocExtension(entry.name)
    if (!extension || seen.has(entry.url)) return
    seen.add(entry.url)
    docs.push({
      url: entry.url,
      name: entry.name,
      relativePath: `${prefix}${entry.name}`,
      extension,
    })
  }

  for (const entry of wikiEntries) pushDoc(entry, 'wiki/')
  for (const entry of rootEntries) pushDoc(entry, '')

  return docs.sort((left, right) => {
    const leftIsWiki = left.relativePath.startsWith('wiki/') ? 0 : 1
    const rightIsWiki = right.relativePath.startsWith('wiki/') ? 0 : 1
    return leftIsWiki - rightIsWiki || left.relativePath.localeCompare(right.relativePath)
  })
}

export interface CreateAutoApprovalGrantInput {
  target: string
  action: string
  title: string
  summary?: string
  riskCeiling?: 'low' | 'medium'
}

export function useOverviewAutonomy(workspaceUri?: string | null) {
  const { session } = useSession()
  const { db } = useSolidDatabase()
  const qc = useQueryClient()
  const approvalsQuery = useLiveQuery(approvalCollection)
  const grantsQuery = useLiveQuery(grantCollection)
  const autoJudgeActions = useAutoJudgeActions()
  const resolveApproval = useResolveInboxApproval()

  const createGrant = useMutation({
    mutationFn: async (input: CreateAutoApprovalGrantInput): Promise<GrantRow> => {
      const userWebId = session.info.webId
      if (!db || !userWebId) {
        throw new Error('当前空间尚未准备好，暂时无法保存规则')
      }
      const target = input.target.trim()
      const action = input.action.trim()
      const title = input.title.trim()
      if (!target || !action || !title) {
        throw new Error('请填写完整的规则名称、范围和动作')
      }
      const payload = {
        id: crypto.randomUUID(),
        target: target.split('#', 1)[0] || target,
        action,
        effect: 'allow',
        title,
        summary: input.summary?.trim() || undefined,
        riskCeiling: input.riskCeiling ?? 'low',
        tags: encodeAutoJudgeGrantTags([], false),
        decisionBy: userWebId,
        decisionRole: 'human',
        onBehalfOf: userWebId,
        createdAt: new Date(),
      }
      assertInsertValuesBelongToCurrentPod(db, payload)
      await grantCollection.insert(payload as GrantRow).isPersisted.promise
      return payload as GrantRow
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['inbox', 'grants'] }),
  })

  return useMemo(() => {
    const approvals = (approvalsQuery.data ?? []) as ApprovalRow[]
    const grantsAll = (grantsQuery.data ?? []) as GrantRow[]
    const activeGrants = grantsAll.filter((grant) => !grant.revokedAt && grant.effect !== 'deny')
    const grantById = new Map<string, GrantRow>()
    for (const grant of grantsAll) {
      if (grant.id) grantById.set(grant.id, grant)
    }

    const now = new Date()
    const pendingDecisions: ApprovalRow[] = []
    const aiDecisions: OverviewAiDecisionItem[] = []
    const grantUseCounts = new Map<string, number>()

    for (const approval of approvals) {
      const state = readAutoJudgeState(approval)
      if (state?.grantId) {
        grantUseCounts.set(state.grantId, (grantUseCounts.get(state.grantId) ?? 0) + 1)
      }
      const approvalWorkspace = resolveApprovalWorkspace(approval)
      if (!matchesWorkspaceFilter(approvalWorkspace, workspaceUri)) continue

      const phase = autoJudgePhase(approval, now)
      if (phase === 'auto-approved' && state) {
        const matchedGrant = state.grantId ? grantById.get(state.grantId) ?? null : null
        aiDecisions.push({
          id: approval.id,
          approval,
          state,
          grant: matchedGrant,
          title: approval.toolName || approval.action || '自动处理',
          reason: readApprovalReasonText(approval) || matchedGrant?.title || '符合你允许的规则',
          risk: approval.risk || 'low',
          grantId: state.grantId ?? null,
          reviewed: Boolean(state.reviewedAt),
          decidedAt: state.decidedAt ?? null,
          workspace: approvalWorkspace,
        })
        continue
      }

      if (approval.status === 'pending' && phase !== 'waiting' && phase !== 'due') {
        pendingDecisions.push(approval)
      }
    }

    return {
      pendingDecisions,
      aiDecisions,
      grants: activeGrants,
      grantUseCounts,
      isLoading: Boolean(approvalsQuery.isLoading || grantsQuery.isLoading),
      isError: Boolean(
        (approvalsQuery as { isError?: boolean }).isError
        || (grantsQuery as { isError?: boolean }).isError,
      ),
      actions: {
        markReviewed: autoJudgeActions.markReviewed,
        revokeGrant: autoJudgeActions.revokeGrant,
        takeOver: autoJudgeActions.takeOver,
        resolveApproval,
        createGrant,
      },
    }
  }, [
    approvalsQuery,
    autoJudgeActions.markReviewed,
    autoJudgeActions.revokeGrant,
    autoJudgeActions.takeOver,
    createGrant,
    grantsQuery,
    resolveApproval,
    workspaceUri,
  ])
}
