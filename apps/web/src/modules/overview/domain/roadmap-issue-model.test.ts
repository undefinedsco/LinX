import { describe, expect, it } from 'vitest'
import type { IssueRow, TaskRow } from '@undefineds.co/models'
import type { ProjectTrackRow } from '../data/project-track-schema'
import {
  extractResourceKey,
  issueTaskToStageAndStatus,
  mergeCanonicalAndLegacyRoadmapItems,
  stageAndStatusToIssueTaskStatus,
} from './roadmap-issue-model'

const POD = 'https://pod.example/alice/'
const PROJECT_A = `${POD}projects/linx-pod/`
const PROJECT_B = `${POD}projects/home/`

function makeIssue(overrides: Partial<IssueRow> & { id: string; title: string }): IssueRow {
  return {
    description: null,
    document: null,
    status: 'open',
    priority: 'medium',
    labels: null,
    chat: null,
    thread: null,
    parentIssue: null,
    tasks: null,
    createdBy: null,
    assignedTo: null,
    createdAt: new Date('2026-12-28T00:00:00Z'),
    updatedAt: new Date('2026-12-29T00:00:00Z'),
    closedAt: null,
    deletedAt: null,
    ...overrides,
  } as IssueRow
}

function makeTask(overrides: Partial<TaskRow> & { id: string; workspace: string }): TaskRow {
  return {
    title: null,
    instruction: 'do work',
    prompt: null,
    issue: null,
    message: null,
    status: 'open',
    priority: 'medium',
    dueAt: null,
    completedAt: null,
    notes: null,
    assignedTo: null,
    source: null,
    metadata: null,
    createdAt: new Date('2026-12-28T00:00:00Z'),
    updatedAt: new Date('2026-12-29T00:00:00Z'),
    ...overrides,
  } as TaskRow
}

function makeLegacy(overrides: Partial<ProjectTrackRow> & { id: string; workspace: string; title: string }): ProjectTrackRow {
  return {
    description: null,
    trackStage: 'planned',
    status: 'active',
    tags: null,
    ownerSessionRef: null,
    ownerSessionLabel: null,
    ownerSessionHealth: null,
    reviewerSessionRef: null,
    reviewerSessionLabel: null,
    handoffSummary: null,
    metadata: null,
    createdAt: new Date('2026-12-27T00:00:00Z'),
    updatedAt: new Date('2026-12-27T00:00:00Z'),
    ...overrides,
  } as ProjectTrackRow
}

describe('roadmap-issue-model', () => {
  it('extracts canonical resource keys from absolute Pod IRIs and relative ids', () => {
    expect(extractResourceKey(`${POD}.data/issues/roadmap-1.ttl`)).toBe('roadmap-1.ttl')
    expect(extractResourceKey(`${POD}.data/task/index.ttl#roadmap-1`)).toBe('roadmap-1')
    expect(extractResourceKey('index.ttl#task-42')).toBe('task-42')
    expect(extractResourceKey('issue-99.ttl')).toBe('issue-99.ttl')
  })

  it('maps roadmap stages and statuses losslessly to/from IssueStatus and TaskStatus', () => {
    expect(stageAndStatusToIssueTaskStatus('planned', 'active')).toEqual({ issueStatus: 'open', taskStatus: 'open' })
    expect(stageAndStatusToIssueTaskStatus('planned', 'pending_decision')).toEqual({ issueStatus: 'triaging', taskStatus: 'open' })
    expect(stageAndStatusToIssueTaskStatus('in_progress', 'active')).toEqual({ issueStatus: 'in_progress', taskStatus: 'active' })
    expect(stageAndStatusToIssueTaskStatus('review', 'active')).toEqual({ issueStatus: 'resolved', taskStatus: 'ready' })
    expect(stageAndStatusToIssueTaskStatus('done', 'done')).toEqual({ issueStatus: 'closed', taskStatus: 'completed' })
    expect(stageAndStatusToIssueTaskStatus('in_progress', 'blocked')).toEqual({ issueStatus: 'blocked', taskStatus: 'blocked' })
    expect(stageAndStatusToIssueTaskStatus('done', 'archived')).toEqual({ issueStatus: 'closed', taskStatus: 'cancelled' })

    expect(issueTaskToStageAndStatus({ status: 'open' }, { status: 'open', metadata: null })).toEqual({ trackStage: 'planned', status: 'active' })
    expect(issueTaskToStageAndStatus({ status: 'triaging' }, { status: 'open', metadata: null })).toEqual({ trackStage: 'planned', status: 'pending_decision' })
    expect(issueTaskToStageAndStatus({ status: 'in_progress' }, { status: 'active', metadata: null })).toEqual({ trackStage: 'in_progress', status: 'active' })
    expect(issueTaskToStageAndStatus({ status: 'resolved' }, { status: 'ready', metadata: null })).toEqual({ trackStage: 'review', status: 'active' })
    expect(issueTaskToStageAndStatus({ status: 'closed' }, { status: 'completed', metadata: null })).toEqual({ trackStage: 'done', status: 'done' })
    expect(issueTaskToStageAndStatus({ status: 'blocked' }, { status: 'blocked', metadata: { trackStage: 'review' } })).toEqual({ trackStage: 'review', status: 'blocked' })
  })

  it('scopes canonical Issues and orphan Tasks to /projects/<slug>/ and excludes deleted issues', () => {
    const issueA = makeIssue({
      id: 'issue-a.ttl',
      title: '收敛路线图模型',
      status: 'in_progress',
      labels: ['architecture'],
      tasks: [`${POD}.data/task/index.ttl#task-a`],
    })
    const taskA = makeTask({
      id: 'index.ttl#task-a',
      title: '收敛路线图模型',
      workspace: PROJECT_A,
      issue: `${POD}.data/issues/issue-a.ttl`,
      status: 'active',
      metadata: {
        trackStage: 'in_progress',
        ownerSessionRef: `${POD}chat/owner-1`,
        ownerSessionLabel: '主线会话',
      },
    })
    const issueB = makeIssue({
      id: 'issue-b.ttl',
      title: '选客厅瓷砖',
      tasks: [`${POD}.data/task/index.ttl#task-b`],
    })
    const taskB = makeTask({
      id: 'index.ttl#task-b',
      workspace: PROJECT_B,
      issue: `${POD}.data/issues/issue-b.ttl`,
    })
    const deletedIssue = makeIssue({
      id: 'issue-del.ttl',
      title: '已删除事项',
      deletedAt: new Date('2026-12-29T01:00:00Z'),
      tasks: [`${POD}.data/task/index.ttl#task-del`],
    })
    const deletedTask = makeTask({
      id: 'index.ttl#task-del',
      title: '已删除事项关联任务',
      workspace: PROJECT_A,
      issue: `${POD}.data/issues/issue-del.ttl`,
      status: 'active',
    })
    const deletedTaskByRefOnly = makeTask({
      id: 'index.ttl#task-del-ref',
      title: '仅被软删 Issue 引用的任务',
      workspace: PROJECT_A,
      issue: null,
      status: 'open',
    })
    const deletedIssueRefOnly = makeIssue({
      id: 'issue-del-2.ttl',
      title: '软删引用测试',
      deletedAt: new Date('2026-12-29T02:00:00Z'),
      tasks: [`${POD}.data/task/index.ttl#task-del-ref`],
    })
    const orphanTask = makeTask({
      id: 'index.ttl#task-orphan',
      title: '独立任务',
      workspace: PROJECT_A,
      status: 'ready',
    })

    const result = mergeCanonicalAndLegacyRoadmapItems({
      issues: [issueA, issueB, deletedIssue, deletedIssueRefOnly],
      tasks: [taskA, taskB, deletedTask, deletedTaskByRefOnly, orphanTask],
      legacyTracks: [],
      workspaceUri: PROJECT_A,
    })

    expect(result.canonicalCount).toBe(2)
    expect(result.legacyItems).toHaveLength(0)
    expect(result.items.map((item) => item.title)).toEqual(['收敛路线图模型', '独立任务'])
    expect(result.items[0]).toMatchObject({
      source: 'issue',
      issueId: 'issue-a.ttl',
      taskId: 'index.ttl#task-a',
      trackStage: 'in_progress',
      tags: ['architecture'],
      ownerSessionRef: `${POD}chat/owner-1`,
      ownerSessionLabel: '主线会话',
    })
    expect(result.items[1]).toMatchObject({
      source: 'issue',
      issueId: null,
      taskId: 'index.ttl#task-orphan',
      trackStage: 'review',
    })
  })

  it('falls back to unmigrated legacy project-tracks and deduplicates migrated/same-title entries', () => {
    const migratedIssue = makeIssue({
      id: 'issue-m.ttl',
      title: '已迁移事项（改名）',
      tasks: [`${POD}.data/task/index.ttl#task-m`],
    })
    const migratedTask = makeTask({
      id: 'index.ttl#task-m',
      workspace: PROJECT_A,
      issue: `${POD}.data/issues/issue-m.ttl`,
      metadata: { legacyTrackId: 'legacy-1.ttl' },
    })
    const sameTitleIssue = makeIssue({
      id: 'issue-s.ttl',
      title: '同名事项',
      tasks: [`${POD}.data/task/index.ttl#task-s`],
    })
    const sameTitleTask = makeTask({
      id: 'index.ttl#task-s',
      workspace: PROJECT_A,
      issue: `${POD}.data/issues/issue-s.ttl`,
    })

    const result = mergeCanonicalAndLegacyRoadmapItems({
      issues: [migratedIssue, sameTitleIssue],
      tasks: [migratedTask, sameTitleTask],
      legacyTracks: [
        makeLegacy({ id: 'legacy-1.ttl', workspace: PROJECT_A, title: '旧版已迁移' }),
        makeLegacy({ id: 'legacy-2.ttl', workspace: PROJECT_A, title: '同名事项' }),
        makeLegacy({ id: 'legacy-3.ttl', workspace: PROJECT_A, title: '未迁移旧事项' }),
        makeLegacy({ id: 'legacy-b.ttl', workspace: PROJECT_B, title: '别的项目旧事项' }),
      ],
      workspaceUri: PROJECT_A,
    })

    expect(result.canonicalCount).toBe(2)
    expect(result.legacyItems).toHaveLength(1)
    expect(result.legacyItems[0]).toMatchObject({
      id: 'legacy-3.ttl',
      title: '未迁移旧事项',
      source: 'legacy_track',
    })
  })
})
