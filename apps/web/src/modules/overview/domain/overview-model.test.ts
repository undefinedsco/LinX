import { describe, expect, it } from 'vitest'
import {
  ROADMAP_STAGES,
  buildProjectFolderUri,
  extractProjectFolderName,
  groupWorkByProjectFolder,
  isProjectsFolderWorkspaceUri,
  projectFeatureStatusSummary,
  sanitizeProjectSlug,
} from './overview-model'

const POD = 'https://pod.example/alice/'

describe('overview-model', () => {
  it('defines the 5 roadmap stages in order', () => {
    expect(ROADMAP_STAGES.map((stage) => [stage.id, stage.label])).toEqual([
      ['design', '设计'],
      ['dev', '开发'],
      ['verify', '验收'],
      ['staging', 'staging'],
      ['live', '上线'],
    ])
  })

  it('sanitizes slugs and parses /projects/ workspace URIs safely', () => {
    expect(sanitizeProjectSlug('  Alpha / Workspace #1  ')).toBe('alpha-workspace-1')
    expect(buildProjectFolderUri(POD, 'Alpha Plan')).toBe(`${POD}projects/alpha-plan/`)
    expect(extractProjectFolderName(`${POD}projects/alpha-plan/docs/spec.md`)).toBe('alpha-plan')
    expect(extractProjectFolderName(`${POD}notes/other.md`)).toBeNull()
    expect(isProjectsFolderWorkspaceUri(`${POD}projects/alpha-plan/`, POD)).toBe(true)
    expect(isProjectsFolderWorkspaceUri('https://other.example/alice/projects/alpha-plan/', POD)).toBe(false)
    expect(isProjectsFolderWorkspaceUri(`${POD}.data/workspaces/ws-1/`, POD)).toBe(false)
  })

  it('computes feature stage and status summary', () => {
    expect(projectFeatureStatusSummary([
      { roadmapStage: 'design', status: 'active' },
      { roadmapStage: 'dev', status: 'blocked' },
      { roadmapStage: 'verify', status: 'active' },
      { roadmapStage: 'staging', status: 'active' },
      { roadmapStage: 'live', status: 'done' },
    ])).toEqual({
      total: 5,
      design: 1,
      dev: 1,
      verify: 1,
      staging: 1,
      live: 1,
      blocked: 1,
      done: 1,
    })
  })

  it('groups features, threads, tasks, approvals, and AI decisions by /projects/ folder and uncategorized bucket', () => {
    const grouped = groupWorkByProjectFolder({
      podBaseUrl: POD,
      folders: [
        { uri: `${POD}projects/alpha/`, name: 'alpha' },
        { uri: `${POD}projects/beta/`, name: 'beta' },
      ],
      features: [
        { id: 'f1', workspace: `${POD}projects/alpha/`, roadmapStage: 'dev', status: 'active', updatedAt: '2026-12-28T10:00:00Z' },
        { id: 'f2', workspace: `${POD}projects/beta/`, roadmapStage: 'live', status: 'done', updatedAt: '2026-12-28T12:00:00Z' },
      ],
      threads: [
        { id: 't1', workspace: `${POD}projects/alpha/sub/`, updatedAt: '2026-12-28T11:00:00Z' },
        { id: 't2', workspace: `${POD}.data/workspaces/temp/`, updatedAt: '2026-12-28T09:00:00Z' },
      ],
      tasks: [
        { id: 'k1', workspace: `${POD}projects/alpha/`, status: 'active' },
        { id: 'k2', workspace: null, status: 'open' },
      ],
      pendingApprovals: [
        { id: 'a1', target: `${POD}projects/beta/file.md`, status: 'pending', createdAt: '2026-12-28T13:00:00Z' },
        { id: 'a2', target: 'urn:global:op', status: 'pending', createdAt: '2026-12-28T08:00:00Z' },
      ],
      autoDecisions: [
        { id: 'd1', context: JSON.stringify({ workspaceUri: `${POD}projects/alpha/` }), status: 'approved' },
      ],
    })

    // Sorted with pending approvals first (beta has 1 pending approval).
    expect(grouped.projects.map((p) => p.name)).toEqual(['beta', 'alpha'])
    expect(grouped.projects[0].pendingApprovals.map((a) => a.id)).toEqual(['a1'])
    expect(grouped.projects[1].features.map((f) => f.id)).toEqual(['f1'])
    expect(grouped.projects[1].threads.map((t) => t.id)).toEqual(['t1'])
    expect(grouped.projects[1].tasks.map((k) => k.id)).toEqual(['k1'])
    expect(grouped.projects[1].autoDecisions.map((d) => d.id)).toEqual(['d1'])

    expect(grouped.uncategorized.threads.map((t) => t.id)).toEqual(['t2'])
    expect(grouped.uncategorized.tasks.map((k) => k.id)).toEqual(['k2'])
    expect(grouped.uncategorized.pendingApprovals.map((a) => a.id)).toEqual(['a2'])
  })
})
