/**
 * Shared Level-1 / Level-2 / Conversation host-sessions catalog powered by
 * `GET /api/host-sessions` with a bounded 7-day `localStorage` cache.
 *
 * 100% data-driven: groups sessions by normalized `harnessId` and never
 * hardcodes harness names or parses virtual IDs to identify catalog entries.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ChatRow, ThreadRow } from '@undefineds.co/models'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { resolveXpodApiOrigin } from '@/modules/tasks/xpod-tasks-client'
import {
  listHostSessionsCatalog,
  mergeHostSessionCatalogWithThreads,
  parseHostHarnessCapabilities,
  type HostHarnessCapability,
  type HostSessionCatalogEntry,
} from '../../data/host-session-api'
import { parseMetadataRecord, readHostHarnessRecord } from '../../domain/host-session-chat'
import { chatThreadRefsMatch } from '../../domain/thread-selection'

export const HOST_SESSIONS_CATALOG_CACHE_KEY = 'linx:host-sessions-catalog:v1'
export const HOST_SESSIONS_HARNESS_CACHE_KEY = 'linx:host-sessions-harness-catalog:v1'
export const HOST_SESSIONS_CATALOG_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const HOST_SESSIONS_CATALOG_STALE_MS = 15_000
export const HOST_SESSIONS_CATALOG_QUERY_KEY = ['host-sessions', 'catalog'] as const

const MAX_CACHED_ACCOUNTS = 4
const MAX_CACHED_HARNESS_SNAPSHOTS = 16
const MAX_CACHED_ENTRIES = 200
const CATALOG_CHAT_ID_PREFIX = 'host-harness:'

interface CachedCatalogSnapshot {
  cachedAt: number
  entries: HostSessionCatalogEntry[]
  harnesses?: HostHarnessCapability[]
}

type CatalogCacheStore = Record<string, CachedCatalogSnapshot>

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function readCacheStore(storage: Storage, storageKey: string): CatalogCacheStore {
  try {
    const raw = storage.getItem(storageKey)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as CatalogCacheStore
      : {}
  } catch {
    return {}
  }
}

function writeCacheStore(storage: Storage, storageKey: string, store: CatalogCacheStore): void {
  try {
    storage.setItem(storageKey, JSON.stringify(store))
  } catch {
    // Best-effort UI cache.
  }
}

function sanitizeCachedSnapshot(
  snapshot: CachedCatalogSnapshot | undefined,
  now: number,
): CachedCatalogSnapshot | null {
  if (!snapshot || typeof snapshot !== 'object') return null
  if (typeof snapshot.cachedAt !== 'number' || now - snapshot.cachedAt > HOST_SESSIONS_CATALOG_CACHE_TTL_MS) {
    return null
  }
  if (!Array.isArray(snapshot.entries)) return null
  const entries = snapshot.entries.filter((entry): entry is HostSessionCatalogEntry => Boolean(
    entry
    && typeof entry === 'object'
    && typeof entry.sessionKey === 'string'
    && entry.sessionKey.trim().length > 0
    && typeof entry.harnessId === 'string'
    && entry.harnessId.trim().length > 0,
  ))
  const harnesses = parseHostHarnessCapabilities(snapshot.harnesses)
  return entries.length > 0 || (harnesses !== undefined && harnesses.length > 0)
    ? { cachedAt: snapshot.cachedAt, entries, ...(harnesses !== undefined ? { harnesses } : {}) }
    : null
}

function writeBoundedSnapshot(
  storage: Storage,
  storageKey: string,
  entryKey: string,
  maxSnapshots: number,
  entries: readonly HostSessionCatalogEntry[],
  now: number,
  harnesses?: readonly HostHarnessCapability[],
): void {
  const store = readCacheStore(storage, storageKey)
  store[entryKey] = {
    cachedAt: now,
    entries: entries.slice(0, MAX_CACHED_ENTRIES),
    ...(harnesses !== undefined ? { harnesses: [...harnesses] } : {}),
  }
  const ordered = Object.entries(store)
    .sort(([, left], [, right]) => (right?.cachedAt ?? 0) - (left?.cachedAt ?? 0))
    .slice(0, maxSnapshots)
  const trimmed: CatalogCacheStore = {}
  for (const [k, snapshot] of ordered) {
    trimmed[k] = snapshot
  }
  writeCacheStore(storage, storageKey, trimmed)
}

function buildHarnessCacheKey(webId: string | null | undefined, harness: string | null | undefined): string | null {
  const normalizedWebId = webId?.trim()
  const normalizedHarness = harness?.trim().toLowerCase()
  if (!normalizedWebId || !normalizedHarness) return null
  return `${normalizedWebId}::${normalizedHarness}`
}

/**
 * Derives a standard Solid Pod base URL from a WebID matching
 * `<podBase>/profile/card#me` or `<podBase>/profile`. Returns `null` for
 * non-standard WebIDs where Pod root cannot be safely inferred.
 */
export function derivePodBaseUrlFromWebId(webId: string | null | undefined): string | null {
  const trimmed = webId?.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    const stripped = parsed.pathname.replace(/\/profile(?:\/card)?\/?$/i, '').replace(/\/+$/, '')
    if (stripped === parsed.pathname.replace(/\/+$/, '')) {
      return null
    }
    return `${parsed.origin}${stripped}`
  } catch {
    return null
  }
}

export function readHostSessionsCatalogSnapshot(
  webId: string | null | undefined,
  now: number = Date.now(),
): CachedCatalogSnapshot | null {
  const key = webId?.trim()
  if (!key) return null
  const storage = getStorage()
  if (!storage) return null
  return sanitizeCachedSnapshot(readCacheStore(storage, HOST_SESSIONS_CATALOG_CACHE_KEY)[key], now)
}

export function readHostSessionsCatalogCache(
  webId: string | null | undefined,
  now: number = Date.now(),
): HostSessionCatalogEntry[] | null {
  return readHostSessionsCatalogSnapshot(webId, now)?.entries ?? null
}

export function writeHostSessionsCatalogCache(
  webId: string | null | undefined,
  entries: readonly HostSessionCatalogEntry[],
  now: number = Date.now(),
  harnesses?: readonly HostHarnessCapability[],
): void {
  const key = webId?.trim()
  if (!key) return
  const storage = getStorage()
  if (!storage) return
  writeBoundedSnapshot(
    storage,
    HOST_SESSIONS_CATALOG_CACHE_KEY,
    key,
    MAX_CACHED_ACCOUNTS,
    entries,
    now,
    harnesses,
  )
}

export function readHostSessionsHarnessSnapshot(
  webId: string | null | undefined,
  harness: string | null | undefined,
  now: number = Date.now(),
): CachedCatalogSnapshot | null {
  const key = buildHarnessCacheKey(webId, harness)
  if (!key) return null
  const storage = getStorage()
  if (!storage) return null
  return sanitizeCachedSnapshot(readCacheStore(storage, HOST_SESSIONS_HARNESS_CACHE_KEY)[key], now)
}

export function writeHostSessionsHarnessCache(
  webId: string | null | undefined,
  harness: string | null | undefined,
  entries: readonly HostSessionCatalogEntry[],
  now: number = Date.now(),
  harnesses?: readonly HostHarnessCapability[],
): void {
  const key = buildHarnessCacheKey(webId, harness)
  if (!key) return
  const storage = getStorage()
  if (!storage) return
  writeBoundedSnapshot(
    storage,
    HOST_SESSIONS_HARNESS_CACHE_KEY,
    key,
    MAX_CACHED_HARNESS_SNAPSHOTS,
    entries,
    now,
    harnesses,
  )
}

export function clearHostSessionsCatalogCache(webId?: string | null): void {
  const storage = getStorage()
  if (!storage) return
  if (!webId) {
    try {
      storage.removeItem(HOST_SESSIONS_CATALOG_CACHE_KEY)
      storage.removeItem(HOST_SESSIONS_HARNESS_CACHE_KEY)
    } catch {
      // Ignore storage errors.
    }
    return
  }
  const key = webId.trim()
  if (!key) return
  const store = readCacheStore(storage, HOST_SESSIONS_CATALOG_CACHE_KEY)
  if (key in store) {
    delete store[key]
    writeCacheStore(storage, HOST_SESSIONS_CATALOG_CACHE_KEY, store)
  }
  const harnessStore = readCacheStore(storage, HOST_SESSIONS_HARNESS_CACHE_KEY)
  const prefix = `${key}::`
  let harnessChanged = false
  for (const entryKey of Object.keys(harnessStore)) {
    if (entryKey.startsWith(prefix)) {
      delete harnessStore[entryKey]
      harnessChanged = true
    }
  }
  if (harnessChanged) {
    writeCacheStore(storage, HOST_SESSIONS_HARNESS_CACHE_KEY, harnessStore)
  }
}

export function readChatHarnessId(chat: { metadata?: unknown } | null | undefined): string | null {
  const protocol = readHostHarnessRecord(chat?.metadata)
  const root = parseMetadataRecord(chat?.metadata)
  const raw = typeof protocol?.harnessId === 'string'
    ? protocol.harnessId
    : typeof root?.harnessId === 'string'
      ? root.harnessId
      : ''
  const normalized = raw.trim().toLowerCase()
  return normalized.length > 0 ? normalized : null
}

/**
 * Checks structured metadata only to detect virtual catalog-backed harness
 * chats that have no Pod `chat` document. Never parses `chat.id`.
 */
export function isCatalogOnlyHostHarnessChat(
  chat: { metadata?: unknown } | null | undefined,
): boolean {
  if (!chat) return false
  const root = parseMetadataRecord(chat.metadata)
  if (root?.catalogOnly === true || root?.catalogOnly === 'true') return true
  const protocol = readHostHarnessRecord(root)
  return protocol?.catalogOnly === true || protocol?.catalogOnly === 'true'
}

function parseEntryTimeMs(value: string | undefined): number {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Groups catalog entries by normalized `harnessId` and synthesizes virtual
 * `ChatRow` entries only for harnesses not already represented by a Pod chat.
 */
export function buildHostHarnessCatalogChats(
  catalogEntries: readonly HostSessionCatalogEntry[],
  existingPodChats: readonly Partial<ChatRow>[] = [],
): ChatRow[] {
  if (catalogEntries.length === 0) return []

  const existingHarnessIds = new Set<string>()
  for (const chat of existingPodChats) {
    if (!chat || chat.status === 'deleted') continue
    const harnessId = readChatHarnessId(chat)
    if (harnessId) existingHarnessIds.add(harnessId)
  }

  const groups = new Map<string, {
    harnessId: string
    harnessName: string
    latestTimeMs: number
    latest: HostSessionCatalogEntry
    sessionCount: number
    deviceOnline: boolean
  }>()

  for (const entry of catalogEntries) {
    const normalizedId = entry.harnessId?.trim().toLowerCase()
    if (!normalizedId || existingHarnessIds.has(normalizedId)) continue
    const timeMs = parseEntryTimeMs(entry.updatedAt)
    const existing = groups.get(normalizedId)
    if (!existing) {
      groups.set(normalizedId, {
        harnessId: normalizedId,
        harnessName: entry.harnessName?.trim() || entry.harnessId.trim(),
        latestTimeMs: timeMs,
        latest: entry,
        sessionCount: 1,
        deviceOnline: entry.deviceOnline === true,
      })
      continue
    }
    existing.sessionCount += 1
    if (entry.deviceOnline === true) existing.deviceOnline = true
    if (timeMs >= existing.latestTimeMs) {
      existing.latestTimeMs = timeMs
      existing.latest = entry
      if (entry.harnessName?.trim()) existing.harnessName = entry.harnessName.trim()
    }
  }

  const rows: ChatRow[] = []
  for (const group of groups.values()) {
    const latestDate = group.latestTimeMs > 0 ? new Date(group.latestTimeMs) : new Date(0)
    const preview = group.latest.lastMessagePreview?.trim() || group.latest.title?.trim() || ''
    const harnessMetadata = {
      source: 'host-harness',
      surfaceRole: 'worker',
      hideableAsWorker: true,
      harnessId: group.harnessId,
      harnessName: group.harnessName,
      catalogOnly: true,
      sessionCount: group.sessionCount,
      deviceOnline: group.deviceOnline,
    }
    rows.push({
      id: `${CATALOG_CHAT_ID_PREFIX}${group.harnessId}`,
      title: group.harnessName || group.harnessId,
      status: 'active',
      starred: false,
      muted: false,
      unreadCount: 0,
      lastActiveAt: latestDate,
      updatedAt: latestDate,
      lastMessagePreview: preview,
      metadata: {
        ...harnessMetadata,
        protocols: {
          hostHarness: harnessMetadata,
        },
      },
    } as unknown as ChatRow)
  }

  return rows
}

export function buildHostHarnessCatalogThreads(
  catalogEntries: readonly HostSessionCatalogEntry[],
  harnessId: string | null | undefined,
  chatId?: string | null,
): ThreadRow[] {
  const normalized = harnessId?.trim().toLowerCase()
  if (!normalized || catalogEntries.length === 0) return []
  const matching = catalogEntries.filter(
    (entry) => entry.harnessId?.trim().toLowerCase() === normalized,
  )
  if (matching.length === 0) return []
  return mergeHostSessionCatalogWithThreads(matching, [], chatId)
}

export function findHostHarnessCatalogThread(
  catalogEntries: readonly HostSessionCatalogEntry[],
  selectedChatId: string | null | undefined,
  selectedThreadId: string | null | undefined,
  activeChat?: { metadata?: unknown } | null,
): ThreadRow | null {
  if (!selectedThreadId || catalogEntries.length === 0) return null
  const harnessId = readChatHarnessId(activeChat)
  if (harnessId) {
    const candidates = buildHostHarnessCatalogThreads(catalogEntries, harnessId, selectedChatId)
    return candidates.find((thread) => chatThreadRefsMatch(thread.id, selectedThreadId)) ?? null
  }
  const direct = catalogEntries.find((entry) => chatThreadRefsMatch(entry.sessionKey, selectedThreadId))
  if (!direct) return null
  return mergeHostSessionCatalogWithThreads([direct], [], selectedChatId)[0] ?? null
}

export interface UseHostSessionsCatalogOptions {
  harness?: string | null
  enabled?: boolean
}

export interface UseHostSessionsCatalogResult {
  entries: HostSessionCatalogEntry[]
  harnesses?: HostHarnessCapability[]
  isLoading: boolean
  isError: boolean
  isFetching: boolean
  hasResolved: boolean
  refetch: () => void
}

interface CatalogQueryData {
  entries: HostSessionCatalogEntry[]
  harnesses?: HostHarnessCapability[]
}

/**
 * Fetches `GET /api/host-sessions` immediately upon session login (without
 * waiting on `SolidDatabaseProvider` or Pod SPARQL), backed by a bounded 7-day
 * `localStorage` cache for 0ms initial renders.
 *
 * When `options.harness` is provided, executes a dedicated per-harness query
 * (`GET /api/host-sessions?harness=<id>&limit=200`) with its own bounded cache
 * so Level-2 and active conversation views are never truncated by the global
 * Level-1 catalog slice.
 */
export function useHostSessionsCatalog(
  options?: UseHostSessionsCatalogOptions,
): UseHostSessionsCatalogResult {
  const { session } = useSession()
  const { db } = useSolidDatabase()
  const webId = session?.info?.webId ?? null
  const normalizedHarness = options?.harness?.trim().toLowerCase() || null
  const isEnabled = options?.enabled ?? true
  const podBaseUrl = useMemo(
    () => (db ? resolveCurrentPodBaseUrl(db) : null) ?? derivePodBaseUrlFromWebId(webId),
    [db, webId],
  )
  const gatewayOrigin = useMemo(
    () => resolveXpodApiOrigin(podBaseUrl, webId),
    [podBaseUrl, webId],
  )
  const globalCachedSnapshot = useMemo(
    () => readHostSessionsCatalogSnapshot(webId),
    [webId],
  )
  const harnessCachedSnapshot = useMemo(
    () => (normalizedHarness ? readHostSessionsHarnessSnapshot(webId, normalizedHarness) : null),
    [normalizedHarness, webId],
  )
  const cachedSnapshot = normalizedHarness ? harnessCachedSnapshot : globalCachedSnapshot
  const fallbackGlobalEntries = useMemo(() => {
    if (!normalizedHarness || !globalCachedSnapshot) return []
    return globalCachedSnapshot.entries.filter(
      (entry) => entry.harnessId?.trim().toLowerCase() === normalizedHarness,
    )
  }, [globalCachedSnapshot, normalizedHarness])
  const canFetch = Boolean(webId && podBaseUrl && gatewayOrigin && typeof session?.fetch === 'function')
  const queryEnabled = canFetch && isEnabled
  const queryKey = normalizedHarness
    ? [...HOST_SESSIONS_CATALOG_QUERY_KEY, webId ?? 'logged-out', gatewayOrigin ?? '', 'harness', normalizedHarness]
    : [...HOST_SESSIONS_CATALOG_QUERY_KEY, webId ?? 'logged-out', gatewayOrigin ?? '']

  const query = useQuery<CatalogQueryData>({
    queryKey,
    enabled: queryEnabled,
    staleTime: HOST_SESSIONS_CATALOG_STALE_MS,
    refetchOnWindowFocus: true,
    initialData: cachedSnapshot
      ? {
          entries: cachedSnapshot.entries,
          ...(cachedSnapshot.harnesses !== undefined ? { harnesses: cachedSnapshot.harnesses } : {}),
        }
      : undefined,
    initialDataUpdatedAt: cachedSnapshot?.cachedAt,
    queryFn: async ({ signal }) => {
      const payload = await listHostSessionsCatalog(
        gatewayOrigin!,
        session,
        podBaseUrl!,
        normalizedHarness ? { harness: normalizedHarness, limit: 200 } : { limit: 200 },
        signal,
      )
      if (normalizedHarness) {
        writeHostSessionsHarnessCache(webId, normalizedHarness, payload.sessions, Date.now(), payload.harnesses)
      } else {
        writeHostSessionsCatalogCache(webId, payload.sessions, Date.now(), payload.harnesses)
      }
      return {
        entries: payload.sessions,
        ...(payload.harnesses !== undefined ? { harnesses: payload.harnesses } : {}),
      }
    },
  })

  const entries = query.data?.entries
    ?? cachedSnapshot?.entries
    ?? (normalizedHarness ? fallbackGlobalEntries : [])
  const harnesses = query.data?.harnesses
    ?? cachedSnapshot?.harnesses
    ?? (normalizedHarness ? globalCachedSnapshot?.harnesses : undefined)
  return {
    entries,
    ...(harnesses !== undefined ? { harnesses } : {}),
    isLoading: queryEnabled && !cachedSnapshot && query.isLoading,
    isError: query.isError,
    isFetching: query.isFetching,
    hasResolved: query.isFetchedAfterMount || (query.isSuccess && !cachedSnapshot),
    refetch: () => { void query.refetch() },
  }
}
