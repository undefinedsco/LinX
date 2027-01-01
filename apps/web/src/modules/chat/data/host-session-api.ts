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
export const HOST_SESSION_PAGE_TIMEOUT_MS = 30_000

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

export interface HostSessionSuperAgentState {
  resourceId?: string
  sessionKey?: string
  role?: 'superagent'
  status: 'promoted' | 'demoted'
  alignmentStatus: 'pending' | 'aligned' | 'queued' | 'failed'
  authorityRoot?: string
  roadmapUrl?: string
  agentsDocUrl?: string
  skillsChecksum?: string
  alignmentError?: string
  promotedAt?: string
  lastAlignedAt?: string
  demotedAt?: string
  updatedAt?: string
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
  canContinueWhileActive?: boolean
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
  superagent?: HostSessionSuperAgentState
  surfaceRole?: 'worker'
  hideableAsWorker?: true
  source?: 'host-harness'
}

export interface HostHarnessCapability {
  harnessId: string
  harnessName: string
  supportsCreate: boolean
}

export interface HostSessionCatalogPage {
  version: 1
  nextCursor: string | null
  hasOlder: boolean
}

export interface HostSessionCatalogPayload {
  sessions: HostSessionCatalogEntry[]
  harnesses?: HostHarnessCapability[]
  catalogPage?: HostSessionCatalogPage
}

export type HostCatalogPageErrorCode =
  | 'cursor_invalid'
  | 'unsupported_pagination'
  | 'invalid_pagination'
  | 'not_found'
  | 'invalid_response'

function hostCatalogPageErrorMessage(code: HostCatalogPageErrorCode): string {
  switch (code) {
    case 'cursor_invalid':
      return '宿主机会话目录游标无效，请刷新列表后重试。'
    case 'unsupported_pagination':
      return '宿主机不支持会话目录分页，仅显示当前返回的有限记录。'
    case 'invalid_pagination':
      return '无效的宿主机会话目录分页请求。'
    case 'not_found':
      return '未找到宿主机实时会话目录。'
    case 'invalid_response':
      return '宿主机会话目录分页响应格式无效。'
  }
}

export class HostCatalogPageError extends Error {
  public readonly status?: number

  constructor(
    public readonly code: HostCatalogPageErrorCode,
    message: string = hostCatalogPageErrorMessage(code),
    status?: number,
  ) {
    super(message)
    this.name = 'HostCatalogPageError'
    if (status !== undefined) this.status = status
  }
}

function readHostCatalogErrorCode(payload: Record<string, unknown> | null): string | undefined {
  if (!payload) return undefined
  const nested = payload.error && typeof payload.error === 'object' && !Array.isArray(payload.error)
    ? payload.error as Record<string, unknown>
    : null
  const raw = typeof nested?.code === 'string'
    ? nested.code
    : typeof payload.error === 'string'
      ? payload.error
      : typeof payload.code === 'string'
        ? payload.code
        : undefined
  const code = raw?.trim()
  return code ? code : undefined
}

function parseHostCatalogPage(raw: unknown): HostSessionCatalogPage | undefined {
  if (raw === undefined) return undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HostCatalogPageError('invalid_response')
  }
  const record = raw as Record<string, unknown>
  const nextCursorValid = record.nextCursor === null
    || (typeof record.nextCursor === 'string' && record.nextCursor.trim().length > 0)
  if (record.version !== 1 || typeof record.hasOlder !== 'boolean' || !nextCursorValid) {
    throw new HostCatalogPageError('invalid_response')
  }
  if (record.hasOlder === true && (typeof record.nextCursor !== 'string' || !record.nextCursor.trim())) {
    throw new HostCatalogPageError('invalid_response')
  }
  if (record.hasOlder === false && record.nextCursor !== null) {
    throw new HostCatalogPageError('invalid_response')
  }
  return {
    version: 1,
    nextCursor: record.nextCursor as string | null,
    hasOlder: record.hasOlder,
  }
}

export type HostSessionStartErrorCode =
  | 'endpoint_unsupported'
  | 'device_offline'
  | 'create_unsupported'
  | 'invalid_request'
  | 'pending_handoff'
  | 'execution_failed'

export class HostSessionStartError extends Error {
  public readonly status: number
  public readonly code: HostSessionStartErrorCode

  constructor(code: HostSessionStartErrorCode, message: string, status = 500) {
    super(message)
    this.name = 'HostSessionStartError'
    this.code = code
    this.status = status
  }
}

export interface StartHostSessionRequest {
  deviceId: string
  harnessId: string
  cwd: string
  prompt: string
  waitMs?: number
  signal?: AbortSignal
  webrtcSupported?: boolean
  directBaseUrl?: string
  transportRouter?: HostClientTransportRouter
  onTransportMode?: (mode: HostTransportMode) => void
}

export interface StartHostSessionResult {
  status: 'completed' | 'queued' | 'running'
  sessionKey?: string
  nativeSessionId?: string
  replyText?: string
  jobId?: string
  pollPath?: string
  transportMode: HostTransportMode
  transportId: string
  raw: Record<string, unknown> | null
}

export interface HostSessionCatalogFilter {
  harness?: string
  host?: string
  device?: string
  limit?: number
  page?: 'latest' | 'before'
  cursor?: string
}

export interface HostSessionMessageRecord {
  key: string
  role: 'user' | 'assistant' | 'system'
  content: string
  createdAt: string
  senderName?: string
}

export type HostSessionPageRequest =
  | { mode: 'latest'; cursor?: never }
  | { mode: 'before' | 'after'; cursor: string }

export interface HostSessionPageInfo {
  version: 1
  oldestCursor: string | null
  newestCursor: string | null
  hasOlder: boolean
  hasNewer: boolean
  uncertainMirrors?: boolean
}

export class HostSessionPaginationUnsupportedError extends Error {
  readonly code = 'unsupported_pagination'
  constructor(readonly legacyMessages: HostSessionMessageRecord[] = []) {
    super('宿主机不支持最新分页，显示旧版有限记录。')
    this.name = 'HostSessionPaginationUnsupportedError'
  }
}

export class HostSessionHistoryPageError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'HostSessionHistoryPageError'
  }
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
  pageInfo?: HostSessionPageInfo
  deviceOnline: boolean
  transportId: string
}

export interface CachedHostSessionMessages {
  messages: HostSessionMessageRecord[]
  nextCursor: string | null
  updatedAt: number
  uncertainMessageKeys?: string[]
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
        ...(Array.isArray(entry.uncertainMessageKeys) ? { uncertainMessageKeys: entry.uncertainMessageKeys.filter((value): value is string => typeof value === 'string') } : {}),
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
    ...(entry.uncertainMessageKeys ? { uncertainMessageKeys: [...entry.uncertainMessageKeys] } : {}),
  }
}

export function writeCachedHostSessionMessages(
  sessionKey: string,
  messages: readonly HostSessionMessageRecord[],
  nextCursor: string | null,
  now = Date.now(),
  uncertainMessageKeys: readonly string[] = [],
): CachedHostSessionMessages {
  const key = sessionKey.trim()
  const bounded = messages.length > HOST_SESSION_CACHE_MAX_MESSAGES_PER_SESSION
    ? messages.slice(-HOST_SESSION_CACHE_MAX_MESSAGES_PER_SESSION)
    : [...messages]
  const boundedIds = new Set(bounded.map((message) => message.key))
  const uncertain = uncertainMessageKeys.filter((key) => boundedIds.has(key))
  const entry: CachedHostSessionMessages = {
    messages: bounded,
    nextCursor: typeof nextCursor === 'string' && nextCursor.trim() ? nextCursor.trim() : null,
    updatedAt: now,
    ...(uncertain.length ? { uncertainMessageKeys: [...new Set(uncertain)] } : {}),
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

export function parseHostHarnessCapabilities(raw: unknown): HostHarnessCapability[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  const result: HostHarnessCapability[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const rawId = typeof record.harnessId === 'string' ? record.harnessId.trim().toLowerCase() : ''
    if (!rawId || seen.has(rawId)) continue
    seen.add(rawId)
    const rawName = typeof record.harnessName === 'string' ? record.harnessName.trim() : ''
    result.push({
      harnessId: rawId,
      harnessName: rawName || rawId,
      supportsCreate: record.supportsCreate === true,
    })
  }
  return result
}

/**
 * Derives the declarative list of harnesses shown in `NewHostSessionDialog`.
 * Never assumes `supportsCreate: true` unless explicitly declared by the server.
 */
export function deriveHostHarnessCapabilities(
  entries: readonly HostSessionCatalogEntry[],
  declaredHarnesses?: readonly HostHarnessCapability[],
): HostHarnessCapability[] {
  const byId = new Map<string, HostHarnessCapability>()
  for (const harness of declaredHarnesses ?? []) {
    const id = harness.harnessId.trim().toLowerCase()
    if (!id) continue
    byId.set(id, {
      harnessId: id,
      harnessName: harness.harnessName?.trim() || id,
      supportsCreate: harness.supportsCreate === true,
    })
  }
  for (const entry of entries) {
    const id = entry.harnessId?.trim().toLowerCase()
    if (!id || byId.has(id)) continue
    byId.set(id, {
      harnessId: id,
      harnessName: entry.harnessName?.trim() || id,
      supportsCreate: false,
    })
  }
  return [...byId.values()]
}

export async function listHostSessionsCatalog(
  gatewayOrigin: string,
  session: Pick<Session, 'fetch'>,
  podBaseUrl: string,
  filter?: HostSessionCatalogFilter,
  signal?: AbortSignal,
): Promise<HostSessionCatalogPayload> {
  const rawPage = filter?.page as unknown
  const explicitPage = rawPage !== undefined
  let pageQuery: { page: 'latest' | 'before'; cursor?: string } | undefined
  if (explicitPage) {
    if (rawPage !== 'latest' && rawPage !== 'before') {
      throw new HostCatalogPageError('invalid_pagination')
    }
    if (rawPage === 'latest') {
      if (filter?.cursor !== undefined) {
        throw new HostCatalogPageError('invalid_pagination')
      }
      pageQuery = { page: 'latest' }
    } else {
      const cursor = typeof filter?.cursor === 'string' ? filter.cursor.trim() : ''
      if (!cursor) {
        throw new HostCatalogPageError('invalid_pagination')
      }
      pageQuery = { page: 'before', cursor }
    }
  } else if (filter?.cursor !== undefined) {
    throw new HostCatalogPageError('invalid_pagination')
  }
  const url = new URL(`${normalizeGatewayOrigin(gatewayOrigin)}/api/host-sessions`)
  if (filter?.harness) url.searchParams.set('harness', filter.harness)
  if (filter?.host) url.searchParams.set('host', filter.host)
  if (filter?.device) url.searchParams.set('device', filter.device)
  if (pageQuery) {
    url.searchParams.set('page', pageQuery.page)
    if (pageQuery.cursor) url.searchParams.set('cursor', pageQuery.cursor)
  }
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
  if (explicitPage) {
    if (response.status === 404) {
      throw new HostCatalogPageError('not_found', hostCatalogPageErrorMessage('not_found'), 404)
    }
    if (!response.ok) {
      const errorCode = response.status === 400 ? readHostCatalogErrorCode(payload) : undefined
      if (errorCode === 'cursor_invalid'
        || errorCode === 'unsupported_pagination'
        || errorCode === 'invalid_pagination') {
        throw new HostCatalogPageError(errorCode, hostCatalogPageErrorMessage(errorCode), response.status)
      }
      if (response.status === 400) {
        throw new HostCatalogPageError('invalid_pagination', hostCatalogPageErrorMessage('invalid_pagination'), 400)
      }
      throw new Error(`读取宿主机实时会话列表失败（HTTP ${response.status}）。`)
    }
  } else {
    if (response.status === 404) return { sessions: [] }
    if (!response.ok) {
      throw new Error(`读取宿主机实时会话列表失败（HTTP ${response.status}）。`)
    }
  }
  const rawSessions = Array.isArray(payload?.sessions) ? payload.sessions : []
  const sessions = rawSessions.filter((entry): entry is HostSessionCatalogEntry => Boolean(
    entry
    && typeof entry === 'object'
    && typeof (entry as HostSessionCatalogEntry).sessionKey === 'string'
    && (entry as HostSessionCatalogEntry).sessionKey.trim().length > 0,
  ))
  const harnesses = parseHostHarnessCapabilities(payload?.harnesses)
  const catalogPage = parseHostCatalogPage(payload?.catalogPage)
  if (harnesses !== undefined) {
    return catalogPage ? { sessions, harnesses, catalogPage } : { sessions, harnesses }
  }
  return catalogPage ? { sessions, catalogPage } : { sessions }
}

export async function listHostSessions(
  gatewayOrigin: string,
  session: Pick<Session, 'fetch'>,
  podBaseUrl: string,
  filter?: HostSessionCatalogFilter,
  signal?: AbortSignal,
): Promise<HostSessionCatalogEntry[]> {
  const payload = await listHostSessionsCatalog(gatewayOrigin, session, podBaseUrl, filter, signal)
  return payload.sessions
}

export interface PromoteHostSessionOptions {
  model?: string
  waitMs?: number
  align?: boolean
  mode?: 'resume' | 'takeover' | 'fork'
}

export interface HostSessionSuperAgentMutationResult {
  ok: boolean
  superagent: HostSessionSuperAgentState | null
  alignment?: {
    status?: string
    queued?: boolean
    error?: string
    message?: string
    replyText?: string
  } | null
}

function parseSuperAgentState(raw: unknown): HostSessionSuperAgentState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const status = record.status === 'demoted' ? 'demoted' : record.status === 'promoted' ? 'promoted' : null
  if (!status) return null
  const alignmentStatus = (
    record.alignmentStatus === 'aligned'
    || record.alignmentStatus === 'queued'
    || record.alignmentStatus === 'failed'
    || record.alignmentStatus === 'pending'
  )
    ? record.alignmentStatus
    : 'pending'
  return {
    ...(typeof record.resourceId === 'string' ? { resourceId: record.resourceId } : {}),
    ...(typeof record.sessionKey === 'string' ? { sessionKey: record.sessionKey } : {}),
    ...(record.role === 'superagent' ? { role: 'superagent' as const } : {}),
    status,
    alignmentStatus,
    ...(typeof record.authorityRoot === 'string' ? { authorityRoot: record.authorityRoot } : {}),
    ...(typeof record.roadmapUrl === 'string' ? { roadmapUrl: record.roadmapUrl } : {}),
    ...(typeof record.agentsDocUrl === 'string' ? { agentsDocUrl: record.agentsDocUrl } : {}),
    ...(typeof record.skillsChecksum === 'string' ? { skillsChecksum: record.skillsChecksum } : {}),
    ...(typeof record.alignmentError === 'string' ? { alignmentError: record.alignmentError } : {}),
    ...(typeof record.promotedAt === 'string' ? { promotedAt: record.promotedAt } : {}),
    ...(typeof record.lastAlignedAt === 'string' ? { lastAlignedAt: record.lastAlignedAt } : {}),
    ...(typeof record.demotedAt === 'string' ? { demotedAt: record.demotedAt } : {}),
    ...(typeof record.updatedAt === 'string' ? { updatedAt: record.updatedAt } : {}),
  }
}

export async function promoteHostSession(
  gatewayOrigin: string,
  session: Pick<Session, 'fetch'>,
  podBaseUrl: string,
  sessionKey: string,
  options: PromoteHostSessionOptions = {},
): Promise<HostSessionSuperAgentMutationResult> {
  const url = `${normalizeGatewayOrigin(gatewayOrigin)}/api/host-sessions/${encodeURIComponent(sessionKey.trim())}/promote`
  const response = await session.fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Xpod-Pod-Url': podBaseUrl,
    },
    body: JSON.stringify(options),
  })
  const payload = await readJsonPayload(response)
  if (!response.ok) {
    const message = typeof payload?.message === 'string'
      ? payload.message
      : typeof payload?.error === 'string'
        ? payload.error
        : `HTTP ${response.status}`
    throw new Error(`晋升 SuperAgent 失败（${message}）。`)
  }
  return {
    ok: payload?.ok === true,
    superagent: parseSuperAgentState(payload?.superagent ?? payload?.binding),
    alignment: (payload?.alignment && typeof payload.alignment === 'object' && !Array.isArray(payload.alignment))
      ? payload.alignment as HostSessionSuperAgentMutationResult['alignment']
      : null,
  }
}

export async function demoteHostSession(
  gatewayOrigin: string,
  session: Pick<Session, 'fetch'>,
  podBaseUrl: string,
  sessionKey: string,
): Promise<HostSessionSuperAgentMutationResult> {
  const url = `${normalizeGatewayOrigin(gatewayOrigin)}/api/host-sessions/${encodeURIComponent(sessionKey.trim())}/demote`
  const response = await session.fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'X-Xpod-Pod-Url': podBaseUrl,
    },
  })
  const payload = await readJsonPayload(response)
  if (!response.ok) {
    const message = typeof payload?.message === 'string'
      ? payload.message
      : typeof payload?.error === 'string'
        ? payload.error
        : `HTTP ${response.status}`
    throw new Error(`取消晋升失败（${message}）。`)
  }
  return {
    ok: payload?.ok !== false,
    superagent: parseSuperAgentState(payload?.superagent ?? payload?.binding),
  }
}

function readStartErrorFields(payload: Record<string, unknown> | null): { code?: string; message?: string } {
  if (!payload) return {}
  const nested = payload.error && typeof payload.error === 'object' && !Array.isArray(payload.error)
    ? payload.error as Record<string, unknown>
    : null
  const code = typeof nested?.code === 'string'
    ? nested.code.trim()
    : typeof payload.error === 'string'
      ? payload.error.trim()
      : typeof payload.code === 'string'
        ? payload.code.trim()
        : undefined
  const message = typeof nested?.message === 'string' && nested.message.trim()
    ? nested.message.trim()
    : typeof payload.message === 'string' && payload.message.trim()
      ? payload.message.trim()
      : undefined
  return {
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
  }
}

export async function startHostSession(
  gatewayOrigin: string,
  session: Pick<Session, 'fetch'>,
  podBaseUrl: string,
  req: StartHostSessionRequest,
): Promise<StartHostSessionResult> {
  const deviceId = req.deviceId.trim()
  const harnessId = req.harnessId.trim().toLowerCase()
  const cwd = req.cwd.trim()
  const prompt = req.prompt.trim()
  const router = req.transportRouter ?? defaultHostSessionTransportRouter
  const body = {
    deviceId,
    harnessId,
    cwd,
    prompt,
    ...(req.waitMs !== undefined ? { waitMs: req.waitMs } : {}),
  }
  const { response, mode, transportId } = await router.request(
    {
      deviceId,
      webrtcSupported: req.webrtcSupported === true,
      ...(req.directBaseUrl?.trim() ? { directBaseUrl: req.directBaseUrl.trim() } : {}),
      gatewayOrigin,
      podBaseUrl,
      session,
    },
    {
      method: 'POST',
      path: '/api/host-sessions/start',
      body,
      op: 'start',
      payload: { deviceId, harnessId, cwd, prompt },
      signal: req.signal,
    },
  )
  req.onTransportMode?.(mode)
  const payload = response.body && typeof response.body === 'object' && !Array.isArray(response.body)
    ? response.body as Record<string, unknown>
    : null
  const resultRecord = payload?.result && typeof payload.result === 'object' && !Array.isArray(payload.result)
    ? payload.result as Record<string, unknown>
    : null

  if (response.status === 404 || response.status === 501) {
    throw new HostSessionStartError(
      'endpoint_unsupported',
      '宿主机或服务端尚未升级支持新建会话',
      response.status,
    )
  }

  const { code, message } = readStartErrorFields(payload)
  if (response.status === 503 || code === 'device_offline') {
    throw new HostSessionStartError(
      'device_offline',
      message || '宿主机设备当前离线，上线后才能创建新会话。',
      response.status || 503,
    )
  }
  if (code === 'create_unsupported') {
    throw new HostSessionStartError(
      'create_unsupported',
      message || '该工具暂不支持从远端新建会话。',
      response.status || 400,
    )
  }
  if (code === 'pending_handoff') {
    throw new HostSessionStartError(
      'pending_handoff',
      message || '宿主机设备尚未连接，无法立即新建会话。请先连接设备后重试。',
      response.status || 202,
    )
  }
  if (code === 'invalid_request' || response.status === 400) {
    throw new HostSessionStartError(
      'invalid_request',
      message || '新建会话参数无效，请检查工作目录和内容后重试。',
      response.status || 400,
    )
  }
  if (!response.ok) {
    throw new HostSessionStartError(
      'execution_failed',
      message || `新建宿主机会话失败（HTTP ${response.status}）。`,
      response.status || 500,
    )
  }

  const statusText = typeof payload?.status === 'string' ? payload.status : ''
  if (response.status === 202) {
    if (statusText === 'pending_handoff') {
      throw new HostSessionStartError(
        'pending_handoff',
        message || '宿主机设备尚未连接，无法立即新建会话。请先连接设备后重试。',
        202,
      )
    }
    if (statusText !== 'queued' && statusText !== 'running') {
      throw new HostSessionStartError(
        'execution_failed',
        `新建宿主机会话返回了暂不支持的状态：${statusText || 'unknown'}。`,
        202,
      )
    }
    return {
      status: statusText,
      ...(typeof payload?.jobId === 'string' && payload.jobId.trim() ? { jobId: payload.jobId.trim() } : {}),
      ...(typeof payload?.pollPath === 'string' && payload.pollPath.trim() ? { pollPath: payload.pollPath.trim() } : {}),
      transportMode: mode,
      transportId,
      raw: payload,
    }
  }

  const sessionKey = typeof resultRecord?.sessionKey === 'string' && resultRecord.sessionKey.trim()
    ? resultRecord.sessionKey.trim()
    : typeof payload?.sessionKey === 'string' && payload.sessionKey.trim()
      ? payload.sessionKey.trim()
      : undefined
  const nativeSessionId = typeof resultRecord?.nativeSessionId === 'string' && resultRecord.nativeSessionId.trim()
    ? resultRecord.nativeSessionId.trim()
    : typeof payload?.nativeSessionId === 'string' && payload.nativeSessionId.trim()
      ? payload.nativeSessionId.trim()
      : undefined
  const replyText = typeof resultRecord?.replyText === 'string'
    ? resultRecord.replyText
    : typeof payload?.replyText === 'string'
      ? payload.replyText
      : undefined

  return {
    status: 'completed',
    ...(sessionKey ? { sessionKey } : {}),
    ...(nativeSessionId ? { nativeSessionId } : {}),
    ...(replyText !== undefined ? { replyText } : {}),
    transportMode: mode,
    transportId,
    raw: payload,
  }
}

export async function readHostSessionMessages(
  gatewayOrigin: string,
  session: Pick<Session, 'fetch'>,
  podBaseUrl: string,
  sessionKey: string,
  options: {
    after?: string | null
    page?: HostSessionPageRequest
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
  const page = options.page
  if (page && (afterCursor || (page.mode === 'latest' && 'cursor' in page)
    || (page.mode !== 'latest' && !page.cursor?.trim())
    || !['latest', 'before', 'after'].includes(page.mode))) {
    throw new Error('无效的宿主机会话分页请求。')
  }
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  const router = options.transportRouter ?? defaultHostSessionTransportRouter
  const canUseTypedRpc = Boolean(options.harnessId?.trim() && options.nativeSessionId?.trim())
  const controller = page ? new AbortController() : null
  let timeout: ReturnType<typeof setTimeout> | undefined
  let abortListener: (() => void) | undefined
  const cancelled = controller ? new Promise<never>((_resolve, reject) => {
    abortListener = () => { controller.abort(); reject(new DOMException('Aborted', 'AbortError')) }
    if (options.signal?.aborted) abortListener()
    else options.signal?.addEventListener('abort', abortListener, { once: true })
    timeout = setTimeout(() => {
      controller.abort()
      reject(new Error('读取宿主机消息超时，请稍后重试。'))
    }, HOST_SESSION_PAGE_TIMEOUT_MS)
  }) : null
  const request = router.request(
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
        after: page ? undefined : afterCursor,
        ...(page ? { page: page.mode, cursor: page.mode === 'latest' ? undefined : page.cursor } : {}),
        limit: normalizedLimit !== undefined ? String(normalizedLimit) : undefined,
      },
      ...(canUseTypedRpc
        ? {
            op: 'read_messages' as const,
            payload: {
              harnessId: options.harnessId!.trim(),
              nativeSessionId: options.nativeSessionId!.trim(),
              ...(page ? { page } : afterCursor ? { afterCursor } : {}),
              ...(normalizedLimit !== undefined ? { limit: normalizedLimit } : {}),
            },
          }
        : {}),
      signal: controller?.signal ?? options.signal,
    },
  )
  let result: Awaited<typeof request>
  try {
    result = await (cancelled ? Promise.race([request, cancelled]) : request)
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
    if (abortListener) options.signal?.removeEventListener('abort', abortListener)
  }
  const { response, mode, transportId: routerTransportId } = result
  options.onTransportMode?.(mode)
  const payload = response.body && typeof response.body === 'object' && !Array.isArray(response.body)
    ? response.body as Record<string, unknown>
    : null
  const code = typeof payload?.error === 'string' ? payload.error
    : payload?.error && typeof payload.error === 'object' && 'code' in payload.error && typeof payload.error.code === 'string'
      ? payload.error.code : typeof payload?.code === 'string' ? payload.code : undefined
  if (page && code === 'unsupported_pagination') throw new HostSessionPaginationUnsupportedError()
  if (page && code && ['invalid_request', 'cursor_invalid', 'history_unavailable', 'scan_limit_exceeded'].includes(code)) {
    const message = typeof payload?.message === 'string' ? payload.message : `读取宿主机历史失败（${code}）。`
    throw new HostSessionHistoryPageError(code, message)
  }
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


  const rawPageInfo = payload?.pageInfo
  let pageInfo: HostSessionPageInfo | undefined
  if (page) {
    if (!rawPageInfo || typeof rawPageInfo !== 'object' || Array.isArray(rawPageInfo)) {
      throw new HostSessionPaginationUnsupportedError(messages)
    }
    const info = rawPageInfo as Record<string, unknown>
    const cursorValid = (value: unknown) => value === null || (typeof value === 'string' && value.trim().length > 0)
    if (info.version !== 1 || !cursorValid(info.oldestCursor) || !cursorValid(info.newestCursor)
      || typeof info.hasOlder !== 'boolean' || typeof info.hasNewer !== 'boolean'
      || (info.uncertainMirrors !== undefined && typeof info.uncertainMirrors !== 'boolean')) {
      throw new HostSessionPaginationUnsupportedError(messages)
    }
    if ((page.mode !== 'after' && info.hasOlder && !info.oldestCursor) || (info.hasNewer && !info.newestCursor)
      || (messages.length > 0 && (!info.oldestCursor || !info.newestCursor))) {
      throw new HostSessionHistoryPageError('history_invalid_response', '宿主机分页响应不完整，请稍后重试。')
    }
    pageInfo = info as unknown as HostSessionPageInfo
  }

  if (page) {
    if (normalizedLimit !== undefined && messages.length > normalizedLimit) {
      throw new HostSessionHistoryPageError('history_invalid_response', '宿主机返回的分页超过请求上限。')
    }
    const seen = new Map<string, HostSessionMessageRecord>()
    for (const message of messages) {
      const previous = seen.get(message.key)
      if (previous && (previous.role !== message.role || previous.content !== message.content
        || previous.createdAt !== message.createdAt || previous.senderName !== message.senderName)) {
        throw new HostSessionHistoryPageError('history_invalid_response', '宿主机返回了冲突的消息标识，请稍后重试。')
      }
      seen.set(message.key, message)
    }
  }



  return {
    sessionKey: typeof payload?.sessionKey === 'string' ? payload.sessionKey : sessionKey,
    harnessId: typeof payload?.harnessId === 'string' ? payload.harnessId : '',
    harnessName: typeof payload?.harnessName === 'string' ? payload.harnessName : '',
    nativeSessionId: typeof payload?.nativeSessionId === 'string' ? payload.nativeSessionId : '',
    deviceId: typeof payload?.deviceId === 'string' ? payload.deviceId : '',
    messages,
    nextCursor: typeof payload?.nextCursor === 'string' && payload.nextCursor.trim() ? payload.nextCursor.trim() : null,
    hasMore: payload?.hasMore === true,
    ...(pageInfo ? { pageInfo } : {}),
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
  const deviceId = typeof protocol?.deviceId === 'string' ? protocol.deviceId.trim() : ''
  return {
    ...(sessionKey ? { sessionKey } : {}),
    ...(harnessId && deviceId && nativeSessionId ? { pairKey: JSON.stringify([harnessId, deviceId, nativeSessionId]) } : {}),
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
        ...(entry.superagent ? { superagent: entry.superagent } : {}),
        status: entry.status,
        sessionStatus: entry.sessionStatus ?? entry.status,
        resumable: entry.resumable,
        ...(entry.canContinueWhileActive !== undefined ? { canContinueWhileActive: entry.canContinueWhileActive } : {}),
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
 * `sessionKey`, `thread.id`, or `(harnessId, deviceId, nativeSessionId)` so nothing
 * duplicates or disappears while enriching matched rows with `deviceOnline`.
 */
export function mergeHostSessionCatalogWithThreads(
  catalogEntries: readonly HostSessionCatalogEntry[],
  podThreads: readonly ThreadRow[],
  chatId?: string | null,
): ThreadRow[] {
  if (catalogEntries.length === 0) return [...podThreads]

  const result = [...podThreads]
  const blockedIndexes = new Set<number>()
  const blockedKeys = new Set<string>()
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
    if (blockedKeys.has(entry.sessionKey)) continue
    const pairKey = entry.harnessId && entry.deviceId && entry.nativeSessionId
      ? JSON.stringify([entry.harnessId.trim().toLowerCase(), entry.deviceId.trim(), entry.nativeSessionId.trim()])
      : null
    const existingIndex = indexBySessionKey.get(entry.sessionKey)
      ?? (pairKey ? indexByPair.get(pairKey) : undefined)

    if (existingIndex !== undefined) {
      const existing = result[existingIndex]
      const identity = readHostHarnessRecord(existing.metadata)
      const conflict = (key: 'harnessId' | 'deviceId' | 'nativeSessionId') => {
        const value = identity?.[key]
        return typeof value === 'string' && value.trim().length > 0 && value.trim() !== entry[key]?.trim()
      }
      if (conflict('harnessId') || conflict('deviceId') || conflict('nativeSessionId')) {
        blockedIndexes.add(existingIndex)
        blockedKeys.add(entry.sessionKey)
        continue
      }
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

  return result.filter((_, index) => !blockedIndexes.has(index))
}
