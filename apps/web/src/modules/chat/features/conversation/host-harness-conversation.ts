import type { Session } from '@inrupt/solid-client-authn-browser'
import type { StreamingReq, ThreadItem, ThreadStreamEvent } from '@/lib/vendor/xpod-chatkit'
import type { MatrixInterfaceAccess } from '@/lib/matrix/pod-interface-access'
import { resolveXpodApiOrigin } from '@/modules/tasks/xpod-tasks-client'
import { isActiveHostSessionStatus, parseMetadataRecord, readHostHarnessRecord } from '../../domain/host-session-chat'
import {
  HOST_ACTIVITY_GROUP_TOOL_NAME,
  HOST_SESSION_OFFLINE_CACHE_NOTICE,
  HostSessionNotFoundError,
  HostSessionOfflineError,
  HostSessionStartError,
  mergeHostSessionMessages,
  readCachedHostSessionMessages,
  readHostSessionMessages,
  startHostSession,
  writeCachedHostSessionMessages,
  type HostSessionActivityKind,
  type HostSessionMessageActivity,
  type HostSessionMessageRecord,
} from '../../data/host-session-api'
import {
  defaultHostSessionTransportRouter,
  type HostClientTransportRouter,
  type HostTransportMode,
} from '../../data/host-session-transport'
import harnessAntigravityIconUrl from '@/assets/icons/harness-antigravity.svg'
import harnessClaudeCodeIconUrl from '@/assets/icons/harness-claude-code.svg'
import harnessCodexIconUrl from '@/assets/icons/harness-codex.svg'
import type { LocalConversationApi } from '../../services/chatkit-local/fetch-handler'

const ACTIVITY_SUMMARY_TEMPLATES: ReadonlyArray<readonly [HostSessionActivityKind, (count: number) => string]> = [
  ['command', (n) => `运行了 ${n} 条命令`],
  ['read', (n) => `读取了 ${n} 个文件`],
  ['edit', (n) => `修改了 ${n} 个文件`],
  ['search', (n) => `搜索了 ${n} 次`],
  ['subagent', (n) => `调用了 ${n} 个子任务`],
  ['tool', (n) => `执行了 ${n} 项操作`],
]

/**
 * Formats a concise, calm Chinese summary of generic host-session tool activities
 * strictly from activity kinds and counts (zero harness-name branching).
 */
export function summarizeHostSessionActivities(
  activities: readonly HostSessionMessageActivity[],
): string {
  if (activities.length === 0) return ''
  const counts = new Map<HostSessionActivityKind, number>()
  for (const activity of activities) {
    counts.set(activity.kind, (counts.get(activity.kind) ?? 0) + 1)
  }
  const parts: string[] = []
  for (const [kind, format] of ACTIVITY_SUMMARY_TEMPLATES) {
    const count = counts.get(kind) ?? 0
    if (count > 0) parts.push(format(count))
  }
  return parts.join('，')
}

export const HOST_HARNESS_SESSION_BUSY_MESSAGE =
  '该会话正在宿主机活跃写入中，请稍候重试或在宿主机使用 fork 模式续聊'

export const HOST_HARNESS_PENDING_HANDOFF_MESSAGE =
  '宿主机设备尚未连接，无法立即续聊。请先在宿主机连接设备后重试。'

export const HOST_HARNESS_IDENTITY_CONFLICT_MESSAGE =
  '电脑端会话状态已变化，无法原地续聊，可新开分支继续。'

export const HOST_HARNESS_EXPIRED_MESSAGE =
  '宿主机续聊请求已超时过期，请重新发送。'

export const DEFAULT_HOST_HARNESS_WAIT_MS = 25_000
export const DEFAULT_HOST_HARNESS_POLL_INTERVAL_MS = 2_000
export const DEFAULT_HOST_HARNESS_POLL_TIMEOUT_MS = 180_000
export const DEFAULT_HOST_HARNESS_MESSAGES_POLL_MS = 3_000

export interface HostHarnessIconEntry {
  readonly iconUrl: string
  readonly aliases: readonly string[]
}

/**
 * Single declarative map of host-harness identifiers to Vite-bundled square SVG icons.
 * Adding a new harness only requires adding an entry here.
 */
export const HOST_HARNESS_ICON_MAP: readonly HostHarnessIconEntry[] = [
  {
    iconUrl: harnessCodexIconUrl,
    aliases: ['codex', 'codex-cli', 'openai-codex'],
  },
  {
    iconUrl: harnessClaudeCodeIconUrl,
    aliases: ['claude-code', 'claude code', 'claude_code', 'claude'],
  },
  {
    iconUrl: harnessAntigravityIconUrl,
    aliases: ['antigravity', 'anti-gravity'],
  },
] as const

const HARNESS_ICON_BY_ALIAS: ReadonlyMap<string, string> = new Map(
  HOST_HARNESS_ICON_MAP.flatMap((entry) => entry.aliases.map((alias) => [alias, entry.iconUrl] as const)),
)

function normalizeHarnessKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  return normalized.length > 0 ? normalized : null
}

/**
 * Resolves a host-harness chat's static SVG icon from the declarative
 * `HOST_HARNESS_ICON_MAP`. Structured metadata fields take priority, with exact
 * normalized title lookup as fallback for legacy cached entries.
 */
export function resolveHostHarnessIconUrl(input: {
  metadata?: Record<string, unknown> | string | null
  title?: string | null
} | null | undefined): string | null {
  if (!input) return null
  const meta = parseMetadataRecord(input.metadata)
  const protocol = readHostHarnessRecord(meta)
  const candidates = [
    protocol?.harnessId,
    protocol?.harness,
    protocol?.harnessName,
    meta?.harnessId,
    meta?.harness,
    meta?.harnessName,
    input.title,
  ]
  for (const candidate of candidates) {
    const key = normalizeHarnessKey(candidate)
    if (!key) continue
    const matched = HARNESS_ICON_BY_ALIAS.get(key)
    if (matched) return matched
  }
  return null
}

export type HostHarnessContinuationMode = 'resume' | 'takeover' | 'fork'

export interface HostHarnessControlCapabilities {
  isReadOnly: boolean
  resumable: boolean
  canContinueWhileActive?: boolean
  canTakeover: boolean
  canFork: boolean
  sessionStatus: string | null
  readonlyReason?: string
}

export type HostHarnessContinuationErrorCode =
  | 'session_readonly'
  | 'session_busy'
  | 'device_offline'
  | 'session_identity_conflict'
  | 'execution_failed'
  | 'expired'

export type HostHarnessStatusBadgeKind = 'readonly' | 'active' | null

export const HOST_HARNESS_READONLY_SEND_MESSAGE =
  '当前会话仅支持只读，无法原地续聊'

export class HostHarnessContinuationError extends Error {
  public readonly code: HostHarnessContinuationErrorCode
  public readonly prompt: string
  public readonly canFork: boolean
  public readonly canTakeover: boolean
  public readonly status?: number

  constructor(params: {
    code: HostHarnessContinuationErrorCode
    prompt: string
    canFork: boolean
    canTakeover?: boolean
    message: string
    status?: number
  }) {
    super(params.message)
    this.name = 'HostHarnessContinuationError'
    this.code = params.code
    this.prompt = params.prompt
    this.canFork = params.canFork
    this.canTakeover = params.canTakeover ?? false
    this.status = params.status
  }
}

export interface HostHarnessMetadataCandidate {
  title?: string | null
  metadata?: Record<string, unknown> | string | null
}

export interface HostHarnessConversationOptions {
  baseConversation: LocalConversationApi
  session: Session
  threadId: string
  /** Optional zero-Pod sessionKey override; falls back to `threadId`. */
  sessionKey?: string | null
  deviceId?: string | null
  harnessId?: string | null
  nativeSessionId?: string | null
  cwd?: string | null
  webrtcSupported?: boolean
  directBaseUrl?: string | null
  transportRouter?: HostClientTransportRouter
  podBaseUrl: string
  gatewayOrigin?: string | null
  matrixAccess?: Pick<MatrixInterfaceAccess, 'accountOrigin'> | null
  pollIntervalMs?: number
  pollTimeoutMs?: number
  messagesPollIntervalMs?: number
  waitMs?: number
  isReadOnly?: boolean
  readonlyReason?: string | null
  canFork?: boolean
  takeModeOverride?: () => HostHarnessContinuationMode | undefined
  onContinuationFailure?: (error: HostHarnessContinuationError) => void
  onContinuationSuccess?: () => void
  onContinuationSettled?: () => void
  onForkedThreadCreated?: (forkedThreadId: string, forkedThreadIri?: string) => void
  onOfflineNotice?: (notice: string | null) => void
  onTransportModeChange?: (mode: HostTransportMode | null) => void
  /** Client-only draft session; first send calls `startHostSession` instead of `/continue`. */
  draftSession?: {
    draftId: string
    harnessId: string
    harnessName: string
    deviceId: string
    cwd: string
  } | null
  onDraftStarted?: (result: {
    sessionKey: string
    nativeSessionId: string
    prompt: string
    replyText: string
  }) => void
}

export interface HostHarnessConversationApi extends LocalConversationApi {
  continueWithMode: (
    prompt: string,
    mode: HostHarnessContinuationMode,
    signal?: AbortSignal,
  ) => AsyncIterable<ThreadStreamEvent>
}

/**
 * Checks whether a chat row explicitly declares itself as a hideable worker
 * surface via structured metadata. Never infers from IDs or filenames.
 */
function isTrueFlag(value: unknown): boolean {
  return value === true || value === 'true'
}

export function isHideableWorkerChat(chat: HostHarnessMetadataCandidate | null | undefined): boolean {
  const meta = parseMetadataRecord(chat?.metadata)
  if (!meta) return false
  if (isTrueFlag(meta.hideableAsWorker) || meta.surfaceRole === 'worker') return true
  const hostHarness = readHostHarnessRecord(meta)
  return isTrueFlag(hostHarness?.hideableAsWorker) || hostHarness?.surfaceRole === 'worker'
}

/**
 * Checks whether the selected thread or chat belongs to a host-harness session
 * using structured metadata only. Never infers from IDs or filenames.
 */
export function isHostHarnessThread(
  thread: HostHarnessMetadataCandidate | null | undefined,
  chat?: HostHarnessMetadataCandidate | null,
): boolean {
  const threadProtocol = readHostHarnessRecord(thread?.metadata)
  if (threadProtocol?.source === 'host-harness') return true
  const chatMeta = parseMetadataRecord(chat?.metadata)
  const chatProtocol = readHostHarnessRecord(chatMeta)
  if (chatProtocol?.source === 'host-harness') return true
  return chatMeta?.source === 'host-harness'
}

/**
 * Returns true only when structured metadata explicitly marks `resumable` as false,
 * unless the session is active and explicitly declares `canContinueWhileActive: true`.
 * Threads omitting the optional field stay enabled so older sync payloads never lock out.
 */
export function isHostHarnessThreadReadOnly(
  thread: HostHarnessMetadataCandidate | null | undefined,
  chat?: HostHarnessMetadataCandidate | null,
): boolean {
  if (!thread) return false
  const protocol = readHostHarnessRecord(thread.metadata)
  const root = parseMetadataRecord(thread.metadata)
  const raw = protocol && 'resumable' in protocol && protocol.resumable !== undefined
    ? protocol.resumable
    : root?.resumable
  if (raw !== false && raw !== 'false') return false
  const chatProtocol = readHostHarnessRecord(chat?.metadata)
  const chatRoot = parseMetadataRecord(chat?.metadata)
  const canContinueWhileActive = readOptionalCapabilityFlag(
    [protocol, root, chatProtocol, chatRoot],
    'canContinueWhileActive',
  ) ?? false
  const sessionStatus = readOptionalTrimmedString([protocol, root], ['sessionStatus', 'status'])
  if (canContinueWhileActive && isActiveHostSessionStatus(sessionStatus)) {
    return false
  }
  return true
}

function parseOptionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return undefined
}

function readOptionalCapabilityFlag(
  records: ReadonlyArray<Record<string, unknown> | null>,
  key: string,
): boolean | undefined {
  for (const record of records) {
    if (!record || !(key in record) || record[key] === undefined) continue
    const parsed = parseOptionalBoolean(record[key])
    if (parsed !== undefined) return parsed
  }
  return undefined
}

function readOptionalTrimmedString(
  records: ReadonlyArray<Record<string, unknown> | null>,
  keys: readonly string[],
): string | null {
  for (const record of records) {
    if (!record) continue
    for (const key of keys) {
      const value = record[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  }
  return null
}

/**
 * Explains why a host-harness session is read-only using declarative structured
 * metadata only (no hardcoded harness/provider branches).
 */
export function describeHostSessionReadOnlyReason(
  thread: HostHarnessMetadataCandidate | null | undefined,
  chat?: HostHarnessMetadataCandidate | null,
): string {
  const threadProtocol = readHostHarnessRecord(thread?.metadata)
  const threadRoot = parseMetadataRecord(thread?.metadata)
  const chatProtocol = readHostHarnessRecord(chat?.metadata)
  const chatRoot = parseMetadataRecord(chat?.metadata)
  const explicitReason = readOptionalTrimmedString(
    [threadProtocol, threadRoot, chatProtocol, chatRoot],
    ['readonlyReason'],
  )
  if (explicitReason) return explicitReason

  const harnessName = readOptionalTrimmedString(
    [threadProtocol, threadRoot, chatProtocol, chatRoot],
    ['harnessName'],
  ) ?? (typeof chat?.title === 'string' && chat.title.trim() ? chat.title.trim() : null)
  if (harnessName) {
    return `${harnessName} 暂未开放原地续聊接口，当前仅同步历史记录`
  }
  return '该工具暂未开放原地续聊接口，当前仅支持查看历史记录'
}

/**
 * Declarative control capabilities for a host-harness session read strictly
 * from structured metadata (never from harness IDs or filenames).
 */
export function getHostHarnessControlCapabilities(
  thread: HostHarnessMetadataCandidate | null | undefined,
  chat?: HostHarnessMetadataCandidate | null,
): HostHarnessControlCapabilities {
  const threadProtocol = readHostHarnessRecord(thread?.metadata)
  const threadRoot = parseMetadataRecord(thread?.metadata)
  const chatProtocol = readHostHarnessRecord(chat?.metadata)
  const chatRoot = parseMetadataRecord(chat?.metadata)
  const sources = [threadProtocol, threadRoot, chatProtocol, chatRoot]
  const isReadOnly = isHostHarnessThreadReadOnly(thread, chat)
  const resumable = !isReadOnly
  const canContinueWhileActive = readOptionalCapabilityFlag(sources, 'canContinueWhileActive') ?? false
  const canFork = readOptionalCapabilityFlag(sources, 'canFork') ?? true
  const canTakeover = readOptionalCapabilityFlag(sources, 'canTakeover') ?? !isReadOnly
  const sessionStatus = readOptionalTrimmedString(
    [threadProtocol, threadRoot],
    ['sessionStatus', 'status'],
  )
  return {
    isReadOnly,
    resumable,
    canContinueWhileActive,
    canTakeover,
    canFork,
    sessionStatus,
    ...(isReadOnly ? { readonlyReason: describeHostSessionReadOnlyReason(thread, chat) } : {}),
  }
}

export function getHostHarnessStatusBadgeKind(
  capabilities: HostHarnessControlCapabilities,
): HostHarnessStatusBadgeKind {
  if (capabilities.isReadOnly) return 'readonly'
  if (isActiveHostSessionStatus(capabilities.sessionStatus)) {
    return 'active'
  }
  return null
}

function safeOrigin(url: string | null | undefined): string | null {
  const trimmed = url?.trim()
  if (!trimmed) return null
  try {
    return new URL(trimmed).origin
  } catch {
    return null
  }
}

function resolveGatewayOrigin(options: {
  gatewayOrigin?: string | null
  podBaseUrl: string
  webId?: string | null
  matrixAccess?: Pick<MatrixInterfaceAccess, 'accountOrigin'> | null
}): string {
  const explicit = options.gatewayOrigin?.trim().replace(/\/+$/u, '')
  if (explicit) return explicit
  const resolved = resolveXpodApiOrigin(options.podBaseUrl, options.webId)
  if (resolved) return resolved.replace(/\/+$/u, '')
  const accountOrigin = options.matrixAccess?.accountOrigin()?.trim().replace(/\/+$/u, '')
  if (accountOrigin) return accountOrigin
  const podOrigin = safeOrigin(options.podBaseUrl)
  if (podOrigin) return podOrigin
  throw new Error('无法解析宿主机直连网关地址。')
}

function extractPromptText(request: StreamingReq): string {
  const content = request.params?.input?.content
  if (!Array.isArray(content)) return ''
  return content
    .map((part: { text?: string }) => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim()
}

function createAbortError(): DOMException {
  return new DOMException('Generation stopped by user', 'AbortError')
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError())
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(createAbortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function readJsonSafely(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.json()
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function extractErrorDetails(payload: Record<string, unknown> | null): {
  code?: string
  message?: string
  canFork?: boolean
  canTakeover?: boolean
} {
  if (!payload) return {}
  const nested = parseMetadataRecord(payload.error)
  const capabilities = parseMetadataRecord(payload.capabilities)
    ?? parseMetadataRecord(nested?.capabilities)
  const code = typeof nested?.code === 'string'
    ? nested.code
    : typeof payload.error === 'string'
      ? payload.error
      : typeof payload.code === 'string'
        ? payload.code
        : undefined
  const message = typeof nested?.message === 'string'
    ? nested.message
    : typeof payload.message === 'string'
      ? payload.message
      : typeof payload.error === 'string' && payload.error.trim()
        ? payload.error.trim()
        : undefined
  const canFork = parseOptionalBoolean(capabilities?.canFork)
  const canTakeover = parseOptionalBoolean(capabilities?.canTakeover)
  return {
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
    ...(canFork !== undefined ? { canFork } : {}),
    ...(canTakeover !== undefined ? { canTakeover } : {}),
  }
}

function createContinuationError(params: {
  prompt: string
  status?: number
  code?: string
  message?: string
  canFork?: boolean
  canTakeover?: boolean
  fallbackMessage?: string
}): HostHarnessContinuationError {
  const { prompt, status, code, message, canFork, canTakeover, fallbackMessage } = params
  if (status === 409 || code === 'session_busy' || code === 'busy') {
    return new HostHarnessContinuationError({
      code: 'session_busy',
      prompt,
      canFork: canFork ?? true,
      canTakeover: canTakeover ?? true,
      message: message?.trim() || HOST_HARNESS_SESSION_BUSY_MESSAGE,
      status,
    })
  }
  if (code === 'pending_handoff') {
    return new HostHarnessContinuationError({
      code: 'device_offline',
      prompt,
      canFork: canFork ?? false,
      canTakeover: canTakeover ?? false,
      message: HOST_HARNESS_PENDING_HANDOFF_MESSAGE,
      status,
    })
  }
  if (status === 422 || code === 'session_identity_conflict') {
    return new HostHarnessContinuationError({
      code: 'session_identity_conflict',
      prompt,
      canFork: canFork ?? true,
      canTakeover: canTakeover ?? false,
      message: message || HOST_HARNESS_IDENTITY_CONFLICT_MESSAGE,
      status,
    })
  }
  if (status === 504 || code === 'expired') {
    return new HostHarnessContinuationError({
      code: 'expired',
      prompt,
      canFork: canFork ?? false,
      canTakeover: canTakeover ?? false,
      message: message || HOST_HARNESS_EXPIRED_MESSAGE,
      status,
    })
  }
  return new HostHarnessContinuationError({
    code: 'execution_failed',
    prompt,
    canFork: canFork ?? false,
    canTakeover: canTakeover ?? false,
    message: fallbackMessage
      ?? (message || (status ? `宿主机续聊请求失败（HTTP ${status}）。` : '宿主机续聊执行失败，请稍后重试。')),
    status,
  })
}

function extractForkedThreadInfo(payload: Record<string, unknown> | null): {
  forkedThreadId: string
  forkedThreadIri?: string
} | null {
  if (!payload) return null
  const result = parseMetadataRecord(payload.result)
  const rawId = typeof result?.forkedThreadId === 'string'
    ? result.forkedThreadId
    : typeof payload.forkedThreadId === 'string'
      ? payload.forkedThreadId
      : ''
  const forkedThreadId = rawId.trim()
  if (!forkedThreadId) return null
  const rawIri = typeof result?.forkedThreadIri === 'string'
    ? result.forkedThreadIri
    : typeof payload.forkedThreadIri === 'string'
      ? payload.forkedThreadIri
      : ''
  const forkedThreadIri = rawIri.trim()
  return forkedThreadIri ? { forkedThreadId, forkedThreadIri } : { forkedThreadId }
}

function extractReplyText(payload: Record<string, unknown> | null): string {
  if (!payload) return ''
  const result = parseMetadataRecord(payload.result)
  if (typeof result?.replyText === 'string') return result.replyText
  if (typeof payload.replyText === 'string') return payload.replyText
  return ''
}

function resolvePollUrl(
  gatewayOrigin: string,
  payload: Record<string, unknown> | null,
): string {
  const rawPollPath = typeof payload?.pollPath === 'string' && payload.pollPath.trim()
    ? payload.pollPath.trim()
    : typeof payload?.jobId === 'string' && payload.jobId.trim()
      ? `/api/host-sessions/jobs/${encodeURIComponent(payload.jobId.trim())}`
      : ''
  if (!rawPollPath) {
    throw new Error('宿主机续聊任务缺少查询地址（pollPath）。')
  }
  const gatewayBase = new URL(`${gatewayOrigin}/`)
  const pollUrl = new URL(rawPollPath, gatewayBase)
  if (pollUrl.origin !== gatewayBase.origin) {
    throw new Error('宿主机续聊返回了越界的任务查询地址。')
  }
  return pollUrl.href
}

async function* yieldAssistantReply(threadId: string, replyText: string): AsyncIterable<ThreadStreamEvent> {
  const itemId = `host-harness-${crypto.randomUUID()}`
  const createdAt = Math.floor(Date.now() / 1000)
  const inProgressItem: ThreadItem = {
    id: itemId,
    thread_id: threadId,
    type: 'assistant_message',
    content: [],
    status: 'in_progress',
    created_at: createdAt,
  }
  const completedItem: ThreadItem = {
    id: itemId,
    thread_id: threadId,
    type: 'assistant_message',
    content: replyText ? [{ type: 'output_text', text: replyText }] : [],
    status: 'completed',
    created_at: createdAt,
  }
  yield { type: 'thread.item.added', item: inProgressItem }
  if (replyText) {
    yield {
      type: 'thread.item.updated',
      item_id: itemId,
      update: {
        type: 'assistant_message.content_part.text_delta',
        delta: replyText,
      },
    }
  }
  yield { type: 'thread.item.done', item: completedItem }
}

/**
 * Conversation backend that routes turns directly to Xpod's host-session
 * continuation endpoint instead of SuperAgent, while delegating history reads
 * to the existing Pod-backed conversation API.
 */
export function createHostHarnessConversation(
  options: HostHarnessConversationOptions,
): HostHarnessConversationApi {
  const {
    baseConversation,
    session,
    threadId,
    sessionKey,
    podBaseUrl,
    pollIntervalMs = DEFAULT_HOST_HARNESS_POLL_INTERVAL_MS,
    pollTimeoutMs = DEFAULT_HOST_HARNESS_POLL_TIMEOUT_MS,
    messagesPollIntervalMs = DEFAULT_HOST_HARNESS_MESSAGES_POLL_MS,
    waitMs = DEFAULT_HOST_HARNESS_WAIT_MS,
    isReadOnly = false,
    canFork: defaultCanFork = true,
    takeModeOverride,
    onContinuationFailure,
    onContinuationSuccess,
    onContinuationSettled,
    onForkedThreadCreated,
    onOfflineNotice,
    draftSession,
    onDraftStarted,
  } = options

  const effectiveSessionKey = (sessionKey?.trim() || threadId).trim()
  let legacyPodOnly = false
  let hasSyncedLive = false
  let inMemoryMessages: HostSessionMessageRecord[] = []
  let inMemoryCursor: string | null = null
  const listeners = new Set<() => void>()
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let activePollController: AbortController | null = null
  let visibilityListener: (() => void) | null = null

  function hydrateFromCache(): void {
    if (inMemoryMessages.length > 0 || inMemoryCursor !== null) return
    const cached = readCachedHostSessionMessages(effectiveSessionKey)
    if (!cached) return
    inMemoryMessages = cached.messages
    inMemoryCursor = cached.nextCursor
  }

  function toLoadedConversation(requestedThreadId: string, messages: readonly HostSessionMessageRecord[]) {
    const items = messages.map((message) => {
      const parsedTime = Date.parse(message.createdAt)
      const createdAt = Number.isFinite(parsedTime) ? Math.floor(parsedTime / 1000) : 0
      const item: ThreadItem = message.role === 'user'
        ? {
            id: message.key,
            thread_id: requestedThreadId,
            type: 'user_message',
            content: [{ type: 'input_text', text: message.content }],
            created_at: createdAt,
          }
        : message.role === 'system'
          ? {
              id: message.key,
              thread_id: requestedThreadId,
              type: 'system_notice',
              content: [{ type: 'output_text', text: message.content }],
              created_at: createdAt,
            } as unknown as ThreadItem
          : (() => {
              const contentParts: Array<Record<string, unknown>> = []
              if (message.content.trim().length > 0) {
                contentParts.push({ type: 'output_text', text: message.content })
              }
              const activities = message.activities ?? []
              if (activities.length > 0) {
                const hasRunning = activities.some((activity) => activity.status === 'running')
                const hasFailed = activities.some((activity) => activity.status === 'failed')
                contentParts.push({
                  type: 'tool_call',
                  call_id: `${message.key}:activities`,
                  name: HOST_ACTIVITY_GROUP_TOOL_NAME,
                  arguments: {
                    summary: summarizeHostSessionActivities(activities),
                    activities,
                  },
                  ...(hasRunning ? {} : { output: { status: hasFailed ? 'failed' : 'completed', count: activities.length } }),
                })
              }
              return {
                id: message.key,
                thread_id: requestedThreadId,
                type: 'assistant_message',
                content: contentParts,
                status: 'completed',
                created_at: createdAt,
              } as unknown as ThreadItem
            })()
      return {
        item,
        uri: `${requestedThreadId}#${encodeURIComponent(message.key)}`,
        threadId: requestedThreadId,
      }
    })
    const lastCreatedAt = items.length > 0 ? items[items.length - 1].item.created_at : 0
    return {
      thread: {
        id: requestedThreadId,
        status: { type: 'active' as const },
        created_at: items[0]?.item.created_at ?? 0,
        updated_at: lastCreatedAt,
      },
      threadUri: requestedThreadId,
      items,
    }
  }

  function notifySubscribers(): void {
    for (const listener of listeners) listener()
  }

  function stopPolling(): void {
    if (pollTimer !== null) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (activePollController) {
      activePollController.abort()
      activePollController = null
    }
    if (visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', visibilityListener)
      visibilityListener = null
    }
  }

  async function pollIncrementalOnce(): Promise<boolean> {
    if (legacyPodOnly) return false
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false
    hydrateFromCache()
    let gatewayOrigin: string
    try {
      gatewayOrigin = resolveGatewayOrigin({
        gatewayOrigin: options.gatewayOrigin,
        podBaseUrl,
        webId: session.info?.webId,
        matrixAccess: options.matrixAccess,
      })
    } catch {
      return false
    }
    activePollController?.abort()
    const controller = new AbortController()
    activePollController = controller
    try {
      const response = await readHostSessionMessages(
        gatewayOrigin,
        session,
        podBaseUrl,
        effectiveSessionKey,
        {
          after: inMemoryCursor,
          limit: 50,
          signal: controller.signal,
          deviceId: options.deviceId?.trim() || undefined,
          harnessId: options.harnessId?.trim() || undefined,
          nativeSessionId: options.nativeSessionId?.trim() || undefined,
          webrtcSupported: options.webrtcSupported === true,
          directBaseUrl: options.directBaseUrl?.trim() || undefined,
          transportRouter: options.transportRouter ?? defaultHostSessionTransportRouter,
          onTransportMode: (mode) => options.onTransportModeChange?.(mode),
        },
      )
      if (controller.signal.aborted) return false
      const { messages, changed } = mergeHostSessionMessages(inMemoryMessages, response.messages)
      const cursorChanged = response.nextCursor !== null && response.nextCursor !== inMemoryCursor
      inMemoryMessages = messages
      if (response.nextCursor !== null) inMemoryCursor = response.nextCursor
      hasSyncedLive = true
      onOfflineNotice?.(response.deviceOnline ? null : HOST_SESSION_OFFLINE_CACHE_NOTICE)
      if (changed || cursorChanged) {
        writeCachedHostSessionMessages(effectiveSessionKey, inMemoryMessages, inMemoryCursor)
      }
      if (changed) notifySubscribers()
      return changed
    } catch (error) {
      if (controller.signal.aborted) return false
      if (error instanceof HostSessionNotFoundError) {
        legacyPodOnly = true
        stopPolling()
        onOfflineNotice?.(null)
        return false
      }
      if (error instanceof HostSessionOfflineError) {
        onOfflineNotice?.(HOST_SESSION_OFFLINE_CACHE_NOTICE)
        return false
      }
      return false
    } finally {
      if (activePollController === controller) activePollController = null
    }
  }

  function startPollingIfNeeded(): void {
    if (legacyPodOnly || pollTimer !== null || listeners.size === 0 || messagesPollIntervalMs <= 0) return
    pollTimer = setInterval(() => {
      void pollIncrementalOnce()
    }, messagesPollIntervalMs)
    if (typeof document !== 'undefined' && !visibilityListener) {
      visibilityListener = () => {
        if (document.visibilityState === 'visible') {
          void pollIncrementalOnce()
        }
      }
      document.addEventListener('visibilitychange', visibilityListener)
    }
  }

  async function* executeContinuation(
    prompt: string,
    mode: HostHarnessContinuationMode,
    signal?: AbortSignal,
  ): AsyncIterable<ThreadStreamEvent> {
    if (!prompt) return
    if (signal?.aborted) throw createAbortError()

    try {
    const fail = (error: HostHarnessContinuationError): never => {
      onContinuationFailure?.(error)
      throw error
    }

    if (draftSession) {
      const gatewayOrigin = resolveGatewayOrigin({
        gatewayOrigin: options.gatewayOrigin,
        podBaseUrl,
        webId: session.info?.webId,
        matrixAccess: options.matrixAccess,
      })
      const router = options.transportRouter ?? defaultHostSessionTransportRouter
      let started
      try {
        started = await startHostSession(gatewayOrigin, session, podBaseUrl, {
          deviceId: draftSession.deviceId,
          harnessId: draftSession.harnessId,
          cwd: draftSession.cwd,
          prompt,
          waitMs,
          signal,
          webrtcSupported: options.webrtcSupported === true,
          directBaseUrl: options.directBaseUrl?.trim() || undefined,
          transportRouter: router,
          onTransportMode: (mode) => options.onTransportModeChange?.(mode),
        })
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') throw error
        if (error instanceof HostSessionStartError) {
          const mappedCode = error.code === 'device_offline' || error.code === 'pending_handoff'
            ? 'device_offline'
            : 'execution_failed'
          return fail(new HostHarnessContinuationError({
            code: mappedCode,
            prompt,
            canFork: false,
            canTakeover: false,
            message: error.message,
            status: error.status,
          }))
        }
        return fail(createContinuationError({
          prompt,
          message: error instanceof Error ? error.message : undefined,
          canFork: false,
          canTakeover: false,
          fallbackMessage: error instanceof Error ? error.message : '新建宿主机会话失败，请稍后重试。',
        }))
      }
      if (signal?.aborted) throw createAbortError()

      let finalSessionKey = started.sessionKey ?? ''
      let finalNativeSessionId = started.nativeSessionId ?? ''
      let finalReplyText = started.replyText ?? ''

      if (started.status === 'queued' || started.status === 'running') {
        const pollUrl = resolvePollUrl(gatewayOrigin, started.raw)
        const deadline = Date.now() + pollTimeoutMs
        yield { type: 'progress_update', text: '宿主机正在创建会话并处理中，等待回复…' }

        while (true) {
          if (Date.now() >= deadline) {
            fail(createContinuationError({
              prompt,
              status: 504,
              code: 'expired',
              canFork: false,
              canTakeover: false,
              message: '等待宿主机创建会话回复超时，请稍后刷新查看会话记录。',
            }))
          }
          const remainingMs = Math.max(0, deadline - Date.now())
          await sleepWithAbort(Math.min(pollIntervalMs, remainingMs), signal)
          const pollResponse = await session.fetch(pollUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'X-Xpod-Pod-Url': podBaseUrl,
            },
            ...(signal ? { signal } : {}),
          })
          const pollPayload = await readJsonSafely(pollResponse)
          if (signal?.aborted) throw createAbortError()
          if (!pollResponse.ok) {
            const details = extractErrorDetails(pollPayload)
            fail(createContinuationError({
              prompt,
              status: pollResponse.status,
              code: details.code,
              canFork: false,
              canTakeover: false,
              message: details.message,
              fallbackMessage: details.message || `查询新建会话任务状态失败（HTTP ${pollResponse.status}）。`,
            }))
          }
          const job = parseMetadataRecord(pollPayload?.job)
          if (!job) throw new Error('宿主机新建会话任务状态响应缺少 job 字段。')
          const jobStatus = typeof job.status === 'string' ? job.status : ''
          if (jobStatus === 'completed') {
            const result = parseMetadataRecord(job.result)
            finalReplyText = extractReplyText(job)
            finalSessionKey = (typeof result?.sessionKey === 'string' && result.sessionKey.trim())
              || (typeof job.sessionKey === 'string' && job.sessionKey.trim())
              || ''
            finalNativeSessionId = (typeof result?.nativeSessionId === 'string' && result.nativeSessionId.trim())
              || (typeof job.nativeSessionId === 'string' && job.nativeSessionId.trim())
              || ''
            break
          }
          if (jobStatus === 'failed') {
            const details = extractErrorDetails(job)
            fail(new HostHarnessContinuationError({
              code: details.code === 'device_offline' ? 'device_offline' : 'execution_failed',
              prompt,
              canFork: false,
              canTakeover: false,
              message: details.message || '宿主机新建会话失败，请稍后重试。',
            }))
          }
          if (jobStatus === 'expired') {
            fail(createContinuationError({ prompt, code: 'expired', canFork: false, canTakeover: false }))
          }
          if (jobStatus !== 'queued' && jobStatus !== 'running') {
            throw new Error(`宿主机新建会话返回未知任务状态：${jobStatus || 'unknown'}。`)
          }
        }
      }

      if (finalSessionKey) {
        const nowIso = new Date().toISOString()
        writeCachedHostSessionMessages(finalSessionKey, [
          { key: `draft-user-${Date.now()}`, role: 'user', content: prompt, createdAt: nowIso },
          ...(finalReplyText
            ? [{ key: `draft-assistant-${Date.now()}`, role: 'assistant' as const, content: finalReplyText, createdAt: nowIso, senderName: draftSession.harnessName }]
            : []),
        ], null)
      }
      onContinuationSuccess?.()
      yield* yieldAssistantReply(threadId, finalReplyText)
      if (finalSessionKey) {
        onDraftStarted?.({
          sessionKey: finalSessionKey,
          nativeSessionId: finalNativeSessionId || finalSessionKey,
          prompt,
          replyText: finalReplyText,
        })
      }
      return
    }

    if (mode === 'resume' && isReadOnly) {
      fail(new HostHarnessContinuationError({
        code: 'session_readonly',
        prompt,
        canFork: defaultCanFork,
        canTakeover: false,
        message: options.readonlyReason?.trim() || HOST_HARNESS_READONLY_SEND_MESSAGE,
      }))
    }

    const gatewayOrigin = resolveGatewayOrigin({
      gatewayOrigin: options.gatewayOrigin,
      podBaseUrl,
      webId: session.info?.webId,
      matrixAccess: options.matrixAccess,
    })

    const router = options.transportRouter ?? defaultHostSessionTransportRouter
    const transportTarget = {
      deviceId: options.deviceId?.trim() || '',
      webrtcSupported: options.webrtcSupported === true,
      ...(options.directBaseUrl?.trim() ? { directBaseUrl: options.directBaseUrl.trim() } : {}),
      gatewayOrigin,
      podBaseUrl,
      session,
    }
    const continuePath = `/api/host-sessions/${encodeURIComponent(threadId)}/continue`
    const canUseTypedContinue = Boolean(options.harnessId?.trim() && options.nativeSessionId?.trim())
    const { response, mode: transportMode } = await router.request(transportTarget, {
      method: 'POST',
      path: continuePath,
      body: { prompt, mode, waitMs },
      ...(canUseTypedContinue
        ? {
            op: 'continue' as const,
            payload: {
              harnessId: options.harnessId!.trim(),
              nativeSessionId: options.nativeSessionId!.trim(),
              prompt,
              mode,
              ...(options.cwd?.trim() ? { cwd: options.cwd.trim() } : {}),
            },
          }
        : {}),
      signal,
    })
    options.onTransportModeChange?.(transportMode)

    const payload = parseMetadataRecord(response.body)
    if (signal?.aborted) throw createAbortError()
    if (response.status === 409) {
      const details = extractErrorDetails(payload)
      fail(createContinuationError({
        prompt,
        status: 409,
        code: details.code,
        message: details.message,
        canFork: details.canFork,
        canTakeover: details.canTakeover,
      }))
    }

    if (response.status === 200) {
      if (payload?.queued === true || payload?.delivery === 'queued') {
        onContinuationSuccess?.()
        yield { type: 'progress_update', text: '已排入宿主机队列，回复将自动同步…' }
        return
      }
      const replyText = extractReplyText(payload)
      const forked = extractForkedThreadInfo(payload)
      onContinuationSuccess?.()
      yield* yieldAssistantReply(threadId, replyText)
      if (forked) onForkedThreadCreated?.(forked.forkedThreadId, forked.forkedThreadIri)
      return
    }

    if (response.status === 202) {
      const status = typeof payload?.status === 'string' ? payload.status : ''
      if (status === 'pending_handoff') {
        fail(createContinuationError({ prompt, status: 202, code: 'pending_handoff' }))
      }
      if (status !== 'queued' && status !== 'running') {
        throw new Error(`宿主机续聊返回了暂不支持的状态：${status || 'unknown'}。`)
      }

      const pollUrl = resolvePollUrl(gatewayOrigin, payload)
      const deadline = Date.now() + pollTimeoutMs
      yield { type: 'progress_update', text: '宿主机正在处理中，等待回复…' }

      while (true) {
        if (Date.now() >= deadline) {
          fail(createContinuationError({ prompt, status: 504, code: 'expired', message: '等待宿主机续聊回复超时，请稍后刷新查看会话记录。' }))
        }
        const remainingMs = Math.max(0, deadline - Date.now())
        await sleepWithAbort(Math.min(pollIntervalMs, remainingMs), signal)

        // `/api/host-sessions/jobs/:jobId` is a cloud-broker endpoint owned by
        // the Xpod gateway — never route it through the host-side WebRTC peer.
        const pollResponse = await session.fetch(pollUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'X-Xpod-Pod-Url': podBaseUrl,
          },
          ...(signal ? { signal } : {}),
        })
        const pollPayload = await readJsonSafely(pollResponse)
        if (signal?.aborted) throw createAbortError()
        if (pollResponse.status === 409) {
          const details = extractErrorDetails(pollPayload)
          fail(createContinuationError({
            prompt,
            status: 409,
            code: details.code,
            message: details.message,
            canFork: details.canFork,
            canTakeover: details.canTakeover,
          }))
        }
        if (!pollResponse.ok) {
          const { code, message, canFork, canTakeover } = extractErrorDetails(pollPayload)
          fail(createContinuationError({
            prompt,
            status: pollResponse.status,
            code,
            message,
            canFork,
            canTakeover,
            fallbackMessage: message || `查询宿主机续聊任务状态失败（HTTP ${pollResponse.status}）。`,
          }))
        }

        const job = parseMetadataRecord(pollPayload?.job)
        if (!job) {
          throw new Error('宿主机续聊任务状态响应缺少 job 字段。')
        }

        const jobStatus = typeof job.status === 'string' ? job.status : ''
        if (jobStatus === 'completed') {
          const forked = extractForkedThreadInfo(job)
          onContinuationSuccess?.()
          yield* yieldAssistantReply(threadId, extractReplyText(job))
          if (forked) onForkedThreadCreated?.(forked.forkedThreadId, forked.forkedThreadIri)
          return
        }
        if (jobStatus === 'busy') {
          const details = extractErrorDetails(job)
          fail(createContinuationError({
            prompt,
            code: 'busy',
            message: details.message,
            canFork: details.canFork,
            canTakeover: details.canTakeover,
          }))
        }
        if (jobStatus === 'failed') {
          const { code, message, canFork, canTakeover } = extractErrorDetails(job)
          const preservedCode = code === 'session_identity_conflict' || code === 'session_busy' || code === 'busy' || code === 'expired'
            ? code
            : 'execution_failed'
          fail(createContinuationError({
            prompt,
            code: preservedCode,
            message,
            canFork,
            canTakeover,
            fallbackMessage: preservedCode === 'execution_failed'
              ? (message ? `宿主机续聊执行失败：${message}` : '宿主机续聊执行失败，请稍后重试。')
              : undefined,
          }))
        }
        if (jobStatus === 'expired') {
          fail(createContinuationError({ prompt, code: 'expired' }))
        }
        if (jobStatus !== 'queued' && jobStatus !== 'running') {
          throw new Error(`宿主机续聊返回未知任务状态：${jobStatus || 'unknown'}。`)
        }
      }
    }

    const { code, message, canFork, canTakeover } = extractErrorDetails(payload)
    fail(createContinuationError({ prompt, status: response.status, code, message, canFork, canTakeover }))
    } finally {
      onContinuationSettled?.()
    }
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      startPollingIfNeeded()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) stopPolling()
      }
    },
    async load(requestedThreadId, chatId) {
      if (draftSession) return toLoadedConversation(requestedThreadId, [])
      if (legacyPodOnly) return baseConversation.load(requestedThreadId, chatId)
      hydrateFromCache()
      let gatewayOrigin: string
      try {
        gatewayOrigin = resolveGatewayOrigin({
          gatewayOrigin: options.gatewayOrigin,
          podBaseUrl,
          webId: session.info?.webId,
          matrixAccess: options.matrixAccess,
        })
      } catch {
        return inMemoryMessages.length > 0
          ? toLoadedConversation(requestedThreadId, inMemoryMessages)
          : baseConversation.load(requestedThreadId, chatId)
      }
      try {
        const after = hasSyncedLive ? inMemoryCursor : (inMemoryCursor ?? undefined)
        const response = await readHostSessionMessages(
          gatewayOrigin,
          session,
          podBaseUrl,
          effectiveSessionKey,
          {
            after,
            limit: 50,
            deviceId: options.deviceId?.trim() || undefined,
            harnessId: options.harnessId?.trim() || undefined,
            nativeSessionId: options.nativeSessionId?.trim() || undefined,
            webrtcSupported: options.webrtcSupported === true,
            directBaseUrl: options.directBaseUrl?.trim() || undefined,
            transportRouter: options.transportRouter ?? defaultHostSessionTransportRouter,
            onTransportMode: (mode) => options.onTransportModeChange?.(mode),
          },
        )
        const { messages } = mergeHostSessionMessages(inMemoryMessages, response.messages)
        inMemoryMessages = messages
        if (response.nextCursor !== null) inMemoryCursor = response.nextCursor
        hasSyncedLive = true
        writeCachedHostSessionMessages(effectiveSessionKey, inMemoryMessages, inMemoryCursor)
        onOfflineNotice?.(response.deviceOnline ? null : HOST_SESSION_OFFLINE_CACHE_NOTICE)
        return toLoadedConversation(requestedThreadId, inMemoryMessages)
      } catch (error) {
        if (error instanceof HostSessionNotFoundError) {
          legacyPodOnly = true
          stopPolling()
          onOfflineNotice?.(null)
          return baseConversation.load(requestedThreadId, chatId)
        }
        if (error instanceof HostSessionOfflineError) {
          onOfflineNotice?.(HOST_SESSION_OFFLINE_CACHE_NOTICE)
          return toLoadedConversation(requestedThreadId, inMemoryMessages)
        }
        if (inMemoryMessages.length > 0) {
          onOfflineNotice?.(HOST_SESSION_OFFLINE_CACHE_NOTICE)
          return toLoadedConversation(requestedThreadId, inMemoryMessages)
        }
        return baseConversation.load(requestedThreadId, chatId)
      }
    },
    resolveItemUri: (itemId) => baseConversation.resolveItemUri(itemId),
    uploadAttachment: async () => {
      throw new Error('宿主机直连续聊暂不支持附件上传。')
    },
    continueWithMode: (prompt, mode, signal) => executeContinuation(prompt.trim(), mode, signal),
    async *run(request: StreamingReq, signal?: AbortSignal): AsyncIterable<ThreadStreamEvent> {
      if (request.type !== 'threads.add_user_message') {
        throw new Error('宿主机直连会话暂仅支持继续发送文本消息。')
      }
      const mode = takeModeOverride?.() ?? 'resume'
      yield* executeContinuation(extractPromptText(request), mode, signal)
    },
  }
}
