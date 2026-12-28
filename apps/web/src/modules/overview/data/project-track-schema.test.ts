import { describe, expect, it } from 'vitest'
import {
  MAX_HISTORY_SESSIONS,
  ProjectTrackStage,
  ProjectTrackStatus,
  TrackSessionHealth,
  assignProjectTrackReviewerSession,
  projectTrackResource,
  readTrackHistorySessions,
  rotateProjectTrackOwnerSession,
} from './project-track-schema'

describe('project-track-schema', () => {
  it('mirrors Stage 1 projectTrackResource universal storage contract', () => {
    expect(projectTrackResource.config.base).toBe('/.data/project-tracks/')
    expect(projectTrackResource.getSparqlEndpoint()).toBe('/.data/project-tracks/-/sparql')
    expect(projectTrackResource.config.type).toBe('https://undefineds.co/ns#ProjectTrack')
    expect(Object.keys(projectTrackResource.columns)).toEqual(expect.arrayContaining([
      'id',
      'workspace',
      'title',
      'description',
      'trackStage',
      'status',
      'tags',
      'ownerSessionRef',
      'ownerSessionLabel',
      'ownerSessionHealth',
      'reviewerSessionRef',
      'reviewerSessionLabel',
      'handoffSummary',
      'metadata',
      'createdAt',
      'updatedAt',
    ]))
    expect(ProjectTrackStage).toEqual({
      PLANNED: 'planned',
      IN_PROGRESS: 'in_progress',
      REVIEW: 'review',
      DONE: 'done',
    })
    expect(ProjectTrackStatus.PENDING_DECISION).toBe('pending_decision')
  })

  it('rotates owner session pointer, archives role=owner, and caps history at 50', () => {
    const now = new Date('2026-12-28T17:30:00.000Z')
    const existingHistory = Array.from({ length: MAX_HISTORY_SESSIONS }, (_, idx) => ({
      role: 'owner' as const,
      sessionRef: `https://pod.example/chat/old-${idx}#t`,
      endedAt: '2026-12-01T00:00:00.000Z',
    }))

    const patch = rotateProjectTrackOwnerSession(
      {
        ownerSessionRef: 'https://pod.example/chat/owner-1#t1',
        ownerSessionLabel: '装修预算讨论',
        ownerSessionHealth: TrackSessionHealth.NEEDS_HANDOFF,
        reviewerSessionRef: 'https://pod.example/chat/reviewer-1#t2',
        handoffSummary: '已收集三家报价',
        metadata: { historySessions: existingHistory },
      },
      {
        nextSessionRef: 'https://pod.example/chat/owner-2#t3',
        nextSessionLabel: '最终对比与确认',
        handoffSummary: '继续比较材料品牌',
        now,
      },
    )

    expect(patch.ownerSessionRef).toBe('https://pod.example/chat/owner-2#t3')
    expect(patch.ownerSessionLabel).toBe('最终对比与确认')
    expect(patch.ownerSessionHealth).toBe(TrackSessionHealth.HEALTHY)
    expect(patch.handoffSummary).toBe('继续比较材料品牌')

    const history = readTrackHistorySessions({ metadata: patch.metadata as Record<string, unknown> })
    expect(history).toHaveLength(MAX_HISTORY_SESSIONS)
    expect(history[0]).toMatchObject({
      role: 'owner',
      sessionRef: 'https://pod.example/chat/owner-1#t1',
      sessionLabel: '装修预算讨论',
      health: TrackSessionHealth.NEEDS_HANDOFF,
      handoffSummary: '继续比较材料品牌',
      endedAt: now.toISOString(),
    })
  })

  it('enforces non-empty refs and URL-canonicalized owner !== reviewer guard', () => {
    expect(() => rotateProjectTrackOwnerSession(
      {
        ownerSessionRef: null,
        ownerSessionLabel: null,
        ownerSessionHealth: null,
        reviewerSessionRef: null,
        handoffSummary: null,
        metadata: null,
      },
      { nextSessionRef: '   ' },
    )).toThrow('不能为空')

    // Canonical URL equality catches default port / hostname case differences.
    expect(() => rotateProjectTrackOwnerSession(
      {
        ownerSessionRef: 'https://pod.example/chat/owner-1',
        ownerSessionLabel: 'Owner',
        ownerSessionHealth: TrackSessionHealth.HEALTHY,
        reviewerSessionRef: 'https://pod.example/chat/reviewer-1',
        handoffSummary: null,
        metadata: null,
      },
      { nextSessionRef: 'HTTPS://POD.EXAMPLE:443/chat/reviewer-1' },
    )).toThrow('owner !== reviewer')

    expect(() => assignProjectTrackReviewerSession(
      {
        ownerSessionRef: 'https://pod.example/chat/owner-1',
        reviewerSessionRef: null,
        reviewerSessionLabel: null,
        metadata: null,
      },
      { reviewerSessionRef: 'https://pod.example:443/chat/owner-1' },
    )).toThrow('owner !== reviewer')
  })

  it('assigns a distinct reviewer session and archives the replaced reviewer', () => {
    const now = new Date('2026-12-28T17:40:00.000Z')
    const patch = assignProjectTrackReviewerSession(
      {
        ownerSessionRef: 'chat-owner',
        reviewerSessionRef: 'chat-reviewer-1',
        reviewerSessionLabel: '把关 #1',
        metadata: {},
      },
      {
        reviewerSessionRef: 'chat-reviewer-2',
        reviewerSessionLabel: '把关 #2',
        now,
      },
    )

    expect(patch.reviewerSessionRef).toBe('chat-reviewer-2')
    expect(patch.reviewerSessionLabel).toBe('把关 #2')
    expect(readTrackHistorySessions({ metadata: patch.metadata as Record<string, unknown> })).toEqual([
      {
        role: 'reviewer',
        sessionRef: 'chat-reviewer-1',
        sessionLabel: '把关 #1',
        endedAt: now.toISOString(),
      },
    ])
  })
})
