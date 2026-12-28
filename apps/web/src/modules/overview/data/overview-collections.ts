import { useMemo } from 'react'
import { useLiveQuery } from '@tanstack/react-db'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createContainerAt,
  getContainedResourceUrlAll,
  getSolidDataset,
} from '@inrupt/solid-client'
import type { ApprovalRow, GrantRow, SolidDatabase } from '@undefineds.co/models'
import { autoJudgePhase, readAutoJudgeState, type AutoJudgeState } from '@linx/agent-runtime/auto-judge'
import { createPodCollection } from '@/lib/data/pod-collection'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { rebindPodCollections } from '@/lib/data/pod-collection-rebind'
import { deleteExactRecord, updateExactRecord } from '@/lib/data/exact-records'
import { queryClient } from '@/providers/query-provider'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { approvalCollection, grantCollection, useResolveInboxApproval } from '@/modules/inbox'
import { useAutoJudgeActions } from '@/modules/inbox/data/auto-judge'
import { emptyProjectContext, writeProjectContext } from '@/modules/chat/services/project-context'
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

export function useProjectTracks(workspaceUri?: string | null) {
  const query = useLiveQuery(projectTrackCollection)
  const normalizedTarget = workspaceUri ? normalizeContainerUri(workspaceUri) : null
  const targetFolder = normalizedTarget ? extractProjectFolderName(normalizedTarget)?.toLocaleLowerCase() : null

  const data = useMemo(() => {
    const rows = (query.data ?? []) as ProjectTrackRow[]
    const active = rows.filter((row) => row.status !== 'archived')
    if (!normalizedTarget) return active
    return active.filter((row) => {
      const rowUri = normalizeContainerUri(row.workspace)
      if (rowUri === normalizedTarget) return true
      const rowFolder = extractProjectFolderName(row.workspace)?.toLocaleLowerCase()
      return Boolean(targetFolder && rowFolder && rowFolder === targetFolder)
    })
  }, [normalizedTarget, query.data, targetFolder])

  return { ...query, data }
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
  reviewerSessionRef?: string | null
  reviewerSessionLabel?: string | null
  handoffSummary?: string | null
}

export function useProjectTrackMutations() {
  const qc = useQueryClient()
  const invalidate = () => qc.invalidateQueries({ queryKey: ['overview', 'project-tracks'] })

  const createTrack = useMutation({
    mutationFn: async (input: CreateProjectTrackInput) => {
      const db = getDb()
      if (!db) throw new Error('当前空间尚未准备好')
      const now = new Date()
      const key = `track-${crypto.randomUUID().slice(0, 12)}`
      const row: ProjectTrackInsert = {
        id: `${key}.ttl`,
        workspace: normalizeContainerUri(input.workspace),
        title: input.title.trim(),
        description: input.description?.trim() || undefined,
        trackStage: input.trackStage ?? 'planned',
        status: input.status ?? 'active',
        tags: input.tags && input.tags.length > 0 ? input.tags : undefined,
        ownerSessionRef: input.ownerSessionRef?.trim() || undefined,
        ownerSessionLabel: input.ownerSessionLabel?.trim() || undefined,
        reviewerSessionRef: input.reviewerSessionRef?.trim() || undefined,
        reviewerSessionLabel: input.reviewerSessionLabel?.trim() || undefined,
        handoffSummary: input.handoffSummary?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
      }
      await db.insert(projectTrackResource as any).values(row as any).execute()
      return row
    },
    onSuccess: invalidate,
  })

  const updateTrack = useMutation({
    mutationFn: async (input: { track: ProjectTrackRow; patch: Partial<ProjectTrackUpdate> }) => {
      const db = getDb()
      if (!db) throw new Error('当前空间尚未准备好')
      const patch = {
        ...input.patch,
        updatedAt: input.patch.updatedAt ?? new Date(),
      }
      await updateExactRecord(db, projectTrackResource as any, input.track.id, patch as any)
      return { ...input.track, ...patch }
    },
    onSuccess: invalidate,
  })

  const rotateOwnerSession = useMutation({
    mutationFn: async (input: { track: ProjectTrackRow } & RotateOwnerSessionInput) => {
      const db = getDb()
      if (!db) throw new Error('当前空间尚未准备好')
      const patch = rotateProjectTrackOwnerSession(input.track, input)
      await updateExactRecord(db, projectTrackResource as any, input.track.id, patch as any)
      return { ...input.track, ...patch }
    },
    onSuccess: invalidate,
  })

  const assignReviewerSession = useMutation({
    mutationFn: async (input: { track: ProjectTrackRow } & AssignReviewerSessionInput) => {
      const db = getDb()
      if (!db) throw new Error('当前空间尚未准备好')
      const patch = assignProjectTrackReviewerSession(input.track, input)
      await updateExactRecord(db, projectTrackResource as any, input.track.id, patch as any)
      return { ...input.track, ...patch }
    },
    onSuccess: invalidate,
  })

  const deleteTrack = useMutation({
    mutationFn: async (trackId: string) => {
      const db = getDb()
      if (!db) throw new Error('当前空间尚未准备好')
      await deleteExactRecord(db, projectTrackResource as any, trackId)
      return trackId
    },
    onSuccess: invalidate,
  })

  return {
    createTrack,
    updateTrack,
    rotateOwnerSession,
    assignReviewerSession,
    deleteTrack,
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

export function useOverviewAutonomy(workspaceUri?: string | null) {
  const approvalsQuery = useLiveQuery(approvalCollection)
  const grantsQuery = useLiveQuery(grantCollection)
  const autoJudgeActions = useAutoJudgeActions()
  const resolveApproval = useResolveInboxApproval()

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
      actions: {
        markReviewed: autoJudgeActions.markReviewed,
        revokeGrant: autoJudgeActions.revokeGrant,
        takeOver: autoJudgeActions.takeOver,
        resolveApproval,
      },
    }
  }, [
    approvalsQuery.data,
    approvalsQuery.isLoading,
    autoJudgeActions.markReviewed,
    autoJudgeActions.revokeGrant,
    autoJudgeActions.takeOver,
    grantsQuery.data,
    grantsQuery.isLoading,
    resolveApproval,
    workspaceUri,
  ])
}
