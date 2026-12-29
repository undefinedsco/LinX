/**
 * Pure domain helpers for multi-session host-harness chats.
 *
 * A single host-harness worker chat carries N independent session threads whose
 * metadata describes title, status, workspace cwd, git branch, resumability,
 * update timestamp, message count, and preview snippet. Everything here is
 * 100% data-driven from structured metadata (never from IDs, filenames, or
 * hardcoded harness names).
 */
import { formatListTime } from './list-time'

export type HostSessionStatus = 'active' | 'waiting_input' | 'completed'

export interface HostSessionMetadataCandidate {
  id?: string | null
  title?: string | null
  status?: unknown
  createdAt?: unknown
  updatedAt?: unknown
  metadata?: Record<string, unknown> | string | null
}

export interface HostSessionThreadMeta {
  id: string
  title: string
  status: HostSessionStatus
  cwd: string | null
  folderName: string | null
  gitBranch: string | null
  resumable: boolean
  updatedAt: number
  messageCount: number | null
  lastMessagePreview: string | null
  isSuperAgent: boolean
}

export const HOST_SESSION_STATUS_LABELS: Record<HostSessionStatus, string> = {
  active: '进行中',
  waiting_input: '待输入',
  completed: '已完成',
}

/** Parses a metadata field that may be a plain object or a JSON-encoded string. */
export function parseMetadataRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

/**
 * Extracts the structured `hostHarness` metadata object from either
 * `metadata.protocols.hostHarness` or top-level `metadata.hostHarness`.
 */
export function readHostHarnessRecord(metadata: unknown): Record<string, unknown> | null {
  const meta = parseMetadataRecord(metadata)
  if (!meta) return null
  const protocols = parseMetadataRecord(meta.protocols)
  const fromProtocols = parseMetadataRecord(protocols?.hostHarness)
  if (fromProtocols) return fromProtocols
  return parseMetadataRecord(meta.hostHarness)
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function readTimestampMs(value: unknown): number {
  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isFinite(time) ? time : 0
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Treat 10-digit epoch values as seconds and convert to milliseconds.
    return value < 1_000_000_000_000 ? value * 1000 : value
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return 0
    const numeric = Number(trimmed)
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric
    }
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function readMessageCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed)
  }
  return null
}

function normalizeSessionStatus(value: unknown): HostSessionStatus {
  const raw = readNonEmptyString(value)?.toLowerCase()
  if (!raw) return 'completed'
  if (raw === 'active' || raw === 'running' || raw === 'in_progress' || raw === 'working') {
    return 'active'
  }
  if (
    raw === 'waiting_input'
    || raw === 'waiting'
    || raw === 'needs_input'
    || raw === 'pending_input'
    || raw === 'paused'
    || raw === 'blocked'
  ) {
    return 'waiting_input'
  }
  return 'completed'
}

/** Extracts the basename of a POSIX or Windows directory path. */
export function extractFolderBasename(cwd: string | null | undefined): string | null {
  const raw = readNonEmptyString(cwd)
  if (!raw) return null
  const stripped = raw.replace(/[\\/]+$/u, '')
  if (!stripped) return null
  const segments = stripped.split(/[\\/]+/u).filter(Boolean)
  return segments.length > 0 ? segments[segments.length - 1] : null
}

function buildSnippetTitle(preview: string | null): string | null {
  if (!preview) return null
  const compact = preview.replace(/\s+/gu, ' ').trim()
  if (!compact) return null
  return compact.length > 48 ? `${compact.slice(0, 48)}…` : compact
}

function hasHostHarnessChatMarker(chat: HostSessionMetadataCandidate | null | undefined): boolean {
  const meta = parseMetadataRecord(chat?.metadata)
  if (!meta) return false
  if (meta.source === 'host-harness' || meta.surfaceRole === 'worker') return true
  const hostHarness = readHostHarnessRecord(meta)
  return hostHarness?.source === 'host-harness' || hostHarness?.surfaceRole === 'worker'
}

function hasHostHarnessThreadMarker(thread: HostSessionMetadataCandidate | null | undefined): boolean {
  if (!thread) return false
  const record = readHostHarnessRecord(thread.metadata)
  if (!record) return false
  return Object.values(record).some((value) => (
    value !== undefined && value !== null && (typeof value !== 'string' || value.trim().length > 0)
  ))
}

/**
 * Returns true when a chat represents a multi-session host-harness worker chat,
 * purely from structured metadata on the chat or its threads.
 */
export function isMultiSessionWorkerChat(
  chat: HostSessionMetadataCandidate | null | undefined,
  threads?: ReadonlyArray<HostSessionMetadataCandidate> | null,
): boolean {
  if (hasHostHarnessChatMarker(chat)) return true
  if (Array.isArray(threads) && threads.some((thread) => hasHostHarnessThreadMarker(thread))) {
    return true
  }
  return false
}

/**
 * Reads whether a thread is marked as a SuperAgent from `metadata.linx`.
 * Accepts `metadata.linx.role === 'superagent'` (canonical) or
 * `metadata.linx.isSuperAgent === true` as a read fallback.
 */
export function isSuperAgentThreadMetadata(metadata: unknown): boolean {
  const meta = parseMetadataRecord(metadata)
  const linx = parseMetadataRecord(meta?.linx)
  return linx?.role === 'superagent' || linx?.isSuperAgent === true
}

/**
 * Returns a new metadata object with the SuperAgent mark updated inside
 * `metadata.linx`, preserving all other keys (especially `protocols.hostHarness`
 * and any unrelated `linx` fields) so periodic host syncs never drop it.
 */
export function withThreadSuperAgentMetadata(
  existingMetadata: unknown,
  isSuperAgent: boolean,
): Record<string, unknown> {
  const base = { ...(parseMetadataRecord(existingMetadata) ?? {}) }
  const nextLinx: Record<string, unknown> = { ...(parseMetadataRecord(base.linx) ?? {}) }

  if (isSuperAgent) {
    nextLinx.role = 'superagent'
    delete nextLinx.isSuperAgent
  } else {
    if (nextLinx.role === 'superagent') {
      delete nextLinx.role
    }
    delete nextLinx.isSuperAgent
  }

  if (Object.keys(nextLinx).length > 0) {
    base.linx = nextLinx
  } else {
    delete base.linx
  }

  return base
}

/** Extracts normalized display metadata for a single host-harness session thread. */
export function parseHostSessionThreadMeta(thread: HostSessionMetadataCandidate): HostSessionThreadMeta {
  const meta = parseMetadataRecord(thread.metadata)
  const hostHarness = readHostHarnessRecord(meta)
  const id = readNonEmptyString(thread.id) ?? ''

  const cwd = readNonEmptyString(hostHarness?.cwd) ?? readNonEmptyString(meta?.cwd)
  const folderName = extractFolderBasename(cwd)
  const gitBranch = readNonEmptyString(hostHarness?.gitBranch) ?? readNonEmptyString(meta?.gitBranch)
  const lastMessagePreview = readNonEmptyString(hostHarness?.lastMessagePreview)
    ?? readNonEmptyString(meta?.lastMessagePreview)
  const messageCount = readMessageCount(hostHarness?.messageCount ?? meta?.messageCount)
  const resumable = Boolean(hostHarness?.resumable ?? meta?.resumable)
  const isSuperAgent = isSuperAgentThreadMetadata(meta)
  const status = normalizeSessionStatus(
    hostHarness?.status
    ?? hostHarness?.sessionStatus
    ?? meta?.status
    ?? meta?.sessionStatus
    ?? thread.status,
  )
  const updatedAt = Math.max(
    readTimestampMs(hostHarness?.updatedAt),
    readTimestampMs(meta?.updatedAt),
    readTimestampMs(thread.updatedAt),
    readTimestampMs(thread.createdAt),
  )

  const title = readNonEmptyString(thread.title)
    ?? readNonEmptyString(hostHarness?.title)
    ?? readNonEmptyString(meta?.title)
    ?? folderName
    ?? buildSnippetTitle(lastMessagePreview)
    ?? '未命名会话'

  return {
    id,
    title,
    status,
    cwd,
    folderName,
    gitBranch,
    resumable,
    updatedAt,
    messageCount,
    lastMessagePreview,
    isSuperAgent,
  }
}

/** Parses and sorts session threads with SuperAgent sessions pinned first, then newest-updated first. */
export function listHostSessionThreads(
  threads: ReadonlyArray<HostSessionMetadataCandidate>,
): HostSessionThreadMeta[] {
  return threads
    .map((thread) => parseHostSessionThreadMeta(thread))
    .filter((item) => item.id.length > 0)
    .sort((left, right) => (
      Number(right.isSuperAgent) - Number(left.isSuperAgent)
      || right.updatedAt - left.updatedAt
      || left.id.localeCompare(right.id)
    ))
}

/** Lightweight client-side filter over session metadata fields. */
export function filterHostSessionThreads(
  items: ReadonlyArray<HostSessionThreadMeta>,
  query: string,
): HostSessionThreadMeta[] {
  const term = query.trim().toLocaleLowerCase()
  if (!term) return [...items]
  return items.filter((item) => (
    [
      item.title,
      item.folderName,
      item.cwd,
      item.gitBranch,
      item.lastMessagePreview,
      item.isSuperAgent ? 'superagent' : null,
    ].some((field) => field?.toLocaleLowerCase().includes(term))
  ))
}

/** Compact relative timestamp for secondary session rows. */
export function formatHostSessionRelativeTime(timestampMs: number, now: number = Date.now()): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return ''
  const diffMs = now - timestampMs
  if (diffMs >= 0 && diffMs < 60_000) return '刚刚'
  if (diffMs >= 0 && diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}分钟前`
  if (diffMs >= 0 && diffMs < 24 * 3_600_000) return `${Math.floor(diffMs / 3_600_000)}小时前`
  return formatListTime(timestampMs, now)
}
