import {
  createMatrixInterfaceFetch,
  type MatrixInterfaceAccess,
} from '@/lib/matrix/pod-interface-access'
import { LINQ_OFFICIAL_ISSUER } from '@/modules/login/constants'

export type InviteJoinMode = 'auto_grant' | 'owner_approval'

export type InviteStatus = 'active' | 'expired' | 'revoked' | 'exhausted'

export type InviteRedeemStatus = 'joined' | 'pending_acl'

export interface InviteStorageBinding {
  storageBinding: string
  roomContainer: string
  chatIri: string
  threadIri: string
}

export interface CreateRoomInviteInput {
  roomName?: string
  joinMode?: InviteJoinMode
  storageBinding?: string | null
  roomContainer?: string | null
  chatIri?: string | null
  threadIri?: string | null
  allowSuperAgentJoin?: boolean
  expiresInSeconds?: number
  maxUses?: number
}

export interface RoomInviteRecord {
  inviteId: string
  roomId: string
  token: string
  joinMode: InviteJoinMode
  allowSuperAgentJoin: boolean
  expiresAt: string | null
  maxUses: number | null
  usedCount: number
  status: InviteStatus
  createdAt: string | null
  storageBinding: string | null
  roomContainer: string | null
  chatIri: string | null
  threadIri: string | null
}

export interface PublicInvitePreview {
  token: string
  roomId: string
  roomName: string
  inviterName: string | null
  memberCount: number
  superAgentCount: number
  joinMode: InviteJoinMode
  allowSuperAgentJoin: boolean
  status: InviteStatus
  expiresAt: string | null
  maxUses: number | null
  usedCount: number
  remainingUses: number | null
  issuerOrigin: string
  storageBinding: string | null
  roomContainer: string | null
  chatIri: string | null
  threadIri: string | null
}

export interface RedeemInviteSuperAgentInput {
  kind: 'superagent'
  agentUri: string
  displayName?: string
}

export interface RedeemInviteInput {
  bringSuperAgent?: RedeemInviteSuperAgentInput | null
}

export interface RedeemInviteResult {
  status: InviteRedeemStatus
  roomId: string
  roomName: string | null
  storageBinding: string | null
  roomContainer: string | null
  chatIri: string | null
  threadIri: string | null
  message: string | null
}

export class MatrixInviteApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'MatrixInviteApiError'
    this.status = status
    this.code = code
  }
}

export const LINX_RELEASES_LATEST_URL = 'https://github.com/undefinedsco/LinX/releases/latest'
export const INVITE_EXPIRY_OPTIONS = [
  { label: '1小时', seconds: 3600 },
  { label: '24小时', seconds: 86400 },
  { label: '7天', seconds: 7 * 86400 },
  { label: '30天', seconds: 30 * 86400 },
] as const

export const INVITE_MAX_USES_OPTIONS = [1, 5, 20] as const

const INVITE_JOIN_BANNER_KEY = 'linx:invite-join-banner:v1'

/**
 * Validates an invite issuer origin.
 * Only allows `https://` origins or loopback `http://localhost` / `http://127.0.0.1` origins.
 * Rejects embedded credentials, control characters, and non-HTTPS remote origins.
 */
export function validateInviteIssuerOrigin(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }

  if (url.username || url.password) return null

  const hostname = url.hostname.toLowerCase()
  const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1'
  if (url.protocol === 'https:') {
    return url.origin
  }
  if (url.protocol === 'http:' && isLoopback) {
    return url.origin
  }
  return null
}

/**
 * Validates a room invite token (non-empty, URL-safe, no slashes or control chars).
 */
export function normalizeInviteToken(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 256) return null
  if (/[\s/?#\\]/.test(trimmed) || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  return trimmed
}

export function resolveDefaultInviteIssuerOrigin(): string {
  return validateInviteIssuerOrigin(LINQ_OFFICIAL_ISSUER) ?? 'https://id.undefineds.co'
}

export function resolveLinxWebOrigin(): string {
  if (typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null') {
    return window.location.origin
  }
  return 'https://linx.undefineds.co'
}

export function buildInviteLinkUrl(params: {
  token: string
  issuerOrigin: string
  linxOrigin?: string
}): string {
  const token = normalizeInviteToken(params.token)
  if (!token) {
    throw new Error('邀请令牌无效，无法生成链接。')
  }
  const issuer = validateInviteIssuerOrigin(params.issuerOrigin)
  if (!issuer) {
    throw new Error('邀请服务地址不安全，仅支持 HTTPS 或本机回环地址。')
  }
  const baseOrigin = (params.linxOrigin ?? resolveLinxWebOrigin()).replace(/\/+$/, '')
  return `${baseOrigin}/invite/${encodeURIComponent(token)}?issuer=${encodeURIComponent(issuer)}`
}

export function buildInviteRegisterUrl(params: {
  issuerOrigin: string
  returnToUrl: string
}): string {
  const issuer = validateInviteIssuerOrigin(params.issuerOrigin)
  if (!issuer) {
    throw new Error('邀请服务地址不安全，仅支持 HTTPS 或本机回环地址。')
  }
  return `${issuer}/.account/login/password/register/?returnTo=${encodeURIComponent(params.returnToUrl)}`
}

/** Session-scoped flag for showing a dismissible one-time LinX download/PWA banner after joining via invite. */
export function markInviteJoinBannerPending(chatId: string): void {
  if (typeof window === 'undefined' || !chatId.trim()) return
  try {
    window.sessionStorage.setItem(INVITE_JOIN_BANNER_KEY, chatId)
  } catch {
    // Best-effort UX hint.
  }
}

export function isInviteJoinBannerPending(chatId: string | null | undefined): boolean {
  if (typeof window === 'undefined' || !chatId) return false
  try {
    return window.sessionStorage.getItem(INVITE_JOIN_BANNER_KEY) === chatId
  } catch {
    return false
  }
}

export function dismissInviteJoinBanner(chatId?: string | null): void {
  if (typeof window === 'undefined') return
  try {
    if (!chatId || window.sessionStorage.getItem(INVITE_JOIN_BANNER_KEY) === chatId) {
      window.sessionStorage.removeItem(INVITE_JOIN_BANNER_KEY)
    }
  } catch {
    // Best-effort UX hint.
  }
}

function requireValidatedOrigin(raw: string): string {
  const origin = validateInviteIssuerOrigin(raw)
  if (!origin) {
    throw new MatrixInviteApiError('无效或不安全的服务地址，仅支持 HTTPS 或本机回环地址。', 400, 'invalid_issuer')
  }
  return origin
}

function requireToken(raw: string): string {
  const token = normalizeInviteToken(raw)
  if (!token) {
    throw new MatrixInviteApiError('邀请链接格式无效。', 400, 'invalid_token')
  }
  return token
}

function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function readOptionalTimestamp(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) {
    return value.trim()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString()
  }
  return null
}

function readOptionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function readJoinMode(value: unknown): InviteJoinMode {
  return value === 'owner_approval' ? 'owner_approval' : 'auto_grant'
}

function readInviteStatus(value: unknown, fallback: {
  expiresAt: string | null
  maxUses: number | null
  usedCount: number
}): InviteStatus {
  if (value === 'active' || value === 'expired' || value === 'revoked' || value === 'exhausted') {
    return value
  }
  if (fallback.expiresAt) {
    const exp = Date.parse(fallback.expiresAt)
    if (Number.isFinite(exp) && exp <= Date.now()) return 'expired'
  }
  if (fallback.maxUses !== null && fallback.usedCount >= fallback.maxUses) {
    return 'exhausted'
  }
  return 'active'
}

function extractBindingFields(record: Record<string, unknown>): {
  storageBinding: string | null
  roomContainer: string | null
  chatIri: string | null
  threadIri: string | null
} {
  const nested = record.storageBinding && typeof record.storageBinding === 'object' && !Array.isArray(record.storageBinding)
    ? record.storageBinding as Record<string, unknown>
    : null
  return {
    storageBinding: nested
      ? readOptionalString(nested.storageBinding ?? nested.storage ?? nested.podUrl)
      : readOptionalString(record.storageBinding ?? record.storage),
    roomContainer: readOptionalString(nested?.roomContainer ?? record.roomContainer ?? record.room_container),
    chatIri: readOptionalString(nested?.chatIri ?? record.chatIri ?? record.chat_iri ?? record.chat),
    threadIri: readOptionalString(nested?.threadIri ?? record.threadIri ?? record.thread_iri ?? record.thread),
  }
}

function parseRoomInviteRecord(raw: unknown, fallbackRoomId: string): RoomInviteRecord {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const expiresAt = readOptionalTimestamp(record.expiresAt ?? record.expires_at)
  const maxUses = readOptionalNumber(record.maxUses ?? record.max_uses)
  const usedCount = readOptionalNumber(record.usesCount ?? record.usedCount ?? record.used_count) ?? 0
  const binding = extractBindingFields(record)
  return {
    inviteId: readOptionalString(record.inviteId ?? record.invite_id ?? record.id) ?? '',
    roomId: readOptionalString(record.roomId ?? record.room_id) ?? fallbackRoomId,
    token: readOptionalString(record.token) ?? '',
    joinMode: readJoinMode(record.joinMode ?? record.join_mode),
    allowSuperAgentJoin: Boolean(record.allowSuperAgentJoin ?? record.allow_super_agent_join ?? false),
    expiresAt,
    maxUses,
    usedCount,
    status: readInviteStatus(record.status, { expiresAt, maxUses, usedCount }),
    createdAt: readOptionalTimestamp(record.createdAt ?? record.created_at),
    ...binding,
  }
}

function parsePublicInvitePreview(raw: unknown, token: string, issuerOrigin: string): PublicInvitePreview {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const expiresAt = readOptionalTimestamp(record.expiresAt ?? record.expires_at)
  const maxUses = readOptionalNumber(record.maxUses ?? record.max_uses)
  const usedCount = readOptionalNumber(record.usesCount ?? record.usedCount ?? record.used_count) ?? 0
  const remainingFromPayload = readOptionalNumber(record.remainingUses ?? record.remaining_uses)
  const remainingUses = remainingFromPayload !== null
    ? Math.max(0, remainingFromPayload)
    : maxUses !== null
      ? Math.max(0, maxUses - usedCount)
      : null
  const binding = extractBindingFields(record)
  return {
    token: readOptionalString(record.token) ?? token,
    roomId: readOptionalString(record.roomId ?? record.room_id) ?? '',
    roomName: readOptionalString(record.roomName ?? record.room_name ?? record.name) ?? '群聊',
    inviterName: readOptionalString(
      record.inviterDisplayName ?? record.inviterName ?? record.inviter_name ?? record.creatorDisplayName,
    ),
    memberCount: readOptionalNumber(record.memberCount ?? record.member_count) ?? 0,
    superAgentCount: readOptionalNumber(record.superAgentCount ?? record.super_agent_count) ?? 0,
    joinMode: readJoinMode(record.joinMode ?? record.join_mode),
    allowSuperAgentJoin: Boolean(record.allowSuperAgentJoin ?? record.allow_super_agent_join ?? false),
    status: readInviteStatus(record.status, { expiresAt, maxUses, usedCount }),
    expiresAt,
    maxUses,
    usedCount,
    remainingUses,
    issuerOrigin,
    ...binding,
  }
}

function parseRedeemResult(raw: unknown): RedeemInviteResult {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const status: InviteRedeemStatus = record.status === 'pending_acl' ? 'pending_acl' : 'joined'
  const binding = extractBindingFields(record)
  return {
    status,
    roomId: readOptionalString(record.roomId ?? record.room_id) ?? '',
    roomName: readOptionalString(record.roomName ?? record.room_name ?? record.name),
    ...binding,
    message: readOptionalString(record.message),
  }
}

async function readApiError(response: Response, fallbackMessage: string): Promise<MatrixInviteApiError> {
  const body = await response.json().catch(() => null) as { error?: unknown; message?: unknown; code?: unknown } | null
  const message = readOptionalString(body?.message ?? body?.error) ?? `${fallbackMessage}（HTTP ${response.status}）`
  const code = readOptionalString(body?.code) ?? undefined
  return new MatrixInviteApiError(message, response.status, code)
}

function resolveAuthenticatedFetch(params: {
  origin: string
  access?: MatrixInterfaceAccess | null
  sessionFetch?: typeof fetch
  fetchImpl?: typeof fetch
}): typeof fetch {
  const credential = params.access?.get()
  if (credential && credential.origin === params.origin) {
    return createMatrixInterfaceFetch({
      baseUrl: params.origin,
      credential,
      targetPodUrl: credential.podUrl,
      ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
    })
  }
  if (params.sessionFetch) {
    return params.sessionFetch
  }
  return params.fetchImpl ?? fetch
}

export async function ensureOwnerTaskCredentialGrant(params: {
  apiBaseUrl: string
  access: MatrixInterfaceAccess
  sessionFetch: typeof fetch
  fetchImpl?: typeof fetch
}): Promise<'already_active' | 'granted' | 'unsupported' | 'skipped'> {
  const origin = requireValidatedOrigin(params.apiBaseUrl)
  const transport = params.sessionFetch ?? params.fetchImpl ?? fetch

  const listResponse = await transport(`${origin}/api/ai/task-credentials`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
  })
  if (listResponse.status === 404 || listResponse.status === 501 || listResponse.status === 503) {
    return 'unsupported'
  }
  if (!listResponse.ok) {
    return 'skipped'
  }
  const listPayload = await listResponse.json().catch(() => null) as {
    data?: Array<{ status?: unknown }>
  } | null
  const hasActiveGrant = Array.isArray(listPayload?.data)
    && listPayload.data.some((entry) => entry && entry.status === 'active')
  if (hasActiveGrant) {
    return 'already_active'
  }

  const credential = params.access.get() ?? await params.access.authorize()
  if (!credential?.apiKey) {
    return 'skipped'
  }

  const grantResponse = await transport(`${origin}/api/ai/task-credentials`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ apiKey: credential.apiKey }),
  })
  if (grantResponse.status === 404 || grantResponse.status === 501 || grantResponse.status === 503) {
    return 'unsupported'
  }
  if (!grantResponse.ok) {
    throw await readApiError(grantResponse, '开通免审批授权失败')
  }
  return 'granted'
}

export async function createRoomInvite(params: {
  apiBaseUrl: string
  roomId: string
  input?: CreateRoomInviteInput
  access?: MatrixInterfaceAccess | null
  sessionFetch?: typeof fetch
  fetchImpl?: typeof fetch
}): Promise<RoomInviteRecord> {
  const origin = requireValidatedOrigin(params.apiBaseUrl)
  const roomId = params.roomId.trim()
  if (!roomId) {
    throw new MatrixInviteApiError('缺少群聊 ID。', 400, 'invalid_room_id')
  }
  const input = params.input ?? {}
  const body: Record<string, unknown> = {
    joinMode: input.joinMode ?? 'auto_grant',
    allowSuperAgentJoin: input.allowSuperAgentJoin ?? true,
    ...(input.roomName?.trim() ? { roomName: input.roomName.trim() } : {}),
    ...(typeof input.expiresInSeconds === 'number' ? { expiresInSeconds: input.expiresInSeconds } : {}),
    ...(typeof input.maxUses === 'number' ? { maxUses: input.maxUses } : {}),
    ...(input.storageBinding ? { storageBinding: input.storageBinding } : {}),
    ...(input.roomContainer ? { roomContainer: input.roomContainer } : {}),
    ...(input.chatIri ? { chatIri: input.chatIri } : {}),
    ...(input.threadIri ? { threadIri: input.threadIri } : {}),
  }
  const transport = resolveAuthenticatedFetch({
    origin,
    access: params.access,
    sessionFetch: params.sessionFetch,
    fetchImpl: params.fetchImpl,
  })
  const response = await transport(`${origin}/api/matrix/rooms/${encodeURIComponent(roomId)}/invites`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    throw await readApiError(response, '生成邀请链接失败')
  }
  const payload = await response.json().catch(() => null)
  return parseRoomInviteRecord(payload, roomId)
}

export async function listRoomInvites(params: {
  apiBaseUrl: string
  roomId: string
  access?: MatrixInterfaceAccess | null
  sessionFetch?: typeof fetch
  fetchImpl?: typeof fetch
}): Promise<RoomInviteRecord[]> {
  const origin = requireValidatedOrigin(params.apiBaseUrl)
  const roomId = params.roomId.trim()
  if (!roomId) {
    throw new MatrixInviteApiError('缺少群聊 ID。', 400, 'invalid_room_id')
  }
  const transport = resolveAuthenticatedFetch({
    origin,
    access: params.access,
    sessionFetch: params.sessionFetch,
    fetchImpl: params.fetchImpl,
  })
  const response = await transport(`${origin}/api/matrix/rooms/${encodeURIComponent(roomId)}/invites`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
  })
  if (!response.ok) {
    throw await readApiError(response, '读取邀请列表失败')
  }
  const payload = await response.json().catch(() => null) as { invites?: unknown; items?: unknown } | unknown[] | null
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.invites)
      ? payload.invites
      : Array.isArray(payload?.items)
        ? payload.items
        : []
  return list.map((item) => parseRoomInviteRecord(item, roomId))
}

export async function revokeRoomInvite(params: {
  apiBaseUrl: string
  roomId: string
  inviteId: string
  access?: MatrixInterfaceAccess | null
  sessionFetch?: typeof fetch
  fetchImpl?: typeof fetch
}): Promise<void> {
  const origin = requireValidatedOrigin(params.apiBaseUrl)
  const roomId = params.roomId.trim()
  const inviteId = params.inviteId.trim()
  if (!roomId || !inviteId) {
    throw new MatrixInviteApiError('缺少群聊 ID 或邀请 ID。', 400, 'invalid_input')
  }
  const transport = resolveAuthenticatedFetch({
    origin,
    access: params.access,
    sessionFetch: params.sessionFetch,
    fetchImpl: params.fetchImpl,
  })
  const response = await transport(
    `${origin}/api/matrix/rooms/${encodeURIComponent(roomId)}/invites/${encodeURIComponent(inviteId)}`,
    {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
      },
    },
  )
  if (!response.ok) {
    throw await readApiError(response, '撤销邀请链接失败')
  }
}

/** Public unauthenticated preview fetch. Never attaches credentials or cookies. */
export async function fetchPublicInvitePreview(params: {
  issuerOrigin: string
  token: string
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}): Promise<PublicInvitePreview> {
  const origin = requireValidatedOrigin(params.issuerOrigin)
  const token = requireToken(params.token)
  const transport = params.fetchImpl ?? fetch
  const response = await transport(`${origin}/api/matrix/invites/${encodeURIComponent(token)}`, {
    method: 'GET',
    credentials: 'omit',
    headers: {
      Accept: 'application/json',
    },
    ...(params.signal ? { signal: params.signal } : {}),
  })
  if (!response.ok) {
    throw await readApiError(response, '无法读取邀请信息')
  }
  const payload = await response.json().catch(() => null)
  return parsePublicInvitePreview(payload, token, origin)
}

export async function redeemRoomInvite(params: {
  issuerOrigin: string
  token: string
  input?: RedeemInviteInput
  access?: MatrixInterfaceAccess | null
  sessionFetch?: typeof fetch
  fetchImpl?: typeof fetch
}): Promise<RedeemInviteResult> {
  const origin = requireValidatedOrigin(params.issuerOrigin)
  const token = requireToken(params.token)
  const transport = resolveAuthenticatedFetch({
    origin,
    access: params.access,
    sessionFetch: params.sessionFetch,
    fetchImpl: params.fetchImpl,
  })
  const body: Record<string, unknown> = params.input?.bringSuperAgent
    ? { bringSuperAgent: params.input.bringSuperAgent }
    : {}
  const response = await transport(`${origin}/api/matrix/invites/${encodeURIComponent(token)}/redeem`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    throw await readApiError(response, '加入群聊失败')
  }
  const payload = await response.json().catch(() => null)
  return parseRedeemResult(payload)
}
