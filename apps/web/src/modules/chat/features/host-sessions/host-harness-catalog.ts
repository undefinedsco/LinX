/**
 * Shared Level-1 / Level-2 / Conversation host-sessions catalog powered by
 * `GET /api/host-sessions` with a bounded 7-day `localStorage` cache.
 *
 * 100% data-driven: groups sessions by normalized `harnessId` and never
 * hardcodes harness names or parses virtual IDs to identify catalog entries.
 */
import { useCallback, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ChatRow, ThreadRow, SolidDatabase } from '@undefineds.co/models'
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
export const HOST_SESSIONS_CATALOG_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const HOST_SESSIONS_CATALOG_STALE_MS = 15_000
export const HOST_SESSIONS_CATALOG_QUERY_KEY = ['host-sessions', 'catalog'] as const

const MAX_CACHED_ACCOUNTS = 4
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

function readCacheStore(storage: Storage): CatalogCacheStore {
  try {
    const raw = storage.getItem(HOST_SESSIONS_CATALOG_CACHE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as CatalogCacheStore
      : {}
  } catch {
    return {}
  }
}

function writeCacheStore(storage: Storage, store: CatalogCacheStore): void {
  try {
    storage.setItem(HOST_SESSIONS_CATALOG_CACHE_KEY, JSON.stringify(store))
  } catch {
    // Best-effort UI cache.
  }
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
  const snapshot = readCacheStore(storage)[key]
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
  const store = readCacheStore(storage)
  store[key] = {
    cachedAt: now,
    entries: entries.slice(0, MAX_CACHED_ENTRIES),
    ...(harnesses !== undefined ? { harnesses: [...harnesses] } : {}),
  }
  const ordered = Object.entries(store)
    .sort(([, left], [, right]) => (right?.cachedAt ?? 0) - (left?.cachedAt ?? 0))
    .slice(0, MAX_CACHED_ACCOUNTS)
  const trimmed: CatalogCacheStore = {}
  for (const [accountKey, snapshot] of ordered) {
    trimmed[accountKey] = snapshot
  }
  writeCacheStore(storage, trimmed)
}

export function clearHostSessionsCatalogCache(webId?: string | null): void {
  const storage = getStorage()
  if (!storage) return
  if (!webId) {
    try {
      storage.removeItem(HOST_SESSIONS_CATALOG_CACHE_KEY)
    } catch {
      // Ignore storage errors.
    }
    return
  }
  const key = webId.trim()
  if (!key) return
  const store = readCacheStore(storage)
  if (!(key in store)) return
  delete store[key]
  writeCacheStore(storage, store)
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

function sameCatalogEntryIdentity(
  left: HostSessionCatalogEntry,
  right: HostSessionCatalogEntry,
): boolean {
  return (left.harnessId ?? '').trim().toLowerCase() === (right.harnessId ?? '').trim().toLowerCase()
    && (left.deviceId ?? '').trim() === (right.deviceId ?? '').trim()
    && (left.nativeSessionId ?? '').trim() === (right.nativeSessionId ?? '').trim()
}

function mergeCatalogEntries(
  input: readonly HostSessionCatalogEntry[],
): HostSessionCatalogEntry[] {
  const result = new Map<string, HostSessionCatalogEntry>()
  const ambiguous = new Set<string>()
  for (const entry of input) {
    const previous = result.get(entry.sessionKey)
    if (previous && !sameCatalogEntryIdentity(previous, entry)) {
      result.delete(entry.sessionKey)
      ambiguous.add(entry.sessionKey)
    } else if (!ambiguous.has(entry.sessionKey)) {
      result.set(entry.sessionKey, entry)
    }
  }
  return [...result.values()]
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

export interface UseHostSessionsCatalogResult {
  entries: HostSessionCatalogEntry[]
  entriesForChat: (chatId: string | null | undefined) => HostSessionCatalogEntry[]
  harnesses?: HostHarnessCapability[]
  isLoading: boolean
  isError: boolean
  isFetching: boolean
  hasResolved: boolean
  refetch: () => void
  addDiscovered: (entries: HostSessionCatalogEntry[], sourceDb: SolidDatabase, chatId: string) => boolean
  isDiscoveredForChat: (chatId: string, sessionKey: string) => boolean
}

interface CatalogQueryData {
  entries: HostSessionCatalogEntry[]
  harnesses?: HostHarnessCapability[]
}

/**
 * Fetches `GET /api/host-sessions` immediately upon session login (without
 * waiting on `SolidDatabaseProvider` or Pod SPARQL), backed by a bounded 7-day
 * `localStorage` cache for 0ms initial renders.
 */
export function useHostSessionsCatalog(): UseHostSessionsCatalogResult {
  const { session } = useSession()
  const { db, scopeKey } = useSolidDatabase()
  const queryClient = useQueryClient()
  const webId = session?.info?.webId ?? null
  const podBaseUrl = useMemo(
    () => (db ? resolveCurrentPodBaseUrl(db) : null) ?? derivePodBaseUrlFromWebId(webId),
    [db, webId],
  )
  const gatewayOrigin = useMemo(
    () => resolveXpodApiOrigin(podBaseUrl, webId),
    [podBaseUrl, webId],
  )
  const dbWebId = (db as unknown as { getDialect?: () => { getWebId?: () => string }; getSession?: () => { info?: { webId?: string } } } | null)?.getDialect?.()?.getWebId?.()
    ?? (db as unknown as { getSession?: () => { info?: { webId?: string } } } | null)?.getSession?.()?.info?.webId
  const sessionScopePrefix = webId ? `${session?.info?.sessionId ?? 'no-session-id'}:${webId}:pod=` : null
  const matchingDatabaseIdentity = !db || Boolean(dbWebId && dbWebId === webId && sessionScopePrefix && scopeKey?.startsWith(sessionScopePrefix))
  const cacheScope = db && matchingDatabaseIdentity && webId && podBaseUrl && gatewayOrigin && scopeKey && scopeKey !== 'logged-out' ? JSON.stringify([webId, podBaseUrl, gatewayOrigin, scopeKey]) : null
  const cachedSnapshot = useMemo(
    () => readHostSessionsCatalogSnapshot(cacheScope),
    [cacheScope],
  )
  const canFetch = Boolean(matchingDatabaseIdentity && webId && podBaseUrl && gatewayOrigin && typeof session?.fetch === 'function')

  const query = useQuery<CatalogQueryData>({
    queryKey: [...HOST_SESSIONS_CATALOG_QUERY_KEY, webId ?? 'logged-out', gatewayOrigin ?? '', podBaseUrl ?? '', scopeKey ?? ''],
    enabled: canFetch,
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
        { limit: 200 },
        signal,
      )
      writeHostSessionsCatalogCache(cacheScope, payload.sessions, Date.now(), payload.harnesses)
      return {
        entries: payload.sessions,
        ...(payload.harnesses !== undefined ? { harnesses: payload.harnesses } : {}),
      }
    },
  })

  const discoveredKey = [...HOST_SESSIONS_CATALOG_QUERY_KEY, 'discovered', webId ?? 'logged-out', gatewayOrigin ?? '', podBaseUrl ?? '', scopeKey ?? '']
  const discovered = useQuery<Array<{ entry: HostSessionCatalogEntry; chatId: string }>>({
    queryKey: discoveredKey,
    enabled: false,
    initialData: [],
    queryFn: async () => [],
  })
  const entries = useMemo(() => {
    if (!matchingDatabaseIdentity) return []
    return mergeCatalogEntries(query.data?.entries ?? cachedSnapshot?.entries ?? [])
  }, [query.data?.entries, cachedSnapshot?.entries, matchingDatabaseIdentity])
  const entriesForChat = useCallback((chatId: string | null | undefined) => {
    if (!matchingDatabaseIdentity) return []
    const normalizedChat = chatId?.trim()
    if (!normalizedChat) return entries
    const scoped = discovered.data
      .filter((item) => item.chatId === normalizedChat)
      .map((item) => item.entry)
    if (scoped.length === 0) return entries
    return mergeCatalogEntries([...entries, ...scoped])
  }, [discovered.data, entries, matchingDatabaseIdentity])
  const harnesses = query.data?.harnesses ?? cachedSnapshot?.harnesses
  const addDiscovered = useCallback((newEntries: HostSessionCatalogEntry[], sourceDb: SolidDatabase, chatId: string) => {
    if (!canFetch || !cacheScope || !matchingDatabaseIdentity || sourceDb !== db || !chatId.trim()) return false
    const valid = newEntries.filter((entry) => entry.sessionKey?.trim() && entry.harnessId?.trim() && entry.deviceId?.trim() && entry.nativeSessionId?.trim())
    if (valid.length !== newEntries.length) return false
    const key = [...HOST_SESSIONS_CATALOG_QUERY_KEY, 'discovered', webId ?? 'logged-out', gatewayOrigin ?? '', podBaseUrl ?? '', scopeKey ?? '']
    const globalKey = [...HOST_SESSIONS_CATALOG_QUERY_KEY, webId ?? 'logged-out', gatewayOrigin ?? '', podBaseUrl ?? '', scopeKey ?? '']
    const globalEntries = queryClient.getQueryData<CatalogQueryData>(globalKey)?.entries ?? cachedSnapshot?.entries ?? []
    const previous = queryClient.getQueryData<Array<{ entry: HostSessionCatalogEntry; chatId: string }>>(key) ?? []
    const incoming = new Map<string, HostSessionCatalogEntry>()
    for (const entry of valid) {
      const existing = incoming.get(entry.sessionKey)
      if (existing && !sameCatalogEntryIdentity(existing, entry)) return false
      incoming.set(entry.sessionKey, entry)
    }
    const existingEntries = [...globalEntries, ...previous.map((item) => item.entry)]
    for (const entry of incoming.values()) {
      if (existingEntries.some((other) => other.sessionKey === entry.sessionKey && !sameCatalogEntryIdentity(other, entry))) {
        return false
      }
    }
    queryClient.setQueryData<Array<{ entry: HostSessionCatalogEntry; chatId: string }>>(key, (previousData = []) => {
      const next = [...previousData]
      for (const entry of valid) {
        const existingIndex = next.findIndex((item) => item.chatId === chatId
          && item.entry.sessionKey === entry.sessionKey
          && sameCatalogEntryIdentity(item.entry, entry))
        if (existingIndex >= 0) {
          next[existingIndex] = { ...next[existingIndex], entry }
        } else {
          next.push({ entry, chatId })
        }
      }
      return next
    })
    return true
  }, [canFetch, cacheScope, cachedSnapshot?.entries, matchingDatabaseIdentity, db, webId, gatewayOrigin, podBaseUrl, scopeKey, queryClient])
  return {
    entries,
    entriesForChat,
    ...(harnesses !== undefined ? { harnesses } : {}),
    isLoading: canFetch && !cachedSnapshot && query.isLoading,
    isError: query.isError,
    isFetching: query.isFetching,
    hasResolved: query.isFetchedAfterMount || (query.isSuccess && !cachedSnapshot),
    refetch: () => { void query.refetch() },
    addDiscovered,
    isDiscoveredForChat: (chatId, sessionKey) => {
      const normalizedChat = chatId?.trim()
      if (!normalizedChat || !sessionKey) return false
      if (!discovered.data.some((item) => item.chatId === normalizedChat && item.entry.sessionKey === sessionKey)) return false
      return entriesForChat(normalizedChat).some((entry) => entry.sessionKey === sessionKey)
    },
  }
}
