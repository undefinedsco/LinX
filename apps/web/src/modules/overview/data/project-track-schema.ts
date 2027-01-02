// MIGRATION FALLBACK: mirrors @undefineds.co/models projectTrackResource until @undefineds.co/models@0.2.67 is published — single switch point
import { id, object, podTable, string, text, timestamp, uri } from '@undefineds.co/drizzle-solid'
import { DCTerms, UDFS } from '@undefineds.co/models'

export const ProjectTrackStage = {
  PLANNED: 'planned',
  IN_PROGRESS: 'in_progress',
  REVIEW: 'review',
  DONE: 'done',
} as const

export type ProjectTrackStage = (typeof ProjectTrackStage)[keyof typeof ProjectTrackStage]

export const ProjectTrackStatus = {
  PENDING_DECISION: 'pending_decision',
  ACTIVE: 'active',
  BLOCKED: 'blocked',
  DONE: 'done',
  ARCHIVED: 'archived',
} as const

export type ProjectTrackStatus = (typeof ProjectTrackStatus)[keyof typeof ProjectTrackStatus]

export const TrackSessionHealth = {
  HEALTHY: 'healthy',
  NEEDS_HANDOFF: 'needs_handoff',
  UNKNOWN: 'unknown',
} as const

export type TrackSessionHealth = (typeof TrackSessionHealth)[keyof typeof TrackSessionHealth]

export const MAX_HISTORY_SESSIONS = 50

export interface TrackHistorySessionEntry {
  role: 'owner' | 'reviewer'
  sessionRef: string
  sessionLabel?: string | null
  health?: TrackSessionHealth | null
  handoffSummary?: string | null
  endedAt: string
}

export interface ProjectTrackMetadata extends Record<string, unknown> {
  historySessions?: TrackHistorySessionEntry[]
  checklist?: Array<{ id: string; text: string; done: boolean }>
  stageLabels?: Partial<Record<ProjectTrackStage, string>>
}

/**
 * Mirrors Stage 1 `@undefineds.co/models` `projectTrackResource`.
 * Universal non-technical progress item usable for any personal project
 * (renovation, travel, study, side business, or software).
 */
export const projectTrackResource = podTable('project_track', {
  id: id('id').default('{key}.ttl'),
  workspace: uri('workspace').predicate(UDFS.workspace).notNull(),
  title: string('title').predicate(DCTerms.title).notNull(),
  description: text('description').predicate(DCTerms.description),
  trackStage: string('trackStage').predicate(UDFS.term('trackStage')).notNull().default(ProjectTrackStage.PLANNED),
  status: string('status').predicate(UDFS.status).notNull().default(ProjectTrackStatus.ACTIVE),
  tags: string('tags').array().predicate(UDFS.tags),
  ownerSessionRef: uri('ownerSessionRef').predicate(UDFS.term('ownerSessionRef')),
  ownerSessionLabel: string('ownerSessionLabel').predicate(UDFS.term('ownerSessionLabel')),
  ownerSessionHealth: string('ownerSessionHealth').predicate(UDFS.term('ownerSessionHealth')),
  reviewerSessionRef: uri('reviewerSessionRef').predicate(UDFS.term('reviewerSessionRef')),
  reviewerSessionLabel: string('reviewerSessionLabel').predicate(UDFS.term('reviewerSessionLabel')),
  handoffSummary: text('handoffSummary').predicate(UDFS.term('handoffSummary')),
  metadata: object('metadata').predicate(UDFS.metadata),
  createdAt: timestamp('createdAt').predicate(DCTerms.created).notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').predicate(DCTerms.modified).notNull().defaultNow(),
}, {
  base: '/.data/project-tracks/',
  sparqlEndpoint: '/.data/project-tracks/-/sparql',
  type: UDFS.term('ProjectTrack'),
  namespace: UDFS,
})

export const projectTrackTable = projectTrackResource

export type ProjectTrackRow = typeof projectTrackResource.$inferSelect
export type ProjectTrackInsert = typeof projectTrackResource.$inferInsert
export type ProjectTrackUpdate = typeof projectTrackResource.$inferUpdate

function parseTrackMetadata(value: unknown): ProjectTrackMetadata {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as ProjectTrackMetadata
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as ProjectTrackMetadata
      }
    } catch {
      return {}
    }
  }
  return {}
}

export function readTrackHistorySessions(track: { metadata?: unknown }): TrackHistorySessionEntry[] {
  const metadata = parseTrackMetadata(track.metadata)
  if (!Array.isArray(metadata.historySessions)) return []
  return metadata.historySessions.filter((entry): entry is TrackHistorySessionEntry => (
    Boolean(entry && typeof entry === 'object' && typeof entry.sessionRef === 'string' && entry.sessionRef.trim())
  ))
}

export function readTrackChecklist(track: { metadata?: unknown }): Array<{ id: string; text: string; done: boolean }> {
  const metadata = parseTrackMetadata(track.metadata)
  if (!Array.isArray(metadata.checklist)) return []
  return metadata.checklist.filter((item): item is { id: string; text: string; done: boolean } => (
    Boolean(item && typeof item === 'object' && typeof item.id === 'string' && typeof item.text === 'string')
  ))
}

export function readTrackStageLabels(track: { metadata?: unknown }): Partial<Record<ProjectTrackStage, string>> {
  const metadata = parseTrackMetadata(track.metadata)
  if (!metadata.stageLabels || typeof metadata.stageLabels !== 'object' || Array.isArray(metadata.stageLabels)) {
    return {}
  }
  return metadata.stageLabels
}

function normalizeSessionRef(value: string | null | undefined, label: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) {
    throw new Error(`${label}不能为空`)
  }
  return trimmed
}

function canonicalizeSessionRef(value: string | null | undefined): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) return ''
  try {
    return new URL(trimmed).href
  } catch {
    return trimmed
  }
}

export interface RotateOwnerSessionInput {
  nextSessionRef: string
  nextSessionLabel?: string | null
  nextHealth?: TrackSessionHealth
  handoffSummary?: string | null
  now?: Date
}

/**
 * Rotates the active owner conversation pointer on a progress track,
 * enforcing `owner !== reviewer` (after URL canonicalization) and archiving
 * the previous owner conversation into `metadata.historySessions` (capped at 50).
 */
export function rotateProjectTrackOwnerSession(
  track: {
    ownerSessionRef?: string | null
    ownerSessionLabel?: string | null
    ownerSessionHealth?: string | null
    reviewerSessionRef?: string | null
    handoffSummary?: string | null
    metadata?: unknown
  },
  input: RotateOwnerSessionInput,
): Partial<ProjectTrackUpdate> {
  const nextRef = normalizeSessionRef(input.nextSessionRef, '新的跟进对话')
  const nextCanonical = canonicalizeSessionRef(nextRef)
  const reviewerCanonical = canonicalizeSessionRef(track.reviewerSessionRef)
  if (reviewerCanonical && reviewerCanonical === nextCanonical) {
    throw new Error('当前跟进对话与独立把关对话不能是同一个')
  }

  const now = input.now ?? new Date()
  const metadata = parseTrackMetadata(track.metadata)
  const history = readTrackHistorySessions(track)
  const prevRef = typeof track.ownerSessionRef === 'string' ? track.ownerSessionRef.trim() : ''
  const prevCanonical = canonicalizeSessionRef(prevRef)
  const nextSummary = input.handoffSummary !== undefined
    ? (input.handoffSummary?.trim() || null)
    : (track.handoffSummary ?? null)

  const nextHistory: TrackHistorySessionEntry[] = prevRef && prevCanonical !== nextCanonical
    ? [
        {
          role: 'owner' as const,
          sessionRef: prevRef,
          sessionLabel: track.ownerSessionLabel ?? null,
          health: (track.ownerSessionHealth as TrackSessionHealth | null | undefined) ?? TrackSessionHealth.UNKNOWN,
          handoffSummary: nextSummary ?? track.handoffSummary ?? null,
          endedAt: now.toISOString(),
        },
        ...history,
      ].slice(0, MAX_HISTORY_SESSIONS)
    : history.slice(0, MAX_HISTORY_SESSIONS)

  return {
    ownerSessionRef: nextRef,
    ownerSessionLabel: input.nextSessionLabel?.trim() || null,
    ownerSessionHealth: input.nextHealth ?? TrackSessionHealth.HEALTHY,
    handoffSummary: nextSummary,
    metadata: {
      ...metadata,
      historySessions: nextHistory,
    },
    updatedAt: now,
  }
}

export interface AssignReviewerSessionInput {
  reviewerSessionRef: string
  reviewerSessionLabel?: string | null
  now?: Date
}

/**
 * Assigns the independent reviewer conversation pointer, enforcing
 * `owner !== reviewer` (after URL canonicalization) and archiving any replaced
 * reviewer into `metadata.historySessions` (capped at 50).
 */
export function assignProjectTrackReviewerSession(
  track: {
    ownerSessionRef?: string | null
    reviewerSessionRef?: string | null
    reviewerSessionLabel?: string | null
    metadata?: unknown
  },
  input: AssignReviewerSessionInput,
): Partial<ProjectTrackUpdate> {
  const nextRef = normalizeSessionRef(input.reviewerSessionRef, '独立把关对话')
  const nextCanonical = canonicalizeSessionRef(nextRef)
  const ownerCanonical = canonicalizeSessionRef(track.ownerSessionRef)
  if (ownerCanonical && ownerCanonical === nextCanonical) {
    throw new Error('独立把关对话不能与当前跟进对话相同')
  }

  const now = input.now ?? new Date()
  const metadata = parseTrackMetadata(track.metadata)
  const history = readTrackHistorySessions(track)
  const prevRef = typeof track.reviewerSessionRef === 'string' ? track.reviewerSessionRef.trim() : ''
  const prevCanonical = canonicalizeSessionRef(prevRef)

  const nextHistory: TrackHistorySessionEntry[] = prevRef && prevCanonical !== nextCanonical
    ? [
        {
          role: 'reviewer' as const,
          sessionRef: prevRef,
          sessionLabel: track.reviewerSessionLabel ?? null,
          endedAt: now.toISOString(),
        },
        ...history,
      ].slice(0, MAX_HISTORY_SESSIONS)
    : history.slice(0, MAX_HISTORY_SESSIONS)

  return {
    reviewerSessionRef: nextRef,
    reviewerSessionLabel: input.reviewerSessionLabel?.trim() || null,
    metadata: {
      ...metadata,
      historySessions: nextHistory,
    },
    updatedAt: now,
  }
}
