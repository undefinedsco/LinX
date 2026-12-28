// MIGRATION FALLBACK: mirrors @undefineds.co/models projectFeatureResource until @undefineds.co/models@0.2.67 is published — single switch point
import { id, object, podTable, string, text, timestamp, uri } from '@undefineds.co/drizzle-solid'
import { DCTerms, UDFS } from '@undefineds.co/models'

export const ProjectFeatureStage = {
  DESIGN: 'design',
  DEV: 'dev',
  VERIFY: 'verify',
  STAGING: 'staging',
  LIVE: 'live',
} as const

export type ProjectFeatureStage = (typeof ProjectFeatureStage)[keyof typeof ProjectFeatureStage]

export const ProjectFeatureStatus = {
  ACTIVE: 'active',
  BLOCKED: 'blocked',
  DONE: 'done',
  ARCHIVED: 'archived',
} as const

export type ProjectFeatureStatus = (typeof ProjectFeatureStatus)[keyof typeof ProjectFeatureStatus]

export const SessionHealth = {
  HEALTHY: 'healthy',
  AGING: 'aging',
  STALE: 'stale',
  UNKNOWN: 'unknown',
} as const

export type SessionHealth = (typeof SessionHealth)[keyof typeof SessionHealth]

export interface HistorySessionEntry {
  role: 'dev' | 'verifier'
  sessionRef: string
  sessionLabel?: string | null
  health?: SessionHealth | null
  handoffSummary?: string | null
  endedAt: string
}

export interface ProjectFeatureMetadata extends Record<string, unknown> {
  historySessions?: HistorySessionEntry[]
  checklist?: Array<{ id: string; text: string; done: boolean }>
}

/**
 * Mirrors Stage 1 `@undefineds.co/models` `projectFeatureResource`.
 */
export const projectFeatureResource = podTable('project_feature', {
  id: id('id').default('{key}.ttl'),
  workspace: uri('workspace').predicate(UDFS.workspace).notNull(),
  title: string('title').predicate(DCTerms.title).notNull(),
  description: text('description').predicate(DCTerms.description),
  roadmapStage: string('roadmapStage').predicate(UDFS.term('roadmapStage')).notNull().default(ProjectFeatureStage.DESIGN),
  status: string('status').predicate(UDFS.status).notNull().default(ProjectFeatureStatus.ACTIVE),
  repos: string('repos').array().predicate(UDFS.term('repos')),
  devSessionRef: uri('devSessionRef').predicate(UDFS.term('devSessionRef')),
  devSessionLabel: string('devSessionLabel').predicate(UDFS.term('devSessionLabel')),
  devSessionHealth: string('devSessionHealth').predicate(UDFS.term('devSessionHealth')),
  verifierSessionRef: uri('verifierSessionRef').predicate(UDFS.term('verifierSessionRef')),
  verifierSessionLabel: string('verifierSessionLabel').predicate(UDFS.term('verifierSessionLabel')),
  handoffSummary: text('handoffSummary').predicate(UDFS.term('handoffSummary')),
  metadata: object('metadata').predicate(UDFS.metadata),
  createdAt: timestamp('createdAt').predicate(DCTerms.created).notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').predicate(DCTerms.modified).notNull().defaultNow(),
}, {
  base: '/.data/project-features/',
  sparqlEndpoint: '/.data/project-features/-/sparql',
  type: UDFS.term('ProjectFeature'),
  namespace: UDFS,
})

export const projectFeatureTable = projectFeatureResource

export type ProjectFeatureRow = typeof projectFeatureResource.$inferSelect
export type ProjectFeatureInsert = typeof projectFeatureResource.$inferInsert
export type ProjectFeatureUpdate = typeof projectFeatureResource.$inferUpdate

function parseFeatureMetadata(value: unknown): ProjectFeatureMetadata {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as ProjectFeatureMetadata
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as ProjectFeatureMetadata
      }
    } catch {
      return {}
    }
  }
  return {}
}

export function readFeatureHistorySessions(feature: Pick<ProjectFeatureRow, 'metadata'>): HistorySessionEntry[] {
  const metadata = parseFeatureMetadata(feature.metadata)
  if (!Array.isArray(metadata.historySessions)) return []
  return metadata.historySessions.filter((entry): entry is HistorySessionEntry => (
    Boolean(entry && typeof entry === 'object' && typeof entry.sessionRef === 'string' && entry.sessionRef.trim())
  ))
}

export function readFeatureChecklist(feature: Pick<ProjectFeatureRow, 'metadata'>): Array<{ id: string; text: string; done: boolean }> {
  const metadata = parseFeatureMetadata(feature.metadata)
  if (!Array.isArray(metadata.checklist)) return []
  return metadata.checklist.filter((item): item is { id: string; text: string; done: boolean } => (
    Boolean(item && typeof item === 'object' && typeof item.id === 'string' && typeof item.text === 'string')
  ))
}

function normalizeSessionRef(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : ''
}

export interface RotateDevSessionInput {
  nextSessionRef: string
  nextSessionLabel?: string | null
  nextHealth?: SessionHealth
  handoffSummary?: string | null
  now?: Date
}

/**
 * Rotates the hot Dev session pointer on a feature, archiving the previous Dev
 * session into `metadata.historySessions` with its handoff summary.
 */
export function rotateProjectFeatureDevSession(
  feature: Pick<ProjectFeatureRow, 'devSessionRef' | 'devSessionLabel' | 'devSessionHealth' | 'verifierSessionRef' | 'handoffSummary' | 'metadata'>,
  input: RotateDevSessionInput,
): Partial<ProjectFeatureUpdate> {
  const nextRef = normalizeSessionRef(input.nextSessionRef)
  if (!nextRef) {
    throw new Error('新的开发会话引用不能为空')
  }
  const currentVerifier = normalizeSessionRef(feature.verifierSessionRef)
  if (currentVerifier && currentVerifier === nextRef) {
    throw new Error('开发会话与独立验收会话不能是同一个会话（Dev !== Verifier）')
  }

  const now = input.now ?? new Date()
  const metadata = parseFeatureMetadata(feature.metadata)
  const history = readFeatureHistorySessions(feature)
  const prevRef = normalizeSessionRef(feature.devSessionRef)
  const nextSummary = input.handoffSummary !== undefined
    ? (input.handoffSummary?.trim() || null)
    : (feature.handoffSummary ?? null)

  const nextHistory: HistorySessionEntry[] = prevRef && prevRef !== nextRef
    ? [
        {
          role: 'dev',
          sessionRef: prevRef,
          sessionLabel: feature.devSessionLabel ?? null,
          health: (feature.devSessionHealth as SessionHealth | null | undefined) ?? SessionHealth.UNKNOWN,
          handoffSummary: nextSummary ?? feature.handoffSummary ?? null,
          endedAt: now.toISOString(),
        },
        ...history,
      ]
    : history

  return {
    devSessionRef: nextRef,
    devSessionLabel: input.nextSessionLabel?.trim() || null,
    devSessionHealth: input.nextHealth ?? SessionHealth.HEALTHY,
    handoffSummary: nextSummary,
    metadata: {
      ...metadata,
      historySessions: nextHistory,
    },
    updatedAt: now,
  }
}

export interface AssignVerifierSessionInput {
  verifierSessionRef: string
  verifierSessionLabel?: string | null
  now?: Date
}

/**
 * Assigns the independent verifier session pointer, strictly enforcing
 * `Dev !== Verifier` and archiving any replaced verifier into `metadata.historySessions`.
 */
export function assignProjectFeatureVerifierSession(
  feature: Pick<ProjectFeatureRow, 'devSessionRef' | 'verifierSessionRef' | 'verifierSessionLabel' | 'metadata'>,
  input: AssignVerifierSessionInput,
): Partial<ProjectFeatureUpdate> {
  const nextRef = normalizeSessionRef(input.verifierSessionRef)
  if (!nextRef) {
    throw new Error('独立验收会话引用不能为空')
  }
  const currentDev = normalizeSessionRef(feature.devSessionRef)
  if (currentDev && currentDev === nextRef) {
    throw new Error('独立验收会话不能与开发会话相同（Dev !== Verifier）')
  }

  const now = input.now ?? new Date()
  const metadata = parseFeatureMetadata(feature.metadata)
  const history = readFeatureHistorySessions(feature)
  const prevVerifier = normalizeSessionRef(feature.verifierSessionRef)

  const nextHistory: HistorySessionEntry[] = prevVerifier && prevVerifier !== nextRef
    ? [
        {
          role: 'verifier',
          sessionRef: prevVerifier,
          sessionLabel: feature.verifierSessionLabel ?? null,
          endedAt: now.toISOString(),
        },
        ...history,
      ]
    : history

  return {
    verifierSessionRef: nextRef,
    verifierSessionLabel: input.verifierSessionLabel?.trim() || null,
    metadata: {
      ...metadata,
      historySessions: nextHistory,
    },
    updatedAt: now,
  }
}
