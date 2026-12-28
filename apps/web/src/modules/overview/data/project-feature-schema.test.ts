import { describe, expect, it } from 'vitest'
import {
  ProjectFeatureStage,
  ProjectFeatureStatus,
  SessionHealth,
  assignProjectFeatureVerifierSession,
  projectFeatureResource,
  readFeatureHistorySessions,
  rotateProjectFeatureDevSession,
} from './project-feature-schema'

describe('project-feature-schema', () => {
  it('mirrors Stage 1 projectFeatureResource storage contract', () => {
    expect(projectFeatureResource.config.base).toBe('/.data/project-features/')
    expect(projectFeatureResource.getSparqlEndpoint()).toBe('/.data/project-features/-/sparql')
    expect(projectFeatureResource.config.type).toBe('https://undefineds.co/ns#ProjectFeature')
    expect(Object.keys(projectFeatureResource.columns)).toEqual(expect.arrayContaining([
      'id',
      'workspace',
      'title',
      'description',
      'roadmapStage',
      'status',
      'repos',
      'devSessionRef',
      'devSessionLabel',
      'devSessionHealth',
      'verifierSessionRef',
      'verifierSessionLabel',
      'handoffSummary',
      'metadata',
      'createdAt',
      'updatedAt',
    ]))
    expect(ProjectFeatureStage.STAGING).toBe('staging')
    expect(ProjectFeatureStatus.ACTIVE).toBe('active')
  })

  it('rotates Dev session pointer and archives previous Dev session into historySessions', () => {
    const now = new Date('2026-12-28T17:00:00.000Z')
    const patch = rotateProjectFeatureDevSession(
      {
        devSessionRef: 'https://pod.example/chat/dev-1#t1',
        devSessionLabel: 'Dev #1',
        devSessionHealth: SessionHealth.AGING,
        verifierSessionRef: 'https://pod.example/chat/ver-1#t2',
        handoffSummary: '完成数据结构',
        metadata: { historySessions: [] },
      },
      {
        nextSessionRef: 'https://pod.example/chat/dev-2#t3',
        nextSessionLabel: 'Dev #2',
        handoffSummary: '接续实现 UI 与单测',
        now,
      },
    )

    expect(patch.devSessionRef).toBe('https://pod.example/chat/dev-2#t3')
    expect(patch.devSessionLabel).toBe('Dev #2')
    expect(patch.devSessionHealth).toBe(SessionHealth.HEALTHY)
    expect(patch.handoffSummary).toBe('接续实现 UI 与单测')
    expect(patch.updatedAt).toEqual(now)

    const history = readFeatureHistorySessions({ metadata: patch.metadata as Record<string, unknown> })
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({
      role: 'dev',
      sessionRef: 'https://pod.example/chat/dev-1#t1',
      sessionLabel: 'Dev #1',
      health: SessionHealth.AGING,
      handoffSummary: '接续实现 UI 与单测',
      endedAt: now.toISOString(),
    })
  })

  it('rejects empty Dev session ref and enforces Dev !== Verifier on both rotate and assign', () => {
    expect(() => rotateProjectFeatureDevSession(
      {
        devSessionRef: null,
        devSessionLabel: null,
        devSessionHealth: null,
        verifierSessionRef: null,
        handoffSummary: null,
        metadata: null,
      },
      { nextSessionRef: '   ' },
    )).toThrow('不能为空')

    expect(() => rotateProjectFeatureDevSession(
      {
        devSessionRef: 'session-dev',
        devSessionLabel: 'Dev',
        devSessionHealth: SessionHealth.HEALTHY,
        verifierSessionRef: 'session-ver',
        handoffSummary: null,
        metadata: null,
      },
      { nextSessionRef: 'session-ver' },
    )).toThrow('Dev !== Verifier')

    expect(() => assignProjectFeatureVerifierSession(
      {
        devSessionRef: 'session-dev',
        verifierSessionRef: null,
        verifierSessionLabel: null,
        metadata: null,
      },
      { verifierSessionRef: 'session-dev' },
    )).toThrow('Dev !== Verifier')
  })

  it('assigns a distinct verifier session and archives the replaced verifier', () => {
    const now = new Date('2026-12-28T17:10:00.000Z')
    const patch = assignProjectFeatureVerifierSession(
      {
        devSessionRef: 'session-dev',
        verifierSessionRef: 'session-ver-1',
        verifierSessionLabel: 'Verifier #1',
        metadata: {},
      },
      {
        verifierSessionRef: 'session-ver-2',
        verifierSessionLabel: 'Verifier #2',
        now,
      },
    )

    expect(patch.verifierSessionRef).toBe('session-ver-2')
    expect(patch.verifierSessionLabel).toBe('Verifier #2')
    expect(readFeatureHistorySessions({ metadata: patch.metadata as Record<string, unknown> })).toEqual([
      {
        role: 'verifier',
        sessionRef: 'session-ver-1',
        sessionLabel: 'Verifier #1',
        endedAt: now.toISOString(),
      },
    ])
  })
})
