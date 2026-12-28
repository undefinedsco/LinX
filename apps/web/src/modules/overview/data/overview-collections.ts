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
  assignProjectFeatureVerifierSession,
  projectFeatureResource,
  rotateProjectFeatureDevSession,
  type AssignVerifierSessionInput,
  type ProjectFeatureInsert,
  type ProjectFeatureRow,
  type ProjectFeatureStage,
  type ProjectFeatureStatus,
  type ProjectFeatureUpdate,
  type RotateDevSessionInput,
} from './project-feature-schema'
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

export const projectFeatureCollection = createPodCollection<
  typeof projectFeatureResource,
  ProjectFeatureRow,
  ProjectFeatureInsert
>({
  resource: projectFeatureResource,
  queryKey: ['overview', 'project-features'],
  queryClient,
  getDb,
  orderBy: { column: 'updatedAt', direction: 'desc' },
  getKey: (item) => {
    if (!item.id) throw new Error('ProjectFeature record is missing id.')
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
        collection: projectFeatureCollection,
        cancelInFlight: () => queryClient.cancelQueries({ queryKey: ['overview', 'project-features'], exact: true }),
      },
    ], Boolean(db))
  } catch (error) {
    if (currentOverviewDatabase === db) currentOverviewDatabase = null
    throw error
  }
}

export function useProjectFeatures(workspaceUri?: string | null) {
  const query = useLiveQuery(projectFeatureCollection)
  const normalizedTarget = workspaceUri ? normalizeContainerUri(workspaceUri) : null
  const targetFolder = normalizedTarget ? extractProjectFolderName(normalizedTarget)?.toLocaleLowerCase() : null

  const data = useMemo(() => {
    const rows = (query.data ?? []) as ProjectFeatureRow[]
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

export interface CreateProjectFeatureInput {
  workspace: string
  title: string
  description?: string | null
  roadmapStage?: ProjectFeatureStage
  status?: ProjectFeatureStatus
  repos?: string[]
  devSessionRef?: string | null
  devSessionLabel?: string | null
  verifierSessionRef?: string | null
  verifierSessionLabel?: string | null
  handoffSummary?: string | null
}

export function useProjectFeatureMutations() {
  const qc = useQueryClient()
  const invalidate = () => qc.invalidateQueries({ queryKey: ['overview', 'project-features'] })

  const createFeature = useMutation({
    mutationFn: async (input: CreateProjectFeatureInput) => {
      const db = getDb()
      if (!db) throw new Error('Solid database is not ready')
      const now = new Date()
      const key = `feat-${crypto.randomUUID().slice(0, 12)}`
      const row: ProjectFeatureInsert = {
        id: `${key}.ttl`,
        workspace: normalizeContainerUri(input.workspace),
        title: input.title.trim(),
        description: input.description?.trim() || undefined,
        roadmapStage: input.roadmapStage ?? 'design',
        status: input.status ?? 'active',
        repos: input.repos && input.repos.length > 0 ? input.repos : undefined,
        devSessionRef: input.devSessionRef?.trim() || undefined,
        devSessionLabel: input.devSessionLabel?.trim() || undefined,
        verifierSessionRef: input.verifierSessionRef?.trim() || undefined,
        verifierSessionLabel: input.verifierSessionLabel?.trim() || undefined,
        handoffSummary: input.handoffSummary?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
      }
      await db.insert(projectFeatureResource as any).values(row as any).execute()
      return row
    },
    onSuccess: invalidate,
  })

  const updateFeature = useMutation({
    mutationFn: async (input: { feature: ProjectFeatureRow; patch: Partial<ProjectFeatureUpdate> }) => {
      const db = getDb()
      if (!db) throw new Error('Solid database is not ready')
      const patch = {
        ...input.patch,
        updatedAt: input.patch.updatedAt ?? new Date(),
      }
      await updateExactRecord(db, projectFeatureResource as any, input.feature.id, patch as any)
      return { ...input.feature, ...patch }
    },
    onSuccess: invalidate,
  })

  const rotateDevSession = useMutation({
    mutationFn: async (input: { feature: ProjectFeatureRow } & RotateDevSessionInput) => {
      const db = getDb()
      if (!db) throw new Error('Solid database is not ready')
      const patch = rotateProjectFeatureDevSession(input.feature, input)
      await updateExactRecord(db, projectFeatureResource as any, input.feature.id, patch as any)
      return { ...input.feature, ...patch }
    },
    onSuccess: invalidate,
  })

  const assignVerifierSession = useMutation({
    mutationFn: async (input: { feature: ProjectFeatureRow } & AssignVerifierSessionInput) => {
      const db = getDb()
      if (!db) throw new Error('Solid database is not ready')
      const patch = assignProjectFeatureVerifierSession(input.feature, input)
      await updateExactRecord(db, projectFeatureResource as any, input.feature.id, patch as any)
      return { ...input.feature, ...patch }
    },
    onSuccess: invalidate,
  })

  const deleteFeature = useMutation({
    mutationFn: async (featureId: string) => {
      const db = getDb()
      if (!db) throw new Error('Solid database is not ready')
      await deleteExactRecord(db, projectFeatureResource as any, featureId)
      return featureId
    },
    onSuccess: invalidate,
  })

  return {
    createFeature,
    updateFeature,
    rotateDevSession,
    assignVerifierSession,
    deleteFeature,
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
    const contained = getContainedResourceUrlAll(dataset)
    return contained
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
          title: approval.toolName || approval.action || '自动审批',
          reason: readApprovalReasonText(approval) || matchedGrant?.title || '命中已授权规则',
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
