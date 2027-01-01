/**
 * Pod-native SuperAgent promotion storage layer backed strictly by
 * `drizzle-solid` and `@undefineds.co/models` (`superAgentBindingResource` at
 * `/.data/superagents/{key}.ttl`), per `undefinedsco/xpod#562` (`docs/pod-or-api.md`).
 *
 * ZERO calls to `/api/host-sessions/superagents`, `/promote`, or `/demote`.
 * Local host alignment is performed asynchronously by `xpod worker`, which
 * subscribes to `/.data/superagents/` and writes back `alignmentStatus`
 * (`pending` -> `aligned` | `queued` | `failed`).
 */

import type { Session } from '@inrupt/solid-client-authn-browser'
import {
  SuperAgentAlignmentStatus,
  SuperAgentBindingRole,
  SuperAgentBindingStatus,
  superAgentBindingResource,
  superAgentBindingResourceId,
  type SolidDatabase,
  type SuperAgentAlignmentStatusValue,
  type SuperAgentBindingInsert,
  type SuperAgentBindingRow,
} from '@undefineds.co/models'
import {
  normalizePodRootUri,
  parseLdpContainsFromTurtle,
} from '../services/chatkit-local/pod-afs-client'
import type { HostSessionSuperAgentState } from './host-session-api'

export const SUPERAGENT_BINDING_POLL_INTERVAL_MS = 4_000
export const MAX_ROADMAP_DISCOVERY_CONTAINERS = 25
export const DEFAULT_FORK_PROMOTE_PROMPT =
  '已从此会话 Fork 出新分支，准备晋升为 Pod 权威对齐的 SuperAgent。请确认当前上下文并待命。'

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u

function hasTraversalSegment(value: string): boolean {
  const parts = value.split('/')
  return parts.some((segment) => segment === '..')
}

function toIsoString(value: unknown): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString()
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : undefined
  }
  return undefined
}

function omitNullish<T extends Record<string, unknown>>(record: T): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (value !== null && value !== undefined) {
      result[key] = value
    }
  }
  return result
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown }; message?: unknown }
  if (candidate.status === 404 || candidate.statusCode === 404 || candidate.response?.status === 404) {
    return true
  }
  if (typeof candidate.message === 'string' && /\b404\b|not\s*found/iu.test(candidate.message)) {
    return true
  }
  return false
}

function normalizeGatewayOrigin(gatewayOrigin: string): string {
  return gatewayOrigin.trim().replace(/\/+$/u, '')
}

function extractRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readNonEmptyString(record: Record<string, unknown> | null, keys: readonly string[]): string | undefined {
  if (!record) return undefined
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed.length > 0) return trimmed
    }
  }
  return undefined
}

/**
 * Validates that a user-selected or user-entered `roadmapUrl` (or Pod-relative
 * path such as `projects/my-app/ROADMAP.md`) stays strictly same-origin inside
 * the user's Pod root, rejecting traversal, backslashes, query/hash, non-HTTP
 * schemes, cross-origin URLs, and control characters.
 */
export function validatePodRoadmapUrl(input: string | null | undefined, podBaseUrl: string | null | undefined): string | null {
  if (typeof input !== 'string') return null
  if (CONTROL_CHAR_RE.test(input) || input.includes('\\')) return null
  const raw = input.trim()
  if (!raw) return null
  if (raw.includes('?') || raw.includes('#')) return null

  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  if (CONTROL_CHAR_RE.test(decoded) || decoded.includes('\\')) return null
  if (hasTraversalSegment(raw) || hasTraversalSegment(decoded)) return null

  const normalizedRoot = normalizePodRootUri(podBaseUrl)
  if (!normalizedRoot) return null

  let rootUrl: URL
  let resolved: URL
  try {
    rootUrl = new URL(normalizedRoot)
    if (SCHEME_RE.test(raw)) {
      resolved = new URL(raw)
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
        return null
      }
    } else if (raw.startsWith('//')) {
      return null
    } else {
      resolved = new URL(raw.replace(/^\/+/u, ''), normalizedRoot)
    }
  } catch {
    return null
  }

  if (resolved.username || resolved.password) return null
  if (resolved.origin !== rootUrl.origin) return null
  if (resolved.search || resolved.hash) return null
  if (!resolved.pathname.startsWith(rootUrl.pathname)) return null
  if (resolved.pathname === rootUrl.pathname) return null

  const href = resolved.toString()
  if (!href.startsWith(normalizedRoot)) return null
  return href
}

/**
 * Formats a validated same-origin Pod URL as a concise Pod-relative display path.
 */
export function formatPodRelativeRoadmapPath(roadmapUrl: string, podBaseUrl: string | null | undefined): string {
  const normalizedRoot = normalizePodRootUri(podBaseUrl)
  if (normalizedRoot && roadmapUrl.startsWith(normalizedRoot)) {
    return roadmapUrl.slice(normalizedRoot.length)
  }
  return roadmapUrl
}

async function checkPodResourceExists(
  authFetch: typeof fetch,
  url: string,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const headResponse = await authFetch(url, {
      method: 'HEAD',
      ...(signal ? { signal } : {}),
    })
    if (headResponse.ok) return true
    if (headResponse.status !== 405 && headResponse.status !== 501) return false

    const getResponse = await authFetch(url, {
      method: 'GET',
      headers: { Accept: 'text/markdown, text/plain' },
      ...(signal ? { signal } : {}),
    })
    const exists = getResponse.ok
    await getResponse.body?.cancel?.().catch(() => undefined)
    return exists
  } catch {
    return false
  }
}

/**
 * Discovers real `projects/*\/ROADMAP.md` (and direct `projects/ROADMAP.md` if
 * present) files inside the user's Pod via authenticated LDP container listing.
 * Never hardcodes project names such as `projects/linx-pod/ROADMAP.md`.
 */
export async function discoverPodRoadmapUrls(
  podBaseUrl: string,
  authFetch: typeof fetch,
  options: { signal?: AbortSignal; maxContainers?: number } = {},
): Promise<string[]> {
  const normalizedRoot = normalizePodRootUri(podBaseUrl)
  if (!normalizedRoot) return []

  const projectsUrl = new URL('projects/', normalizedRoot).toString()
  let response: Response
  try {
    response = await authFetch(projectsUrl, {
      method: 'GET',
      headers: { Accept: 'text/turtle' },
      ...(options.signal ? { signal: options.signal } : {}),
    })
  } catch {
    return []
  }

  if (!response.ok) return []

  let turtle: string
  try {
    turtle = await response.text()
  } catch {
    return []
  }

  const children = parseLdpContainsFromTurtle(turtle, projectsUrl)
  const discovered = new Set<string>()
  const containerCandidates: string[] = []

  for (const childUri of children) {
    const validatedChild = validatePodRoadmapUrl(childUri, normalizedRoot)
    if (!validatedChild || !validatedChild.startsWith(projectsUrl) || validatedChild === projectsUrl) continue
    if (validatedChild.endsWith('/')) {
      containerCandidates.push(validatedChild)
      continue
    }
    if (validatedChild === `${projectsUrl}ROADMAP.md`) {
      discovered.add(validatedChild)
    }
  }

  const maxContainers = Math.max(1, Math.floor(options.maxContainers ?? MAX_ROADMAP_DISCOVERY_CONTAINERS))
  const boundedContainers = containerCandidates.slice(0, maxContainers)

  await Promise.all(
    boundedContainers.map(async (containerUrl) => {
      const candidate = `${containerUrl}ROADMAP.md`
      const validated = validatePodRoadmapUrl(candidate, normalizedRoot)
      if (!validated) return
      const exists = await checkPodResourceExists(authFetch, validated, options.signal)
      if (exists) discovered.add(validated)
    }),
  )

  return [...discovered].sort()
}

function normalizeAlignmentStatus(raw: unknown): SuperAgentAlignmentStatusValue {
  if (
    raw === SuperAgentAlignmentStatus.ALIGNED
    || raw === SuperAgentAlignmentStatus.QUEUED
    || raw === SuperAgentAlignmentStatus.FAILED
    || raw === SuperAgentAlignmentStatus.PENDING
  ) {
    return raw
  }
  return SuperAgentAlignmentStatus.PENDING
}

/**
 * Converts a `drizzle-solid` `superAgentBindingResource` row to the UI state
 * shape used across `ChatHeader` and `HostSessionControlBar`.
 */
export function superAgentBindingRowToState(row: Partial<SuperAgentBindingRow>): HostSessionSuperAgentState | null {
  const status = row.status === SuperAgentBindingStatus.DEMOTED
    ? SuperAgentBindingStatus.DEMOTED
    : row.status === SuperAgentBindingStatus.PROMOTED
      ? SuperAgentBindingStatus.PROMOTED
      : null
  if (!status) return null

  const promotedAt = toIsoString(row.promotedAt)
  const lastAlignedAt = toIsoString(row.lastAlignedAt)
  const demotedAt = toIsoString(row.demotedAt)
  const createdAt = toIsoString(row.createdAt)
  const updatedAt = toIsoString(row.updatedAt)

  return {
    ...(typeof row.id === 'string' && row.id.trim() ? { resourceId: row.id.trim() } : {}),
    ...(typeof row.sessionKey === 'string' && row.sessionKey.trim() ? { sessionKey: row.sessionKey.trim() } : {}),
    ...(typeof row.harnessId === 'string' && row.harnessId.trim() ? { harnessId: row.harnessId.trim() } : {}),
    ...(typeof row.deviceId === 'string' && row.deviceId.trim() ? { deviceId: row.deviceId.trim() } : {}),
    ...(typeof row.nativeSessionId === 'string' && row.nativeSessionId.trim() ? { nativeSessionId: row.nativeSessionId.trim() } : {}),
    ...(typeof row.title === 'string' && row.title.trim() ? { title: row.title.trim() } : {}),
    ...(typeof row.cwd === 'string' && row.cwd.trim() ? { cwd: row.cwd.trim() } : {}),
    ...(row.role === SuperAgentBindingRole.SUPERAGENT ? { role: SuperAgentBindingRole.SUPERAGENT } : {}),
    status,
    alignmentStatus: normalizeAlignmentStatus(row.alignmentStatus),
    ...(typeof row.authorityRoot === 'string' && row.authorityRoot.trim() ? { authorityRoot: row.authorityRoot.trim() } : {}),
    ...(typeof row.roadmapUrl === 'string' && row.roadmapUrl.trim() ? { roadmapUrl: row.roadmapUrl.trim() } : {}),
    ...(typeof row.agentsDocUrl === 'string' && row.agentsDocUrl.trim() ? { agentsDocUrl: row.agentsDocUrl.trim() } : {}),
    ...(typeof row.skillsChecksum === 'string' && row.skillsChecksum.trim() ? { skillsChecksum: row.skillsChecksum.trim() } : {}),
    ...(typeof row.alignmentError === 'string' && row.alignmentError.trim() ? { alignmentError: row.alignmentError.trim() } : {}),
    ...(promotedAt ? { promotedAt } : {}),
    ...(lastAlignedAt ? { lastAlignedAt } : {}),
    ...(demotedAt ? { demotedAt } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  }
}

/**
 * Lists all `superAgentBindingResource` records directly from the user's Pod
 * (`/.data/superagents/`) using `drizzle-solid`, keyed by `sessionKey`.
 */
export async function listSuperAgentBindings(
  db: SolidDatabase,
): Promise<Map<string, HostSessionSuperAgentState>> {
  const bySessionKey = new Map<string, HostSessionSuperAgentState>()
  let rows: SuperAgentBindingRow[]
  try {
    rows = await db.select().from(superAgentBindingResource).execute() as SuperAgentBindingRow[]
  } catch (error) {
    if (isNotFoundError(error)) return bySessionKey
    throw error
  }
  for (const row of rows ?? []) {
    const state = superAgentBindingRowToState(row)
    if (state?.sessionKey) {
      bySessionKey.set(state.sessionKey, state)
    }
  }
  return bySessionKey
}

/**
 * Reads a single `superAgentBindingResource` by exact deterministic resource ID.
 */
export async function findSuperAgentBindingBySessionKey(
  db: SolidDatabase,
  sessionKey: string,
): Promise<HostSessionSuperAgentState | null> {
  const resourceId = superAgentBindingResourceId(sessionKey)
  const row = await (db as any).findById(superAgentBindingResource, resourceId) as SuperAgentBindingRow | null
  return row ? superAgentBindingRowToState(row) : null
}

interface ForkContinueOutcome {
  ok: true
  sessionKey: string
  nativeSessionId: string
  harnessId?: string
  deviceId?: string
}

interface ForkContinuePending {
  ok: false
  queued: boolean
  message: string
}

async function forkHostSessionForPromotion(params: {
  gatewayOrigin: string
  session: Pick<Session, 'fetch'>
  podBaseUrl: string
  sessionKey: string
  prompt?: string
  waitMs?: number
}): Promise<ForkContinueOutcome | ForkContinuePending> {
  const url = `${normalizeGatewayOrigin(params.gatewayOrigin)}/api/host-sessions/${encodeURIComponent(params.sessionKey.trim())}/continue`
  const response = await params.session.fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Xpod-Pod-Url': params.podBaseUrl,
    },
    body: JSON.stringify({
      prompt: params.prompt?.trim() || DEFAULT_FORK_PROMOTE_PROMPT,
      mode: 'fork',
      ...(params.waitMs !== undefined ? { waitMs: params.waitMs } : {}),
    }),
  })

  let payload: Record<string, unknown> | null = null
  try {
    payload = extractRecord(await response.json())
  } catch {
    payload = null
  }

  if (response.status === 202) {
    const statusText = typeof payload?.status === 'string' ? payload.status : ''
    if (statusText === 'pending_handoff') {
      return {
        ok: false,
        queued: false,
        message: '宿主机尚未连接，无法立即 Fork 会话；未修改原会话绑定。',
      }
    }
    return {
      ok: false,
      queued: true,
      message: 'Fork 请求已排队，尚未生成新会话 ID，未修改原会话绑定。请等待 Fork 完成后在新会话中晋升。',
    }
  }

  if (!response.ok) {
    const errorMessage = readNonEmptyString(extractRecord(payload?.error), ['message', 'code'])
      ?? readNonEmptyString(payload, ['message', 'error'])
      ?? `HTTP ${response.status}`
    throw new Error(`Fork 会话失败（${errorMessage}），未修改原会话绑定。`)
  }

  if (payload?.queued === true || payload?.delivery === 'queued') {
    return {
      ok: false,
      queued: true,
      message: 'Fork 请求已排队，尚未生成新会话 ID，未修改原会话绑定。请等待 Fork 完成后在新会话中晋升。',
    }
  }

  const result = extractRecord(payload?.result)
  const newSessionKey = readNonEmptyString(result, ['sessionKey', 'forkedSessionKey', 'forkedThreadId'])
    ?? readNonEmptyString(payload, ['sessionKey', 'forkedSessionKey', 'forkedThreadId'])
  const newNativeSessionId = readNonEmptyString(result, ['nativeSessionId', 'forkedNativeSessionId'])
    ?? readNonEmptyString(payload, ['nativeSessionId', 'forkedNativeSessionId'])
    ?? newSessionKey
  const forkedHarnessId = readNonEmptyString(result, ['harnessId'])
    ?? readNonEmptyString(payload, ['harnessId'])
  const forkedDeviceId = readNonEmptyString(result, ['deviceId'])
    ?? readNonEmptyString(payload, ['deviceId'])

  if (!newSessionKey || newSessionKey === params.sessionKey.trim()) {
    return {
      ok: false,
      queued: false,
      message: 'Fork 未返回独立的新会话 ID，已取消写入以免修改原会话绑定。',
    }
  }

  return {
    ok: true,
    sessionKey: newSessionKey,
    nativeSessionId: newNativeSessionId!,
    ...(forkedHarnessId ? { harnessId: forkedHarnessId } : {}),
    ...(forkedDeviceId ? { deviceId: forkedDeviceId } : {}),
  }
}

export interface PromoteSuperAgentBindingParams {
  db: SolidDatabase
  ownerWebId: string
  podBaseUrl: string
  sessionKey: string
  harnessId: string
  deviceId: string
  nativeSessionId: string
  resumable: boolean
  title?: string | null
  cwd?: string | null
  roadmapUrl?: string | null
  mode?: 'in-place' | 'fork'
  fork?: {
    gatewayOrigin: string
    session: Pick<Session, 'fetch'>
    prompt?: string
    waitMs?: number
  }
  now?: Date
}

export type PromoteSuperAgentBindingResult =
  | {
      ok: true
      binding: HostSessionSuperAgentState
      targetSessionKey: string
      forkedFromSessionKey?: string
      updatedExisting: boolean
    }
  | {
      ok: false
      queued: boolean
      message: string
    }

/**
 * Promotes or re-aligns a host harness session by writing
 * `superAgentBindingResource` directly to the user's Pod via `drizzle-solid`
 * exact-ID operations (`findById` + `updateById`, or `insert` omitting null /
 * undefined optional fields).
 *
 * When `mode === 'fork'`, first creates a forked session via existing
 * `POST /api/host-sessions/:key/continue` (`mode: 'fork'`) and writes the
 * binding strictly for the **new forked session** — never touching the original.
 */
export async function promoteSuperAgentBinding(
  params: PromoteSuperAgentBindingParams,
): Promise<PromoteSuperAgentBindingResult> {
  const mode = params.mode ?? 'in-place'
  const originalSessionKey = params.sessionKey.trim()
  if (!originalSessionKey) {
    throw new Error('缺少会话标识（sessionKey），无法晋升。')
  }
  if (mode !== 'fork' && !params.resumable) {
    throw new Error('当前会话仅支持只读，无法原地晋升为 SuperAgent。')
  }

  const normalizedPodRoot = normalizePodRootUri(params.podBaseUrl)
  if (!normalizedPodRoot) {
    throw new Error('未能解析有效的 Pod 根地址。')
  }

  const trimmedRoadmapInput = typeof params.roadmapUrl === 'string' ? params.roadmapUrl.trim() : ''
  let validatedRoadmapUrl: string | undefined
  if (trimmedRoadmapInput) {
    const validated = validatePodRoadmapUrl(trimmedRoadmapInput, normalizedPodRoot)
    if (!validated) {
      throw new Error('ROADMAP 路径无效：必须位于当前 Pod 同源根路径内，且不能包含越级路径或控制字符。')
    }
    validatedRoadmapUrl = validated
  }

  let targetSessionKey = originalSessionKey
  let targetNativeSessionId = params.nativeSessionId.trim() || originalSessionKey
  let targetHarnessId = params.harnessId.trim() || 'unknown'
  let targetDeviceId = params.deviceId.trim() || 'unknown'

  if (mode === 'fork') {
    if (!params.fork?.gatewayOrigin || !params.fork?.session) {
      throw new Error('缺少网关地址或登录会话，无法 Fork 后晋升。')
    }
    const forkResult = await forkHostSessionForPromotion({
      gatewayOrigin: params.fork.gatewayOrigin,
      session: params.fork.session,
      podBaseUrl: normalizedPodRoot,
      sessionKey: originalSessionKey,
      prompt: params.fork.prompt,
      waitMs: params.fork.waitMs,
    })
    if (!forkResult.ok) {
      return forkResult
    }
    targetSessionKey = forkResult.sessionKey
    targetNativeSessionId = forkResult.nativeSessionId
    if (forkResult.harnessId) targetHarnessId = forkResult.harnessId
    if (forkResult.deviceId) targetDeviceId = forkResult.deviceId
  }

  const now = params.now ?? new Date()
  const resourceId = superAgentBindingResourceId(targetSessionKey)
  const title = typeof params.title === 'string' && params.title.trim() ? params.title.trim() : undefined
  const cwd = typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd.trim() : undefined

  const existing = await (params.db as any).findById(
    superAgentBindingResource,
    resourceId,
  ) as SuperAgentBindingRow | null

  if (existing) {
    const shouldClearRoadmap = !validatedRoadmapUrl && existing.roadmapUrl !== undefined && existing.roadmapUrl !== null
    const shouldClearAlignmentError = existing.alignmentError !== undefined && existing.alignmentError !== null
    const updatePayload: Record<string, unknown> = {
      ...omitNullish({
        owner: params.ownerWebId,
        sessionKey: targetSessionKey,
        harnessId: targetHarnessId,
        deviceId: targetDeviceId,
        nativeSessionId: targetNativeSessionId,
        title,
        cwd,
        role: SuperAgentBindingRole.SUPERAGENT,
        status: SuperAgentBindingStatus.PROMOTED,
        authorityRoot: normalizedPodRoot,
        roadmapUrl: validatedRoadmapUrl,
        alignmentStatus: SuperAgentAlignmentStatus.PENDING,
        updatedAt: now,
      }),
      ...(shouldClearRoadmap ? { roadmapUrl: null } : {}),
      ...(shouldClearAlignmentError ? { alignmentError: null } : {}),
    }
    await (params.db as any).updateById(superAgentBindingResource, resourceId, updatePayload)
    const nextRow: Partial<SuperAgentBindingRow> = {
      ...existing,
      ...updatePayload,
      id: existing.id || resourceId,
    }
    if (shouldClearRoadmap) delete nextRow.roadmapUrl
    if (shouldClearAlignmentError) delete nextRow.alignmentError
    const binding = superAgentBindingRowToState(nextRow)!
    return {
      ok: true,
      binding,
      targetSessionKey,
      ...(mode === 'fork' ? { forkedFromSessionKey: originalSessionKey } : {}),
      updatedExisting: true,
    }
  }

  const insertPayload = omitNullish({
    id: resourceId,
    owner: params.ownerWebId,
    sessionKey: targetSessionKey,
    harnessId: targetHarnessId,
    deviceId: targetDeviceId,
    nativeSessionId: targetNativeSessionId,
    title,
    cwd,
    role: SuperAgentBindingRole.SUPERAGENT,
    status: SuperAgentBindingStatus.PROMOTED,
    authorityRoot: normalizedPodRoot,
    roadmapUrl: validatedRoadmapUrl,
    alignmentStatus: SuperAgentAlignmentStatus.PENDING,
    promotedAt: now,
    createdAt: now,
    updatedAt: now,
  })
  await params.db
    .insert(superAgentBindingResource)
    .values(insertPayload as SuperAgentBindingInsert)
    .execute()

  const binding = superAgentBindingRowToState(insertPayload as Partial<SuperAgentBindingRow>)!
  return {
    ok: true,
    binding,
    targetSessionKey,
    ...(mode === 'fork' ? { forkedFromSessionKey: originalSessionKey } : {}),
    updatedExisting: false,
  }
}

/**
 * Demotes a promoted host harness session directly in the user's Pod via
 * `drizzle-solid` exact-ID `findById` + `updateById`.
 */
export async function demoteSuperAgentBinding(params: {
  db: SolidDatabase
  sessionKey: string
  now?: Date
}): Promise<HostSessionSuperAgentState> {
  const sessionKey = params.sessionKey.trim()
  if (!sessionKey) {
    throw new Error('缺少会话标识（sessionKey），无法取消晋升。')
  }
  const resourceId = superAgentBindingResourceId(sessionKey)
  const existing = await (params.db as any).findById(
    superAgentBindingResource,
    resourceId,
  ) as SuperAgentBindingRow | null
  if (!existing) {
    throw new Error('未找到对应的 SuperAgent 绑定记录。')
  }

  const now = params.now ?? new Date()
  const shouldClearAlignmentError = existing.alignmentError !== undefined && existing.alignmentError !== null
  const updatePayload: Record<string, unknown> = {
    status: SuperAgentBindingStatus.DEMOTED,
    alignmentStatus: SuperAgentAlignmentStatus.PENDING,
    demotedAt: now,
    updatedAt: now,
    ...(shouldClearAlignmentError ? { alignmentError: null } : {}),
  }
  await (params.db as any).updateById(superAgentBindingResource, resourceId, updatePayload)

  const nextRow: Partial<SuperAgentBindingRow> = {
    ...existing,
    ...updatePayload,
    id: existing.id || resourceId,
  }
  if (shouldClearAlignmentError) delete nextRow.alignmentError
  return superAgentBindingRowToState(nextRow)!
}
