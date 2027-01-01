/**
 * Fast direct `index.ttl` reader + bounded snapshot cache for multi-session
 * host-harness thread lists.
 *
 * Bypasses the global `/.data/-/sparql` `threadCollection` query (~12s on cold
 * mobile loads) by fetching the single chat document `/.data/chat/<key>/index.ttl`
 * directly with the authenticated Solid session fetch (~60ms). All writes still
 * go strictly through `chatOps` / `drizzle-solid` (`updateExactRecord`).
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  getBoolean,
  getDatetime,
  getLiteral,
  getSolidDataset,
  getThing,
  getThingAll,
  getUrl,
  getUrlAll,
} from '@inrupt/solid-client'
import {
  DCTerms,
  SIOC,
  UDFS,
  chatResource,
  threadRepository,
  type ChatRow,
  type SolidDatabase,
  type ThreadRow,
} from '@undefineds.co/models'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { useFavoriteList } from '@/modules/favorites/collections'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { resolveXpodApiOrigin } from '@/modules/tasks/xpod-tasks-client'
import {
  HostCatalogPageError,
  listHostSessions,
  listHostSessionsCatalog,
  mergeHostSessionCatalogWithThreads,
  type HostSessionCatalogEntry,
} from '../../data/host-session-api'
import { parseMetadataRecord, readHostHarnessRecord } from '../../domain/host-session-chat'
import {
  buildHostHarnessCatalogThreads,
  isCatalogOnlyHostHarnessChat,
  useHostSessionsCatalog,
} from './host-harness-catalog'

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
const STORAGE_KEY = 'linx:host-session-threads-cache:v1'
const CATALOG_STARRED_STORAGE_KEY = 'linx:catalog-starred-threads:v1'
const MAX_CHATS = 16
const MAX_THREADS_PER_CHAT = 200
const MAX_STARRED_CATALOG_IDS = 200
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000

const METADATA_STRING_KEYS = [
  'source',
  'surfaceRole',
  'cwd',
  'gitBranch',
  'status',
  'sessionStatus',
  'lastMessagePreview',
  'title',
  'updatedAt',
] as const

const METADATA_JSON_KEYS = ['protocols', 'hostHarness', 'linx'] as const

interface CachedThreadsSnapshot {
  cachedAt: number
  threads: ThreadRow[]
}

type ThreadsCacheStore = Record<string, CachedThreadsSnapshot>

const memoryCache = new Map<string, CachedThreadsSnapshot>()

function cacheKey(scopeKey: string | null | undefined, chatId: string | null | undefined): string | null {
  const normalizedScope = scopeKey?.trim()
  const normalizedChat = chatId?.trim()
  if (!normalizedScope || !normalizedChat) return null
  return `${normalizedScope}::${normalizedChat}`
}

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function readStorageStore(storage: Storage): ThreadsCacheStore {
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as ThreadsCacheStore
      : {}
  } catch {
    return {}
  }
}

function writeStorageStore(storage: Storage, store: ThreadsCacheStore): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch {
    // Best-effort UI cache (ignore storage quota / privacy mode errors).
  }
}

function normalizeTimestamp(value: unknown): Date | undefined {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : undefined
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value)
    return Number.isFinite(parsed.getTime()) ? parsed : undefined
  }
  return undefined
}

function hydrateCachedRow(raw: unknown): ThreadRow | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id.trim().length === 0) return null
  const createdAt = normalizeTimestamp(record.createdAt)
  const updatedAt = normalizeTimestamp(record.updatedAt)
  return {
    ...(record as ThreadRow),
    starred: record.starred === true || record.starred === 'true',
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  }
}

function serializeCachedRow(row: ThreadRow): Record<string, unknown> {
  return {
    id: row.id,
    '@id': row['@id'],
    parent: row.parent,
    title: row.title,
    status: row.status,
    starred: Boolean(row.starred),
    workspace: row.workspace,
    metadata: row.metadata,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt,
  }
}

export function readCachedHostSessionThreads(
  scopeKey: string | null | undefined,
  chatId: string | null | undefined,
  now: number = Date.now(),
): ThreadRow[] | null {
  const key = cacheKey(scopeKey, chatId)
  if (!key) return null

  const fromMemory = memoryCache.get(key)
  if (fromMemory) {
    if (now - fromMemory.cachedAt <= CACHE_TTL_MS) {
      return fromMemory.threads
    }
    memoryCache.delete(key)
  }

  const storage = getStorage()
  if (!storage) return null
  const store = readStorageStore(storage)
  const snapshot = store[key]
  if (!snapshot || typeof snapshot !== 'object') return null
  if (typeof snapshot.cachedAt !== 'number' || now - snapshot.cachedAt > CACHE_TTL_MS) return null
  if (!Array.isArray(snapshot.threads)) return null

  const threads = snapshot.threads
    .map(hydrateCachedRow)
    .filter((row): row is ThreadRow => row !== null)
  if (threads.length === 0) return null

  memoryCache.set(key, { cachedAt: snapshot.cachedAt, threads })
  return threads
}

export function writeCachedHostSessionThreads(
  scopeKey: string | null | undefined,
  chatId: string | null | undefined,
  threads: readonly ThreadRow[],
  now: number = Date.now(),
): void {
  const key = cacheKey(scopeKey, chatId)
  if (!key) return

  const bounded = threads.slice(0, MAX_THREADS_PER_CHAT)
  memoryCache.set(key, { cachedAt: now, threads: bounded })

  const storage = getStorage()
  if (!storage) return
  const store = readStorageStore(storage)
  store[key] = {
    cachedAt: now,
    threads: bounded.map(serializeCachedRow) as unknown as ThreadRow[],
  }

  const keysByRecency = Object.entries(store)
    .sort(([, left], [, right]) => (right?.cachedAt ?? 0) - (left?.cachedAt ?? 0))
    .slice(0, MAX_CHATS)
  const trimmed: ThreadsCacheStore = {}
  for (const [entryKey, value] of keysByRecency) {
    trimmed[entryKey] = value
  }
  writeStorageStore(storage, trimmed)
}

export function patchCachedHostSessionThreadStar(
  scopeKey: string | null | undefined,
  chatId: string | null | undefined,
  threadId: string,
  starred: boolean,
): void {
  const key = cacheKey(scopeKey, chatId)
  if (!key) return
  const existing = readCachedHostSessionThreads(scopeKey, chatId)
  if (!existing) return
  const next = existing.map((row) => (row.id === threadId ? { ...row, starred } : row))
  writeCachedHostSessionThreads(scopeKey, chatId, next)
}

export function clearHostSessionThreadsCache(): void {
  memoryCache.clear()
  const storage = getStorage()
  if (!storage) return
  try {
    storage.removeItem(STORAGE_KEY)
  } catch {
    // Ignore storage errors.
  }
}

type CatalogStarredStore = Record<string, string[]>

const EMPTY_STAR_OVERRIDES: ReadonlyMap<string, boolean> = new Map()
const catalogStarListeners = new Set<() => void>()
const catalogStarOverridesByScope = new Map<string, Map<string, boolean>>()
let catalogStarRevision = 0

function notifyCatalogStarListeners(): void {
  catalogStarRevision += 1
  for (const listener of catalogStarListeners) listener()
}

export function subscribeCatalogStarState(listener: () => void): () => void {
  catalogStarListeners.add(listener)
  return () => {
    catalogStarListeners.delete(listener)
  }
}

export function getCatalogStarRevision(): number {
  return catalogStarRevision
}

export function setCatalogStarOverride(
  scopeKey: string | null | undefined,
  threadId: string,
  starred: boolean | null,
): void {
  const key = scopeKey?.trim() || 'default'
  const normalizedId = threadId.trim()
  if (!normalizedId) return
  if (starred === null) {
    const map = catalogStarOverridesByScope.get(key)
    if (!map || !map.has(normalizedId)) return
    map.delete(normalizedId)
    if (map.size === 0) catalogStarOverridesByScope.delete(key)
  } else {
    let map = catalogStarOverridesByScope.get(key)
    if (!map) {
      map = new Map()
      catalogStarOverridesByScope.set(key, map)
    }
    map.set(normalizedId, starred)
  }
  notifyCatalogStarListeners()
}

export function getCatalogStarOverrides(scopeKey: string | null | undefined): ReadonlyMap<string, boolean> {
  const key = scopeKey?.trim() || 'default'
  return catalogStarOverridesByScope.get(key) ?? EMPTY_STAR_OVERRIDES
}

/** Reactive catalog-only star state shared between ChatListPane and ChatHeader. */
export function useCatalogStarState(scopeKey: string | null | undefined): {
  cachedIds: Set<string>
  overrides: ReadonlyMap<string, boolean>
  revision: number
} {
  const revision = useSyncExternalStore(subscribeCatalogStarState, getCatalogStarRevision, getCatalogStarRevision)
  const cachedIds = useMemo(
    () => readCachedCatalogStarredIds(scopeKey),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [revision, scopeKey],
  )
  const overrides = useMemo(
    () => new Map(getCatalogStarOverrides(scopeKey)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [revision, scopeKey],
  )
  return { cachedIds, overrides, revision }
}

/** Resolves effective starred state for a catalog-only session without snap-back. */
export function resolveCatalogThreadStarred(
  threadId: string,
  favoriteThreadIds: ReadonlySet<string>,
  cachedIds: ReadonlySet<string>,
  overrides: ReadonlyMap<string, boolean>,
): boolean {
  if (overrides.has(threadId)) return overrides.get(threadId)!
  return favoriteThreadIds.has(threadId) || cachedIds.has(threadId)
}

function readCatalogStarredStore(storage: Storage): CatalogStarredStore {
  try {
    const raw = storage.getItem(CATALOG_STARRED_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as CatalogStarredStore
      : {}
  } catch {
    return {}
  }
}

/** Reads locally cached starred thread IDs for Zero-Pod catalog harnesses (0ms before Pod loads). */
export function readCachedCatalogStarredIds(scopeKey: string | null | undefined): Set<string> {
  const key = scopeKey?.trim() || 'default'
  const storage = getStorage()
  if (!storage) return new Set()
  const list = readCatalogStarredStore(storage)[key]
  if (!Array.isArray(list)) return new Set()
  return new Set(list.filter((item): item is string => typeof item === 'string' && item.length > 0))
}

/** Persists or removes a single starred thread ID in the bounded localStorage fallback cache. */
export function writeCachedCatalogStarredId(
  scopeKey: string | null | undefined,
  threadId: string,
  starred: boolean,
): void {
  const normalizedId = threadId.trim()
  if (!normalizedId) return
  const key = scopeKey?.trim() || 'default'
  const storage = getStorage()
  if (!storage) return
  const store = readCatalogStarredStore(storage)
  const existing = Array.isArray(store[key])
    ? store[key].filter((item): item is string => typeof item === 'string' && item.length > 0 && item !== normalizedId)
    : []
  const next = starred ? [normalizedId, ...existing].slice(0, MAX_STARRED_CATALOG_IDS) : existing
  if (next.length > 0) {
    store[key] = next
  } else {
    delete store[key]
  }
  try {
    storage.setItem(CATALOG_STARRED_STORAGE_KEY, JSON.stringify(store))
  } catch {
    // Best-effort UI cache.
  }
  notifyCatalogStarListeners()
}

export function clearCatalogStarredThreadsCache(): void {
  catalogStarOverridesByScope.clear()
  const storage = getStorage()
  if (storage) {
    try {
      storage.removeItem(CATALOG_STARRED_STORAGE_KEY)
    } catch {
      // Ignore storage errors.
    }
  }
  notifyCatalogStarListeners()
}

/** Extracts thread IDs from `favoriteCollection` rows where `sourceModule === 'thread'`. */
export function extractStarredThreadIds(
  favorites: ReadonlyArray<{ sourceModule?: string | null; sourceId?: string | null; snapshotMeta?: unknown }>,
): Set<string> {
  const ids = new Set<string>()
  for (const row of favorites) {
    if (row?.sourceModule !== 'thread') continue
    if (typeof row.sourceId === 'string' && row.sourceId.trim()) {
      ids.add(row.sourceId.trim())
    }
    const meta = parseMetadataRecord(row.snapshotMeta)
    if (typeof meta?.threadId === 'string' && meta.threadId.trim()) {
      ids.add(meta.threadId.trim())
    }
  }
  return ids
}

/** Reactive set of thread IDs favorited in `favoriteCollection` (`sourceModule: 'thread'`). */
export function useStarredThreadFavoriteIds(): Set<string> {
  const { data: favorites = [] } = useFavoriteList({ sourceModule: 'thread' })
  return useMemo(() => extractStarredThreadIds(favorites), [favorites])
}

function buildChatResourceId(chatId: string): string {
  return typeof (chatResource as { buildId?: (row: Record<string, unknown>) => string }).buildId === 'function'
    ? (chatResource as { buildId: (row: Record<string, unknown>) => string }).buildId({ id: chatId })
    : chatId
}

function resolveAuthenticatedFetch(db: SolidDatabase): typeof fetch | null {
  const candidate = (
    (db as unknown as { getDialect?: () => { getAuthenticatedFetch?: () => typeof fetch } }).getDialect?.()?.getAuthenticatedFetch?.()
    ?? (db as unknown as { getSession?: () => { fetch?: typeof fetch } }).getSession?.()?.fetch
  )
  return typeof candidate === 'function' ? candidate : null
}

function resolveSessionWebId(db: SolidDatabase): string | undefined {
  const webId = (db as unknown as { getSession?: () => { info?: { webId?: string } } }).getSession?.()?.info?.webId
  return typeof webId === 'string' && webId.trim() ? webId.trim() : undefined
}

function resolveHarnessIdFromMetadata(metadata: unknown): string | null {
  const protocol = readHostHarnessRecord(metadata)
  const root = parseMetadataRecord(metadata)
  const candidate = typeof protocol?.harnessId === 'string'
    ? protocol.harnessId
    : typeof root?.harnessId === 'string'
      ? root.harnessId
      : ''
  const normalized = candidate.trim().toLowerCase()
  return normalized.length > 0 ? normalized : null
}

function resolveCatalogHarnessFilter(
  activeChat: { metadata?: ChatRow['metadata'] } | null | undefined,
  threads: readonly ThreadRow[],
): string | null {
  const fromChat = resolveHarnessIdFromMetadata(activeChat?.metadata)
  if (fromChat) return fromChat
  const discovered = new Set<string>()
  for (const thread of threads) {
    const id = resolveHarnessIdFromMetadata(thread.metadata)
    if (id) discovered.add(id)
    if (discovered.size > 1) return null
  }
  return discovered.size === 1 ? [...discovered][0] : null
}

interface HostCatalogFetchContext {
  sessionFetch: typeof fetch
  podBaseUrl: string
  gatewayOrigin: string
}

function resolveHostCatalogFetchContext(db: SolidDatabase): HostCatalogFetchContext | null {
  const sessionFetch = resolveAuthenticatedFetch(db)
  if (!sessionFetch) return null
  const podBaseUrl = resolveCurrentPodBaseUrl(db)
  if (!podBaseUrl) return null
  const gatewayOrigin = resolveXpodApiOrigin(podBaseUrl, resolveSessionWebId(db))
  if (!gatewayOrigin) return null
  return { sessionFetch, podBaseUrl, gatewayOrigin }
}

async function fetchHostSessionCatalogSafe(
  db: SolidDatabase,
  harness: string | null,
  signal?: AbortSignal,
  limit?: number,
): Promise<HostSessionCatalogEntry[] | null> {
  if (!harness) return null
  const context = resolveHostCatalogFetchContext(db)
  if (!context) return null
  try {
    return await listHostSessions(
      context.gatewayOrigin,
      { fetch: limit ? async (input, init) => {
        const response = await context.sessionFetch(input, init)
        if (response.status === 404) throw new Error('catalog unavailable')
        return response
      } : context.sessionFetch },
      context.podBaseUrl,
      { harness, ...(limit ? { limit } : {}) },
      signal,
    )
  } catch {
    return null
  }
}

function resolveChatIri(
  db: SolidDatabase,
  chatId: string,
  activeChat?: Pick<ChatRow, '@id'> | null,
): string | null {
  if (typeof activeChat?.['@id'] === 'string' && activeChat['@id'].length > 0) {
    return activeChat['@id']
  }
  if (typeof db.resolveRowIri !== 'function') return null
  return db.resolveRowIri(chatResource as never, { id: buildChatResourceId(chatId) })
}

function readBooleanProperty(thing: NonNullable<ReturnType<typeof getThing>>, predicate: string): boolean | undefined {
  const boolValue = getBoolean(thing, predicate)
  if (typeof boolValue === 'boolean') return boolValue
  const raw = getLiteral(thing, predicate)?.value?.trim().toLowerCase()
  if (raw === 'true') return true
  if (raw === 'false') return false
  return undefined
}

function readDateProperty(thing: NonNullable<ReturnType<typeof getThing>>, predicate: string): Date | undefined {
  const dateValue = getDatetime(thing, predicate)
  if (dateValue && Number.isFinite(dateValue.getTime())) return dateValue
  const raw = getLiteral(thing, predicate)?.value
  return normalizeTimestamp(raw)
}

function readInlineThreadMetadata(
  dataset: Awaited<ReturnType<typeof getSolidDataset>>,
  metadataUrl: string | null,
): Record<string, unknown> | undefined {
  if (!metadataUrl) return undefined
  const metadataThing = getThing(dataset, metadataUrl)
  if (!metadataThing) return undefined

  const metadata: Record<string, unknown> = {}
  for (const key of METADATA_STRING_KEYS) {
    const raw = getLiteral(metadataThing, UDFS.term(key))?.value
    if (raw !== undefined && raw.length > 0) {
      metadata[key] = raw
    }
  }
  const resumable = readBooleanProperty(metadataThing, UDFS.term('resumable'))
  if (resumable !== undefined) metadata.resumable = resumable
  const canContinueWhileActive = readBooleanProperty(metadataThing, UDFS.term('canContinueWhileActive'))
  if (canContinueWhileActive !== undefined) metadata.canContinueWhileActive = canContinueWhileActive

  const messageCountRaw = getLiteral(metadataThing, UDFS.term('messageCount'))?.value
  if (messageCountRaw !== undefined && messageCountRaw.trim()) {
    const parsedCount = Number(messageCountRaw)
    if (Number.isFinite(parsedCount) && parsedCount >= 0) {
      metadata.messageCount = Math.floor(parsedCount)
    }
  }

  for (const key of METADATA_JSON_KEYS) {
    const raw = getLiteral(metadataThing, UDFS.term(key))?.value
    if (!raw) continue
    const parsed = parseMetadataRecord(raw)
    if (parsed) metadata[key] = parsed
  }

  return Object.keys(metadata).length > 0 ? metadata : undefined
}

/**
 * Fetches a single chat's `index.ttl` directly and parses its `sioc:Thread`
 * resources into `ThreadRow` entries with IDs identical to `threadCollection`.
 */
export async function readDirectChatThreads(
  db: SolidDatabase,
  chatId: string,
  activeChat?: Pick<ChatRow, '@id'> | null,
  options?: { signal?: AbortSignal },
): Promise<ThreadRow[]> {
  const sessionFetch = resolveAuthenticatedFetch(db)
  if (!sessionFetch) return []
  const chatIri = resolveChatIri(db, chatId, activeChat)
  if (!chatIri) return []

  const resourceUrl = chatIri.split('#')[0]
  const abortableFetch: typeof fetch = options?.signal
    ? (input, init) => sessionFetch(input, { ...init, signal: options.signal })
    : sessionFetch
  const dataset = await getSolidDataset(resourceUrl, { fetch: abortableFetch })
  const rows: ThreadRow[] = []

  for (const thing of getThingAll(dataset)) {
    const types = getUrlAll(thing, RDF_TYPE)
    if (!types.includes(SIOC.Thread)) continue
    const hashIndex = thing.url.indexOf('#')
    if (hashIndex < 0 || hashIndex === thing.url.length - 1) continue
    const fragment = thing.url.slice(hashIndex + 1)
    const id = threadRepository.idForChat(chatIri, fragment)
    const parent = getUrl(thing, SIOC.has_parent) ?? chatIri
    const title = getLiteral(thing, DCTerms.title)?.value ?? undefined
    const status = getLiteral(thing, UDFS.status)?.value ?? 'active'
    const starred = readBooleanProperty(thing, UDFS.favorite) ?? false
    const workspace = getUrl(thing, UDFS.workspace) ?? undefined
    const metadata = readInlineThreadMetadata(dataset, getUrl(thing, UDFS.metadata))
    const createdAt = readDateProperty(thing, DCTerms.created)
    const updatedAt = readDateProperty(thing, DCTerms.modified)

    rows.push({
      id,
      '@id': thing.url,
      parent,
      ...(title !== undefined ? { title } : {}),
      status,
      starred,
      ...(workspace ? { workspace } : {}),
      ...(metadata ? { metadata } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
    } as ThreadRow)
  }

  return rows
}

export interface UseHostSessionThreadsOptions {
  chatId: string | null
  activeChat?: (Pick<ChatRow, '@id'> & { metadata?: ChatRow['metadata'] }) | null
  fallbackThreads: ThreadRow[]
  fallbackLoading?: boolean
  enabled: boolean
}

export type HostSessionLookupStatus = 'idle' | 'loading' | 'done' | 'error'
export type HostSessionLookupPageState = 'initial' | 'more' | 'end' | 'legacy' | 'restart' | 'unsupported'

export interface UseHostSessionThreadsResult {
  threads: ThreadRow[]
  isLoading: boolean
  applyLocalStar: (threadId: string, starred: boolean) => void
  commitLocalStar: (threadId: string, starred: boolean) => void
  clearLocalStar: (threadId: string) => void
  refetch: () => Promise<void>
  findMoreSessions: () => Promise<void>
  canFindMoreSessions: boolean
  lookupStatus: HostSessionLookupStatus
  lookupPageState: HostSessionLookupPageState
}

interface HostCatalogLookupBinding {
  scopeKey: string | null
  db: SolidDatabase
  ownerWebId: string | undefined
  podBaseUrl: string | null
  gatewayOrigin: string | null
  chatId: string | null
  harness: string | null
}

function sameHostCatalogLookupBinding(
  left: HostCatalogLookupBinding | null | undefined,
  right: HostCatalogLookupBinding | null | undefined,
): boolean {
  return Boolean(
    left
    && right
    && left.db === right.db
    && left.scopeKey === right.scopeKey
    && left.ownerWebId === right.ownerWebId
    && left.podBaseUrl === right.podBaseUrl
    && left.gatewayOrigin === right.gatewayOrigin
    && left.chatId === right.chatId
    && left.harness === right.harness,
  )
}

interface HostCatalogLookupState {
  binding: HostCatalogLookupBinding
  entries: HostSessionCatalogEntry[]
  pageState: HostSessionLookupPageState
  status: HostSessionLookupStatus
  cursor: string | null
  seenCursors: string[]
}

export function useHostSessionThreads({
  chatId,
  activeChat,
  fallbackThreads,
  fallbackLoading = false,
  enabled,
}: UseHostSessionThreadsOptions): UseHostSessionThreadsResult {
  const { db, scopeKey } = useSolidDatabase()
  const sharedCatalog = useHostSessionsCatalog()
  const { addDiscovered, entriesForChat } = sharedCatalog
  const favoriteThreadIds = useStarredThreadFavoriteIds()
  const activeChatIri = activeChat?.['@id'] ?? null
  const isCatalogOnly = isCatalogOnlyHostHarnessChat(activeChat)
  const chatHarnessFilter = resolveHarnessIdFromMetadata(activeChat?.metadata)
  const catalogEntries = useMemo(
    () => entriesForChat(chatId),
    [chatId, entriesForChat],
  )
  const [directState, setDirectState] = useState<{ key: string; threads: ThreadRow[] } | null>(null)
  const [isDirectLoading, setIsDirectLoading] = useState(false)
  const [starOverrides, setStarOverrides] = useState<Map<string, boolean>>(() => new Map())
  const requestIdRef = useRef(0)
  const lookupIdRef = useRef(0)
  const lookupControllerRef = useRef<AbortController | null>(null)
  const lookupInFlightRef = useRef<{ binding: HostCatalogLookupBinding; promise: Promise<void> } | null>(null)
  const lookupBindingRef = useRef<HostCatalogLookupBinding | null>(null)
  const lookupStateRef = useRef<HostCatalogLookupState | null>(null)
  const [lookupState, setLookupState] = useState<HostCatalogLookupState | null>(null)
  const publishLookupState = useCallback((next: HostCatalogLookupState | null) => {
    lookupStateRef.current = next
    setLookupState(next)
  }, [])
  const catalogStarState = useCatalogStarState(isCatalogOnly ? scopeKey : null)
  const cachedCatalogStarredIds = catalogStarState.cachedIds
  const catalogStarOverrides = catalogStarState.overrides

  // Release catalog star overrides only once favoriteThreadIds agrees with the committed value.
  useEffect(() => {
    if (!isCatalogOnly || catalogStarOverrides.size === 0) return
    for (const [id, overrideStarred] of catalogStarOverrides.entries()) {
      if (favoriteThreadIds.has(id) === overrideStarred) {
        setCatalogStarOverride(scopeKey, id, null)
      }
    }
  }, [catalogStarOverrides, favoriteThreadIds, isCatalogOnly, scopeKey])

  const currentKey = enabled && chatId ? cacheKey(scopeKey, chatId) : null
  const cachedThreads = useMemo(
    () => (enabled && chatId && !isCatalogOnly ? readCachedHostSessionThreads(scopeKey, chatId) : null),
    [chatId, enabled, isCatalogOnly, scopeKey],
  )

  const fetchDirect = useCallback(async (signal?: AbortSignal) => {
    if (!enabled || !chatId || !db || !currentKey || isCatalogOnly) return
    const reqId = ++requestIdRef.current
    setIsDirectLoading(true)
    const catalogPromise = chatHarnessFilter
      ? fetchHostSessionCatalogSafe(db, chatHarnessFilter, signal)
      : null
    let directRows: ThreadRow[] = []
    try {
      directRows = await readDirectChatThreads(db, chatId, activeChatIri ? { '@id': activeChatIri } : null, { signal })
      if (signal?.aborted || reqId !== requestIdRef.current) return
      writeCachedHostSessionThreads(scopeKey, chatId, directRows)
      setDirectState({ key: currentKey, threads: directRows })
    } catch (error) {
      if (!signal?.aborted) {
        console.warn('[host-sessions] Direct index.ttl read failed:', chatId, error)
      }
    } finally {
      if (!signal?.aborted && reqId === requestIdRef.current) {
        setIsDirectLoading(false)
      }
    }

    const resolvedCatalog = catalogPromise
      ? await catalogPromise
      : await fetchHostSessionCatalogSafe(db, resolveCatalogHarnessFilter(null, directRows), signal)
    if (signal?.aborted || reqId !== requestIdRef.current) return
    if (resolvedCatalog) {
      addDiscovered(resolvedCatalog, db, chatId)
    }
  }, [activeChatIri, addDiscovered, chatHarnessFilter, chatId, currentKey, db, enabled, isCatalogOnly, scopeKey])

  useEffect(() => {
    setStarOverrides(new Map())
    if (!enabled || !chatId || !db || isCatalogOnly) return
    const controller = new AbortController()
    void fetchDirect(controller.signal)
    return () => {
      controller.abort()
    }
  }, [chatId, db, enabled, fetchDirect, isCatalogOnly])

  const catalogOnlyThreads = useMemo(() => {
    if (!isCatalogOnly || !chatHarnessFilter) return []
    const built = buildHostHarnessCatalogThreads(catalogEntries, chatHarnessFilter, chatId)
    if (favoriteThreadIds.size === 0 && cachedCatalogStarredIds.size === 0 && catalogStarOverrides.size === 0) {
      return built
    }
    return built.map((row) => {
      if (!row.id) return row
      const starred = resolveCatalogThreadStarred(row.id, favoriteThreadIds, cachedCatalogStarredIds, catalogStarOverrides)
      return starred === Boolean(row.starred) ? row : { ...row, starred }
    })
  }, [cachedCatalogStarredIds, catalogStarOverrides, catalogEntries, chatHarnessFilter, chatId, favoriteThreadIds, isCatalogOnly])

  const baseThreads = useMemo(() => {
    if (isCatalogOnly) return catalogOnlyThreads
    if (currentKey && directState?.key === currentKey) {
      return directState.threads
    }
    if (cachedThreads && cachedThreads.length > 0) {
      return cachedThreads
    }
    return fallbackThreads
  }, [cachedThreads, catalogOnlyThreads, currentKey, directState, fallbackThreads, isCatalogOnly])

  const effectiveHarnessFilter = chatHarnessFilter ?? resolveCatalogHarnessFilter(null, baseThreads)
  const lookupOwnerWebId = db ? resolveSessionWebId(db) : undefined
  const lookupPodBaseUrl = db ? resolveCurrentPodBaseUrl(db) : null
  const lookupGatewayOrigin = lookupPodBaseUrl ? resolveXpodApiOrigin(lookupPodBaseUrl, lookupOwnerWebId) : null
  const currentLookupBinding: HostCatalogLookupBinding | null = enabled && db && currentKey && effectiveHarnessFilter
    ? {
        scopeKey: scopeKey ?? null,
        db,
        ownerWebId: lookupOwnerWebId,
        podBaseUrl: lookupPodBaseUrl,
        gatewayOrigin: lookupGatewayOrigin,
        chatId,
        harness: effectiveHarnessFilter,
      }
    : null
  lookupBindingRef.current = currentLookupBinding
  useEffect(() => () => {
    lookupIdRef.current += 1
    lookupControllerRef.current?.abort()
    lookupInFlightRef.current = null
  }, [currentKey, db, effectiveHarnessFilter, lookupGatewayOrigin, lookupOwnerWebId, lookupPodBaseUrl])

  const mergedThreads = useMemo(() => {
    if (isCatalogOnly) return catalogOnlyThreads
    if (!currentKey) return baseThreads
    const entries = new Map<string, HostSessionCatalogEntry>()
    for (const entry of catalogEntries) {
      if (entry.harnessId?.trim().toLowerCase() === effectiveHarnessFilter) entries.set(entry.sessionKey, entry)
    }
    return entries.size ? mergeHostSessionCatalogWithThreads([...entries.values()], baseThreads, chatId) : baseThreads
  }, [baseThreads, catalogOnlyThreads, catalogEntries, chatId, currentKey, isCatalogOnly, effectiveHarnessFilter])

  const threads = useMemo(() => {
    if (starOverrides.size === 0) return mergedThreads
    return mergedThreads.map((row) => (
      row.id && starOverrides.has(row.id)
        ? { ...row, starred: starOverrides.get(row.id)! }
        : row
    ))
  }, [mergedThreads, starOverrides])

  const applyLocalStar = useCallback((threadId: string, starred: boolean) => {
    if (isCatalogOnly) {
      setCatalogStarOverride(scopeKey, threadId, starred)
    }
    setStarOverrides((prev) => {
      const next = new Map(prev)
      next.set(threadId, starred)
      return next
    })
  }, [isCatalogOnly, scopeKey])

  const commitLocalStar = useCallback((threadId: string, starred: boolean) => {
    if (isCatalogOnly) {
      writeCachedCatalogStarredId(scopeKey, threadId, starred)
      // Keep the shared override if favoriteThreadIds has not caught up yet so UI never snaps back.
      if (favoriteThreadIds.has(threadId) === starred) {
        setCatalogStarOverride(scopeKey, threadId, null)
      } else {
        setCatalogStarOverride(scopeKey, threadId, starred)
      }
    } else if (chatId) {
      patchCachedHostSessionThreadStar(scopeKey, chatId, threadId, starred)
    }
    setDirectState((prev) => (
      prev && prev.key === currentKey
        ? { ...prev, threads: prev.threads.map((row) => (row.id === threadId ? { ...row, starred } : row)) }
        : prev
    ))
    setStarOverrides((prev) => {
      if (!prev.has(threadId)) return prev
      const next = new Map(prev)
      next.delete(threadId)
      return next
    })
  }, [chatId, currentKey, favoriteThreadIds, isCatalogOnly, scopeKey])

  const clearLocalStar = useCallback((threadId: string) => {
    if (isCatalogOnly) {
      setCatalogStarOverride(scopeKey, threadId, null)
    }
    setStarOverrides((prev) => {
      if (!prev.has(threadId)) return prev
      const next = new Map(prev)
      next.delete(threadId)
      return next
    })
  }, [isCatalogOnly, scopeKey])

  const isLoading = isCatalogOnly
    ? catalogOnlyThreads.length === 0 && sharedCatalog.isLoading
    : mergedThreads.length === 0 && (isDirectLoading || fallbackLoading)

  const lookupMatchesCurrentBinding = Boolean(
    lookupState
    && currentLookupBinding
    && sameHostCatalogLookupBinding(lookupState.binding, currentLookupBinding),
  )
  const lookupStatus: HostSessionLookupStatus = lookupMatchesCurrentBinding
    ? lookupState!.status
    : 'idle'
  const lookupPageState: HostSessionLookupPageState = lookupMatchesCurrentBinding
    ? lookupState!.pageState
    : 'initial'

  return {
    threads,
    isLoading,
    canFindMoreSessions: Boolean(enabled && db && currentKey && effectiveHarnessFilter),
    lookupStatus,
    lookupPageState,
    findMoreSessions: async () => {
      const binding = currentLookupBinding
      if (!enabled || !db || !currentKey || !binding) return
      const existingFlight = lookupInFlightRef.current
      if (existingFlight && sameHostCatalogLookupBinding(existingFlight.binding, binding)) {
        return existingFlight.promise
      }
      const storedState = lookupStateRef.current
      const baseState: HostCatalogLookupState = storedState && sameHostCatalogLookupBinding(storedState.binding, binding)
        ? storedState
        : {
            binding,
            entries: [],
            pageState: 'initial',
            status: 'idle',
            cursor: null,
            seenCursors: [],
          }
      if (
        baseState.pageState === 'end'
        || baseState.pageState === 'legacy'
        || baseState.pageState === 'unsupported'
      ) {
        return
      }
      let requestPage: 'latest' | 'before' = 'latest'
      let requestCursor: string | undefined
      if (baseState.pageState === 'more') {
        if (!baseState.cursor || !baseState.cursor.trim()) {
          publishLookupState({ ...baseState, pageState: 'restart', status: 'error', cursor: null })
          return
        }
        requestPage = 'before'
        requestCursor = baseState.cursor
      } else if (baseState.pageState === 'restart') {
        requestPage = 'latest'
      }
      const context = resolveHostCatalogFetchContext(db)
      if (
        !context
        || !binding.harness
        || !binding.chatId
        || !binding.gatewayOrigin
        || !binding.podBaseUrl
        || context.podBaseUrl !== binding.podBaseUrl
        || context.gatewayOrigin !== binding.gatewayOrigin
      ) {
        publishLookupState({ ...baseState, binding, status: 'error' })
        return
      }
      const requestToken = ++lookupIdRef.current
      lookupControllerRef.current?.abort()
      const controller = new AbortController()
      lookupControllerRef.current = controller
      publishLookupState({ ...baseState, binding, status: 'loading' })
      const isStale = () => controller.signal.aborted
        || requestToken !== lookupIdRef.current
        || !sameHostCatalogLookupBinding(lookupBindingRef.current, binding)
      const filter = requestPage === 'latest'
        ? { harness: binding.harness, page: 'latest' as const, limit: 200 }
        : { harness: binding.harness, page: 'before' as const, cursor: requestCursor!, limit: 200 }
      const flight: { binding: HostCatalogLookupBinding; promise: Promise<void> } = {
        binding,
        promise: Promise.resolve(),
      }
      lookupInFlightRef.current = flight
      const promise = (async () => {
        try {
          const payload = await listHostSessionsCatalog(
            context.gatewayOrigin,
            { fetch: context.sessionFetch },
            context.podBaseUrl,
            filter,
            controller.signal,
          )
          if (isStale()) return
          const matchingEntries = payload.sessions.filter((entry) => Boolean(
            entry
            && typeof entry.sessionKey === 'string' && entry.sessionKey.trim().length > 0
            && typeof entry.harnessId === 'string'
            && entry.harnessId.trim().toLowerCase() === binding.harness
            && typeof entry.deviceId === 'string' && entry.deviceId.trim().length > 0
            && typeof entry.nativeSessionId === 'string' && entry.nativeSessionId.trim().length > 0,
          ))
          if (matchingEntries.length > 0) {
            const published = sharedCatalog.addDiscovered(matchingEntries, binding.db, binding.chatId!)
            if (!published || isStale()) {
              if (!isStale()) publishLookupState({ ...baseState, binding, status: 'error' })
              return
            }
          }
          if (isStale()) return
          const page = payload.catalogPage
          if (!page) {
            publishLookupState({
              binding,
              entries: matchingEntries,
              pageState: 'legacy',
              status: 'done',
              cursor: null,
              seenCursors: [],
            })
            return
          }
          if (page.hasOlder && page.nextCursor) {
            const nextCursor = page.nextCursor
            if (requestPage === 'before') {
              const requestedCursor = requestCursor!
              const seenCursors = baseState.pageState === 'more' ? baseState.seenCursors : []
              if (nextCursor === requestedCursor || seenCursors.includes(nextCursor)) {
                publishLookupState({
                  binding,
                  entries: matchingEntries,
                  pageState: 'restart',
                  status: 'error',
                  cursor: null,
                  seenCursors: [...seenCursors, requestedCursor],
                })
                return
              }
              publishLookupState({
                binding,
                entries: matchingEntries,
                pageState: 'more',
                status: 'done',
                cursor: nextCursor,
                seenCursors: [...seenCursors, requestedCursor],
              })
              return
            }
            publishLookupState({
              binding,
              entries: matchingEntries,
              pageState: 'more',
              status: 'done',
              cursor: nextCursor,
              seenCursors: [],
            })
            return
          }
          publishLookupState({
            binding,
            entries: matchingEntries,
            pageState: 'end',
            status: 'done',
            cursor: null,
            seenCursors: [],
          })
        } catch (error) {
          if (isStale()) return
          const pageError = error instanceof HostCatalogPageError
            ? error
            : error && typeof error === 'object' && (error as { name?: unknown }).name === 'HostCatalogPageError'
              ? error as HostCatalogPageError
              : null
          if (
            pageError?.code === 'unsupported_pagination'
            || pageError?.code === 'not_found'
            || pageError?.status === 404
          ) {
            publishLookupState({ ...baseState, binding, pageState: 'unsupported', status: 'error', cursor: null })
            return
          }
          if (pageError?.code === 'cursor_invalid') {
            publishLookupState({ ...baseState, binding, pageState: 'restart', status: 'error', cursor: null })
            return
          }
          publishLookupState({ ...baseState, binding, status: 'error' })
        } finally {
          if (lookupControllerRef.current === controller) lookupControllerRef.current = null
          if (lookupInFlightRef.current === flight) lookupInFlightRef.current = null
        }
      })()
      flight.promise = promise
      return promise
    },
    applyLocalStar,
    commitLocalStar,
    clearLocalStar,
    refetch: async () => {
      if (isCatalogOnly) {
        sharedCatalog.refetch()
        return
      }
      await fetchDirect()
    },
  }
}
