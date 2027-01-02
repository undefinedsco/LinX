import { describe, expect, it } from 'vitest'
import {
  TRACK_STAGES,
  buildProjectFolderUri,
  collectProjectTags,
  extractProjectFolderName,
  getTrackStageSpec,
  groupWorkByProjectFolder,
  isProjectsFolderWorkspaceUri,
  projectTrackStatusSummary,
  sanitizeProjectSlug,
} from './overview-model'

const POD = 'https://pod.example/alice/'

describe('overview-model', () => {
  it('defines the 4 universal non-technical stages and supports custom stage labels', () => {
    expect(TRACK_STAGES.map((stage) => [stage.id, stage.label])).toEqual([
      ['planned', '计划'],
      ['in_progress', '进行中'],
      ['review', '待确认'],
      ['done', '已完成'],
    ])
    expect(getTrackStageSpec('review', { review: '等对方回复' }).label).toBe('等对方回复')
  })

  it('sanitizes slugs and parses /projects/ workspace URIs safely', () => {
    expect(sanitizeProjectSlug('  京都秋季旅行 / 2026  ')).toBe('京都秋季旅行-2026')
    expect(buildProjectFolderUri(POD, 'Home Plan')).toBe(`${POD}projects/home-plan/`)
    expect(extractProjectFolderName(`${POD}projects/home-plan/docs/budget.md`)).toBe('home-plan')
    expect(extractProjectFolderName(`${POD}notes/other.md`)).toBeNull()
    expect(isProjectsFolderWorkspaceUri(`${POD}projects/home-plan/`, POD)).toBe(true)
    expect(isProjectsFolderWorkspaceUri('https://other.example/alice/projects/home-plan/', POD)).toBe(false)
  })

  it('computes track stats and collects sorted unique tags', () => {
    expect(projectTrackStatusSummary([
      { trackStage: 'planned', status: 'active' },
      { trackStage: 'in_progress', status: 'blocked' },
      { trackStage: 'review', status: 'pending_decision' },
      { trackStage: 'done', status: 'done' },
    ])).toEqual({
      total: 4,
      planned: 1,
      inProgress: 1,
      review: 1,
      done: 1,
      blocked: 1,
      pendingDecision: 1,
    })
    expect(collectProjectTags([
      { tags: ['预算', '硬装'] },
      { tags: ['硬装', '灵感'] },
      { tags: undefined },
    ])).toEqual(['灵感', '硬装', '预算'])
  })

  it('groups tracks, conversations, tasks, approvals, and AI decisions by /projects/ folder and uncategorized bucket', () => {
    const grouped = groupWorkByProjectFolder({
      podBaseUrl: POD,
      folders: [
        { uri: `${POD}projects/renovation/`, name: 'renovation' },
        { uri: `${POD}projects/trip/`, name: 'trip' },
      ],
      tracks: [
        { id: 'f1', workspace: `${POD}projects/renovation/`, trackStage: 'in_progress', status: 'active', updatedAt: '2026-12-28T10:00:00Z' },
        { id: 'f2', workspace: `${POD}projects/trip/`, trackStage: 'done', status: 'done', updatedAt: '2026-12-28T12:00:00Z' },
      ],
      threads: [
        { id: 't1', workspace: `${POD}projects/renovation/sub/`, updatedAt: '2026-12-28T11:00:00Z' },
        { id: 't2', workspace: `${POD}.data/workspaces/temp/`, updatedAt: '2026-12-28T09:00:00Z' },
      ],
      tasks: [
        { id: 'k1', workspace: `${POD}projects/renovation/`, status: 'active' },
        { id: 'k2', workspace: null, status: 'open' },
      ],
      pendingApprovals: [
        { id: 'a1', target: `${POD}projects/trip/hotel.md`, status: 'pending', createdAt: '2026-12-28T13:00:00Z' },
        { id: 'a2', target: 'urn:global:op', status: 'pending', createdAt: '2026-12-28T08:00:00Z' },
      ],
      autoDecisions: [
        { id: 'd1', context: JSON.stringify({ workspaceUri: `${POD}projects/renovation/` }), status: 'approved' },
      ],
    })

    expect(grouped.projects.map((p) => p.name)).toEqual(['trip', 'renovation'])
    expect(grouped.projects[0].pendingApprovals.map((a) => a.id)).toEqual(['a1'])
    expect(grouped.projects[1].tracks.map((f) => f.id)).toEqual(['f1'])
    expect(grouped.projects[1].threads.map((t) => t.id)).toEqual(['t1'])
    expect(grouped.projects[1].tasks.map((k) => k.id)).toEqual(['k1'])
    expect(grouped.projects[1].autoDecisions.map((d) => d.id)).toEqual(['d1'])

    expect(grouped.uncategorized.threads.map((t) => t.id)).toEqual(['t2'])
    expect(grouped.uncategorized.tasks.map((k) => k.id)).toEqual(['k2'])
    expect(grouped.uncategorized.pendingApprovals.map((a) => a.id)).toEqual(['a2'])
  })
})
