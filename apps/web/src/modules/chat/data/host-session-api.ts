/**
 * Zero-Pod Host Sessions client API, bounded browser display cache, and catalog
 * merge helper matching the locked `undefinedsco/xpod#518` wire contract.
 */

import type { Session } from '@inrupt/solid-client-authn-browser'
import type { ThreadRow } from '@undefineds.co/models'
import { parseMetadataRecord, readHostHarnessRecord } from '../domain/host-session-chat'
import {
  defaultHostSessionTransportRouter,
  type HostClientTransportRouter,
  type HostTransportMode,
} from './host-session-transport'

export const HOST_SESSION_OFFLINE_CACHE_NOTICE = '宿主机当前离线，显示上次缓存记录'
export const HOST_SESSION_CACHE_STORAGE_KEY = 'linx:host-session-messages:v1'
export const HOST_SESSION_CACHE_MAX_SESSIONS = 40
export const HOST_SESSION_CACHE_MAX_MESSAGES_PER_SESSION = 200
export const DEFAULT_HOST_SESSION_MESSAGES_LIMIT = 50

export class HostSessionOfflineError extends Error {
  public readonly status = 503
  public readonly code = 'device_offline'

  constructor(message = HOST_SESSION_OFFLINE_CACHE_NOTICE) {
    super(message)
    this.name = 'HostSessionOfflineError'
  }
}

export class HostSessionNotFoundError extends Error {
  public readonly status = 404
  public readonly code = 'session_not_found'

  constructor(message = '未找到宿主机实时会话记录。') {
    super(message)
    this.name = 'HostSessionNotFoundError'
  }
}

export interface HostSessionCatalogEntry {
  sessionKey: string
  ownerWebId?: string
  podUrl?: string
  harnessId: string
  harnessName: string
  nativeSessionId: string
  title: string
  deviceId: string
  hostId?: string
  hostName?: string
  cwd?: string
  gitBranch?: string
  model?: string
  status: string
  sessionStatus?: string
  resumable: boolean
  canTakeover?: boolean
  canFork?: boolean
  messageCount?: number
  lastMessagePreview?: string
  createdAt?: string
  updatedAt: string
  syncedAt?: string
  deviceOnline: boolean
  webrtcSupported?: boolean
  directBaseUrl?: string
  surfaceRole?: 'worker'
  hideableAsWorker?: true
  source?: 'host-harness'
}

export interface HostSessionCatalogFilter {
  harness?: string
  host?: string
  device?: string
  limit?: number
}

export interface HostSessionMessageRecord {
  key: string
  role: 'user' | 'assistant' | 'system'
  content: string
  createdAt: string
  senderName?: string
}

export interface HostSessionMessagesResponse {
  sessionKey: string
  harnessId: string
  harnessName: string
  nativeSessionId: string
  deviceId: string
  messages: HostSessionMessageRecord[]
  nextCursor: string | null
  hasMore: boolean
  deviceOnline: boolean
  transportId: string
}

export interface CachedHostSessionMessages {
  messages: HostSessionMessageRecord[]
  nextCursor: string | null
  updatedAt: number
}

const memoryCache = new Map<string, CachedHostSessionMessages>()
let storageHydrated = false

function readStorageMap(): Map<string, CachedHostSessionMessages> {
  if (storageHydrated) return memoryCache
  storageHydrated = true
  try {
    const raw = globalThis.localStorage?.getItem(HOST_SESSION_CACHE_STORAGE_KEY)
    if (!raw) return memoryCache
    const parsed = JSON.parse(raw) as Record<string, CachedHostSessionMessages>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return memoryCache
    for (const [key, entry] of Object.entries(parsed)) {
      if (!entry || !Array.isArray(entry.messages)) continue
      memoryCache.set(key, {
        messages: entry.messages.slice(-HOST_SESSION_CACHE_MAX_MESSAGES_PER_SESSION),
        nextCursor: typeof entry.nextCursor === 'string' ? entry.nextCursor : null,
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
      })
    }
  } catch {
    // Graceful in-memory fallback when localStorage is unavailable or corrupt.
  }
  return memoryCache
}

function evictOverflow(map: Map<string, CachedHostSessionMessages>): void {
  if (map.size <= HOST_SESSION_CACHE_MAX_SESSIONS) return
  const ordered = [...map.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
  const excess = map.size - HOST_SESSION_CACHE_MAX_SESSIONS
  for (let i = 0; i < excess; i += 1) {
    map.delete(ordered[i][0])
  }
}

function flushStorageMap(map: Map<string, CachedHostSessionMessages>): void {
  try {
    const serialized: Record<string, CachedHostSessionMessages> = {}
    for (const [key, entry] of map.entries()) {
      serialized[key] = entry
    }
    globalThis.localStorage?.setItem(HOST_SESSION_CACHE_STORAGE_KEY, JSON.stringify(serialized))
  } catch {
    // Ignore storage quota or private-mode failures; memory fallback stays valid.
  }
}

export function mergeHostSessionMessages(
  existing: readonly HostSessionMessageRecord[],
  incoming: readonly HostSessionMessageRecord[],
): { messages: HostSessionMessageRecord[]; changed: boolean } {
  if (incoming.length === 0) return { messages: [...existing], changed: false }
  const merged = [...existing]
  const indexByKey = new Map<string, number>()
  for (let i = 0; i < merged.length; i += 1) {
    indexByKey.set(merged[i].key, i)
  }
  let changed = false
  for (const message of incoming) {
    if (!message || typeof message.key !== 'string' || !message.key) continue
    const existingIndex = indexByKey.get(message.key)
    if (existingIndex !== undefined) {
      const prev = merged[existingIndex]
      if (prev.content !== message.content || prev.role !== message.role || prev.createdAt !== message.createdAt || prev.senderName !== message.senderName) {
        merged[existingIndex] = message
        changed = true
      }
    } else {
      indexByKey.set(message.key, merged.length)
      merged.push(message)
      changed = true
    }
  }
  const bounded = merged.length > HOST_SESSION_CACHE_MAX_MESSAGES_PER_SESSION
    ? merged.slice(-HOST_SESSION_CACHE_MAX_MESSAGES_PER_SESSION)
    : merged
  return { messages: bounded, changed }
}

export function readCachedHostSessionMessages(sessionKey: string): CachedHostSessionMessages | null {
  const key = sessionKey.trim()
  if (!key) return null
  const entry = readStorageMap().get(key)
  if (!entry) return null
  return {
    messages: [...entry.messages],
    nextCursor: entry.nextCursor,
    updatedAt: entry.updatedAt,
  }
}

export function writeCachedHostSessionMessages(
  sessionKey: string,
  messages: readonly HostSessionMessageRecord[],
  nextCursor: string | null,
  now = Date.now(),
): CachedHostSessionMessages {
  const key = sessionKey.trim()
  const bounded = messages.length > HOST_SESSION_CACHE_MAX_MESSAGES_PER_SESSION
    ? messages.slice(-HOST_SESSION_CACHE_MAX_MESSAGES_PER_SESSION)
    : [...messages]
  const entry: CachedHostSessionMessages = {
    messages: bounded,
    nextCursor: typeof nextCursor === 'string' && nextCursor.trim() ? nextCursor.trim() : null,
    updatedAt: now,
  }
  if (!key) return entry
  const map = readStorageMap()
  map.set(key, entry)
  evictOverflow(map)
  flushStorageMap(map)
  return entry
}

export function clearHostSessionMessagesCacheForTests(): void {
  memoryCache.clear()
  storageHydrated = false
  try {
    globalThis.localStorage?.removeItem(HOST_SESSION_CACHE_STORAGE_KEY)
  } catch {
    // Ignore environments without localStorage.
  }
}

function normalizeGatewayOrigin(gatewayOrigin: string): string {
  return gatewayOrigin.trim().replace(/\/+$/u, '')
}

async function readJsonPayload(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.json()
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

export async function listHostSessions(
  gatewayOrigin: string,
  session: Pick<Session, 'fetch'>,
  podBaseUrl: string,
  filter?: HostSessionCatalogFilter,
  signal?: AbortSignal,
): Promise<HostSessionCatalogEntry[]> {
  const url = new URL(`${normalizeGatewayOrigin(gatewayOrigin)}/api/host-sessions`)
  if (filter?.harness) url.searchParams.set('harness', filter.harness)
  if (filter?.host) url.searchParams.set('host', filter.host)
  if (filter?.device) url.searchParams.set('device', filter.device)
  if (filter?.limit !== undefined && Number.isFinite(filter.limit)) {
    url.searchParams.set('limit', String(Math.max(1, Math.floor(filter.limit))))
  }
  const response = await session.fetch(url.toString(), {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-Xpod-Pod-Url': podBaseUrl,
    },
    ...(signal ? { signal } : {}),
  })
  const payload = await readJsonPayload(response)
  if (response.status === 404) return []
  if (!response.ok) {
    throw new Error(`读取宿主机实时会话列表失败（HTTP ${response.status}）。`)
  }
  const rawSessions = Array.isArray(payload?.sessions) ? payload.sessions : []
  return rawSessions.filter((entry): entry is HostSessionCatalogEntry => Boolean(
    entry
    && typeof entry === 'object'
    && typeof (entry as HostSessionCatalogEntry).sessionKey === 'string'
    && (entry as HostSessionCatalogEntry).sessionKey.trim().length > 0,
  ))
}

export async function readHostSessionMessages(
  gatewayOrigin: string,
  session: Pick<Session, 'fetch'>,
  podBaseUrl: string,
  sessionKey: string,
  options: {
    after?: string | null
    limit?: number
    signal?: AbortSignal
    deviceId?: string
    harnessId?: string
    nativeSessionId?: string
    webrtcSupported?: boolean
    directBaseUrl?: string
    transportRouter?: HostClientTransportRouter
    onTransportMode?: (mode: HostTransportMode) => void
  } = {},
): Promise<HostSessionMessagesResponse> {
  const limit = options.limit ?? DEFAULT_HOST_SESSION_MESSAGES_LIMIT
  const normalizedLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : undefined
  const afterCursor = options.after?.trim() || undefined
  const router = options.transportRouter ?? defaultHostSessionTransportRouter
  const canUseTypedRpc = Boolean(options.harnessId?.trim() && options.nativeSessionId?.trim())
  const { response, mode, transportId: routerTransportId } = await router.request(
    {
      deviceId: options.deviceId?.trim() || '',
      webrtcSupported: options.webrtcSupported === true,
      ...(options.directBaseUrl?.trim() ? { directBaseUrl: options.directBaseUrl.trim() } : {}),
      gatewayOrigin,
      podBaseUrl,
      session,
    },
    {
      method: 'GET',
      path: `/api/host-sessions/${encodeURIComponent(sessionKey.trim())}/messages`,
      query: {
        after: afterCursor,
        limit: normalizedLimit !== undefined ? String(normalizedLimit) : undefined,
      },
      ...(canUseTypedRpc
        ? {
            op: 'read_messages' as const,
            payload: {
              harnessId: options.harnessId!.trim(),
              nativeSessionId: options.nativeSessionId!.trim(),
              ...(afterCursor ? { afterCursor } : {}),
              ...(normalizedLimit !== undefined ? { limit: normalizedLimit } : {}),
            },
          }
        : {}),
      signal: options.signal,
    },
  )
  options.onTransportMode?.(mode)
  const payload = response.body && typeof response.body === 'object' && !Array.isArray(response.body)
    ? response.body as Record<string, unknown>
    : null
  if (response.status === 503 || payload?.error === 'device_offline') {
    throw new HostSessionOfflineError()
  }
  if (response.status === 404 || payload?.error === 'session_not_found') {
    throw new HostSessionNotFoundError()
  }
  if (!response.ok) {
    const message = typeof payload?.message === 'string' ? payload.message : `HTTP ${response.status}`
    throw new Error(`读取宿主机实时消息失败（${message}）。`)
  }

  const rawMessages = Array.isArray(payload?.messages) ? payload.messages : []
  const messages: HostSessionMessageRecord[] = rawMessages
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry): HostSessionMessageRecord => ({
      key: typeof entry.key === 'string' ? entry.key : '',
      role: entry.role === 'user' || entry.role === 'assistant' || entry.role === 'system' ? entry.role : 'assistant',
      content: typeof entry.content === 'string' ? entry.content : '',
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : new Date(0).toISOString(),
      ...(typeof entry.senderName === 'string' && entry.senderName.trim() ? { senderName: entry.senderName.trim() } : {}),
    }))
    .filter((entry) => entry.key.length > 0)

  return {
    sessionKey: typeof payload?.sessionKey === 'string' ? payload.sessionKey : sessionKey,
    harnessId: typeof payload?.harnessId === 'string' ? payload.harnessId : '',
    harnessName: typeof payload?.harnessName === 'string' ? payload.harnessName : '',
    nativeSessionId: typeof payload?.nativeSessionId === 'string' ? payload.nativeSessionId : '',
    deviceId: typeof payload?.deviceId === 'string' ? payload.deviceId : '',
    messages,
    nextCursor: typeof payload?.nextCursor === 'string' && payload.nextCursor.trim() ? payload.nextCursor.trim() : null,
    hasMore: payload?.hasMore === true,
    deviceOnline: payload?.deviceOnline !== false,
    transportId: typeof payload?.transportId === 'string' && payload.transportId ? payload.transportId : routerTransportId,
  }
}

function readIdentityTokens(metadata: unknown, fallbackId?: string | null): {
  sessionKey?: string
  pairKey?: string
} {
  const protocol = readHostHarnessRecord(metadata)
  const root = parseMetadataRecord(metadata)
  const sessionKey = typeof protocol?.sessionKey === 'string' && protocol.sessionKey.trim()
    ? protocol.sessionKey.trim()
    : typeof root?.sessionKey === 'string' && root.sessionKey.trim()
      ? root.sessionKey.trim()
      : fallbackId?.trim() || undefined
  const harnessId = typeof protocol?.harnessId === 'string' ? protocol.harnessId.trim().toLowerCase() : ''
  const nativeSessionId = typeof protocol?.nativeSessionId === 'string' ? protocol.nativeSessionId.trim() : ''
  return {
    ...(sessionKey ? { sessionKey } : {}),
    ...(harnessId && nativeSessionId ? { pairKey: `${harnessId}::${nativeSessionId}` } : {}),
  }
}

function buildCatalogProtocolMetadata(entry: HostSessionCatalogEntry, existingMetadata?: unknown): Record<string, unknown> {
  const existingRoot = parseMetadataRecord(existingMetadata) ?? {}
  const existingProtocols = parseMetadataRecord(existingRoot.protocols) ?? {}
  const existingHarness = readHostHarnessRecord(existingRoot) ?? {}
  return {
    ...existingRoot,
    protocols: {
      ...existingProtocols,
      hostHarness: {
        ...existingHarness,
        source: 'host-harness',
        surfaceRole: 'worker',
        hideableAsWorker: true,
        sessionKey: entry.sessionKey,
        harnessId: entry.harnessId,
        harnessName: entry.harnessName,
        nativeSessionId: entry.nativeSessionId,
        deviceId: entry.deviceId,
        deviceOnline: entry.deviceOnline,
        ...(entry.webrtcSupported !== undefined ? { webrtcSupported: entry.webrtcSupported } : {}),
        ...(entry.directBaseUrl?.trim() ? { directBaseUrl: entry.directBaseUrl.trim() } : {}),
        status: entry.status,
        sessionStatus: entry.sessionStatus ?? entry.status,
        resumable: entry.resumable,
        ...(entry.canTakeover !== undefined ? { canTakeover: entry.canTakeover } : {}),
        ...(entry.canFork !== undefined ? { canFork: entry.canFork } : {}),
        ...(entry.cwd ? { cwd: entry.cwd } : {}),
        ...(entry.gitBranch ? { gitBranch: entry.gitBranch } : {}),
        ...(entry.model ? { model: entry.model } : {}),
        ...(entry.messageCount !== undefined ? { messageCount: entry.messageCount } : {}),
        ...(entry.lastMessagePreview ? { lastMessagePreview: entry.lastMessagePreview } : {}),
        updatedAt: entry.updatedAt,
      },
    },
  }
}

function catalogEntryToThreadRow(entry: HostSessionCatalogEntry, chatId?: string | null): ThreadRow {
  const updatedAt = entry.updatedAt ? new Date(entry.updatedAt) : new Date(0)
  const createdAt = entry.createdAt ? new Date(entry.createdAt) : updatedAt
  return {
    id: entry.sessionKey,
    title: entry.title || entry.nativeSessionId || entry.sessionKey,
    status: entry.status,
    starred: false,
    createdAt,
    updatedAt,
    ...(chatId ? { chatId } : {}),
    metadata: buildCatalogProtocolMetadata(entry),
  } as unknown as ThreadRow
}

/**
 * Merges zero-Pod catalog entries from `GET /api/host-sessions` with legacy
 * Pod `ThreadRow` records during migration. Deduplicates strictly by
 * `sessionKey`, `thread.id`, or `(harnessId, nativeSessionId)` so nothing
 * duplicates or disappears while enriching matched rows with `deviceOnline`.
 */
export function mergeHostSessionCatalogWithThreads(
  catalogEntries: readonly HostSessionCatalogEntry[],
  podThreads: readonly ThreadRow[],
  chatId?: string | null,
): ThreadRow[] {
  if (catalogEntries.length === 0) return [...podThreads]

  const result = [...podThreads]
  const indexBySessionKey = new Map<string, number>()
  const indexByPair = new Map<string, number>()

  for (let i = 0; i < result.length; i += 1) {
    const row = result[i]
    if (row.id) indexBySessionKey.set(row.id, i)
    const tokens = readIdentityTokens(row.metadata, row.id)
    if (tokens.sessionKey) indexBySessionKey.set(tokens.sessionKey, i)
    if (tokens.pairKey) indexByPair.set(tokens.pairKey, i)
  }

  for (const entry of catalogEntries) {
    const pairKey = entry.harnessId && entry.nativeSessionId
      ? `${entry.harnessId.trim().toLowerCase()}::${entry.nativeSessionId.trim()}`
      : null
    const existingIndex = indexBySessionKey.get(entry.sessionKey)
      ?? (pairKey ? indexByPair.get(pairKey) : undefined)

    if (existingIndex !== undefined) {
      const existing = result[existingIndex]
      const entryTime = Date.parse(entry.updatedAt)
      const existingTime = existing.updatedAt instanceof Date
        ? existing.updatedAt.getTime()
        : typeof existing.updatedAt === 'string'
          ? Date.parse(existing.updatedAt)
          : 0
      const mergedUpdatedAt = Number.isFinite(entryTime) && entryTime > existingTime
        ? new Date(entryTime)
        : existing.updatedAt
      result[existingIndex] = {
        ...existing,
        title: existing.title || entry.title,
        updatedAt: mergedUpdatedAt,
        metadata: buildCatalogProtocolMetadata(entry, existing.metadata),
      } as unknown as ThreadRow
      indexBySessionKey.set(entry.sessionKey, existingIndex)
      continue
    }

    const row = catalogEntryToThreadRow(entry, chatId)
    const nextIndex = result.length
    result.push(row)
    indexBySessionKey.set(entry.sessionKey, nextIndex)
    if (pairKey) indexByPair.set(pairKey, nextIndex)
  }

  return result
}
