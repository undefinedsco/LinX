import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { issueResource, taskResource } from '@undefineds.co/models'
import { projectTrackResource } from './project-track-schema'

const mockInsertExecute = vi.fn(async () => undefined)
const mockInsertValues = vi.fn(() => ({ execute: mockInsertExecute }))
const mockInsert = vi.fn(() => ({ values: mockInsertValues }))
const mockUpdateExactRecord = vi.fn(async () => undefined)
const mockDeleteExactRecord = vi.fn(async () => undefined)
const mockLiveQueries = new Map<string, { data: unknown[]; isLoading: boolean; isError?: boolean }>()
const mockDb = {
  kind: 'mock-db',
  insert: mockInsert,
}

vi.mock('@tanstack/react-db', () => ({
  useLiveQuery: (collection: { key?: string }) => (
    mockLiveQueries.get(collection.key ?? '') ?? { data: [], isLoading: false, isError: false }
  ),
}))

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({
    session: {
      info: { webId: 'https://pod.example/alice/profile/card#me' },
      fetch: vi.fn(),
    },
  }),
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({ db: mockDb }),
}))

vi.mock('@/providers/query-provider', () => ({
  queryClient: new QueryClient(),
}))

vi.mock('@/lib/data/current-pod-base', () => ({
  resolveCurrentPodBaseUrl: () => 'https://pod.example/alice/',
}))

vi.mock('@/lib/data/exact-records', () => ({
  updateExactRecord: (...args: unknown[]) => mockUpdateExactRecord(...args),
  deleteExactRecord: (...args: unknown[]) => mockDeleteExactRecord(...args),
}))

vi.mock('@/lib/data/pod-collection', () => ({
  createPodCollection: (opts: { queryKey: string[] }) => ({
    key: opts.queryKey.join(':'),
    subscribeToPod: vi.fn(async () => () => undefined),
    insert: vi.fn(),
    fetch: vi.fn(async () => []),
  }),
}))

const { mockTaskState } = vi.hoisted(() => ({
  mockTaskState: new Map<string, unknown>(),
}))

vi.mock('@/modules/symphony/collections', () => ({
  symphonyIssueCollection: { key: 'symphony:issues', subscribeToPod: vi.fn(async () => () => undefined) },
  symphonyTaskCollection: { key: 'symphony:tasks', state: mockTaskState, subscribeToPod: vi.fn(async () => () => undefined) },
}))

vi.mock('@/modules/inbox', () => ({
  approvalCollection: { key: 'inbox:approvals', subscribeToPod: vi.fn(async () => () => undefined) },
  grantCollection: { key: 'inbox:grants', subscribeToPod: vi.fn(async () => () => undefined) },
  useResolveInboxApproval: () => ({ mutate: vi.fn(), isPending: false }),
}))

vi.mock('@/modules/inbox/data/auto-judge', () => ({
  useAutoJudgeActions: () => ({
    markReviewed: { mutate: vi.fn(), isPending: false },
    revokeGrant: { mutate: vi.fn(), isPending: false },
    takeOver: { mutate: vi.fn(), isPending: false },
  }),
}))

import {
  setOverviewDatabaseGetter,
  useProjectTrackMutations,
  useProjectTracks,
} from './overview-collections'

const POD = 'https://pod.example/alice/'
const PROJECT_URI = `${POD}projects/linx-pod/`

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children)
}

describe('overview-collections canonical Issue/Task convergence', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockLiveQueries.clear()
    mockTaskState.clear()
    setOverviewDatabaseGetter(() => mockDb as never)
  })

  it('creates canonical Issue + linked Task scoped by workspace and never inserts into project-tracks', async () => {
    const { result } = renderHook(() => useProjectTrackMutations(), { wrapper: makeWrapper() })

    let created: Awaited<ReturnType<typeof result.current.createTrack.mutateAsync>> | undefined
    await act(async () => {
      created = await result.current.createTrack.mutateAsync({
        workspace: PROJECT_URI,
        title: '接入标准 Issue/Task',
        description: '作为路线图唯一主数据源',
        trackStage: 'in_progress',
        tags: ['roadmap', 'symphony'],
      })
    })

    expect(mockInsert).toHaveBeenCalledTimes(2)
    expect(mockInsert).toHaveBeenNthCalledWith(1, issueResource)
    expect(mockInsert).toHaveBeenNthCalledWith(2, taskResource)
    expect(mockInsert).not.toHaveBeenCalledWith(projectTrackResource)

    const issuePayload = mockInsertValues.mock.calls[0][0] as Record<string, unknown>
    const taskPayload = mockInsertValues.mock.calls[1][0] as Record<string, unknown>
    expect(issuePayload).toMatchObject({
      title: '接入标准 Issue/Task',
      description: '作为路线图唯一主数据源',
      status: 'in_progress',
      labels: ['roadmap', 'symphony'],
    })
    expect(taskPayload).toMatchObject({
      title: '接入标准 Issue/Task',
      workspace: PROJECT_URI,
      status: 'active',
    })
    expect(taskPayload.issue).toBeTruthy()
    expect(issuePayload.tasks).toHaveLength(1)
    expect(created).toMatchObject({
      source: 'issue',
      workspace: PROJECT_URI,
      trackStage: 'in_progress',
    })
  })

  it('updates canonical Issue + Task status via updateExactRecord and soft-deletes via deletedAt', async () => {
    const { result } = renderHook(() => useProjectTrackMutations(), { wrapper: makeWrapper() })
    const item = {
      id: 'roadmap-1.ttl',
      workspace: PROJECT_URI,
      title: '测试事项',
      description: '说明',
      trackStage: 'planned' as const,
      status: 'active' as const,
      tags: ['test'],
      ownerSessionRef: null,
      ownerSessionLabel: null,
      ownerSessionHealth: null,
      reviewerSessionRef: null,
      reviewerSessionLabel: null,
      handoffSummary: null,
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      source: 'issue' as const,
      issueId: 'roadmap-1.ttl',
      taskId: 'index.ttl#roadmap-1',
    }

    await act(async () => {
      await result.current.updateTrack.mutateAsync({ track: item, patch: { trackStage: 'done', status: 'done' } })
    })

    expect(mockUpdateExactRecord).toHaveBeenCalledWith(
      mockDb,
      issueResource,
      'roadmap-1.ttl',
      expect.objectContaining({ status: 'closed' }),
    )
    expect(mockUpdateExactRecord).toHaveBeenCalledWith(
      mockDb,
      taskResource,
      'index.ttl#roadmap-1',
      expect.objectContaining({ status: 'completed' }),
    )
    expect(mockUpdateExactRecord).not.toHaveBeenCalledWith(mockDb, projectTrackResource, expect.anything(), expect.anything())

    await act(async () => {
      await result.current.deleteTrack.mutateAsync(item)
    })
    expect(mockUpdateExactRecord).toHaveBeenCalledWith(
      mockDb,
      issueResource,
      'roadmap-1.ttl',
      expect.objectContaining({ deletedAt: expect.any(Date) }),
    )
    expect(mockUpdateExactRecord).toHaveBeenCalledWith(
      mockDb,
      taskResource,
      'index.ttl#roadmap-1',
      expect.objectContaining({ status: 'cancelled' }),
    )
    expect(mockDeleteExactRecord).not.toHaveBeenCalled()

    mockUpdateExactRecord.mockClear()
    await act(async () => {
      await result.current.updateTrack.mutateAsync({
        track: { ...item, trackStage: 'done', status: 'done' },
        patch: { trackStage: 'in_progress', status: 'active' },
      })
    })
    expect(mockUpdateExactRecord).toHaveBeenCalledWith(
      mockDb,
      issueResource,
      'roadmap-1.ttl',
      expect.objectContaining({ status: 'in_progress', closedAt: null }),
    )
    expect(mockUpdateExactRecord).toHaveBeenCalledWith(
      mockDb,
      taskResource,
      'index.ttl#roadmap-1',
      expect.objectContaining({ status: 'active', completedAt: null }),
    )
  })

  it('rolls back (soft-deletes) the just-inserted Issue when Task insert fails', async () => {
    mockInsertExecute
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('task write failed'))

    const { result } = renderHook(() => useProjectTrackMutations(), { wrapper: makeWrapper() })
    await expect(
      act(async () => {
        await result.current.createTrack.mutateAsync({
          workspace: PROJECT_URI,
          title: '部分写入回滚测试',
        })
      }),
    ).rejects.toThrow('task write failed')

    const issuePayload = mockInsertValues.mock.calls[0][0] as { id: string }
    expect(mockUpdateExactRecord).toHaveBeenCalledWith(
      mockDb,
      issueResource,
      issuePayload.id,
      expect.objectContaining({ deletedAt: expect.any(Date) }),
    )
  })

  it('skips already-migrated legacyTrackIds idempotently and uses deterministic keys', async () => {
    mockTaskState.set('index.ttl#roadmap-legacy-already-done', {
      id: 'index.ttl#roadmap-legacy-already-done',
      metadata: { legacyTrackId: 'already-done.ttl' },
    })

    const { result } = renderHook(() => useProjectTrackMutations(), { wrapper: makeWrapper() })
    const alreadyMigrated = {
      id: 'already-done.ttl',
      workspace: PROJECT_URI,
      title: '已迁移旧记录',
      trackStage: 'planned',
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
      source: 'legacy_track' as const,
    }
    const freshLegacy = {
      ...alreadyMigrated,
      id: 'fresh-legacy.ttl',
      title: '待迁移旧记录',
    }

    await act(async () => {
      await result.current.migrateLegacyTracks.mutateAsync([alreadyMigrated, freshLegacy])
    })

    expect(mockInsert).toHaveBeenCalledTimes(2)
    const issuePayload = mockInsertValues.mock.calls[0][0] as { id: string }
    const taskPayload = mockInsertValues.mock.calls[1][0] as { id: string; metadata?: { legacyTrackId?: string } }
    expect(issuePayload.id).toBe('roadmap-legacy-fresh-legacy.ttl')
    expect(taskPayload.id).toBe('index.ttl#roadmap-legacy-fresh-legacy')
    expect(taskPayload.metadata?.legacyTrackId).toBe('fresh-legacy.ttl')
  })

  it('migrates legacy project-tracks into canonical Issue/Task without deleting originals', async () => {
    mockLiveQueries.set('symphony:issues', { data: [], isLoading: false })
    mockLiveQueries.set('symphony:tasks', { data: [], isLoading: false })
    mockLiveQueries.set('overview:project-tracks', {
      data: [
        {
          id: 'legacy-track-1.ttl',
          workspace: PROJECT_URI,
          title: '旧版进度条目',
          description: '保留历史',
          trackStage: 'review',
          status: 'active',
          tags: ['legacy'],
          createdAt: new Date('2026-12-27T00:00:00Z'),
          updatedAt: new Date('2026-12-27T00:00:00Z'),
        },
      ],
      isLoading: false,
    })

    const wrapper = makeWrapper()
    const { result: listResult } = renderHook(() => useProjectTracks(PROJECT_URI), { wrapper })
    expect(listResult.current.canonicalCount).toBe(0)
    expect(listResult.current.legacyItems).toHaveLength(1)
    expect(listResult.current.legacyItems[0].source).toBe('legacy_track')

    const { result: mutResult } = renderHook(() => useProjectTrackMutations(), { wrapper })
    await act(async () => {
      await mutResult.current.migrateLegacyTracks.mutateAsync(listResult.current.legacyItems)
    })

    expect(mockInsert).toHaveBeenNthCalledWith(1, issueResource)
    expect(mockInsert).toHaveBeenNthCalledWith(2, taskResource)
    const taskPayload = mockInsertValues.mock.calls[1][0] as { metadata?: { legacyTrackId?: string } }
    expect(taskPayload.metadata?.legacyTrackId).toBe('legacy-track-1.ttl')
    expect(mockDeleteExactRecord).not.toHaveBeenCalled()
  })
})
