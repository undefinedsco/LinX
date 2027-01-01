/**
 * Local (Browser) ChatKit Service
 *
 * Ports the xpod ChatKitService logic to run entirely in the browser.
 * Uses LocalChatKitStore for Pod persistence and the authenticated Xpod runtime
 * as the AI provider boundary.
 */

import { resolveLinxRuntimeApiBaseUrlForIssuerUrl } from '@undefineds.co/models/client'
import type { ChatKitStore, StoreContext } from '@/lib/vendor/xpod-chatkit'
import {
  extractUserMessageText,
  generateId,
  isStreamingReq,
  nowTimestamp,
  type ChatKitReq,
  type Attachment,
  type NonStreamingReq,
  type StreamingReq,
  type ThreadItem,
  type ThreadMetadata,
  type ThreadStreamEvent,
} from '@/lib/vendor/xpod-chatkit'
import {
  agentResource,
  AIConfigRuntimeCapability,
  chatResource,
  contactResource,
  extractChatIdFromChatRef,
  grantResource,
  normalizeAIConfigProviderId,
  normalizeAIConfigResourceId,
  type AgentRow,
  type ContactRow,
  type SolidDatabase,
} from '@undefineds.co/models'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import {
  formatExecutionDeviceSummary,
  readThreadAssistantHarness,
  readThreadExecutionDevice,
  writeThreadAssistantHarnessMetadata,
  writeThreadExecutionDeviceMetadata,
  type ThreadAssistantHarness,
  type ThreadExecutionDevice,
} from '../../domain/execution-device'
import {
  continueHostSession,
  extractHostSessionReplyText,
  resolveHostSessionPollUrl,
  startHostSession,
} from '../../data/host-session-api'
import { resolveXpodApiOrigin } from '@/modules/tasks/xpod-tasks-client'
import { formatSecretarySkillsPromptSection, isDefaultSecretaryChatId } from '@/lib/data/secretary-skills'
import { readWithdrawnCards, renderWithdrawnCardsContext } from '@/lib/withdrawn-cards'
import { formatErrorForUser } from '@/lib/user-facing-errors'
import { RuntimeSidecarSink } from './runtime-sidecar'
import { createAssistantTextDeltaEvent, createWaitingToolbarEvent } from './thread-stream-events'
import { pairingMarker, pendingRelayCommands, relayNotice } from './relay-commands'
import { guardToolText, normalizeToolCallArguments, ToolTextError } from './tool-call-protocol'
import { isPodFileTool } from './pod-file-tool-meta'
import type { RemoteSuperAgentChatConfig } from '@/modules/tasks/xpod-tasks-client'
import { normalizeMessageCitation, withCitedSource } from '../../domain/message-citation'
import {
  inferMarkdownLinkAnnotations,
  mergeChatKitAnnotations,
  normalizeModelAnnotations,
  type ChatKitAnnotation,
} from './model-annotations'
import {
  formatMatrixErrorForUser,
  MatrixUserFacingError,
  readMatrixRoomId,
  sendMatrixThreadMessage,
} from '../../matrix-service'
import {
  MatrixInterfaceAuthorizationRequiredError,
  type MatrixInterfaceAccess,
} from '@/lib/matrix/pod-interface-access'
import { attachmentToModelParts, MAX_ATTACHMENT_BYTES, type ModelContentPart } from './attachment-content'
import {
  DEFAULT_AGENT_AI_RUNTIME_LOCATION,
  readAgentAiRuntimeLocation,
  readAgentReasoningEffort,
  resolveWireReasoningEffort,
  type AgentAiRuntimeLocation,
  type AgentReasoningEffort,
} from '../../agent-runtime-location'
import { classifyRuntimeTool } from '../../domain/runtime-tool-category'
import { THREAD_HANDOFF_METADATA, mergeThreadTimelines } from '../../domain/chat-threads'
import { readProjectContext, renderProjectSystemContext } from '../project-context'
import { getLocalChatKitRuntimeCache, type LocalChatKitRuntimeCache } from './runtime-cache'

const LINX_PLATFORM_PROVIDER_ID = 'undefineds'
const DEFAULT_LINX_PLATFORM_MODEL_ID = 'linx-lite'
const PREFLIGHT_CACHE_TTL_MS = 60_000
const PREFLIGHT_OPTIONAL_CONTEXT_TIMEOUT_MS = 4_000
const CHAT_HISTORY_LOAD_CONCURRENCY = 4
const ASSISTANT_HARNESS_POLL_INTERVAL_MS = 1_500
const ASSISTANT_HARNESS_POLL_TIMEOUT_MS = 10 * 60 * 1_000
const ASSISTANT_HARNESS_PROMPT_MAX_CHARS = 4_000
const ASSISTANT_HARNESS_HISTORY_MAX_ITEMS = 20
const ASSISTANT_HARNESS_ITEM_MAX_CHARS = 1_000

function readTrimmedStringField(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function extractHostSessionMetadataFields(payload: Record<string, unknown> | null): {
  sessionKey: string
  nativeSessionId: string
  cwd: string
  queuedMessageId: string
} {
  const result = payload?.result && typeof payload.result === 'object' && !Array.isArray(payload.result)
    ? payload.result as Record<string, unknown>
    : null
  return {
    sessionKey: readTrimmedStringField(result?.sessionKey, payload?.sessionKey),
    nativeSessionId: readTrimmedStringField(result?.nativeSessionId, payload?.nativeSessionId),
    cwd: readTrimmedStringField(result?.cwd, payload?.cwd),
    queuedMessageId: readTrimmedStringField(
      result?.messageId,
      payload?.messageId,
      result?.queueId,
      payload?.queueId,
      result?.jobId,
      payload?.jobId,
    ),
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Generation stopped by user', 'AbortError'))
  }
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(new DOMException('Generation stopped by user', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function readHostSessionErrorMessage(payload: Record<string, unknown> | null, fallback: string): string {
  if (!payload) return fallback
  const nested = payload.error && typeof payload.error === 'object' && !Array.isArray(payload.error)
    ? payload.error as Record<string, unknown>
    : null
  if (typeof nested?.message === 'string' && nested.message.trim()) return nested.message.trim()
  if (typeof payload.message === 'string' && payload.message.trim()) return payload.message.trim()
  if (typeof payload.error === 'string' && payload.error.trim()) return payload.error.trim()
  return fallback
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, concurrency), items.length)
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex++
      results[currentIndex] = await fn(items[currentIndex]!)
    }
  }))
  return results
}

function readChatIdFromThread(thread: ThreadMetadata): string | null {
  if (typeof thread.metadata?.chat_id !== 'string') {
    return null
  }
  return extractChatIdFromChatRef(thread.metadata.chat_id) ?? thread.metadata.chat_id
}

function isAbortError(error: unknown): boolean {
  if (typeof error === 'string') {
    return error === 'user_cancelled' || error === 'user-cancelled'
  }
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError'
}

type LocalChatKitStorePort = ChatKitStore<StoreContext> & {
  createAttachment?: (input: { name: string; mime_type: string }) => Attachment
  uploadAttachment?: (attachmentId: string, body: BodyInit, mimeType?: string, signal?: AbortSignal) => Promise<Attachment>
  readAttachmentBytes?: (attachmentId: string) => Promise<Uint8Array>
  loadAttachmentObjectUrl?: (attachmentId: string) => Promise<string>
  resolveItemUri?: (itemId: string) => string | null
  resolveThreadUri?: (threadId: string) => Promise<string>
  getSeededThreadIdsForChat?: (chatId: string) => string[] | null
  prefetchChatThreadItems?: (chatId: string, threadIds: readonly string[], context?: StoreContext) => Promise<void>
}

type ModelToolCallMessage = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

type ModelMessage =
  | { role: string; content: string | ModelContentPart[] | null; tool_calls?: ModelToolCallMessage[] }
  | { role: 'tool'; tool_call_id: string; content: string }

class ProviderCapabilityError extends Error {
  constructor(provider: string, capability: string) {
    super(`当前 AI 供应商 ${provider} 未声明 ${capability} 能力，请在“模型服务”中确认上游支持后启用。`)
    this.name = 'ProviderCapabilityError'
  }
}

class ServiceAccessRequiredError extends Error {
  constructor() {
    super('需要授权 Xpod AI 服务访问当前空间中的模型配置。')
    this.name = 'ServiceAccessRequiredError'
  }
}

const HOSTED_CLOUD_API_ORIGIN_BY_HOST: Readonly<Record<string, string>> = {
  'id.undefineds.cn': 'https://api.undefineds.cn',
  'pods.undefineds.cn': 'https://api.undefineds.cn',
  'api.undefineds.cn': 'https://api.undefineds.cn',
  'id.undefineds.co': 'https://api.undefineds.co',
  'pods.undefineds.co': 'https://api.undefineds.co',
  'api.undefineds.co': 'https://api.undefineds.co',
}

const HOSTED_CHATKIT_UNSUPPORTED_HTTP_STATUSES = new Set([404, 405, 501])
const HOSTED_CHATKIT_TRANSIENT_HTTP_STATUSES = new Set([408, 500, 502, 503, 504])
const HOSTED_CHATKIT_FALLBACK_HTTP_STATUSES = new Set([400, ...HOSTED_CHATKIT_TRANSIENT_HTTP_STATUSES])
const HOSTED_CHATKIT_UNSUPPORTED_SIGNAL_PATTERN = /(?:^|[\s:,"'{(\[])(runtime_required|waiting_runner|caller_dpop_replay_unsupported)(?:$|[\s:,"'})\]])/iu
const HOSTED_CHATKIT_TIMEOUT_PATTERN = /\b(?:timed?\s*out|etimedout|timeout)\b/iu
const HOSTED_CHATKIT_NETWORK_PATTERN = /\b(?:network|fetch failed|failed to fetch|econnrefused|econnreset|enotfound|socket hang up)\b/iu
const SAFE_ERROR_CODE_PATTERN = /^[a-z0-9_.-]{1,64}$/iu
const REASONING_EFFORT_RETRY_EXCLUDE_PATTERN = /(?:model_not_configured|invalid_api_key|authentication|unauthorized|insufficient_quota|rate_limit|context_length_exceeded)/iu

function shouldRetryWithoutReasoningEffort(status: number, body: string): boolean {
  if (status !== 400 && status !== 422 && status !== 500 && status !== 502) {
    return false
  }
  return !REASONING_EFFORT_RETRY_EXCLUDE_PATTERN.test(body)
}

class HostedChatKitFallbackError extends Error {
  public readonly cacheUnsupported: boolean
  public readonly reason: string

  constructor(reason: string, cacheUnsupported = true) {
    super(reason)
    this.name = 'HostedChatKitFallbackError'
    this.reason = reason
    this.cacheUnsupported = cacheUnsupported
  }
}

function resolveHostedChatKitCloudOrigin(podUrl?: string | null): string | null {
  const candidate = podUrl?.trim()
  if (!candidate) return null
  try {
    const parsed = new URL(candidate)
    return HOSTED_CLOUD_API_ORIGIN_BY_HOST[parsed.host.toLowerCase()] ?? null
  } catch {
    return null
  }
}

type HostedChatKitUnsupportedSignal = 'runtime_required' | 'waiting_runner' | 'caller_dpop_replay_unsupported'

type PodWorkerCheckResult =
  | { status: 'present'; source: 'cache' | 'pod' }
  | { status: 'absent'; source: 'cache' | 'pod' }
  | { status: 'unknown'; reason: 'auth_error' | 'transient_error' | 'query_error'; httpStatus?: number }

function matchHostedChatKitUnsupportedSignal(...values: Array<unknown>): HostedChatKitUnsupportedSignal | null {
  for (const value of values) {
    if (typeof value !== 'string' || !value.trim()) continue
    const match = HOSTED_CHATKIT_UNSUPPORTED_SIGNAL_PATTERN.exec(value)
    if (match?.[1]) {
      return match[1].toLowerCase() as HostedChatKitUnsupportedSignal
    }
  }
  return null
}

function matchesHostedChatKitUnsupportedSignal(...values: Array<unknown>): boolean {
  return matchHostedChatKitUnsupportedSignal(...values) !== null
}

function isTimeoutError(error: unknown): boolean {
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined
  if (name === 'TimeoutError') return true
  return error instanceof Error && HOSTED_CHATKIT_TIMEOUT_PATTERN.test(error.message)
}

function isNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) return true
  return error instanceof Error && HOSTED_CHATKIT_NETWORK_PATTERN.test(error.message)
}

function sanitizeDiagnosticCode(code: string | undefined, fallback: string): string {
  if (code && SAFE_ERROR_CODE_PATTERN.test(code)) return code.toLowerCase()
  return fallback
}

function isTransientHttpStatus(status: number): boolean {
  return HOSTED_CHATKIT_TRANSIENT_HTTP_STATUSES.has(status) || (status >= 500 && status <= 599 && status !== 501)
}

function classifyHostedChatKitError(
  error: unknown,
  hadRemoteThreadId: boolean,
): {
  fallback: boolean
  cacheUnsupported: boolean
  serviceAccessMissing: boolean
  reason: string
  status?: number
} {
  if (error instanceof HostedChatKitFallbackError) {
    return {
      fallback: true,
      cacheUnsupported: error.cacheUnsupported,
      serviceAccessMissing: false,
      reason: error.reason,
    }
  }

  if (error && typeof error === 'object' && typeof (error as { status?: unknown }).status === 'number') {
    const httpError = error as { status: number; code?: unknown; rawBody?: unknown; message?: unknown }
    const status = httpError.status
    const code = typeof httpError.code === 'string' ? httpError.code : undefined
    const rawBody = typeof httpError.rawBody === 'string' ? httpError.rawBody : ''
    const message = typeof httpError.message === 'string' ? httpError.message : ''

    if (status === 403 && (code === 'service_access_missing' || hasServiceAccessMissingCode(rawBody))) {
      return {
        fallback: false,
        cacheUnsupported: false,
        serviceAccessMissing: true,
        reason: 'service_access_missing',
        status,
      }
    }
    // Never let transient 408/5xx responses permanently poison origin capability cache,
    // even if their body mentions runtime_required or waiting_runner.
    if (isTransientHttpStatus(status)) {
      return {
        fallback: true,
        cacheUnsupported: false,
        serviceAccessMissing: false,
        reason: `http_${status}`,
        status,
      }
    }
    if (HOSTED_CHATKIT_UNSUPPORTED_HTTP_STATUSES.has(status)) {
      const staleThreadNotFound = status === 404
        && hadRemoteThreadId
        && /thread_not_found|thread not found/iu.test(`${code ?? ''} ${rawBody} ${message}`)
      return {
        fallback: true,
        cacheUnsupported: !staleThreadNotFound,
        serviceAccessMissing: false,
        reason: staleThreadNotFound ? 'thread_not_found' : `http_${status}`,
        status,
      }
    }
    const unsupportedSignal = matchHostedChatKitUnsupportedSignal(code, message, rawBody)
    if (unsupportedSignal) {
      return {
        fallback: true,
        cacheUnsupported: true,
        serviceAccessMissing: false,
        reason: unsupportedSignal,
        status,
      }
    }
    if (HOSTED_CHATKIT_FALLBACK_HTTP_STATUSES.has(status)) {
      return {
        fallback: true,
        cacheUnsupported: false,
        serviceAccessMissing: false,
        reason: sanitizeDiagnosticCode(code, `http_${status}`),
        status,
      }
    }
  }

  if (isTimeoutError(error)) {
    return { fallback: true, cacheUnsupported: false, serviceAccessMissing: false, reason: 'timeout' }
  }
  if (isNetworkError(error)) {
    return { fallback: true, cacheUnsupported: false, serviceAccessMissing: false, reason: 'network_error' }
  }
  if (error instanceof Error) {
    const unsupportedSignal = matchHostedChatKitUnsupportedSignal(error.message)
    if (unsupportedSignal) {
      return { fallback: true, cacheUnsupported: true, serviceAccessMissing: false, reason: unsupportedSignal }
    }
  }

  return { fallback: false, cacheUnsupported: false, serviceAccessMissing: false, reason: 'non_fallback_error' }
}

function classifyPodWorkerError(error: unknown): {
  reason: 'auth_error' | 'transient_error' | 'query_error'
  httpStatus?: number
} {
  const rawStatus = error && typeof error === 'object' ? (error as { status?: unknown }).status : undefined
  const httpStatus = typeof rawStatus === 'number' ? rawStatus : undefined
  if (httpStatus === 401 || httpStatus === 403) {
    return { reason: 'auth_error', httpStatus }
  }
  if (httpStatus !== undefined && isTransientHttpStatus(httpStatus)) {
    return { reason: 'transient_error', httpStatus }
  }
  if (isTimeoutError(error) || isNetworkError(error)) {
    return { reason: 'transient_error' }
  }
  return { reason: 'query_error', ...(httpStatus !== undefined ? { httpStatus } : {}) }
}

interface HostedChatKitTarget {
  origin: string
  podUrl: string
  workspace: string
  remoteThreadId?: string
}

interface HostedChatKitTurnResult {
  completed: boolean
  fullText: string
  annotations: ChatKitAnnotation[]
  discoveredRemoteThreadId?: string
  fallbackReason?: string
  fallbackStatus?: number
  cachedUnsupported?: boolean
}

function isRetryableGenerationError(error: unknown): boolean {
  if (error instanceof ServiceAccessRequiredError) return true
  if (isAbortError(error) || error instanceof ProviderCapabilityError) return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  if (error instanceof TypeError) return true
  const message = error instanceof Error ? error.message : String(error)
  if (/credential row.*missing.*secret|missing encrypted secret payload/iu.test(message)) return false
  return /network|fetch|connection|socket|timed?\s*out|econn|http\s+(?:408|429|5\d\d)|runtime error (?:408|429|5\d\d)|responses error (?:408|429|5\d\d)/iu.test(message)
}

function hasServiceAccessMissingCode(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { error?: string | { code?: string } }
    return payload.error === 'service_access_missing'
      || (typeof payload.error === 'object' && payload.error?.code === 'service_access_missing')
  } catch {
    return false
  }
}

function readRuntimeErrorFields(payload: unknown): { code?: string; message?: string } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {}
  const candidate = payload as Record<string, unknown>
  const error = candidate.error
  if (typeof error === 'string') return { message: error }
  if (!error || typeof error !== 'object' || Array.isArray(error)) return {}
  const errorRecord = error as Record<string, unknown>
  return {
    ...(typeof errorRecord.code === 'string' ? { code: errorRecord.code } : {}),
    ...(typeof errorRecord.message === 'string' ? { message: errorRecord.message } : {}),
  }
}

export function summarizeRuntimeError(body: string): string {
  try {
    const payload = JSON.parse(body) as Record<string, unknown>
    const outer = readRuntimeErrorFields(payload)
    const error = payload.error
    const details = error && typeof error === 'object' && !Array.isArray(error)
      ? (error as Record<string, unknown>).details
      : undefined
    const nestedBody = details && typeof details === 'object' && !Array.isArray(details)
      ? (details as Record<string, unknown>).body
      : undefined
    if (typeof nestedBody === 'string') {
      try {
        const nested = readRuntimeErrorFields(JSON.parse(nestedBody))
        if (nested.message || nested.code) {
          return [nested.code, nested.message].filter(Boolean).join(': ').slice(0, 500)
        }
      } catch {
        // The upstream body is optional diagnostic data and may not be JSON.
      }
    }
    if (outer.message || outer.code) {
      return [outer.code, outer.message].filter(Boolean).join(': ').slice(0, 500)
    }
  } catch {
    // Preserve a bounded fallback for non-JSON runtime errors.
  }
  return body.replace(/\s+/gu, ' ').trim().slice(0, 200)
}

function stripHistoricalImageParts(messages: ModelMessage[]): ModelMessage[] {
  return messages.map((message) => {
    if (!Array.isArray(message.content)) return message
    const content = message.content.filter((part) => part.type !== 'image_url')
    return {
      ...message,
      content: content.length > 0
        ? content
        : [{ type: 'text', text: '[历史图片已省略]' }],
    }
  })
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)))
  }
  return btoa(binary)
}

export interface LocalServiceOptions {
  store: LocalChatKitStorePort
  db: SolidDatabase
  webId: string
  authFetch: typeof fetch
  systemPrompt?: string
  onRelaySaved?: (threadId: string, uri: string, created: number) => void
  onServiceAccessRequired?: () => Promise<void> | void
  onRequestError?: (message: string) => void
  /** Browser-owned Pod credential for Matrix group messages; created on explicit consent. */
  matrixAccess?: MatrixInterfaceAccess
  onMatrixAuthorizationRequired?: () => Promise<void> | void
  attachmentThreadId?: string
}

export interface StreamingResult {
  type: 'streaming'
  stream(): AsyncIterable<Uint8Array>
}

export interface NonStreamingResult {
  type: 'non_streaming'
  json: string
}

export type ChatKitResult = StreamingResult | NonStreamingResult

interface ModelToolCallDelta {
  index: number
  id?: string
  name?: string
  argumentsDelta?: string
}

interface ModelStreamChunk {
  text: string
  annotations: ChatKitAnnotation[]
  toolCalls?: ModelToolCallDelta[]
  reasoningDelta?: string
}

interface ModelResponse {
  text: string
  annotations: ChatKitAnnotation[]
}

function isWebSearchRequested(inferenceOptions: unknown): boolean {
  if (!inferenceOptions || typeof inferenceOptions !== 'object') return false
  const toolChoice = (inferenceOptions as { tool_choice?: unknown }).tool_choice
  return Boolean(
    toolChoice
    && typeof toolChoice === 'object'
    && (toolChoice as { id?: unknown }).id === 'web_search',
  )
}

function isImageGenerationRequested(inferenceOptions: unknown): boolean {
  if (!inferenceOptions || typeof inferenceOptions !== 'object') return false
  const toolChoice = (inferenceOptions as { tool_choice?: unknown }).tool_choice
  return Boolean(toolChoice && typeof toolChoice === 'object' && (toolChoice as { id?: unknown }).id === 'image_generation')
}

function isImageGenerationModel(model: unknown): boolean {
  if (typeof model !== 'string') return false
  const modelId = model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : model
  return /^(?:gpt-image(?:-|$)|dall-e(?:-|$)|imagen(?:-|$)|flux(?:-|$))/iu.test(modelId)
}

function describeRuntimeToolProgress(name: string): { icon: string; text: string } {
  switch (classifyRuntimeTool(name)) {
    case 'search':
      return { icon: 'search', text: '正在搜索相关资料…' }
    case 'read':
      return { icon: 'document', text: '正在读取工作区内容…' }
    case 'write':
      return { icon: 'write', text: '工作区变更等待确认…' }
    case 'execute':
      return { icon: 'square-code', text: '正在运行工作区命令…' }
    default:
      return { icon: 'settings-slider', text: '正在使用工作区工具…' }
  }
}

function readBranchParentId(item: ThreadItem): string | undefined {
  const value = (item as ThreadItem & { parent_item_id?: unknown }).parent_item_id
  return typeof value === 'string' ? value : undefined
}

function readBranchId(item: ThreadItem): string | undefined {
  const value = (item as ThreadItem & { branch_id?: unknown }).branch_id
  return typeof value === 'string' ? value : undefined
}

function canonicalBranchRef(value: string): string {
  const branchRootPrefix = 'branch-root:'
  if (value.startsWith(branchRootPrefix)) {
    return `${branchRootPrefix}${canonicalBranchRef(value.slice(branchRootPrefix.length))}`
  }
  const hashIndex = value.lastIndexOf('#')
  return hashIndex >= 0 ? value.slice(hashIndex + 1) : value
}

function projectActiveBranchItems<T extends { data: ThreadItem[] }>(
  page: T,
  rawActive: unknown,
): T {
  if (!rawActive || typeof rawActive !== 'object') return page
  const active = rawActive as Record<string, unknown>
  const hidden = new Set<string>()
  const canonicalActive = new Map<string, string>()
  for (const [parentId, selectedId] of Object.entries(active)) {
    if (typeof selectedId === 'string') {
      canonicalActive.set(canonicalBranchRef(parentId), canonicalBranchRef(selectedId))
    }
  }

  for (const item of page.data) {
    const parentId = readBranchParentId(item)
    if (!parentId) continue
    const selectedId = canonicalActive.get(canonicalBranchRef(parentId))
    const itemId = canonicalBranchRef(item.id)
    if (selectedId && itemId !== selectedId) {
      hidden.add(itemId)
    }
  }

  let changed = true
  while (changed) {
    changed = false
    for (const item of page.data) {
      const parentId = readBranchParentId(item)
      const itemId = canonicalBranchRef(item.id)
      if (!hidden.has(itemId) && parentId && hidden.has(canonicalBranchRef(parentId))) {
        hidden.add(itemId)
        changed = true
      }
    }
  }

  return { ...page, data: page.data.filter((item) => !hidden.has(canonicalBranchRef(item.id))) }
}

function collectItemSubtreeIds(items: readonly ThreadItem[], rootId: string): Set<string> {
  const deleted = new Set<string>([rootId])
  let changed = true
  while (changed) {
    changed = false
    for (const item of items) {
      const parentId = readBranchParentId(item)
      if (!deleted.has(item.id) && parentId && deleted.has(parentId)) {
        deleted.add(item.id)
        changed = true
      }
    }
  }
  return deleted
}

function pruneActiveBranchSelections(
  rawActive: unknown,
  deletedIds: ReadonlySet<string>,
  items: readonly ThreadItem[],
): Record<string, string> {
  if (!rawActive || typeof rawActive !== 'object') return {}
  const next: Record<string, string> = {}
  for (const [parentId, selectedId] of Object.entries(rawActive as Record<string, unknown>)) {
    if (deletedIds.has(parentId) || typeof selectedId !== 'string') continue
    if (!deletedIds.has(selectedId)) {
      next[parentId] = selectedId
      continue
    }
    const replacement = [...items]
      .reverse()
      .find((item) => !deletedIds.has(item.id) && readBranchParentId(item) === parentId)
    if (replacement) next[parentId] = replacement.id
  }
  return next
}

function parseResponsesApiResult(value: unknown): ModelResponse {
  if (!value || typeof value !== 'object') {
    throw new Error('联网搜索没有返回可用的回答。请稍后重试。')
  }

  const response = value as { output_text?: unknown; output?: unknown }
  let text = ''
  let annotations: ChatKitAnnotation[] = []

  if (Array.isArray(response.output)) {
    for (const output of response.output) {
      if (!output || typeof output !== 'object') continue
      const content = (output as { content?: unknown }).content
      if (!Array.isArray(content)) continue

      for (const part of content) {
        if (!part || typeof part !== 'object') continue
        const outputPart = part as { type?: unknown; text?: unknown; annotations?: unknown }
        if (outputPart.type !== 'output_text' || typeof outputPart.text !== 'string') continue
        const offset = text.length
        text += outputPart.text
        const normalized = normalizeModelAnnotations(outputPart.annotations, outputPart.text.length)
          .map((annotation) => ({ ...annotation, index: offset + annotation.index }))
        annotations = mergeChatKitAnnotations(annotations, normalized)
      }
    }
  }

  if (!text && typeof response.output_text === 'string') {
    text = response.output_text
  }

  if (!text) {
    throw new Error('联网搜索没有返回可用的回答。请稍后重试。')
  }

  return { text, annotations }
}

function coerceModelStreamChunk(chunk: ModelStreamChunk | string): ModelStreamChunk {
  return typeof chunk === 'string'
    ? { text: chunk, annotations: [] }
    : {
        text: typeof chunk?.text === 'string' ? chunk.text : '',
        annotations: Array.isArray(chunk?.annotations) ? chunk.annotations : [],
        ...(Array.isArray(chunk?.toolCalls) && chunk.toolCalls.length > 0 ? { toolCalls: chunk.toolCalls } : {}),
        ...(typeof chunk?.reasoningDelta === 'string' && chunk.reasoningDelta ? { reasoningDelta: chunk.reasoningDelta } : {}),
      }
}

function extractToolCallDeltas(raw: unknown): ModelToolCallDelta[] {
  if (!Array.isArray(raw)) return []
  const deltas: ModelToolCallDelta[] = []
  for (let fallbackIndex = 0; fallbackIndex < raw.length; fallbackIndex += 1) {
    const entry = raw[fallbackIndex]
    if (!entry || typeof entry !== 'object') continue
    const record = entry as {
      index?: unknown
      id?: unknown
      function?: { name?: unknown; arguments?: unknown }
    }
    const index = typeof record.index === 'number' && Number.isInteger(record.index) && record.index >= 0
      ? record.index
      : fallbackIndex
    const id = typeof record.id === 'string' && record.id ? record.id : undefined
    const name = typeof record.function?.name === 'string' && record.function.name ? record.function.name : undefined
    const argumentsDelta = typeof record.function?.arguments === 'string' ? record.function.arguments : undefined
    if (id || name || argumentsDelta !== undefined) {
      deltas.push({ index, ...(id ? { id } : {}), ...(name ? { name } : {}), ...(argumentsDelta !== undefined ? { argumentsDelta } : {}) })
    }
  }
  return deltas
}

function parseJsonToolArguments(raw: string): Record<string, unknown> {
  const trimmed = raw.trim()
  if (!trimmed) return {}
  try {
    const parsed = JSON.parse(trimmed) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

type RuntimeThreadStatus = 'idle' | 'active' | 'paused' | 'completed' | 'error'

interface RuntimeThreadRecord {
  id: string
  threadId: string
  container?: string
  workspaceKind?: 'local-folder' | 'local-worktree' | 'pod-container'
  title: string
  repoPath?: string
  folderPath?: string
  tool: string
  status: RuntimeThreadStatus
  tokenUsage: number
}

interface ThreadAgentConfig {
  provider: string
  model: string
  instructions?: string
  contextRound?: number
  aiRuntimeLocation: AgentAiRuntimeLocation
  reasoningEffort?: AgentReasoningEffort
}

/** Thread metadata: files LinX created in this chat (written directly, no draft). */
const LINX_CREATED_FILES_KEY = 'linx_created_files'

function normalizeContextRound(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined
  return Math.min(100, Math.max(1, Math.floor(parsed)))
}

function modelMessageContainsText(message: ModelMessage, expected: string): boolean {
  if (!expected) return false
  const text = typeof message.content === 'string'
    ? message.content
    : Array.isArray(message.content)
      ? message.content
          .filter((part): part is Extract<ModelContentPart, { type: 'text' }> => part.type === 'text')
          .map((part) => part.text)
          .join('\n')
      : ''
  return text.includes(expected)
}


function normalizePlatformRuntimeModel(value: unknown): 'linx-lite' | 'linx' | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim()
  if (!normalized) return null

  if (normalized === 'linx-lite' || normalized === 'linx') {
    return normalized
  }

  if (normalized === 'undefineds/linx-lite') {
    return 'linx-lite'
  }

  if (normalized === 'undefineds/linx') {
    return 'linx'
  }

  return null
}

type RuntimeThreadEvent =
  | { type: 'meta'; ts: number; threadId: string }
  | { type: 'status'; ts: number; threadId: string; status: RuntimeThreadStatus }
  | { type: 'stdout'; ts: number; threadId: string; text: string }
  | { type: 'stderr'; ts: number; threadId: string; text: string }
  | { type: 'assistant_delta'; ts: number; threadId: string; text: string }
  | { type: 'assistant_done'; ts: number; threadId: string; text: string; annotations?: unknown[] }
  | { type: 'auth_required'; ts: number; threadId: string; method: string; url?: string; message?: string; options?: Array<{ label?: string; url?: string; method?: string }> }
  | { type: 'tool_call'; ts: number; threadId: string; requestId: string; name: string; arguments: string }
  | { type: 'exit'; ts: number; threadId: string; code: number | null; signal?: string }
  | { type: 'error'; ts: number; threadId: string; message: string }

/**
 * Chat Completions is the universal OpenAI-compatible baseline: a provider whose list only
 * mentions extras (e.g. image input) still routes plain text through Chat Completions. A
 * provider that declares Responses but not Chat Completions is Responses-only.
 */
function withChatCompletionsBaseline(declared: readonly string[]): string[] {
  const capabilities = new Set(declared)
  const responsesOnly = capabilities.has(AIConfigRuntimeCapability.responses)
    && !capabilities.has(AIConfigRuntimeCapability.chatCompletions)
  if (!responsesOnly) capabilities.add(AIConfigRuntimeCapability.chatCompletions)
  return [...capabilities]
}

interface GatewayModelEntry {
  provider: string
  model: string
  capabilities: string[]
}

interface TurnLookupCache {
  gatewayModelsPromise?: Promise<GatewayModelEntry[]>
}

function messagesContainImageParts(messages: readonly ModelMessage[]): boolean {
  return messages.some((message) => (
    Array.isArray(message.content)
    && message.content.some((part) => part.type === 'image_url')
  ))
}

export class LocalChatKitService {
  private store: LocalServiceOptions['store']
  private db: SolidDatabase
  private webId: string
  private authFetch: typeof fetch
  private systemPrompt: string
  private runtimeSidecar: RuntimeSidecarSink
  private readonly onRelaySaved?: LocalServiceOptions['onRelaySaved']
  private onServiceAccessRequired?: LocalServiceOptions['onServiceAccessRequired']
  private readonly onRequestError?: LocalServiceOptions['onRequestError']
  private matrixAccess?: MatrixInterfaceAccess
  private onMatrixAuthorizationRequired?: LocalServiceOptions['onMatrixAuthorizationRequired']
  private attachmentThreadId?: string
  private runtimeCache: LocalChatKitRuntimeCache
  private readonly attachmentModelPartCache = new Map<string, Promise<ModelContentPart[]>>()
  private readonly threadPersistQueues = new Map<string, Promise<void>>()
  private readonly pendingThreadItems = new Map<string, Map<string, ThreadItem>>()
  private readonly persistErrorsByThread = new Map<string, Map<string, unknown>>()
  private disposed = false

  constructor(options: LocalServiceOptions) {
    this.store = options.store
    this.db = options.db
    this.webId = options.webId
    this.authFetch = options.authFetch
    this.systemPrompt = options.systemPrompt ?? 'You are a helpful assistant.'
    this.onRelaySaved = options.onRelaySaved
    this.onServiceAccessRequired = options.onServiceAccessRequired
    this.onRequestError = options.onRequestError
    this.matrixAccess = options.matrixAccess
    this.onMatrixAuthorizationRequired = options.onMatrixAuthorizationRequired
    this.attachmentThreadId = options.attachmentThreadId
    this.runtimeCache = getLocalChatKitRuntimeCache(this.db, this.webId)
    this.runtimeSidecar = new RuntimeSidecarSink(this.db, this.webId)
  }

  private enqueueThreadPersist(
    threadId: string,
    task: () => Promise<void>,
    options?: { itemId?: string; errorContext?: string },
  ): Promise<void> {
    const previous = this.threadPersistQueues.get(threadId)
    const execute = async () => {
      if (previous) {
        await previous
      }
      try {
        await task()
        if (options?.itemId) {
          this.clearPersistError(threadId, options.itemId)
        }
      } catch (error) {
        if (options?.itemId) {
          let threadErrors = this.persistErrorsByThread.get(threadId)
          if (!threadErrors) {
            threadErrors = new Map()
            this.persistErrorsByThread.set(threadId, threadErrors)
          }
          threadErrors.set(options.itemId, error)
        }
        if (!this.disposed) {
          console.error(`[LocalChatKitService] Background persist failed (${options?.errorContext ?? threadId}):`, error)
          const message = formatErrorForUser(error, '消息保存失败，请稍后重试。')
          this.onRequestError?.(message)
        }
      }
    }
    const tail = execute().finally(() => {
      if (this.threadPersistQueues.get(threadId) === tail) {
        this.threadPersistQueues.delete(threadId)
      }
    })
    this.threadPersistQueues.set(threadId, tail)
    return tail
  }

  async flushThreadPersistence(threadId: string): Promise<void> {
    while (this.threadPersistQueues.has(threadId)) {
      const current = this.threadPersistQueues.get(threadId)
      if (!current) break
      await current
    }
  }

  dispose(): void {
    this.disposed = true
  }

  private trackPendingThreadItem(threadId: string, item: ThreadItem): void {
    let pending = this.pendingThreadItems.get(threadId)
    if (!pending) {
      pending = new Map()
      this.pendingThreadItems.set(threadId, pending)
    }
    pending.set(item.id, item)
  }

  private clearPendingThreadItem(threadId: string, itemId: string, expectedItem?: ThreadItem): void {
    const pending = this.pendingThreadItems.get(threadId)
    if (!pending) return
    if (expectedItem !== undefined && pending.get(itemId) !== expectedItem) return
    pending.delete(itemId)
    if (pending.size === 0) {
      this.pendingThreadItems.delete(threadId)
    }
  }

  private clearPersistError(threadId: string, itemId: string): void {
    const errors = this.persistErrorsByThread.get(threadId)
    if (!errors) return
    errors.delete(itemId)
    if (errors.size === 0) {
      this.persistErrorsByThread.delete(threadId)
    }
  }

  private mergePendingThreadItems(threadId: string, items: ThreadItem[]): ThreadItem[] {
    const pending = this.pendingThreadItems.get(threadId)
    if (!pending || pending.size === 0) return items
    const seen = new Set(items.map((item) => item.id))
    const extras: ThreadItem[] = []
    for (const [id, item] of pending) {
      if (!seen.has(id)) extras.push(item)
    }
    if (extras.length === 0) return items
    return [...items, ...extras].sort((left, right) => (left.created_at ?? 0) - (right.created_at ?? 0))
  }

  private enqueueUserMessagePersist(
    threadId: string,
    userMessage: ThreadItem,
    context: StoreContext,
  ): Promise<void> {
    const snapshot = snapshotThreadItem(userMessage)
    const persistContext = withoutSignal(context)
    this.trackPendingThreadItem(threadId, snapshot)
    return this.enqueueThreadPersist(
      threadId,
      async () => {
        await this.store.addThreadItem(threadId, snapshot, persistContext)
        this.clearPendingThreadItem(threadId, snapshot.id, snapshot)
      },
      { itemId: snapshot.id, errorContext: `addThreadItem ${snapshot.id}` },
    )
  }

  async process(requestBody: string, context: StoreContext): Promise<ChatKitResult> {
    let request: ChatKitReq
    try {
      request = JSON.parse(requestBody)
    } catch {
      throw new Error('Invalid JSON request body')
    }

    if (isStreamingReq(request)) {
      return {
        type: 'streaming',
        stream: () => this.processStreamingAsBytes(request, context),
      }
    }

    const result = await this.processNonStreaming(request, context)
    return {
      type: 'non_streaming',
      json: JSON.stringify(result),
    }
  }

  private async *processStreamingAsBytes(
    request: StreamingReq,
    context: StoreContext,
  ): AsyncIterable<Uint8Array> {
    const encoder = new TextEncoder()
    for await (const event of this.streamEvents(request, context)) {
      yield encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
    }
  }

  /**
   * A streaming request as ChatKit stream events, for adapters that do not
   * speak the ChatKit wire format (the AG-UI conversation surface). A failure
   * becomes one `error` event; a cancelled request ends quietly.
   */
  async *streamEvents(
    request: StreamingReq,
    context: StoreContext,
  ): AsyncIterable<ThreadStreamEvent> {
    try {
      yield* this.processStreaming(request, context)
    } catch (error: any) {
      if (isAbortError(error)) return
      // Matrix failures are already worded for the person and never describe the
      // Solid login; do not route them through the sign-in error mapper.
      if (!(error instanceof MatrixUserFacingError)) {
        console.error('[LocalChatKitService] Streaming request failed:', error)
      }
      const userMessage = error instanceof MatrixUserFacingError
        ? error.message
        : formatErrorForUser(error, '消息生成失败。请稍后重试。')
      yield {
        type: 'error',
        error: {
          code: 'internal_error',
          message: userMessage,
        },
      }
    }
  }

  /**
   * The active branch of a topic as the conversation surface needs it: every
   * item with its Pod message URI (AG-UI `messageId`), and the topic URI
   * (AG-UI `threadId`).
   */
  async loadConversation(threadId: string, context: StoreContext = {}): Promise<{
    thread: ThreadMetadata
    threadUri: string
    items: Array<{ item: ThreadItem; uri: string }>
    /** Items of the versions that are not shown (edits, regenerated answers), for the branch picker. */
    alternates: Array<{ item: ThreadItem; uri: string }>
  }> {
    const [thread, all] = await Promise.all([
      this.store.loadThread(threadId, context),
      this.loadAllThreadItems(threadId, context),
    ])
    const active = projectActiveBranchItems({ data: all }, thread.metadata?.active_branch_by_parent).data
    if (this.onRelaySaved && readChatIdFromThread(thread) === '__secretary__' && !readRemoteSuperAgentConfig(thread)) {
      for (const { uri, created } of pendingRelayCommands(active, id => this.resolveItemUri(id))) {
        this.onRelaySaved(threadId, uri, created)
      }
    }
    const shown = new Set(active.map((item) => item.id))
    const threadUri = (await this.store.resolveThreadUri?.(threadId)) ?? threadId
    const withUri = (item: ThreadItem) => ({ item, uri: this.store.resolveItemUri?.(item.id) ?? item.id })
    return {
      thread,
      threadUri,
      items: active.map(withUri),
      alternates: all.filter((item) => !shown.has(item.id)).map(withUri),
    }
  }

  /**
   * Best-effort background warmup when a chat opens so the first message turn
   * does not wait on Pod/gateway config lookups before starting the AI stream.
   */
  async warmup(threadId: string, context: StoreContext = {}): Promise<void> {
    try {
      const thread = await this.store.loadThread(threadId, context)
      const workspaceUri = typeof thread.metadata?.workspace === 'string' ? thread.metadata.workspace : null
      const turnCache: TurnLookupCache = {}
      await Promise.allSettled([
        this.resolveThreadAgentConfig(thread, turnCache),
        this.readWithdrawnCardsContext(),
        workspaceUri ? this.readProjectContextCached(workspaceUri) : Promise.resolve(''),
      ])
    } catch {
      // Warmup is strictly best-effort; never surface errors to the user.
    }
  }

  /** Ids of every thread of a chat; `currentThreadId` (where new messages go) is always included. */
  private async chatThreadIds(chatId: string, currentThreadId: string, context: StoreContext): Promise<string[]> {
    const normalizedChatId = extractChatIdFromChatRef(chatId) ?? chatId
    const seeded = this.store.getSeededThreadIdsForChat?.(normalizedChatId)
    if (seeded && seeded.length > 0) {
      if (!seeded.includes(currentThreadId)) seeded.push(currentThreadId)
      return seeded
    }
    const listed = await this.store.loadThreads(1000, undefined, 'asc', context)
    const ids = listed.data
      .filter((thread) => readChatIdFromThread(thread) === normalizedChatId)
      .map((thread) => thread.id)
    if (!ids.includes(currentThreadId)) ids.push(currentThreadId)
    return ids
  }

  /**
   * One continuous chat: the active branch of every thread of the chat merged
   * in time order, each message keeping its real Pod URI and the thread it
   * lives in. `currentThreadId` (where new messages go) is always included.
   */
  async loadChatConversation(chatId: string, currentThreadId: string, context: StoreContext = {}): Promise<{
    thread: ThreadMetadata
    threadUri: string
    items: Array<{ item: ThreadItem; uri: string; threadId: string }>
    alternates: Array<{ item: ThreadItem; uri: string; threadId: string }>
  }> {
    const ids = await this.chatThreadIds(chatId, currentThreadId, context)
    await this.store.prefetchChatThreadItems?.(chatId, ids, context)
    const loaded = await mapWithConcurrency(ids, CHAT_HISTORY_LOAD_CONCURRENCY, async (id) => ({
      id,
      conversation: await this.loadConversation(id, context),
    }))
    const current = loaded.find((entry) => entry.id === currentThreadId)!.conversation
    const items = mergeThreadTimelines(loaded.map(({ id, conversation }) => (
      conversation.items.map((entry) => ({ ...entry, threadId: id, createdAt: entry.item.created_at ?? 0 }))
    ))).map(({ createdAt: _createdAt, ...entry }) => entry)
    const alternates = loaded.flatMap(({ id, conversation }) => conversation.alternates.map((entry) => ({ ...entry, threadId: id })))
    return { thread: current.thread, threadUri: current.threadUri, items, alternates }
  }

  /** Every file attached to, or generated in, any thread of the chat (the chat is one timeline). */
  async loadChatAttachments(chatId: string, currentThreadId: string, context: StoreContext = {}): Promise<Attachment[]> {
    const ids = await this.chatThreadIds(chatId, currentThreadId, context)
    await this.store.prefetchChatThreadItems?.(chatId, ids, context)
    const perThread = await mapWithConcurrency(ids, CHAT_HISTORY_LOAD_CONCURRENCY, (id) => (
      this.loadAllThreadItems(id, context)
    ))
    const attachments = new Map<string, Attachment>()
    for (const item of perThread.flat()) {
      const own = 'attachments' in item ? (item as { attachments?: Attachment[] }).attachments ?? [] : []
      for (const attachment of own) attachments.set(attachment.id, attachment)
      if (item.type === 'generated_image' && item.attachment) attachments.set(item.attachment.id, item.attachment)
    }
    return [...attachments.values()]
  }

  /** Pod message URI of an item that has been persisted or loaded here. */
  resolveItemUri(itemId: string): string {
    return this.store.resolveItemUri?.(itemId) ?? itemId
  }

  private async *processStreaming(
    request: StreamingReq,
    context: StoreContext,
  ): AsyncIterable<ThreadStreamEvent> {
    switch (request.type) {
      case 'threads.create':
        yield* this.handleThreadsCreate(request.params, context, request.metadata)
        break
      case 'threads.add_user_message':
        yield* this.handleThreadsAddUserMessage(request.params, context)
        break
      case 'threads.add_client_tool_output':
        yield* this.handleThreadsAddClientToolOutput(request.params, context)
        break
      case 'threads.retry_after_item':
        yield* this.handleThreadsRetryAfterItem(request.params, context)
        break
      case 'threads.custom_action':
        yield* this.handleCustomAction(request.params, context)
        break
    }
  }

  private async *handleCustomAction(params: any, context: StoreContext): AsyncIterable<ThreadStreamEvent> {
    // ChatKit wraps actions as `{ action: { type, payload }, item_id? }`.
    // Keep accepting the former flattened shape for protocol compatibility.
    const actionEnvelope = params?.action
    const payload = actionEnvelope && typeof actionEnvelope === 'object'
      && actionEnvelope.payload && typeof actionEnvelope.payload === 'object'
      ? actionEnvelope.payload
      : params
    const action = typeof actionEnvelope === 'string'
      ? actionEnvelope
      : typeof actionEnvelope?.type === 'string'
        ? actionEnvelope.type
        : typeof payload?.action === 'string'
          ? payload.action
          : ''
    const threadId = typeof payload?.thread_id === 'string'
      ? payload.thread_id
      : typeof params?.thread_id === 'string'
        ? params.thread_id
        : ''
    const itemId = typeof payload?.item_id === 'string'
      ? payload.item_id
      : typeof params?.item_id === 'string'
        ? params.item_id
        : ''
    if (!threadId || !itemId) throw new Error('消息操作缺少 thread_id 或 item_id。')

    if (action === 'message.select_branch') {
      await this.flushThreadPersistence(threadId)
      const thread = await this.store.loadThread(threadId, context)
      const active = { ...(thread.metadata?.active_branch_by_parent as Record<string, string> | undefined) }
      const parentId = typeof payload?.parent_item_id === 'string' ? payload.parent_item_id : 'root'
      active[parentId] = itemId
      thread.metadata = { ...(thread.metadata ?? {}), active_branch_by_parent: active }
      thread.updated_at = nowTimestamp()
      await this.store.saveThread(thread, context)
      yield { type: 'thread.updated', thread } as ThreadStreamEvent
      return
    }

    if (action === 'message.delete') {
      await this.flushThreadPersistence(threadId)
      const thread = await this.store.loadThread(threadId, context)
      const items = await this.loadAllThreadItems(threadId, context)
      const deletedIds = collectItemSubtreeIds(items, itemId)
      for (const deletedId of deletedIds) {
        await this.store.deleteThreadItem(threadId, deletedId, context)
        this.clearPendingThreadItem(threadId, deletedId)
        this.clearPersistError(threadId, deletedId)
        yield { type: 'thread.item.deleted', thread_id: threadId, item_id: deletedId }
      }
      const active = pruneActiveBranchSelections(
        thread.metadata?.active_branch_by_parent,
        deletedIds,
        items,
      )
      thread.metadata = { ...(thread.metadata ?? {}), active_branch_by_parent: active }
      thread.updated_at = nowTimestamp()
      await this.store.saveThread(thread, context)
      return
    }

    if (action === 'message.regenerate') {
      await this.flushThreadPersistence(threadId)
      const item = await this.store.loadItem(threadId, itemId, context)
      if (item.type !== 'user_message') throw new Error('只能从用户消息重新生成回答。')
      const thread = await this.store.loadThread(threadId, context)
      yield* this.respond(thread, item, context, (item as any).inference_options, { selectResponseBranch: true })
      return
    }

    if (action === 'message.edit') {
      const text = typeof payload?.text === 'string' ? payload.text.trim() : ''
      if (!text) throw new Error('编辑后的消息不能为空。')
      await this.flushThreadPersistence(threadId)
      const item = await this.store.loadItem(threadId, itemId, context)
      if (item.type !== 'user_message') throw new Error('只有用户消息可以编辑。')
      const thread = await this.store.loadThread(threadId, context)
      const items = await this.loadAllThreadItems(threadId, context)
      const branchParentId = readBranchParentId(item)
        ?? `branch-root:${item.id}`
      const originalBranchId = readBranchId(item)
        ?? `branch-original:${item.id}`
      const original = {
        ...item,
        parent_item_id: branchParentId,
        branch_id: originalBranchId,
      } as ThreadItem
      await this.store.saveItem(threadId, original, context)
      await this.linkFollowingBranchItems(
        threadId,
        items,
        item.id,
        originalBranchId,
        context,
      )
      const branchId = `branch-${crypto.randomUUID()}`
      const edited = {
        ...item,
        id: this.store.generateItemId('user_message', { id: threadId } as ThreadMetadata, context),
        content: [{ type: 'input_text', text }],
        updated_at: nowTimestamp(),
        parent_item_id: branchParentId,
        branch_id: branchId,
        supersedes: item.id,
      } as ThreadItem
      await this.store.saveItem(threadId, edited, context)
      const active = { ...(thread.metadata?.active_branch_by_parent as Record<string, string> | undefined) }
      active[branchParentId] = edited.id
      thread.metadata = { ...(thread.metadata ?? {}), active_branch_by_parent: active }
      thread.updated_at = nowTimestamp()
      await this.store.saveThread(thread, context)
      yield { type: 'thread.updated', thread } as ThreadStreamEvent
      yield { type: 'thread.item.added', item: edited }
      if (payload?.regenerate === true) {
        yield* this.respond(
          thread,
          edited,
          context,
          (edited as any).inference_options,
          { selectResponseBranch: true },
        )
      }
      return
    }

    throw new Error(`不支持的消息操作：${action || 'unknown'}`)
  }

  private async processNonStreaming(
    request: NonStreamingReq,
    context: StoreContext,
  ): Promise<unknown> {
    switch (request.type) {
      case 'threads.get_by_id':
        return this.handleThreadsGetById(request.params, context)
      case 'threads.list':
        return this.handleThreadsList(request.params, context)
      case 'items.list':
        return this.handleItemsList(request.params, context)
      case 'items.feedback':
        return this.handleItemsFeedback(request.params, context)
      case 'attachments.create':
        if (!this.store.createAttachment) throw new Error('Attachment storage is unavailable')
        await this.assertAttachmentCapability(request.params, context)
        return this.store.createAttachment(request.params)
      case 'attachments.delete':
        await this.store.deleteAttachment(request.params.attachment_id, context)
        return {}
      case 'threads.update':
        return this.handleThreadsUpdate(request.params, context)
      case 'threads.delete':
        return this.handleThreadsDelete(request.params, context)
      default:
        return null
    }
  }

  private async assertAttachmentCapability(params: { mime_type?: unknown }, context: StoreContext): Promise<void> {
    if (typeof params.mime_type !== 'string' || !params.mime_type.toLowerCase().startsWith('image/')) return
    if (!this.attachmentThreadId) return

    const thread = await this.store.loadThread(this.attachmentThreadId, context)
    const agentConfig = await this.resolveThreadAgentConfig(thread)
    const platformModel = this.resolvePlatformModel(agentConfig)
    const runtimeThread = await this.getRuntimeThread(thread.id)
    if (runtimeThread) return

    const provider = platformModel ? 'undefineds' : (agentConfig?.provider ?? 'openai')
    const capabilities = await this.resolveModelCapabilities(provider, platformModel ?? agentConfig?.model)
    if (
      !capabilities.includes(AIConfigRuntimeCapability.imageInput)
      && !capabilities.includes(AIConfigRuntimeCapability.imageEditing)
    ) {
      throw new Error('此模型不支持图像输入。请尝试其他模型')
    }
  }

  private async *handleThreadsCreate(
    params: any,
    context: StoreContext,
    metadata?: Record<string, unknown>,
  ): AsyncIterable<ThreadStreamEvent> {
    const threadId = this.store.generateThreadId(context)
    const now = nowTimestamp()
    const thread: ThreadMetadata = {
      id: threadId,
      status: { type: 'active' },
      created_at: now,
      updated_at: now,
      metadata: metadata && Object.keys(metadata).length > 0 ? metadata : undefined,
    }

    await this.store.saveThread(thread, context)
    yield { type: 'thread.created', thread }

    if (params.input) {
      const userMessage = await this.createUserMessage(
        threadId,
        params.input.content,
        params.input.attachments,
        params.input.inference_options,
        thread,
        context,
        undefined,
        params.input.citation,
      )
      const matrixSent = await this.trySendMatrixUserMessage(thread, userMessage)
      if (matrixSent) {
        yield { type: 'thread.item.added', item: userMessage }
        yield { type: 'thread.item.done', item: userMessage }
        return
      }
      void this.enqueueUserMessagePersist(threadId, userMessage, context)
      yield { type: 'thread.item.added', item: userMessage }
      yield { type: 'thread.item.done', item: userMessage }
      yield* this.respond(thread, userMessage, context, params.input.inference_options, {
        preloadedItems: [userMessage],
      })
    }
  }

  private async *handleThreadsAddUserMessage(
    params: any,
    context: StoreContext,
  ): AsyncIterable<ThreadStreamEvent> {
    const [thread, items] = await Promise.all([
      this.store.loadThread(params.thread_id, context),
      this.loadAllThreadItems(params.thread_id, context),
    ])
    const activeItems = projectActiveBranchItems(
      { data: items },
      thread.metadata?.active_branch_by_parent,
    ).data
    const parentItem = activeItems[activeItems.length - 1]
    const userMessage = await this.createUserMessage(
      params.thread_id,
      params.input.content,
      params.input.attachments,
      params.input.inference_options,
      thread,
      context,
      parentItem,
      params.input.citation,
    )
    const matrixSent = await this.trySendMatrixUserMessage(thread, userMessage)
    if (matrixSent) {
      yield { type: 'thread.item.added', item: userMessage }
      yield { type: 'thread.item.done', item: userMessage }
      return
    }
    void this.enqueueUserMessagePersist(params.thread_id, userMessage, context)
    yield { type: 'thread.item.added', item: userMessage }
    yield { type: 'thread.item.done', item: userMessage }
    yield* this.respond(thread, userMessage, context, params.input.inference_options, {
      preloadedItems: [...items, userMessage],
    })
  }

  private async *handleThreadsAddClientToolOutput(
    params: any,
    context: StoreContext,
  ): AsyncIterable<ThreadStreamEvent> {
    await this.flushThreadPersistence(params.thread_id)
    const item = await this.store.loadItem(params.thread_id, params.item_id, context)
    if (item.type !== 'client_tool_call') {
      return
    }

    const updatedItem = {
      ...item,
      output: params.output,
      status: 'completed' as const,
    }
    await this.store.saveItem(params.thread_id, updatedItem, context)
    yield { type: 'thread.item.done', item: updatedItem }

    const runtimeThread = await this.getRuntimeThread(params.thread_id)
    if (!runtimeThread) {
      return
    }

    const thread = await this.store.loadThread(params.thread_id, context)
    const chatId = readChatIdFromThread(thread) ?? 'default'
    const assistantItem = this.createAssistantItem(thread, context)
    await this.store.addThreadItem(thread.id, assistantItem, context)
    yield { type: 'thread.item.added', item: assistantItem }

    yield* this.streamRuntimeToolResponse(
      runtimeThread,
      thread,
      chatId,
      updatedItem.call_id,
      params.output,
      assistantItem,
      assistantItem.id,
      context,
    )
  }

  private async *handleThreadsRetryAfterItem(
    params: any,
    context: StoreContext,
  ): AsyncIterable<ThreadStreamEvent> {
    await this.flushThreadPersistence(params.thread_id)
    const thread = await this.store.loadThread(params.thread_id, context)
    const items = await this.loadAllThreadItems(params.thread_id, context)
    let lastUserMessage: ThreadItem | undefined

    for (const item of items) {
      if (item.type === 'user_message') lastUserMessage = item
      if (item.id === params.item_id) break
    }

    if (lastUserMessage) {
      await this.linkFollowingResponseItems(
        params.thread_id,
        items,
        lastUserMessage.id,
        readBranchId(lastUserMessage) ?? `branch:${lastUserMessage.id}`,
        context,
      )
      const inferenceOptions = lastUserMessage.type === 'user_message'
        ? lastUserMessage.inference_options
        : undefined
      if (inferenceOptions) {
        yield* this.respond(thread, lastUserMessage, context, inferenceOptions, { selectResponseBranch: true })
      } else {
        yield* this.respond(thread, lastUserMessage, context, undefined, { selectResponseBranch: true })
      }
    }
  }

  private async handleThreadsGetById(params: any, context: StoreContext) {
    const thread = await this.store.loadThread(params.thread_id, context)
    const items = await this.store.loadThreadItems(params.thread_id, undefined, 50, 'desc', context)
    const sorted = [...items.data].sort((left, right) => (left.created_at ?? 0) - (right.created_at ?? 0))
    const chronologicalItems = {
      ...items,
      data: this.mergePendingThreadItems(params.thread_id, sorted),
    }
    const projected = projectActiveBranchItems(chronologicalItems, thread.metadata?.active_branch_by_parent)
    return {
      ...thread,
      items: {
        ...projected,
        data: await Promise.all(projected.data.map((item) => this.hydrateItemAttachmentUrls(item))),
      },
    }
  }

  private async handleThreadsList(params: any, context: StoreContext) {
    return this.store.loadThreads(params?.limit ?? 20, params?.after, params?.order ?? 'desc', context)
  }

  private async handleItemsList(params: any, context: StoreContext) {
    const page = await this.store.loadThreadItems(params.thread_id, params.after, params.limit ?? 50, params.order ?? 'asc', context)
    const thread = await this.store.loadThread(params.thread_id, context)
    const order = params.order ?? 'asc'
    const pageWithPending = (() => {
      if (params.after) return page
      const chronological = order === 'desc' ? [...page.data].reverse() : page.data
      const merged = this.mergePendingThreadItems(params.thread_id, chronological)
      if (merged === chronological) return page
      return { ...page, data: order === 'desc' ? [...merged].reverse() : merged }
    })()
    const projected = projectActiveBranchItems(pageWithPending, thread.metadata?.active_branch_by_parent)
    return {
      ...projected,
      data: await Promise.all(projected.data.map((item) => this.hydrateItemAttachmentUrls(item))),
    }
  }

  private async handleItemsFeedback(params: any, context: StoreContext) {
    await this.flushThreadPersistence(params.thread_id)
    const itemIds = Array.isArray(params.item_ids) ? params.item_ids : []
    await Promise.all(itemIds.map(async (itemId: string) => {
      const item = await this.store.loadItem(params.thread_id, itemId, context) as ThreadItem & Record<string, unknown>
      item.feedback = params.kind
      await this.store.saveItem(params.thread_id, item, context)
    }))
    return {}
  }

  async uploadAttachment(attachmentId: string, body: BodyInit, mimeType?: string, signal?: AbortSignal) {
    if (!this.store.uploadAttachment) throw new Error('Attachment storage is unavailable')
    return this.store.uploadAttachment(attachmentId, body, mimeType, signal)
  }

  private async handleThreadsUpdate(params: any, context: StoreContext) {
    await this.flushThreadPersistence(params.thread_id)
    const thread = await this.store.loadThread(params.thread_id, context)
    if (params.title !== undefined) {
      thread.title = params.title
    }
    thread.updated_at = nowTimestamp()
    await this.store.saveThread(thread, context)
    return thread
  }

  private async handleThreadsDelete(params: any, context: StoreContext) {
    await this.flushThreadPersistence(params.thread_id)
    await this.store.deleteThread(params.thread_id, context)
    this.pendingThreadItems.delete(params.thread_id)
    this.persistErrorsByThread.delete(params.thread_id)
    return { success: true }
  }

  private async *respond(
    ...args: Parameters<LocalChatKitService['generateResponse']>
  ): AsyncIterable<ThreadStreamEvent> {
    // A chat with a human contact only stores/delivers the message; no AI run.
    if (await this.isHumanOnlyThread(args[0])) return
    const notice = relayNotice(readChatIdFromThread(args[0]), args[1], Boolean(readRemoteSuperAgentConfig(args[0])))
    if (notice) {
      // Relay commands need the persisted message IRI before registering receipt
      // tracking, and pairing markers need the Thread persisted in the index.
      await this.flushThreadPersistence(args[0].id)
      if (args[1].type === 'user_message' && args[1].content[0]?.type === 'input_text'
        && pairingMarker.test(args[1].content[0].text.trim())) {
        await this.store.saveThread(args[0], args[2])
      }
      if (!this.persistErrorsByThread.get(args[0].id)?.has(args[1].id)) {
        this.onRelaySaved?.(args[0].id, this.resolveItemUri(args[1].id), args[1].created_at)
      }
      yield { type: 'progress_update', icon: 'inbox', text: notice }
      return
    }
    const waitingItemId = generateId('waiting-toolbar')
    yield createWaitingToolbarEvent(args[0].id, waitingItemId)
    let waiting = true
    let pendingAssistant: ThreadStreamEvent | undefined
    for await (const event of this.generateResponse(...args)) {
      // Keep the transient toolbar visible until the first content event.
      if (event.type === 'thread.item.added' && (event.item as ThreadItem | undefined)?.type === 'assistant_message'
        && !pendingAssistant) {
        pendingAssistant = event
        continue
      }
      if (waiting && event.type === 'progress_update') {
        const updated = createWaitingToolbarEvent(args[0].id, waitingItemId, String(event.text ?? '处理中…'))
        yield { ...updated, type: 'thread.item.replaced' }
        continue
      }
      if (waiting) {
        yield { type: 'thread.item.removed', item_id: waitingItemId }
        waiting = false
      }
      if (pendingAssistant && event.type !== 'progress_update') {
        yield pendingAssistant
        pendingAssistant = undefined
      }
      yield event
    }
    if (waiting) yield { type: 'thread.item.removed', item_id: waitingItemId }
  }

  private async *generateResponse(
    thread: ThreadMetadata,
    userMessage: ThreadItem,
    context: StoreContext,
    inferenceOptions?: any,
    responseOptions: { selectResponseBranch?: boolean; preloadedItems?: ThreadItem[] } = {},
  ): AsyncIterable<ThreadStreamEvent> {
    const assistantItem = this.createAssistantItem(thread, context, userMessage) as any
    const assistantItemId = assistantItem.id
    const persistContext = withoutSignal(context)
    let assistantPersisted = false
    const persistAssistant = (itemSnapshot: ThreadItem): Promise<void> => {
      const snapshot = snapshotThreadItem(itemSnapshot)
      this.trackPendingThreadItem(thread.id, snapshot)
      return this.enqueueThreadPersist(
        thread.id,
        async () => {
          if (assistantPersisted) {
            await this.store.saveItem(thread.id, snapshot, persistContext)
          } else {
            await this.store.addThreadItem(thread.id, snapshot, persistContext)
            assistantPersisted = true
          }
          this.clearPendingThreadItem(thread.id, snapshot.id, snapshot)
        },
        { itemId: snapshot.id, errorContext: `persist assistant ${snapshot.id}` },
      )
    }
    const enqueueSaveThread = (targetThread: ThreadMetadata, label: string, ignoreErrors = false): Promise<void> => {
      const snapshot = snapshotThread(targetThread)
      return this.enqueueThreadPersist(
        thread.id,
        async () => {
          if (ignoreErrors) {
            try {
              await this.store.saveThread(snapshot, persistContext)
            } catch {
              // ignore optional metadata errors (e.g. auto-title)
            }
            return
          }
          await this.store.saveThread(snapshot, persistContext)
        },
        { errorContext: `saveThread ${label} ${thread.id}` },
      )
    }

    const webSearchRequested = isWebSearchRequested(inferenceOptions)
    const explicitImageRequested = isImageGenerationRequested(inferenceOptions)
    const workspaceUri = typeof thread.metadata?.workspace === 'string' ? thread.metadata.workspace : null
    const turnCache: TurnLookupCache = {}
    // Start independent read lookups in parallel. Assistant items stay in memory
    // until a terminal state so we never write an empty placeholder to the Pod
    // or stall LLM requests on Pod storage locks.
    const withdrawnContextPromise = this.readWithdrawnCardsContext()
    const projectContextPromise = workspaceUri
      ? this.readProjectContextCached(workspaceUri)
      : Promise.resolve('')
    const userTextPromise = this.buildRuntimeUserText(userMessage, withdrawnContextPromise)
    const agentConfigPromise = this.resolveThreadAgentConfig(thread, turnCache)
    const candidateRuntimeThreadPromise = webSearchRequested || explicitImageRequested
      ? Promise.resolve(null)
      : this.getRuntimeThread(thread.id)
    // Suppress unhandled rejection warnings if another operation throws first.
    void withdrawnContextPromise.catch(() => undefined)
    void projectContextPromise.catch(() => undefined)
    void userTextPromise.catch(() => undefined)
    void agentConfigPromise.catch(() => undefined)
    void candidateRuntimeThreadPromise.catch(() => undefined)

    if (responseOptions.selectResponseBranch) {
      const active = { ...(thread.metadata?.active_branch_by_parent as Record<string, string> | undefined) }
      active[userMessage.id] = assistantItem.id
      thread.metadata = { ...(thread.metadata ?? {}), active_branch_by_parent: active }
      thread.updated_at = nowTimestamp()
      void enqueueSaveThread(thread, 'branch')
    }
    yield { type: 'thread.item.added', item: assistantItem }

    let fullText = ''
    let annotations: ChatKitAnnotation[] = []

    try {
      const [userText, agentConfig, candidateRuntimeThread] = await Promise.all([
        userTextPromise,
        agentConfigPromise,
        candidateRuntimeThreadPromise,
      ])
      const originalUserText = userMessage.type === 'user_message'
        ? extractUserMessageText(userMessage.content)
        : ''
      let cachedMessages: ModelMessage[] | null = null
      const loadMessages = async (): Promise<ModelMessage[]> => {
        if (cachedMessages) return cachedMessages
        const built = await this.buildConversationHistory(
          thread.id,
          context,
          agentConfig?.contextRound,
          userMessage.id,
          responseOptions.preloadedItems ? { items: responseOptions.preloadedItems, thread } : undefined,
          withdrawnContextPromise,
          projectContextPromise,
        )
        if (!built.some((message) => message.role === 'user' && modelMessageContainsText(message, originalUserText))) {
          built.push({ role: 'user', content: userText })
        }
        cachedMessages = built
        return built
      }
      const selectedModel = inferenceOptions?.model ?? agentConfig?.model ?? 'gpt-4o-mini'
      // Image-only models are an explicit routing signal even when the composer
      // did not attach the optional image-generation tool choice.
      const imageGenerationRequested = explicitImageRequested
        || isImageGenerationModel(selectedModel)
      const sourceImageAttachment = imageGenerationRequested && userMessage.type === 'user_message'
        ? userMessage.attachments?.find((attachment) => attachment.type === 'image')
        : undefined
      const platformModel = this.resolvePlatformModel(agentConfig, inferenceOptions?.model)
        ?? (webSearchRequested && !agentConfig ? 'linx-lite' : null)
      // An explicitly selected composer tool is a per-message routing decision.
      // It must not be swallowed by a long-lived coding/runtime session.
      const runtimeThread = webSearchRequested || imageGenerationRequested ? null : candidateRuntimeThread

      const remoteSuperAgent = !webSearchRequested && !imageGenerationRequested
        ? readRemoteSuperAgentConfig(thread)
        : null
      const assistantHarness = !webSearchRequested && !imageGenerationRequested
        ? readThreadAssistantHarness(thread.metadata)
        : null

      const hostedChatKitTarget = this.resolveHostedChatKitTarget({
        thread,
        userMessage,
        agentConfig,
        platformModel,
        runtimeThread,
        remoteSuperAgent,
        webSearchRequested,
        imageGenerationRequested,
        workspaceUri,
      })

      if (runtimeThread) {
        const chatId = readChatIdFromThread(thread) ?? 'default'
        for await (const event of this.streamRuntimeResponse(
          runtimeThread,
          thread,
          userText,
          chatId,
          assistantItem,
          assistantItemId,
          context,
          persistAssistant,
          (toolItem) => {
            const snapshot = snapshotThreadItem(toolItem)
            this.trackPendingThreadItem(thread.id, snapshot)
            return this.enqueueThreadPersist(
              thread.id,
              async () => {
                await this.store.addThreadItem(thread.id, snapshot, persistContext)
                this.clearPendingThreadItem(thread.id, snapshot.id, snapshot)
              },
              { itemId: snapshot.id, errorContext: `addThreadItem tool ${snapshot.id}` },
            )
          },
        )) {
          if (event.type === 'thread.item.updated') {
            const delta = (event as any).update?.delta
            if (typeof delta === 'string') {
              fullText += delta
            }
          }

          if (event.type === 'thread.item.done') {
            const text = (event as any).item?.content?.[0]?.text
            if (typeof text === 'string') {
              fullText = text
            }
          }

          yield event
        }
      } else if (remoteSuperAgent) {
        yield {
          type: 'progress_update',
          icon: 'settings-slider',
          text: `正在连接 ${remoteSuperAgent.label || remoteSuperAgent.deviceId || '设备'}…`,
        } as ThreadStreamEvent
        const podUrl = resolveCurrentPodBaseUrl(this.db)
        const { XpodTasksClient } = await import('@/modules/tasks/xpod-tasks-client')
        const client = new XpodTasksClient({
          apiOrigin: remoteSuperAgent.origin,
          podUrl,
          authFetch: this.authFetch,
        })
        const effectiveReasoningEffort = resolveWireReasoningEffort(
          inferenceOptions?.reasoning_effort ?? agentConfig?.reasoningEffort,
          platformModel ?? selectedModel,
        )
        let discoveredRemoteThreadId = remoteSuperAgent.remoteThreadId
        for await (const remoteEvent of client.streamChatKitTurn({
          config: remoteSuperAgent,
          userText: originalUserText || userText,
          model: platformModel ?? (typeof selectedModel === 'string' ? selectedModel : undefined),
          reasoningEffort: effectiveReasoningEffort,
          signal: context.signal as AbortSignal | undefined,
        })) {
          if (remoteEvent.type === 'thread.created' && (remoteEvent as any).thread?.id) {
            discoveredRemoteThreadId = String((remoteEvent as any).thread.id)
            continue
          }
          if (remoteEvent.type === 'thread.item.updated') {
            const update = (remoteEvent as any).update
            if (update?.type === 'assistant_message.content_part.text_delta' && typeof update.delta === 'string') {
              fullText += update.delta
              yield createAssistantTextDeltaEvent(assistantItemId, update.delta)
            }
            continue
          }
          if (remoteEvent.type === 'thread.item.done' && (remoteEvent as any).item?.type === 'assistant_message') {
            const content = (remoteEvent as any).item?.content
            const doneText = Array.isArray(content)
              ? content.filter((part: any) => part?.type === 'output_text' && typeof part.text === 'string').map((part: any) => part.text).join('')
              : ''
            if (doneText && !fullText) {
              fullText = doneText
              yield createAssistantTextDeltaEvent(assistantItemId, doneText)
            } else if (doneText) {
              fullText = doneText
            }
            continue
          }
          if (remoteEvent.type === 'progress_update') {
            yield remoteEvent
            continue
          }
          if (remoteEvent.type === 'error') {
            const message = (remoteEvent as any).error?.message || '设备对话返回错误'
            throw new Error(message)
          }
        }
        if (discoveredRemoteThreadId && discoveredRemoteThreadId !== remoteSuperAgent.remoteThreadId) {
          thread.metadata = {
            ...(thread.metadata ?? {}),
            superagentRemote: { ...remoteSuperAgent, remoteThreadId: discoveredRemoteThreadId },
          }
          thread.updated_at = nowTimestamp()
          void enqueueSaveThread(thread, 'remoteSuperAgent')
        }
        if (!fullText.trim()) {
          throw new Error('设备未返回文本回复，请检查设备在线状态。')
        }
        assistantItem.content = [{ type: 'output_text', text: fullText, annotations }]
        assistantItem.status = 'completed'
        void persistAssistant(assistantItem)
        console.info('[LocalChatKitService] Turn routed', {
          route: 'remote_superagent',
          origin: remoteSuperAgent.origin,
        })
        yield { type: 'thread.item.done', item: assistantItem }
        return
      } else if (assistantHarness) {
        const podUrl = resolveCurrentPodBaseUrl(this.db)
        const gatewayOrigin = resolveXpodApiOrigin(podUrl, this.webId)
        if (!podUrl || !gatewayOrigin) {
          throw new Error('当前无法解析空间网关地址，请检查登录状态后重试。')
        }
        const chatId = readChatIdFromThread(thread) ?? ''
        const sessionLike = { fetch: this.authFetch }
        const signal = context.signal as AbortSignal | undefined
        const currentUserText = originalUserText || userText
        const displayName = assistantHarness.harnessName || assistantHarness.harnessId

        let finalReplyText = ''
        const persistHarnessMetadataUpdate = async (patch: {
          sessionKey?: string
          nativeSessionId?: string
          cwd?: string
        }) => {
          const nextSessionKey = patch.sessionKey?.trim() || ''
          const nextNativeSessionId = patch.nativeSessionId?.trim() || ''
          const nextCwd = patch.cwd?.trim() || ''
          if (
            (!nextSessionKey || nextSessionKey === (assistantHarness.sessionKey ?? ''))
            && (!nextNativeSessionId || nextNativeSessionId === (assistantHarness.nativeSessionId ?? ''))
            && (!nextCwd || nextCwd === (assistantHarness.cwd ?? ''))
          ) {
            return
          }
          const nextHarness: ThreadAssistantHarness = {
            ...assistantHarness,
            ...(nextSessionKey ? { sessionKey: nextSessionKey } : {}),
            ...(nextNativeSessionId ? { nativeSessionId: nextNativeSessionId } : {}),
            ...(nextCwd ? { cwd: nextCwd } : {}),
            updatedAt: new Date().toISOString(),
          }
          thread.metadata = writeThreadAssistantHarnessMetadata(thread.metadata, nextHarness)
          thread.updated_at = nowTimestamp()
          await enqueueSaveThread(thread, 'assistantHarness')
        }

        if (!assistantHarness.sessionKey) {
          yield {
            type: 'progress_update',
            icon: 'settings-slider',
            text: `正在连接 ${displayName}…`,
          } as ThreadStreamEvent
          const bootPrompt = await this.buildAssistantHarnessBootPrompt({
            thread,
            chatId,
            userMessageId: userMessage.id,
            currentUserText,
            instructions: agentConfig?.instructions,
            podUrl,
            context,
            preloadedItems: responseOptions.preloadedItems,
          })
          const started = await startHostSession(gatewayOrigin, sessionLike, podUrl, {
            deviceId: assistantHarness.deviceId,
            harnessId: assistantHarness.harnessId,
            ...(assistantHarness.cwd ? { cwd: assistantHarness.cwd } : {}),
            ...(assistantHarness.model ? { model: assistantHarness.model } : {}),
            prompt: bootPrompt,
            signal,
          })
          let finalSessionKey = started.sessionKey ?? ''
          let finalNativeSessionId = started.nativeSessionId ?? ''
          let finalCwd = started.cwd ?? ''
          finalReplyText = started.replyText ?? ''
          if (started.status === 'queued' || started.status === 'running') {
            yield {
              type: 'progress_update',
              text: `${displayName} 正在创建会话并处理中…`,
            } as ThreadStreamEvent
            const polled = await this.pollAssistantHarnessJob({
              gatewayOrigin,
              podUrl,
              payload: started.raw,
              signal,
              errorPrefix: '宿主机新建会话',
            })
            finalSessionKey = polled.sessionKey || finalSessionKey
            finalNativeSessionId = polled.nativeSessionId || finalNativeSessionId
            finalCwd = polled.cwd || finalCwd
            finalReplyText = polled.replyText || finalReplyText
          }
          await persistHarnessMetadataUpdate({
            sessionKey: finalSessionKey,
            nativeSessionId: finalNativeSessionId,
            cwd: finalCwd,
          })
        } else {
          const continued = await continueHostSession(gatewayOrigin, sessionLike, podUrl, {
            sessionKey: assistantHarness.sessionKey,
            mode: 'resume',
            ...(assistantHarness.model ? { model: assistantHarness.model } : {}),
            ...(assistantHarness.cwd ? { cwd: assistantHarness.cwd } : {}),
            deviceId: assistantHarness.deviceId,
            harnessId: assistantHarness.harnessId,
            ...(assistantHarness.nativeSessionId ? { nativeSessionId: assistantHarness.nativeSessionId } : {}),
            prompt: currentUserText,
            signal,
          })
          if (signal?.aborted) {
            throw new DOMException('Generation stopped by user', 'AbortError')
          }
          if (continued.status === 200) {
            const meta = extractHostSessionMetadataFields(continued.payload)
            await persistHarnessMetadataUpdate({
              sessionKey: meta.sessionKey,
              nativeSessionId: meta.nativeSessionId,
              cwd: meta.cwd,
            })
            if (continued.payload?.queued === true || continued.payload?.delivery === 'queued') {
              finalReplyText = meta.queuedMessageId
                ? `消息已排入 ${displayName} 宿主机队列（队列 ID：${meta.queuedMessageId}），将在当前会话处理完成后执行。`
                : `消息已排入 ${displayName} 宿主机队列，将在当前会话处理完成后执行。`
            } else {
              finalReplyText = extractHostSessionReplyText(continued.payload)
            }
          } else if (continued.status === 202) {
            const jobStatus = typeof continued.payload?.status === 'string' ? continued.payload.status : ''
            if (jobStatus === 'pending_handoff') {
              throw new Error(readHostSessionErrorMessage(continued.payload, '宿主机设备尚未连接，请上线后重试。'))
            }
            if (jobStatus !== 'queued' && jobStatus !== 'running') {
              throw new Error(`宿主机续聊返回了暂不支持的状态：${jobStatus || 'unknown'}。`)
            }
            yield {
              type: 'progress_update',
              text: `${displayName} 正在处理中，等待回复…`,
            } as ThreadStreamEvent
            const polled = await this.pollAssistantHarnessJob({
              gatewayOrigin,
              podUrl,
              payload: continued.payload,
              signal,
              errorPrefix: '宿主机续聊',
            })
            await persistHarnessMetadataUpdate({
              sessionKey: polled.sessionKey,
              nativeSessionId: polled.nativeSessionId,
              cwd: polled.cwd,
            })
            finalReplyText = polled.replyText
          } else {
            throw new Error(
              readHostSessionErrorMessage(
                continued.payload,
                `宿主机续聊请求失败（HTTP ${continued.status}）。`,
              ),
            )
          }
        }

        if (!finalReplyText.trim()) {
          throw new Error('宿主机未返回文本回复，请检查设备与 CLI 登录状态。')
        }
        fullText = finalReplyText
        yield createAssistantTextDeltaEvent(assistantItemId, fullText)
        assistantItem.content = [{ type: 'output_text', text: fullText, annotations }]
        assistantItem.status = 'completed'
        void persistAssistant(assistantItem)
        console.info('[LocalChatKitService] Turn routed', {
          route: 'assistant_harness',
          harnessId: assistantHarness.harnessId,
          deviceId: assistantHarness.deviceId,
          reusedSession: Boolean(assistantHarness.sessionKey),
        })
        yield { type: 'thread.item.done', item: assistantItem }
        return
      } else {
        const activeExecutionDevice = readThreadExecutionDevice(thread.metadata)
        const serverRuntimeSelected = (agentConfig?.aiRuntimeLocation ?? DEFAULT_AGENT_AI_RUNTIME_LOCATION) === 'server'
        const workerCheck = !activeExecutionDevice && hostedChatKitTarget && platformModel && !serverRuntimeSelected
          ? await this.checkPodWorkerPresence(hostedChatKitTarget.podUrl)
          : null
        const canTryHostedChatKit = Boolean(
          !activeExecutionDevice
          && hostedChatKitTarget
          && platformModel
          && (serverRuntimeSelected || workerCheck?.status === 'absent'),
        )
        if (!canTryHostedChatKit && hostedChatKitTarget && platformModel && (activeExecutionDevice || workerCheck)) {
          console.info('[LocalChatKitService] Keeping turn on local tool loop', {
            route: 'chat_completions_local',
            origin: hostedChatKitTarget.origin,
            reason: activeExecutionDevice
              ? 'execution_device_selected'
              : workerCheck?.status === 'present' ? 'pod_worker_present' : 'pod_worker_check_failed',
            ...(workerCheck?.status === 'unknown' ? {
              errorKind: workerCheck.reason,
              ...(workerCheck.httpStatus !== undefined ? { status: workerCheck.httpStatus } : {}),
            } : workerCheck ? {
              source: workerCheck.source,
            } : {
              deviceId: activeExecutionDevice?.deviceId,
            }),
          })
        }
        if (canTryHostedChatKit && hostedChatKitTarget && platformModel) {
          const effectiveReasoningEffort = resolveWireReasoningEffort(
            inferenceOptions?.reasoning_effort ?? agentConfig?.reasoningEffort,
            platformModel,
          )
          const hostedUserText = withCitedSource(originalUserText, (userMessage as any).citation) || userText
          const hostedResult = yield* this.streamHostedChatKitTurn({
            target: hostedChatKitTarget,
            assistantItemId,
            userText: hostedUserText,
            model: platformModel,
            reasoningEffort: effectiveReasoningEffort,
            signal: context.signal as AbortSignal | undefined,
            onDelta: (deltaText, nextAnnotations) => {
              fullText += deltaText
              annotations = mergeChatKitAnnotations(annotations, nextAnnotations)
            },
            onFinalText: (finalText, nextAnnotations) => {
              if (finalText) fullText = finalText
              if (nextAnnotations.length > 0) {
                annotations = mergeChatKitAnnotations(annotations, nextAnnotations)
              }
            },
          })
          if (hostedResult.completed) {
            if (!fullText.trim() && annotations.length === 0) {
              throw new Error('LinX runtime returned an empty response')
            }
            this.runtimeCache.hostedChatKitCapabilityByOrigin.set(hostedChatKitTarget.origin, 'supported')
            if (
              hostedResult.discoveredRemoteThreadId
              && hostedResult.discoveredRemoteThreadId !== hostedChatKitTarget.remoteThreadId
            ) {
              writeHostedChatKitThreadId(thread, hostedChatKitTarget.origin, hostedResult.discoveredRemoteThreadId)
              thread.updated_at = nowTimestamp()
              void enqueueSaveThread(thread, 'hostedChatKit')
            }
            assistantItem.content = [{ type: 'output_text', text: fullText, annotations }]
            assistantItem.status = 'completed'
            void persistAssistant(assistantItem)
            console.info('[LocalChatKitService] Turn routed', {
              route: 'hosted_chatkit',
              origin: hostedChatKitTarget.origin,
              runtimeLocation: agentConfig?.aiRuntimeLocation ?? DEFAULT_AGENT_AI_RUNTIME_LOCATION,
              reusedRemoteThread: Boolean(hostedChatKitTarget.remoteThreadId),
            })
            yield { type: 'thread.item.done', item: assistantItem }
            return
          }
        }

        const messages = await loadMessages()
        const provider = platformModel ? 'undefineds' : (agentConfig?.provider ?? 'openai')
        const currentMessageHasImage = userMessage.type === 'user_message'
          && userMessage.attachments?.some((attachment) => attachment.type === 'image')
        // Plain-text requests routed straight to a resolved platform model do not
        // need a blocking /v1/models capability check before streaming starts.
        const needsProviderCapabilities = !platformModel
          || imageGenerationRequested
          || webSearchRequested
          || currentMessageHasImage
          || messagesContainImageParts(messages)
        const providerCapabilities = needsProviderCapabilities
          ? await this.resolveProviderCapabilities(provider, turnCache)
          : [AIConfigRuntimeCapability.chatCompletions]
        const providerModel = typeof selectedModel === 'string' && selectedModel.includes('/')
          ? selectedModel
          : `${provider}/${selectedModel}`

        if (imageGenerationRequested) {
          const requiredCapability = sourceImageAttachment
            ? AIConfigRuntimeCapability.imageEditing
            : AIConfigRuntimeCapability.imageGeneration
          if (!providerCapabilities.includes(requiredCapability)) {
            throw new ProviderCapabilityError(provider, sourceImageAttachment ? '图片编辑' : '图片生成')
          }
          const imageModel = await this.resolveImageModel(
            provider,
            providerModel,
            requiredCapability,
            context.signal as AbortSignal | undefined,
          )
          yield {
            type: 'progress_update',
            icon: 'square-image',
            text: sourceImageAttachment ? '正在编辑图片…' : '正在生成图片…',
          } as ThreadStreamEvent
          const attachment = await this.generateImageAttachment(
            provider,
            imageModel,
            originalUserText || userText,
            sourceImageAttachment,
            context.signal as AbortSignal | undefined,
          )
          fullText = `${sourceImageAttachment ? '已编辑' : '已生成'}图片：${attachment.name}`
          yield createAssistantTextDeltaEvent(assistantItemId, fullText)
          assistantItem.content = [{ type: 'output_text', text: fullText, annotations: [] }]
          assistantItem.attachments = [attachment]
          assistantItem.status = 'completed'
          void persistAssistant(assistantItem)
          yield { type: 'thread.item.done', item: assistantItem }

          const generatedImageItem = {
            id: this.store.generateItemId('generated_image', thread, context),
            thread_id: thread.id,
            type: 'generated_image' as const,
            image: null,
            attachment,
            parent_item_id: userMessage.id,
            branch_id: readBranchId(assistantItem),
            created_at: nowTimestamp(),
          }
          yield { type: 'thread.item.added', item: generatedImageItem }
          const image = {
            id: attachment.id,
            url: typeof attachment.generated_data_url === 'string'
              ? attachment.generated_data_url
              : attachment.download_url ?? attachment.preview_url ?? attachment.pod_url ?? '',
          }
          yield {
            type: 'thread.item.updated',
            item_id: generatedImageItem.id,
            update: { type: 'generated_image.updated', image, progress: 1 },
          }
          const completedGeneratedImageItem = { ...generatedImageItem, image }
          yield { type: 'thread.item.done', item: completedGeneratedImageItem }
          return
        }

        const supportsImageInput = providerCapabilities.includes(AIConfigRuntimeCapability.imageInput)
        if (currentMessageHasImage && !supportsImageInput) {
          throw new ProviderCapabilityError(provider, '图片输入')
        }
        // A previous turn may contain an image even though the current request
        // is text-only. Providers without vision can still answer normally as
        // long as old binary image parts are not resent to the upstream API.
        const requestMessages = supportsImageInput
          ? messages
          : stripHistoricalImageParts(messages)

        if (webSearchRequested) {
          if (!providerCapabilities.includes(AIConfigRuntimeCapability.responses)) {
            throw new ProviderCapabilityError(provider, 'Responses API')
          }
          if (!providerCapabilities.includes(AIConfigRuntimeCapability.responsesWebSearch)) {
            throw new ProviderCapabilityError(provider, 'Responses Web Search')
          }
          yield {
            type: 'progress_update',
            icon: 'search',
            text: '正在搜索网络并整理来源…',
          } as ThreadStreamEvent
          const stream = this.streamFromLinxResponses(
            platformModel ?? providerModel,
            requestMessages,
            inferenceOptions,
            agentConfig?.aiRuntimeLocation ?? DEFAULT_AGENT_AI_RUNTIME_LOCATION,
            context.signal as AbortSignal | undefined,
            true,
          )
          for await (const chunk of stream) {
            const normalizedChunk = coerceModelStreamChunk(chunk)
            fullText += normalizedChunk.text
            annotations = mergeChatKitAnnotations(annotations, normalizedChunk.annotations)
            if (normalizedChunk.text) {
              yield createAssistantTextDeltaEvent(assistantItemId, normalizedChunk.text)
            }
          }
          if (!fullText.trim() && annotations.length === 0) {
            throw new Error('AI provider returned an empty Responses result')
          }
          if (annotations.length === 0) annotations = inferMarkdownLinkAnnotations(fullText)
          assistantItem.content = [{ type: 'output_text', text: fullText, annotations }]
          assistantItem.status = 'completed'
          void persistAssistant(assistantItem)
          yield { type: 'thread.item.done', item: assistantItem }
          return
        }

        const effectiveReasoningEffort = resolveWireReasoningEffort(
          inferenceOptions?.reasoning_effort ?? agentConfig?.reasoningEffort,
          platformModel ?? selectedModel,
        )
        const baseInferenceOptions = inferenceOptions && typeof inferenceOptions === 'object'
          ? (() => {
              const { reasoning_effort: _ignored, ...rest } = inferenceOptions
              return rest
            })()
          : inferenceOptions
        const effectiveInferenceOptions = effectiveReasoningEffort
          ? { ...(baseInferenceOptions ?? {}), reasoning_effort: effectiveReasoningEffort }
          : baseInferenceOptions

        if (platformModel) {
          const enablePodDiskTools = Boolean(resolveCurrentPodBaseUrl(this.db))
          yield* this.streamChatCompletionsWithPodTools({
            thread,
            assistantItemId,
            messages: requestMessages,
            context,
            enablePodDiskTools,
            onExecutionDeviceChanged: async (device) => {
              thread.metadata = writeThreadExecutionDeviceMetadata(thread.metadata, device)
              thread.updated_at = nowTimestamp()
              await enqueueSaveThread(thread, 'executionDevice', true)
            },
            onDelta: (deltaText, nextAnnotations) => {
              fullText += deltaText
              annotations = mergeChatKitAnnotations(annotations, nextAnnotations)
            },
            openStream: (turnMessages, tools) => this.streamFromLinxRuntime(
              platformModel,
              turnMessages,
              effectiveInferenceOptions,
              agentConfig?.aiRuntimeLocation ?? DEFAULT_AGENT_AI_RUNTIME_LOCATION,
              context.signal as AbortSignal | undefined,
              tools,
            ),
          })

          if (!fullText.trim() && annotations.length === 0) {
            throw new Error('LinX runtime returned an empty response')
          }
          assistantItem.content = [{ type: 'output_text', text: fullText, annotations }]
          assistantItem.status = 'completed'
          void persistAssistant(assistantItem)
          yield { type: 'thread.item.done', item: assistantItem }
          return
        }

        if (!providerCapabilities.includes(AIConfigRuntimeCapability.chatCompletions)) {
          if (!providerCapabilities.includes(AIConfigRuntimeCapability.responses)) {
            throw new ProviderCapabilityError(provider, 'Chat Completions 或 Responses API')
          }
          const stream = this.streamFromLinxResponses(
            providerModel,
            requestMessages,
            inferenceOptions,
            agentConfig?.aiRuntimeLocation ?? DEFAULT_AGENT_AI_RUNTIME_LOCATION,
            context.signal as AbortSignal | undefined,
          )
          for await (const chunk of stream) {
            const normalizedChunk = coerceModelStreamChunk(chunk)
            fullText += normalizedChunk.text
            annotations = mergeChatKitAnnotations(annotations, normalizedChunk.annotations)
            if (normalizedChunk.text) {
              yield createAssistantTextDeltaEvent(assistantItemId, normalizedChunk.text)
            }
          }
          if (!fullText.trim() && annotations.length === 0) {
            throw new Error('AI provider returned an empty Responses result')
          }
          assistantItem.content = [{ type: 'output_text', text: fullText, annotations }]
          assistantItem.status = 'completed'
          void persistAssistant(assistantItem)
          yield { type: 'thread.item.done', item: assistantItem }
          return
        }

        const enablePodDiskTools = Boolean(resolveCurrentPodBaseUrl(this.db))
        for (let attempt = 0; attempt < 2; attempt += 1) {
          yield* this.streamChatCompletionsWithPodTools({
            thread,
            assistantItemId,
            messages: requestMessages,
            context,
            enablePodDiskTools,
            onExecutionDeviceChanged: async (device) => {
              thread.metadata = writeThreadExecutionDeviceMetadata(thread.metadata, device)
              thread.updated_at = nowTimestamp()
              await enqueueSaveThread(thread, 'executionDevice', true)
            },
            onDelta: (deltaText, nextAnnotations) => {
              fullText += deltaText
              annotations = mergeChatKitAnnotations(annotations, nextAnnotations)
            },
            openStream: (turnMessages, tools) => this.streamFromProviderRuntime(
              provider,
              providerModel,
              turnMessages,
              effectiveInferenceOptions,
              context.signal as AbortSignal | undefined,
              tools,
            ),
          })

          if (fullText.trim() || annotations.length > 0) break
          if (attempt === 0) {
            yield {
              type: 'progress_update',
              icon: 'refresh',
              text: '服务暂未返回内容，正在重试…',
            } as ThreadStreamEvent
          }
        }

        if (!fullText.trim() && annotations.length === 0) {
          throw new Error('AI provider returned an empty response')
        }

        assistantItem.content = [{ type: 'output_text', text: fullText, annotations }]
        assistantItem.status = 'completed'
        void persistAssistant(assistantItem)
        yield { type: 'thread.item.done', item: assistantItem }
      }
    } catch (error: any) {
      const aborted = isAbortError(error)
      const serviceAccessRequired = error instanceof ServiceAccessRequiredError
      if (serviceAccessRequired) await this.onServiceAccessRequired?.()
      const webSearchFailed = isWebSearchRequested(inferenceOptions) && !aborted
      const searchErrorMessage = error instanceof Error ? error.message : ''
      const retryableGenerationFailure = isRetryableGenerationError(error)
      const userFacingMessage = serviceAccessRequired
        ? '需要授权 Xpod AI 服务访问模型配置。授权后请重新发送。'
        : error instanceof ToolTextError
        ? error.message
        : error instanceof MatrixUserFacingError
        ? error.message
        : error instanceof ProviderCapabilityError
        ? error.message
        : webSearchFailed
        ? searchErrorMessage.startsWith('当前自定义 AI 供应商不支持')
          ? searchErrorMessage
          : '联网搜索暂不可用。请检查本地 xpod 的 AI 上游配置后重试。'
        : retryableGenerationFailure
        ? '网络或 AI 上游暂不可用，请稍后重试。'
        : formatErrorForUser(error, '消息生成失败。请稍后重试。')
      const errorCode = serviceAccessRequired
        ? 'service_access_required'
        : error instanceof ToolTextError
        ? 'tool_text_error'
        : error instanceof MatrixUserFacingError
        ? 'matrix_error'
        : error instanceof ProviderCapabilityError
        ? 'provider_capability_error'
        : webSearchFailed
        ? 'web_search_error'
        : retryableGenerationFailure
        ? 'retryable_generation_error'
        : 'generation_error'
      if (webSearchFailed) {
        // Search capability failures are already represented as an inline,
        // retryable assistant item. Emitting a ChatKit stream error as well
        // adds an unrelated generic error card and makes a known upstream
        // capability gap look like a broken conversation.
        console.warn('[LocalChatKitService] Web search unavailable:', userFacingMessage)
      } else if (!aborted) {
        console.error('[LocalChatKitService] AI/runtime response failed:', error)
      }
      if (webSearchFailed) {
        yield {
          type: 'progress_update',
          icon: 'search',
          text: '联网搜索失败',
        } as ThreadStreamEvent
      }
      // Keep assistant.content strictly to real generated output — never write
      // error prose or cancellation notices into conversation content.
      const realText = error instanceof ToolTextError ? '' : fullText
      assistantItem.content = realText
        ? [{ type: 'output_text', text: realText, annotations }]
        : []
      // A stop keeps its partial text as 'incomplete'; a failure is marked
      // 'failed' with structured error metadata so live and reloaded turns render identically.
      assistantItem.status = aborted ? 'incomplete' : 'failed'
      assistantItem.error = aborted
        ? undefined
        : {
            code: errorCode,
            message: userFacingMessage,
            retryable: retryableGenerationFailure,
          }
      const assistantPersist = persistAssistant(assistantItem)
      // ChatKit owns the UI transition for a cancelled request. Sending a
      // terminal item event after its fetch was aborted makes the embedded
      // renderer process the same cancellation twice and can trigger a React
      // update loop. Persist the partial item for refresh recovery, then let
      // the cancelled stream close without another UI event.
      if (aborted) return
      // Wait for queued user/assistant writes before emitting the terminal
      // failure event so an immediate reload after seeing the error cannot
      // abort the in-flight user message PUT and lose the turn.
      await assistantPersist
      yield { type: 'thread.item.done', item: assistantItem }
      if (retryableGenerationFailure || serviceAccessRequired || error instanceof ToolTextError) return
      if (webSearchFailed) return
      yield {
        type: 'error',
        error: {
          code: errorCode,
          message: userFacingMessage,
        },
      } as ThreadStreamEvent
    }

    if (!thread.title && fullText) {
      const userText = extractUserMessageText((userMessage as any).content)
      let title = userText.slice(0, 50)
      if (userText.length > 50) title += '...'
      thread.title = title || 'New Chat'
      thread.updated_at = nowTimestamp()
      void enqueueSaveThread(thread, 'title', true)
      yield { type: 'thread.updated', thread }
    }
  }

  private async buildAssistantHarnessBootPrompt(params: {
    thread: ThreadMetadata
    chatId: string
    userMessageId: string
    currentUserText: string
    instructions?: string
    podUrl: string
    context: StoreContext
    preloadedItems?: ThreadItem[]
  }): Promise<string> {
    const userSection = `## 当前用户消息\n${params.currentUserText}`
    if (userSection.length >= ASSISTANT_HARNESS_PROMPT_MAX_CHARS) {
      return userSection.slice(0, ASSISTANT_HARNESS_PROMPT_MAX_CHARS)
    }

    let remainingBudget = ASSISTANT_HARNESS_PROMPT_MAX_CHARS - userSection.length
    const prefixSections: string[] = []

    const basePrompt = params.instructions?.trim() || this.systemPrompt
    if (basePrompt && remainingBudget > 2) {
      const allowed = remainingBudget - 2
      const kept = basePrompt.length <= allowed ? basePrompt : basePrompt.slice(0, allowed)
      if (kept) {
        prefixSections.push(kept)
        remainingBudget -= kept.length + 2
      }
    }

    const skillsSection = isDefaultSecretaryChatId(params.chatId)
      ? formatSecretarySkillsPromptSection({ podBaseUrl: params.podUrl })
      : ''
    if (skillsSection && remainingBudget > 2) {
      const allowed = remainingBudget - 2
      const kept = skillsSection.length <= allowed ? skillsSection : skillsSection.slice(0, allowed)
      if (kept) {
        prefixSections.push(kept)
        remainingBudget -= kept.length + 2
      }
    }

    const historyHeader = '## 此前对话摘要\n'
    if (remainingBudget > historyHeader.length + 2) {
      const rawItems = params.preloadedItems
        ? params.preloadedItems
        : await this.loadAllThreadItems(params.thread.id, params.context)
      const activeItems = projectActiveBranchItems(
        { data: rawItems },
        params.thread.metadata?.active_branch_by_parent,
      ).data
      const priorLines: string[] = []
      let historyBudget = remainingBudget - historyHeader.length - 2
      for (let index = activeItems.length - 1; index >= 0 && priorLines.length < ASSISTANT_HARNESS_HISTORY_MAX_ITEMS; index -= 1) {
        const item = activeItems[index]!
        if (item.id === params.userMessageId) continue
        let line = ''
        if (item.type === 'user_message') {
          const text = extractUserMessageText(item.content).trim()
          if (!text) continue
          line = `用户：${text.slice(0, ASSISTANT_HARNESS_ITEM_MAX_CHARS)}`
        } else if (item.type === 'assistant_message') {
          if (item.status === 'failed' || item.status === 'in_progress') continue
          const text = Array.isArray(item.content)
            ? item.content
                .filter((part): part is Extract<typeof part, { type: 'output_text' }> => part?.type === 'output_text' && typeof part.text === 'string')
                .map((part) => part.text)
                .join('\n')
                .trim()
            : ''
          if (!text) continue
          line = `助手：${text.slice(0, ASSISTANT_HARNESS_ITEM_MAX_CHARS)}`
        }
        if (!line) continue
        const sepCost = priorLines.length > 0 ? 2 : 0
        if (sepCost + line.length > historyBudget) break
        historyBudget -= sepCost + line.length
        priorLines.unshift(line)
      }
      if (priorLines.length > 0) {
        prefixSections.push(`${historyHeader}${priorLines.join('\n\n')}`)
      }
    }

    return [...prefixSections, userSection].join('\n\n')
  }

  private async pollAssistantHarnessJob(params: {
    gatewayOrigin: string
    podUrl: string
    payload: Record<string, unknown> | null
    signal?: AbortSignal
    errorPrefix: string
  }): Promise<{ sessionKey: string; nativeSessionId: string; cwd: string; replyText: string }> {
    const pollUrl = resolveHostSessionPollUrl(params.gatewayOrigin, params.payload)
    const deadline = Date.now() + ASSISTANT_HARNESS_POLL_TIMEOUT_MS
    while (true) {
      if (Date.now() >= deadline) {
        throw new Error(`等待${params.errorPrefix}回复超时，请稍后重试。`)
      }
      const remainingMs = Math.max(0, deadline - Date.now())
      await sleepWithAbort(Math.min(ASSISTANT_HARNESS_POLL_INTERVAL_MS, remainingMs), params.signal)
      const pollResponse = await this.authFetch(pollUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Xpod-Pod-Url': params.podUrl,
        },
        ...(params.signal ? { signal: params.signal } : {}),
      })
      let pollPayload: Record<string, unknown> | null = null
      try {
        const parsed: unknown = await pollResponse.json()
        pollPayload = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : null
      } catch {
        pollPayload = null
      }
      if (params.signal?.aborted) {
        throw new DOMException('Generation stopped by user', 'AbortError')
      }
      if (!pollResponse.ok) {
        throw new Error(
          readHostSessionErrorMessage(
            pollPayload,
            `查询${params.errorPrefix}任务状态失败（HTTP ${pollResponse.status}）。`,
          ),
        )
      }
      const job = pollPayload?.job && typeof pollPayload.job === 'object' && !Array.isArray(pollPayload.job)
        ? pollPayload.job as Record<string, unknown>
        : null
      if (!job) {
        throw new Error(`${params.errorPrefix}任务状态响应缺少 job 字段。`)
      }
      const jobStatus = typeof job.status === 'string' ? job.status : ''
      if (jobStatus === 'completed') {
        const meta = extractHostSessionMetadataFields(job)
        return {
          sessionKey: meta.sessionKey,
          nativeSessionId: meta.nativeSessionId,
          cwd: meta.cwd,
          replyText: extractHostSessionReplyText(job),
        }
      }
      if (jobStatus === 'failed' || jobStatus === 'busy' || jobStatus === 'expired') {
        throw new Error(readHostSessionErrorMessage(job, `${params.errorPrefix}失败，请稍后重试。`))
      }
      if (jobStatus !== 'queued' && jobStatus !== 'running') {
        throw new Error(`${params.errorPrefix}返回了未知任务状态：${jobStatus || 'unknown'}。`)
      }
    }
  }

  private resolveHostedChatKitTarget(input: {
    thread: ThreadMetadata
    userMessage: ThreadItem
    agentConfig: ThreadAgentConfig | null
    platformModel: string | null
    runtimeThread: RuntimeThreadRecord | null
    remoteSuperAgent: RemoteSuperAgentChatConfig | null
    webSearchRequested: boolean
    imageGenerationRequested: boolean
    workspaceUri: string | null
  }): HostedChatKitTarget | null {
    if (this.isServiceMode()) return null
    if (input.runtimeThread || input.remoteSuperAgent) return null
    if (input.webSearchRequested || input.imageGenerationRequested) return null
    if (!input.platformModel) return null
    if (typeof this.authFetch !== 'function') return null

    const hasCurrentAttachments = input.userMessage.type === 'user_message'
      && Array.isArray(input.userMessage.attachments)
      && input.userMessage.attachments.length > 0
    if (hasCurrentAttachments) return null

    const rawPodUrl = resolveCurrentPodBaseUrl(this.db)
    const origin = resolveHostedChatKitCloudOrigin(rawPodUrl)
    if (!rawPodUrl || !origin) return null

    if (this.runtimeCache.hostedChatKitCapabilityByOrigin.get(origin) === 'unsupported') {
      return null
    }

    const podUrl = `${rawPodUrl.replace(/\/+$/u, '')}/`
    const workspace = input.workspaceUri && /^https?:\/\//iu.test(input.workspaceUri)
      ? input.workspaceUri
      : podUrl
    return {
      origin,
      podUrl,
      workspace,
      remoteThreadId: readHostedChatKitThreadId(input.thread, origin),
    }
  }

  /**
   * Hosted Pi cannot hand work to the owner's own devices, so a Pod with a confirmed worker keeps
   * its turns in the local tool loop. Query failures (401/403, network, timeout, 5xx) are kept
   * distinct from confirmed worker presence and are never permanently cached as present.
   */
  private async checkPodWorkerPresence(podUrl: string): Promise<PodWorkerCheckResult> {
    const cached = this.runtimeCache.podWorkerPresence
    if (cached && cached.expiresAt > Date.now()) {
      return { status: cached.value ? 'present' : 'absent', source: 'cache' }
    }
    try {
      const { knownPodWorkerTargets, PodWorkerTasksClient } = await import('@/modules/tasks/pod-worker-tasks')
      const client = new PodWorkerTasksClient({ podUrl, authFetch: this.authFetch })
      const [tasksResult, announcedResult] = await Promise.allSettled([
        client.listTasks(),
        client.listTargets([]),
      ])
      const hasAnnounced = announcedResult.status === 'fulfilled' && announcedResult.value.length > 0
      const hasKnownTaskTarget = tasksResult.status === 'fulfilled'
        && knownPodWorkerTargets(tasksResult.value).length > 0
      if (hasAnnounced || hasKnownTaskTarget) {
        this.runtimeCache.podWorkerPresence = { value: true, expiresAt: Date.now() + PREFLIGHT_CACHE_TTL_MS }
        return { status: 'present', source: 'pod' }
      }
      if (tasksResult.status === 'fulfilled' && announcedResult.status === 'fulfilled') {
        this.runtimeCache.podWorkerPresence = { value: false, expiresAt: Date.now() + PREFLIGHT_CACHE_TTL_MS }
        return { status: 'absent', source: 'pod' }
      }
      const errors = [
        ...(tasksResult.status === 'rejected' ? [classifyPodWorkerError(tasksResult.reason)] : []),
        ...(announcedResult.status === 'rejected' ? [classifyPodWorkerError(announcedResult.reason)] : []),
      ]
      const primaryError = errors.find((entry) => entry.reason === 'auth_error') ?? errors[0] ?? { reason: 'query_error' as const }
      console.warn('[LocalChatKitService] Could not check for a Pod worker', {
        route: 'pod_worker_check',
        outcome: 'unknown',
        reason: primaryError.reason,
        ...(primaryError.httpStatus !== undefined ? { status: primaryError.httpStatus } : {}),
        usedStaleCache: cached !== null,
      })
      if (cached !== null) {
        return { status: cached.value ? 'present' : 'absent', source: 'cache' }
      }
      return {
        status: 'unknown',
        reason: primaryError.reason,
        ...(primaryError.httpStatus !== undefined ? { httpStatus: primaryError.httpStatus } : {}),
      }
    } catch (error) {
      const classified = classifyPodWorkerError(error)
      console.warn('[LocalChatKitService] Could not check for a Pod worker', {
        route: 'pod_worker_check',
        outcome: 'unknown',
        reason: classified.reason,
        ...(classified.httpStatus !== undefined ? { status: classified.httpStatus } : {}),
        usedStaleCache: cached !== null,
      })
      if (cached !== null) {
        return { status: cached.value ? 'present' : 'absent', source: 'cache' }
      }
      return {
        status: 'unknown',
        reason: classified.reason,
        ...(classified.httpStatus !== undefined ? { httpStatus: classified.httpStatus } : {}),
      }
    }
  }

  private async *streamHostedChatKitTurn(input: {
    target: HostedChatKitTarget
    assistantItemId: string
    userText: string
    model: string
    reasoningEffort?: string
    signal?: AbortSignal
    onDelta: (deltaText: string, annotations: ChatKitAnnotation[]) => void
    onFinalText: (finalText: string, annotations: ChatKitAnnotation[]) => void
  }): AsyncGenerator<ThreadStreamEvent, HostedChatKitTurnResult> {
    let fullText = ''
    let annotations: ChatKitAnnotation[] = []
    let hasEmittedTextDelta = false
    let waitingRunnerDetected = false
    let discoveredRemoteThreadId = input.target.remoteThreadId

    try {
      const { XpodTasksClient } = await import('@/modules/tasks/xpod-tasks-client')
      const client = new XpodTasksClient({
        apiOrigin: input.target.origin,
        podUrl: input.target.podUrl,
        authFetch: this.authFetch,
      })

      for await (const remoteEvent of client.streamChatKitTurn({
        config: {
          origin: input.target.origin,
          workspace: input.target.workspace,
          ...(input.target.remoteThreadId ? { remoteThreadId: input.target.remoteThreadId } : {}),
        },
        userText: input.userText,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        signal: input.signal,
      })) {
        if (remoteEvent.type === 'thread.created' && (remoteEvent as any).thread?.id) {
          discoveredRemoteThreadId = String((remoteEvent as any).thread.id)
          continue
        }
        if (remoteEvent.type === 'thread.updated') {
          const remoteThread = (remoteEvent as any).thread
          if (!discoveredRemoteThreadId && remoteThread?.id) {
            discoveredRemoteThreadId = String(remoteThread.id)
          }
          if (
            !hasEmittedTextDelta
            && matchesHostedChatKitUnsupportedSignal(remoteThread?.status?.type, remoteThread?.status)
          ) {
            waitingRunnerDetected = true
          }
          continue
        }
        if (remoteEvent.type === 'thread.item.added') {
          const item = (remoteEvent as any).item
          if (item?.type === 'client_tool_call' && typeof item.name === 'string' && item.name.trim()) {
            const progress = describeRuntimeToolProgress(item.name)
            yield {
              type: 'progress_update',
              icon: progress.icon,
              text: progress.text,
            } as ThreadStreamEvent
          } else if (
            (item?.type === 'task' || item?.type === 'workflow')
            && typeof (item.title ?? item.text) === 'string'
            && String(item.title ?? item.text).trim()
          ) {
            yield {
              type: 'progress_update',
              icon: 'settings-slider',
              text: String(item.title ?? item.text).trim(),
            } as ThreadStreamEvent
          }
          continue
        }
        if (remoteEvent.type === 'thread.item.updated') {
          const update = (remoteEvent as any).update
          if (update?.type === 'assistant_message.content_part.text_delta' && typeof update.delta === 'string') {
            hasEmittedTextDelta = true
            fullText += update.delta
            input.onDelta(update.delta, [])
            yield createAssistantTextDeltaEvent(input.assistantItemId, update.delta)
          } else if (update?.type === 'assistant_message.content_part.done' && update.content?.type === 'output_text') {
            const partTextLength = typeof update.content.text === 'string'
              ? update.content.text.length
              : fullText.length
            const normalized = normalizeModelAnnotations(update.content.annotations, partTextLength)
            if (normalized.length > 0) {
              annotations = mergeChatKitAnnotations(annotations, normalized)
              input.onDelta('', normalized)
            }
          }
          continue
        }
        if (remoteEvent.type === 'thread.item.done' && (remoteEvent as any).item?.type === 'assistant_message') {
          const content = (remoteEvent as any).item?.content
          let doneText = ''
          let doneAnnotations: ChatKitAnnotation[] = []
          if (Array.isArray(content)) {
            for (const part of content) {
              if (part?.type !== 'output_text' || typeof part.text !== 'string') continue
              const offset = doneText.length
              doneText += part.text
              const normalized = normalizeModelAnnotations(part.annotations, part.text.length)
                .map((annotation) => ({ ...annotation, index: offset + annotation.index }))
              doneAnnotations = mergeChatKitAnnotations(doneAnnotations, normalized)
            }
          }
          if (doneAnnotations.length > 0) {
            annotations = mergeChatKitAnnotations(annotations, doneAnnotations)
          }
          if (doneText && !fullText) {
            hasEmittedTextDelta = true
            fullText = doneText
            input.onDelta(doneText, doneAnnotations)
            yield createAssistantTextDeltaEvent(input.assistantItemId, doneText)
          } else if (doneText || doneAnnotations.length > 0) {
            if (doneText) fullText = doneText
            input.onFinalText(doneText, doneAnnotations)
          }
          continue
        }
        if (remoteEvent.type === 'progress_update') {
          const code = (remoteEvent as any).code
          const status = (remoteEvent as any).status
          if (!hasEmittedTextDelta && matchesHostedChatKitUnsupportedSignal(code, status)) {
            waitingRunnerDetected = true
            continue
          }
          yield remoteEvent
          continue
        }
        if (remoteEvent.type === 'error') {
          const errorObj = (remoteEvent as any).error
          const code = typeof errorObj?.code === 'string' ? errorObj.code : undefined
          const message = typeof errorObj?.message === 'string' ? errorObj.message : undefined
          if (code === 'service_access_missing') {
            throw new ServiceAccessRequiredError()
          }
          if (!hasEmittedTextDelta) {
            const unsupportedSignal = matchHostedChatKitUnsupportedSignal(code, message)
            const reason = unsupportedSignal ?? sanitizeDiagnosticCode(code, 'pre_delta_error')
            throw new HostedChatKitFallbackError(reason, unsupportedSignal !== null)
          }
          throw new Error(message || '云端对话返回错误')
        }
      }

      if (!fullText.trim() && !hasEmittedTextDelta && waitingRunnerDetected) {
        throw new HostedChatKitFallbackError('waiting_runner', true)
      }

      return {
        completed: true,
        fullText,
        annotations,
        discoveredRemoteThreadId,
      }
    } catch (error) {
      if (isAbortError(error)) {
        throw error
      }
      const classified = classifyHostedChatKitError(error, Boolean(input.target.remoteThreadId))
      if (classified.serviceAccessMissing) {
        throw new ServiceAccessRequiredError()
      }
      if (!hasEmittedTextDelta && classified.fallback) {
        if (classified.cacheUnsupported) {
          this.runtimeCache.hostedChatKitCapabilityByOrigin.set(input.target.origin, 'unsupported')
        }
        console.warn('[LocalChatKitService] Hosted ChatKit fallback', {
          route: 'chat_completions_fallback',
          origin: input.target.origin,
          reason: classified.reason,
          ...(classified.status !== undefined ? { status: classified.status } : {}),
          cachedUnsupported: classified.cacheUnsupported,
          hasRemoteThreadId: Boolean(input.target.remoteThreadId),
        })
        return {
          completed: false,
          fullText: '',
          annotations: [],
          fallbackReason: classified.reason,
          ...(classified.status !== undefined ? { fallbackStatus: classified.status } : {}),
          cachedUnsupported: classified.cacheUnsupported,
        }
      }
      throw error
    }
  }

  private isServiceMode(): boolean {
    return typeof window !== 'undefined' && !!(window as Window & { __LINX_SERVICE__?: boolean }).__LINX_SERVICE__
  }

  private async trySendMatrixUserMessage(thread: ThreadMetadata, userMessage: ThreadItem): Promise<boolean> {
    if (!readMatrixRoomId(thread.metadata)) return false
    const body = extractUserMessageText((userMessage as any).content)
    try {
      const result = await sendMatrixThreadMessage({
        db: this.db,
        access: this.requireMatrixAccess(),
        webId: this.webId,
        thread: {
          id: thread.id,
          metadata: thread.metadata as Record<string, unknown> | undefined,
        },
        body,
        txnId: userMessage.id,
      })
      return result !== null
    } catch (error) {
      if (error instanceof MatrixInterfaceAuthorizationRequiredError) {
        // Ask the host for the explicit consent flow, then retry once with the
        // newly authorized credential. Nothing is created silently here: the
        // host renders the user gesture and only authorizes after it.
        await this.onMatrixAuthorizationRequired?.()
        if (!this.matrixAccess?.get()) {
          throw new MatrixUserFacingError(error.message)
        }
        const result = await sendMatrixThreadMessage({
          db: this.db,
          access: this.matrixAccess,
          webId: this.webId,
          thread: {
            id: thread.id,
            metadata: thread.metadata as Record<string, unknown> | undefined,
          },
          body,
          txnId: userMessage.id,
        })
        return result !== null
      }
      const failure = formatMatrixErrorForUser(error)
      if (failure) throw new MatrixUserFacingError(failure)
      throw error
    }
  }

  private requireMatrixAccess(): MatrixInterfaceAccess {
    if (!this.matrixAccess) {
      throw new MatrixInterfaceAuthorizationRequiredError('current-pod')
    }
    return this.matrixAccess
  }

  private async getRuntimeThread(threadId: string): Promise<RuntimeThreadRecord | null> {
    if (!this.isServiceMode()) return null

    const response = await fetch(`/api/runtime/threads?threadId=${encodeURIComponent(threadId)}`)
    if (!response.ok) return null

    const data = await response.json() as { items?: RuntimeThreadRecord[] }
    return data.items?.[0] ?? null
  }

  private async ensureRuntimeThreadActive(runtimeThread: RuntimeThreadRecord): Promise<void> {
    if (runtimeThread.status === 'active') return

    if (runtimeThread.status === 'paused') {
      const response = await fetch(`/api/runtime/threads/${runtimeThread.id}/resume`, { method: 'POST' })
      if (!response.ok) throw new Error('Failed to resume runtime thread')
      return
    }

    if (
      runtimeThread.status === 'idle'
      || runtimeThread.status === 'completed'
      || runtimeThread.status === 'error'
    ) {
      const response = await fetch(`/api/runtime/threads/${runtimeThread.id}/start`, { method: 'POST' })
      if (!response.ok) throw new Error('Failed to start runtime thread')
      return
    }
  }

  private createAssistantItem(
    thread: ThreadMetadata,
    context: StoreContext,
    parentItem?: ThreadItem,
  ): ThreadItem {
    return {
      id: this.store.generateItemId('assistant_message', thread, context),
      thread_id: thread.id,
      type: 'assistant_message',
      content: [{ type: 'output_text', text: '', annotations: [] }],
      attachments: [],
      status: 'in_progress',
      ...(parentItem ? {
        parent_item_id: parentItem.id,
        branch_id: readBranchId(parentItem) ?? `branch:${parentItem.id}`,
      } : {}),
      created_at: readChatIdFromThread(thread) === '__secretary__' ? Date.now() / 1000 : nowTimestamp(),
    } as ThreadItem
  }

  private async linkFollowingResponseItems(
    threadId: string,
    items: ThreadItem[],
    userItemId: string,
    branchId: string,
    context: StoreContext,
  ): Promise<void> {
    const userIndex = items.findIndex((item) => item.id === userItemId)
    if (userIndex < 0) return
    for (const following of items.slice(userIndex + 1)) {
      if (following.type === 'user_message') break
      if (readBranchParentId(following)) continue
      const linked = {
        ...following,
        parent_item_id: userItemId,
        branch_id: readBranchId(following) ?? branchId,
      } as unknown as ThreadItem
      await this.store.saveItem(threadId, linked, context)
    }
  }

  private async linkFollowingBranchItems(
    threadId: string,
    items: ThreadItem[],
    userItemId: string,
    branchId: string,
    context: StoreContext,
  ): Promise<void> {
    const userIndex = items.findIndex((item) => item.id === userItemId)
    if (userIndex < 0) return

    let previousItemId = userItemId
    for (const following of items.slice(userIndex + 1)) {
      if (!readBranchParentId(following)) {
        const linked = {
          ...following,
          parent_item_id: previousItemId,
          branch_id: readBranchId(following) ?? branchId,
        } as unknown as ThreadItem
        await this.store.saveItem(threadId, linked, context)
      }
      previousItemId = following.id
    }
  }

  private createRuntimeToolCallItem(
    thread: ThreadMetadata,
    event: Extract<RuntimeThreadEvent, { type: 'tool_call' }>,
    context: StoreContext,
  ): ThreadItem {
    return {
      id: this.store.generateItemId('client_tool_call', thread, context),
      thread_id: thread.id,
      type: 'client_tool_call',
      name: event.name,
      arguments: normalizeToolCallArguments(event.arguments),
      call_id: event.requestId,
      status: 'pending',
      created_at: nowTimestamp(),
    } as ThreadItem
  }

  /** Runs one of LinX's file tools (see pod-file-tools.ts); the text is what the model is told. */
  private async executePodFileToolCall(
    thread: ThreadMetadata,
    toolItem: { name: string; arguments: Record<string, unknown> },
    context: StoreContext,
  ): Promise<string> {
    const { executePodFileTool } = await import('./pod-file-tools')
    const isReadOnlyTool = toolItem.name === 'pod_list_files'
      || toolItem.name === 'pod_search_files'
      || toolItem.name === 'pod_read_file'
    const podRootUri = resolveCurrentPodBaseUrl(this.db)
    if (isReadOnlyTool) {
      return executePodFileTool(toolItem.name, toolItem.arguments, {
        db: this.db,
        actorWebId: this.webId,
        podRootUri,
        authFetch: this.authFetch,
        grants: [],
        createdByLinx: new Set<string>(),
        files: {} as any,
      })
    }
    const [
      { stageAiDraft },
      { writeAiCellChange },
      { stageAiColumnChange },
      { createRawTextResource, readRawTextResource, saveRawTextResource },
      { toAutoJudgeGrant },
      { grantAppliesToAgent },
    ] = await Promise.all([
      import('@/modules/files/data/proposal/ai-draft-commands'),
      import('@/modules/files/data/proposal/ai-cell-change-commands'),
      import('@/modules/files/data/proposal/ai-column-change-commands'),
      import('@/modules/files/data/pod-adapter'),
      import('@linx/agent-runtime/auto-judge'),
      import('@/modules/inbox/domain/grant-agent'),
    ])
    const files = {
      stageAiDraft,
      writeAiCellChange,
      stageAiColumnChange,
      createRawTextResource,
      readRawTextResource,
      saveRawTextResource,
    }
    const chatId = readChatIdFromThread(thread)
    const chat = chatId ? await this.findChatById(chatId).catch(() => null) : null
    const agentIds: string[] = Array.isArray(chat?.participants)
      ? chat.participants.filter((entry: unknown): entry is string => typeof entry === 'string')
      : []
    const rows = await this.db.select().from(grantResource).execute().catch(() => [] as any[])
    const grants = (rows as any[])
      .filter((row) => grantAppliesToAgent(row, agentIds))
      .flatMap((row) => {
        const grant = toAutoJudgeGrant(row)
        return grant ? [grant] : []
      })
    const stored = thread.metadata?.[LINX_CREATED_FILES_KEY]
    const createdByLinx = new Set<string>(Array.isArray(stored) ? stored.filter((v): v is string => typeof v === 'string') : [])
    const sizeBefore = createdByLinx.size
    const output = await executePodFileTool(toolItem.name, toolItem.arguments, {
      db: this.db,
      actorWebId: this.webId,
      agentWebId: agentIds[0] ?? null,
      podRootUri,
      authFetch: this.authFetch,
      grants,
      createdByLinx,
      files: files as any,
    })
    if (createdByLinx.size !== sizeBefore) {
      thread.metadata = { ...(thread.metadata ?? {}), [LINX_CREATED_FILES_KEY]: [...createdByLinx] }
      await this.store.saveThread(thread, context)
    }
    return output
  }

  private async finalizePendingRuntimeItem(
    threadId: string,
    assistantItem: any,
    context: StoreContext,
    fullText: string,
    notice: string,
    persistItem?: (item: ThreadItem) => Promise<void>,
  ): Promise<ThreadItem> {
    const nextText = fullText
      ? `${fullText}\n\n${notice}`
      : notice

    assistantItem.content = [{ type: 'output_text', text: nextText, annotations: [] }]
    assistantItem.status = 'incomplete'
    if (persistItem) {
      void persistItem(assistantItem)
    } else {
      await this.store.saveItem(threadId, assistantItem, context)
    }
    return assistantItem as ThreadItem
  }

  private async *readRuntimeEvents(response: Response): AsyncIterable<RuntimeThreadEvent> {
    const body = response.body
    if (!body) {
      throw new Error('Failed to subscribe runtime events')
    }

    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    const parseEvent = (rawEvent: string): RuntimeThreadEvent | null => {
      if (!rawEvent.trim()) return null
      const payload = rawEvent
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n')
      return payload ? JSON.parse(payload) as RuntimeThreadEvent : null
    }
    const findBoundary = () => {
      const match = /\r?\n\r?\n/.exec(buffer)
      return match ? { index: match.index, length: match[0].length } : null
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })

        let boundary = findBoundary()
        while (boundary) {
          const rawEvent = buffer.slice(0, boundary.index)
          buffer = buffer.slice(boundary.index + boundary.length)
          boundary = findBoundary()

          const event = parseEvent(rawEvent)
          if (event) yield event
        }
      }

      buffer += decoder.decode()
      const finalEvent = parseEvent(buffer)
      if (finalEvent) yield finalEvent
    } finally {
      reader.releaseLock()
    }
  }

  private async *streamRuntimeContinuation(
    runtimeThread: RuntimeThreadRecord,
    thread: ThreadMetadata,
    chatId: string,
    assistantItem: any,
    assistantItemId: string,
    context: StoreContext,
    sendRequest: (signal: AbortSignal) => Promise<Response>,
    notices: {
      toolCall: string
      authRequired: string
      requestFailed: string
    },
    persistAssistantItem?: (item: ThreadItem) => Promise<void>,
    persistToolItem?: (item: ThreadItem) => Promise<void>,
  ): AsyncIterable<ThreadStreamEvent> {
    await this.ensureRuntimeThreadActive(runtimeThread)

    const controller = new AbortController()
    const requestSignal = context.signal as AbortSignal | undefined
    const abortFromRequest = () => controller.abort(requestSignal?.reason)
    requestSignal?.addEventListener('abort', abortFromRequest, { once: true })
    if (requestSignal?.aborted) controller.abort(requestSignal.reason)
    const response = await fetch(`/api/runtime/threads/${runtimeThread.id}/events`, {
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
      signal: controller.signal,
    })

    if (!response.ok || !response.body) {
      throw new Error('Failed to subscribe runtime events')
    }

    const actionResponse = await sendRequest(controller.signal)
    if (!actionResponse.ok) {
      controller.abort()
      const data = await actionResponse.json().catch(() => null)
      throw new Error(data?.error || notices.requestFailed)
    }

    let fullText = ''

    try {
      for await (const event of this.readRuntimeEvents(response)) {
        await this.runtimeSidecar.persistRuntimeEvent(runtimeThread, event as any, { chatId, threadId: thread.id })

        if (event.type === 'assistant_delta' && event.text) {
          fullText += event.text
          yield createAssistantTextDeltaEvent(assistantItemId, event.text)
          continue
        }

        if (event.type === 'assistant_done') {
          fullText = event.text || fullText
          assistantItem.content = [{
            type: 'output_text',
            text: fullText,
            annotations: normalizeModelAnnotations(event.annotations, fullText.length),
          }]
          assistantItem.status = 'completed'
          if (persistAssistantItem) {
            void persistAssistantItem(assistantItem)
          } else {
            await this.store.saveItem(thread.id, assistantItem, context)
          }
          yield { type: 'thread.item.done', item: assistantItem }
          controller.abort()
          return
        }

        if (event.type === 'tool_call') {
          const progress = describeRuntimeToolProgress(event.name)
          yield {
            type: 'progress_update',
            icon: progress.icon,
            text: progress.text,
          } as ThreadStreamEvent
          const toolItem = this.createRuntimeToolCallItem(thread, event, context)
          if (persistToolItem) {
            void persistToolItem(toolItem)
          } else {
            await this.store.addThreadItem(thread.id, toolItem, context)
          }
          yield { type: 'thread.item.added', item: toolItem }

          // R6-C: LinX's file edits run here, through the draft layer, and the result goes back
          // to the model (it must know an edit is only a draft).
          if (isPodFileTool(event.name)) {
            controller.abort()
            const output = await this.executePodFileToolCall(thread, toolItem as any, context)
            const doneItem = await this.finalizePendingRuntimeItem(
              thread.id, assistantItem, context, fullText, fullText ? '' : '已处理文件改动。', persistAssistantItem,
            )
            ;(doneItem as any).status = 'completed'
            if (persistAssistantItem) {
              void persistAssistantItem(doneItem)
            } else {
              await this.store.saveItem(thread.id, doneItem, context)
            }
            yield { type: 'thread.item.done', item: doneItem }
            yield* this.handleThreadsAddClientToolOutput(
              { thread_id: thread.id, item_id: toolItem.id, output },
              context,
            )
            return
          }

          const pendingItem = await this.finalizePendingRuntimeItem(
            thread.id,
            assistantItem,
            context,
            fullText,
            notices.toolCall,
            persistAssistantItem,
          )
          yield { type: 'thread.item.done', item: pendingItem }
          controller.abort()
          return
        }

        if (event.type === 'auth_required') {
          const pendingItem = await this.finalizePendingRuntimeItem(
            thread.id,
            assistantItem,
            context,
            fullText,
            notices.authRequired,
            persistAssistantItem,
          )
          yield { type: 'thread.item.done', item: pendingItem }
          controller.abort()
          return
        }

        if (event.type === 'error') {
          throw new Error(event.message || 'Runtime response failed')
        }
      }

      if (fullText) {
        assistantItem.content = [{ type: 'output_text', text: fullText, annotations: [] }]
        assistantItem.status = 'completed'
        if (persistAssistantItem) {
          void persistAssistantItem(assistantItem)
        } else {
          await this.store.saveItem(thread.id, assistantItem, context)
        }
        yield { type: 'thread.item.done', item: assistantItem }
        return
      }

      throw new Error('Runtime stream ended without assistant output')
    } finally {
      requestSignal?.removeEventListener('abort', abortFromRequest)
      controller.abort()
      if (requestSignal?.aborted) {
        // ChatKit aborts its fetch; explicitly stop the paired runtime so the
        // server-side session cannot continue working after the UI stopped.
        void fetch(`/api/runtime/threads/${runtimeThread.id}/stop`, { method: 'POST' }).catch(() => undefined)
      }
    }
  }

  private async *streamRuntimeResponse(
    runtimeThread: RuntimeThreadRecord,
    thread: ThreadMetadata,
    userText: string,
    chatId: string,
    assistantItem: any,
    assistantItemId: string,
    context: StoreContext,
    persistAssistantItem?: (item: ThreadItem) => Promise<void>,
    persistToolItem?: (item: ThreadItem) => Promise<void>,
  ): AsyncIterable<ThreadStreamEvent> {
    yield* this.streamRuntimeContinuation(
      runtimeThread,
      thread,
      chatId,
      assistantItem,
      assistantItemId,
      context,
      (signal) => fetch(`/api/runtime/threads/${runtimeThread.id}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: userText }),
        signal,
      }),
      {
        toolCall: '运行时请求了一个工具调用，已转入收件箱等待处理。',
        authRequired: '运行时需要额外认证，已转入收件箱等待处理。',
        requestFailed: 'Failed to send runtime message',
      },
      persistAssistantItem,
      persistToolItem,
    )
  }

  private async *streamRuntimeToolResponse(
    runtimeThread: RuntimeThreadRecord,
    thread: ThreadMetadata,
    chatId: string,
    requestId: string,
    output: string,
    assistantItem: any,
    assistantItemId: string,
    context: StoreContext,
  ): AsyncIterable<ThreadStreamEvent> {
    yield* this.streamRuntimeContinuation(
      runtimeThread,
      thread,
      chatId,
      assistantItem,
      assistantItemId,
      context,
      (signal) => fetch(`/api/runtime/threads/${runtimeThread.id}/tool-calls/${encodeURIComponent(requestId)}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ output }),
        signal,
      }),
      {
        toolCall: '运行时请求了新的工具调用，已转入收件箱等待处理。',
        authRequired: '运行时需要额外认证，已转入收件箱等待处理。',
        requestFailed: 'Failed to respond runtime tool call',
      },
    )
  }

  /** True when every counterpart resolves to a known non-agent (person) contact. */
  private async isHumanOnlyThread(thread: ThreadMetadata): Promise<boolean> {
    const chatId = readChatIdFromThread(thread)
    if (!chatId || chatId === '__secretary__') return false
    try {
      const chat = await this.findChatById(chatId)
      const refs = Array.isArray(chat?.participants)
        ? chat.participants.filter((p: unknown): p is string => typeof p === 'string' && p.length > 0 && p !== this.webId)
        : []
      if (refs.length === 0) return false
      for (const ref of refs) {
        const contact = await this.findContactByRef(ref)
        if (!contact) return false
        const agent = await this.findAgentByRef(contact.about ?? ref)
        if (agent) return false
      }
      return true
    } catch {
      return false
    }
  }

  private async resolveThreadAgentConfig(
    thread: ThreadMetadata,
    turnCache?: TurnLookupCache,
  ): Promise<ThreadAgentConfig | null> {
    const chatId = readChatIdFromThread(thread)
    if (!chatId) return null

    const cached = this.runtimeCache.agentConfigByChatId.get(chatId)
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value as ThreadAgentConfig | null
    }

    const resolved = await this.resolveThreadAgentConfigUncached(chatId, turnCache)
    this.runtimeCache.agentConfigByChatId.set(chatId, {
      value: resolved,
      expiresAt: Date.now() + PREFLIGHT_CACHE_TTL_MS,
    })
    return resolved
  }

  private async resolveThreadAgentConfigUncached(
    chatId: string,
    turnCache?: TurnLookupCache,
  ): Promise<ThreadAgentConfig | null> {
    const chat = await this.findChatById(chatId)
    const participantRefs = Array.isArray(chat?.participants)
      ? chat.participants.filter((participant: unknown): participant is string => typeof participant === 'string' && participant.length > 0)
      : []

    if (participantRefs.length === 0) {
      return this.resolveDefaultAgentConfig(chatId, turnCache)
    }

    for (const participantRef of participantRefs) {
      const contact = await this.findContactByRef(participantRef)
      const agentRef = contact?.about ?? participantRef
      const agent = await this.findAgentByRef(agentRef)

      if (!agent) {
        continue
      }

      const provider = normalizeAIConfigProviderId(typeof agent.provider === 'string' ? agent.provider : '')
      const model = normalizeAIConfigResourceId(typeof agent.model === 'string' ? agent.model : '')

      if (!provider || !model) {
        continue
      }

      if (provider === LINX_PLATFORM_PROVIDER_ID) {
        const configured = await this.resolveConfiguredProviderConfig(turnCache)
        // The gateway picks the model; where it runs and how the agent behaves stay the agent's.
        if (configured) {
          return {
            ...configured,
            instructions: typeof agent.instructions === 'string' ? agent.instructions : undefined,
            contextRound: normalizeContextRound(agent.contextRound),
            aiRuntimeLocation: readAgentAiRuntimeLocation((agent as Record<string, unknown>).metadata),
            reasoningEffort: readAgentReasoningEffort((agent as Record<string, unknown>).metadata),
          }
        }
      }

      return {
        provider,
        model,
        instructions: typeof agent.instructions === 'string' ? agent.instructions : undefined,
        contextRound: normalizeContextRound(agent.contextRound),
        aiRuntimeLocation: readAgentAiRuntimeLocation((agent as Record<string, unknown>).metadata),
        reasoningEffort: readAgentReasoningEffort((agent as Record<string, unknown>).metadata),
      }
    }

    return this.resolveDefaultAgentConfig(chatId, turnCache)
  }

  private async resolveDefaultAgentConfig(
    chatId: string,
    turnCache?: TurnLookupCache,
  ): Promise<ThreadAgentConfig | null> {
    if (chatId !== '__secretary__') return null

    const identityUrl = new URL(this.webId)
    const podOwner = identityUrl.pathname.split('/').filter(Boolean)[0]
    if (podOwner) {
      const agent = await this.findAgentByRef(new URL(`/${podOwner}/agents/__secretary__/`, identityUrl.origin).toString())
      const provider = normalizeAIConfigProviderId(typeof agent?.provider === 'string' ? agent.provider : '')
      const model = normalizeAIConfigResourceId(typeof agent?.model === 'string' ? agent.model : '')
      if (provider && model) {
        return {
          provider,
          model,
          aiRuntimeLocation: DEFAULT_AGENT_AI_RUNTIME_LOCATION,
          reasoningEffort: readAgentReasoningEffort((agent as Record<string, unknown> | null | undefined)?.metadata),
        }
      }
    }

    return await this.resolveConfiguredProviderConfig(turnCache) ?? {
      provider: LINX_PLATFORM_PROVIDER_ID,
      model: DEFAULT_LINX_PLATFORM_MODEL_ID,
      aiRuntimeLocation: DEFAULT_AGENT_AI_RUNTIME_LOCATION,
    }
  }

  private async resolveConfiguredProviderConfig(
    turnCache?: TurnLookupCache,
  ): Promise<ThreadAgentConfig | null> {
    const models = await this.loadGatewayModels(turnCache)
    const selected = models.find((model) => model.provider && model.model)
    return selected
      ? { provider: selected.provider, model: selected.model, aiRuntimeLocation: DEFAULT_AGENT_AI_RUNTIME_LOCATION }
      : null
  }

  private async findContactByRef(ref: string): Promise<ContactRow | null> {
    if (!ref) return null
    if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(ref)) {
      const findByIri = (this.db as any).findByIri
      const direct = typeof findByIri === 'function'
        ? await findByIri.call(this.db, contactResource as any, ref) as ContactRow | null
        : null
      if (direct) return direct

      const contacts = await this.db.select().from(contactResource).execute()
      return contacts.find((entry: any) => entry['@id'] === ref) as ContactRow | undefined ?? null
    }
    const findById = (this.db as any).findById
    return typeof findById === 'function'
      ? await findById.call(this.db, contactResource as any, ref) as ContactRow | null
      : null
  }

  private async findAgentByRef(ref: string): Promise<AgentRow | null> {
    if (!ref) return null
    if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(ref)) {
      if (new URL(ref).pathname.includes('/agents/') && ref.endsWith('/')) {
        const response = await this.authFetch(`${ref}.meta`, { headers: { Accept: 'text/turtle' } })
        if (response.ok) {
          const turtle = await response.text()
          const providerRefs = [...turtle.matchAll(/<https:\/\/undefineds\.co\/ns#provider>\s+<([^>]+)>/gu)]
            .map((match) => match[1])
          const modelRefs = [...turtle.matchAll(/<https:\/\/undefineds\.co\/ns#model>\s+<([^>]+)>/gu)]
            .map((match) => match[1])
          const provider = providerRefs
            .map(normalizeAIConfigProviderId)
            .find((value) => value && value !== LINX_PLATFORM_PROVIDER_ID)
            ?? providerRefs.map(normalizeAIConfigProviderId).find(Boolean)
          const matchingModelRef = provider
            ? modelRefs.find((value) => value.includes(`/providers/${provider}.ttl#`))
            : undefined
          const model = normalizeAIConfigResourceId(matchingModelRef ?? modelRefs[0] ?? '')
          if (provider && model) {
            return { id: ref, provider, model } as AgentRow
          }
        }
      }
      const findByIri = (this.db as any).findByIri
      const direct = typeof findByIri === 'function'
        ? await findByIri.call(this.db, agentResource as any, ref) as AgentRow | null
        : null
      if (direct) return direct

      // Directory-backed Agent Homes are indexed from their `.meta` sidecar.
      // Some Solid database adapters cannot resolve that row through findByIri,
      // while the resource query still returns it correctly.
      const agents = await this.db.select().from(agentResource).execute()
      return agents.find((entry: any) => entry['@id'] === ref) as AgentRow | undefined ?? null
    }
    const findById = (this.db as any).findById
    return typeof findById === 'function'
      ? await findById.call(this.db, agentResource as any, ref) as AgentRow | null
      : null
  }

  private async findChatById(chatId: string): Promise<any | null> {
    const resourceId = chatResource.buildId({ id: chatId })
    const direct = await (this.db as any).findById?.(chatResource as any, resourceId)
    if (direct) return direct

    const chats = await this.db.select().from(chatResource).execute()
    return chats.find((entry: any) => entry.id === resourceId) ?? null
  }

  private resolvePlatformModel(agentConfig: ThreadAgentConfig | null, requestedModel?: unknown): string | null {
    if (!agentConfig || agentConfig.provider !== 'undefineds') {
      return null
    }

    return normalizePlatformRuntimeModel(requestedModel) ?? normalizePlatformRuntimeModel(agentConfig.model)
  }

  private resolveRuntimeBaseUrl(): string {
    let issuerUrl = resolveCurrentPodBaseUrl(this.db) ?? this.webId
    try {
      issuerUrl = new URL(issuerUrl).origin
    } catch {
      if (issuerUrl.includes('/profile/card#me')) {
        issuerUrl = issuerUrl.replace('/profile/card#me', '')
      }
    }

    return resolveLinxRuntimeApiBaseUrlForIssuerUrl(issuerUrl).replace(/\/$/, '')
  }

  private async *streamChatCompletionsWithPodTools(input: {
    thread: ThreadMetadata
    assistantItemId: string
    messages: ModelMessage[]
    context: StoreContext
    enablePodDiskTools: boolean
    onExecutionDeviceChanged?: (device: ThreadExecutionDevice | null) => Promise<void> | void
    onDelta: (deltaText: string, annotations: ChatKitAnnotation[]) => void
    openStream: (
      messages: ModelMessage[],
      tools?: readonly Record<string, unknown>[],
    ) => AsyncIterable<ModelStreamChunk>
  }): AsyncGenerator<ThreadStreamEvent, void> {
    const MAX_TOOL_ROUNDS = 5
    const loopMessages: ModelMessage[] = [...input.messages]
    let podFileTools: typeof import('./pod-file-tools') | null = null
    let taskManagementTools: typeof import('./task-management-tools') | null = null
    let dispatch: ReturnType<typeof import('./task-management-tools').createTurnDispatcher> | undefined
    let dispatchToPodWorker: ReturnType<typeof import('./task-management-tools').createPodWorkerTurnDispatcher> | undefined
    let threadUri: string | undefined
    if (input.enablePodDiskTools) {
      ;[podFileTools, taskManagementTools] = await Promise.all([
        import('./pod-file-tools'),
        import('./task-management-tools'),
      ])
      dispatch = taskManagementTools.createTurnDispatcher()
      dispatchToPodWorker = taskManagementTools.createPodWorkerTurnDispatcher()
      threadUri = await this.store.resolveThreadUri?.(input.thread.id).catch(() => undefined)
    }
    const tools = podFileTools && taskManagementTools
      ? [...podFileTools.CLOUD_POD_DISK_TOOLS, ...taskManagementTools.TASK_MANAGEMENT_TOOLS]
      : undefined

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
      let roundText = ''
      let notifiedThinking = false
      const pendingTools = new Map<number, { id: string; name: string; argumentsText: string }>()
      const stream = input.openStream(loopMessages, round < MAX_TOOL_ROUNDS ? tools : undefined)

      for await (const chunk of guardToolText(stream)) {
        const normalizedChunk = coerceModelStreamChunk(chunk)
        if (normalizedChunk.reasoningDelta && !notifiedThinking && !roundText) {
          notifiedThinking = true
          yield {
            type: 'progress_update',
            icon: 'sparkles',
            text: '正在思考…',
          } as ThreadStreamEvent
        }
        if (normalizedChunk.text || normalizedChunk.annotations.length > 0) {
          roundText += normalizedChunk.text
          input.onDelta(normalizedChunk.text, normalizedChunk.annotations)
        }
        if (normalizedChunk.text) {
          yield createAssistantTextDeltaEvent(input.assistantItemId, normalizedChunk.text)
        }
        if (normalizedChunk.toolCalls) {
          for (const delta of normalizedChunk.toolCalls) {
            const existing = pendingTools.get(delta.index) ?? {
              id: delta.id ?? `call_${round}_${delta.index}`,
              name: '',
              argumentsText: '',
            }
            if (delta.id) existing.id = delta.id
            if (delta.name) existing.name += delta.name
            if (delta.argumentsDelta) existing.argumentsText += delta.argumentsDelta
            pendingTools.set(delta.index, existing)
          }
        }
      }

      const calls = [...pendingTools.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, call]) => call)
        .filter((call) => call.name.length > 0)
      if (calls.length === 0 || round >= MAX_TOOL_ROUNDS) {
        return
      }

      loopMessages.push({
        role: 'assistant',
        content: roundText || null,
        tool_calls: calls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.argumentsText || '{}' },
        })),
      })

      if (!podFileTools || !taskManagementTools) {
        ;[podFileTools, taskManagementTools] = await Promise.all([
          import('./pod-file-tools'),
          import('./task-management-tools'),
        ])
      }
      if (!dispatch) {
        dispatch = taskManagementTools.createTurnDispatcher()
      }

      for (const call of calls) {
        const isTaskManagement = taskManagementTools.isTaskManagementTool(call.name)
        yield {
          type: 'progress_update',
          icon: isTaskManagement ? 'settings-slider' : 'folder',
          text: isTaskManagement
            ? taskManagementTools.describeTaskManagementToolProgress(call.name)
            : podFileTools.describePodFileToolProgress(call.name),
        } as ThreadStreamEvent
        const parsedArgs = parseJsonToolArguments(call.argumentsText)
        const output = isTaskManagement
          ? await taskManagementTools.executeTaskManagementTool(call.name, parsedArgs, {
              dispatch,
              dispatchToPodWorker,
              webId: this.webId,
              threadUri,
              podRootUri: resolveCurrentPodBaseUrl(this.db),
              authFetch: this.authFetch,
              apiOrigin: this.resolveRuntimeBaseUrl().replace(/\/v1\/?$/u, ''),
              activeExecutionDevice: readThreadExecutionDevice(input.thread.metadata),
              setExecutionDevice: input.onExecutionDeviceChanged,
            })
          : isPodFileTool(call.name)
            ? await this.executePodFileToolCall(input.thread, { name: call.name, arguments: parsedArgs }, input.context)
            : `不支持的工具：${call.name}`
        loopMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: output,
        })
      }
    }
  }

  private async *streamFromLinxRuntime(
    model: string,
    messages: ModelMessage[],
    inferenceOptions?: any,
    runtimeLocation: AgentAiRuntimeLocation = DEFAULT_AGENT_AI_RUNTIME_LOCATION,
    signal?: AbortSignal,
    tools?: readonly Record<string, unknown>[],
  ): AsyncIterable<ModelStreamChunk> {
    const reasoningEffort = typeof inferenceOptions?.reasoning_effort === 'string' && inferenceOptions.reasoning_effort
      ? inferenceOptions.reasoning_effort
      : undefined
    const buildInit = (includeReasoningEffort: boolean): RequestInit => ({
      method: 'POST',
      headers: {
        Accept: 'text/event-stream, text/plain, application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
        ...(includeReasoningEffort && reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        temperature: inferenceOptions?.temperature ?? 0.7,
        max_tokens: inferenceOptions?.max_tokens ?? 2048,
      }),
      signal,
    })

    const sendRequest = (init: RequestInit) => (runtimeLocation === 'server'
      ? this.fetchServerOriginatedLinxRuntime(init)
      : this.authFetch(`${this.resolveRuntimeBaseUrl()}/chat/completions`, init))

    // Retrying without tools leaves the model with instructions it cannot execute.
    let response = await sendRequest(buildInit(Boolean(reasoningEffort)))
    let errorText: string | undefined

    if (!response.ok) {
      errorText = await response.text()
      if (reasoningEffort && !signal?.aborted && shouldRetryWithoutReasoningEffort(response.status, errorText)) {
        response = await sendRequest(buildInit(false))
        errorText = response.ok ? undefined : await response.text()
      }
    }

    if (!response.ok) {
      const text = errorText ?? await response.text()
      if (response.status === 403 && hasServiceAccessMissingCode(text)) {
        throw new ServiceAccessRequiredError()
      }
      throw new Error(`LinX runtime error ${response.status}: ${summarizeRuntimeError(text)}`)
    }

    yield* this.readTextOrSseStream(response)
  }

  private async *streamFromLinxResponses(
    model: string,
    messages: ModelMessage[],
    inferenceOptions?: any,
    runtimeLocation: AgentAiRuntimeLocation = DEFAULT_AGENT_AI_RUNTIME_LOCATION,
    signal?: AbortSignal,
    webSearch = false,
  ): AsyncIterable<ModelStreamChunk> {
    const requestInit: RequestInit = {
      method: 'POST',
      headers: {
        Accept: 'text/event-stream, application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        input: messages,
        stream: true,
        ...(webSearch
          ? { tools: [{ type: 'web_search' }], tool_choice: 'auto' }
          : {}),
        ...(typeof inferenceOptions?.temperature === 'number'
          ? { temperature: inferenceOptions.temperature }
          : {}),
        max_output_tokens: inferenceOptions?.max_tokens ?? 2048,
      }),
      signal,
    }

    const response = runtimeLocation === 'server'
      ? await this.fetchServerOriginatedLinxResponses(requestInit)
      : await this.authFetch(`${this.resolveRuntimeBaseUrl()}/responses`, requestInit)

    if (!response.ok) {
      const text = await response.text()
      if (response.status === 403 && hasServiceAccessMissingCode(text)) {
        throw new ServiceAccessRequiredError()
      }
      throw new Error(`LinX Responses error ${response.status}: ${summarizeRuntimeError(text)}`)
    }

    yield* this.readResponsesTextOrSseStream(response)
  }

  private async *readResponsesTextOrSseStream(response: Response): AsyncIterable<ModelStreamChunk> {
    const contentType = response.headers.get('Content-Type')?.toLowerCase() ?? ''
    if (!contentType.includes('text/event-stream') || !response.body) {
      const result = parseResponsesApiResult(await response.json())
      if (result.text || result.annotations.length > 0) yield result
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let streamedTextLength = 0

    const parseEvent = (rawEvent: string): ModelStreamChunk | null => {
      const payload = rawEvent
        .split(/\r?\n/u)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n')
      if (!payload || payload === '[DONE]') return null

      let event: Record<string, any>
      try {
        event = JSON.parse(payload) as Record<string, any>
      } catch {
        throw new Error('LinX Responses stream returned malformed JSON')
      }
      if (event.error) {
        const message = typeof event.error?.message === 'string'
          ? event.error.message
          : 'Responses provider stream failed'
        throw new Error(`LinX Responses stream error: ${message}`)
      }

      if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
        streamedTextLength += event.delta.length
        return {
          text: event.delta,
          annotations: normalizeModelAnnotations(event.annotations, streamedTextLength),
        }
      }

      if (event.type === 'response.content_part.done' && event.part?.type === 'output_text') {
        const completedTextLength = typeof event.part.text === 'string'
          ? event.part.text.length
          : streamedTextLength
        return {
          text: '',
          annotations: normalizeModelAnnotations(event.part.annotations, completedTextLength),
        }
      }

      return null
    }

    const flushEvents = function* (): Generator<ModelStreamChunk> {
      const events = buffer.split(/\r?\n\r?\n/u)
      buffer = events.pop() ?? ''
      for (const rawEvent of events) {
        const chunk = parseEvent(rawEvent)
        if (chunk && (chunk.text || chunk.annotations.length > 0)) yield chunk
      }
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        yield* flushEvents()
      }
      buffer += decoder.decode()
      if (buffer.trim()) {
        const chunk = parseEvent(buffer)
        if (chunk && (chunk.text || chunk.annotations.length > 0)) yield chunk
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined)
      throw error
    } finally {
      reader.releaseLock()
    }
  }

  private async generateImageAttachment(
    provider: string,
    model: string,
    prompt: string,
    sourceImage?: Attachment,
    signal?: AbortSignal,
  ): Promise<Attachment> {
    if (!this.store.createAttachment || !this.store.uploadAttachment) {
      throw new Error('Attachment storage is unavailable')
    }
    let sourceImagePayload: { data: string; mime_type: string; name: string } | undefined
    if (sourceImage) {
      if (!this.store.readAttachmentBytes) throw new Error('Attachment read is unavailable')
      const bytes = await this.store.readAttachmentBytes(sourceImage.id)
      sourceImagePayload = {
        data: bytesToBase64(bytes),
        mime_type: sourceImage.mime_type,
        name: sourceImage.name,
      }
    }
    const endpoint = sourceImage ? 'images/edits' : 'images/generations'
    const response = await this.authFetch(`${this.resolveRuntimeBaseUrl()}/${endpoint}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, model, prompt, n: 1, response_format: 'b64_json', ...(sourceImagePayload ? { image: sourceImagePayload } : {}) }),
      signal,
    })
    if (!response.ok) {
      const text = await response.text()
      throw new Error(`Image generation error ${response.status}: ${text.slice(0, 200)}`)
    }
    const payload = await response.json() as { data?: Array<{ b64_json?: string; url?: string }> }
    const resultImage = payload.data?.[0]
    let bytes: Uint8Array
    const mimeType = 'image/png'
    if (resultImage?.b64_json) {
      const maxBase64Length = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4
      if (resultImage.b64_json.length > maxBase64Length) {
        throw new Error('Generated image exceeds the 25 MB attachment limit')
      }
      const binary = atob(resultImage.b64_json)
      bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
      if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
        throw new Error('Generated image exceeds the 25 MB attachment limit')
      }
    } else if (resultImage?.url) {
      throw new Error('Image provider must return base64 image data')
    } else {
      throw new Error('Image provider returned no image data')
    }
    const attachment = this.store.createAttachment({
      name: `${sourceImage ? 'edited' : 'generated'}-${new Date().toISOString().replace(/[:.]/gu, '-')}.png`,
      mime_type: mimeType,
    })
    const uploaded = await this.store.uploadAttachment(
      attachment.id,
      new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: mimeType }),
      mimeType,
      signal,
    )
    return {
      ...uploaded,
      generated_data_url: `data:${mimeType};base64,${bytesToBase64(bytes)}`,
    }
  }

  private async resolveImageModel(
    provider: string,
    preferredModel: string,
    capability: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const response = await this.authFetch(`${this.resolveRuntimeBaseUrl()}/models`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    })
    if (!response.ok) {
      throw new Error(`Image model discovery failed with HTTP ${response.status}`)
    }
    const payload = await response.json() as { data?: Array<{
      id?: unknown
      owned_by?: unknown
      capabilities?: unknown
      custom_capabilities?: unknown
    }> }
    const capabilityKey = capability === AIConfigRuntimeCapability.imageEditing
      ? 'imageEditing'
      : 'imageGeneration'
    const models = (Array.isArray(payload.data) ? payload.data : []).filter((model) => {
      if (typeof model.id !== 'string') return false
      if (typeof model.owned_by === 'string' && normalizeAIConfigProviderId(model.owned_by) !== normalizeAIConfigProviderId(provider)) return false
      const custom = Array.isArray(model.custom_capabilities)
        ? model.custom_capabilities.filter((value): value is string => typeof value === 'string')
        : []
      const capabilities = model.capabilities && typeof model.capabilities === 'object'
        ? model.capabilities as Record<string, unknown>
        : {}
      const inferredImageModel = isImageGenerationModel(model.id)
      return custom.includes(capability) || capabilities[capabilityKey] === true || inferredImageModel
    })
    const preferredId = preferredModel.includes('/') ? preferredModel.slice(preferredModel.indexOf('/') + 1) : preferredModel
    const selected = models.find((model) => model.id === preferredId) ?? models[0]
    if (!selected || typeof selected.id !== 'string') {
      throw new ProviderCapabilityError(
        provider,
        capability === AIConfigRuntimeCapability.imageEditing ? '可用的图片编辑模型' : '可用的图片生成模型',
      )
    }
    return `${normalizeAIConfigProviderId(provider)}/${selected.id}`
  }

  private async resolveProviderCapabilities(
    providerId: string,
    turnCache?: TurnLookupCache,
  ): Promise<string[]> {
    const provider = normalizeAIConfigProviderId(providerId)
    if (!provider) return [AIConfigRuntimeCapability.chatCompletions]
    const capabilities = (await this.loadGatewayModels(turnCache))
      .filter((model) => model.provider === provider)
      .flatMap((model) => model.capabilities)
    return withChatCompletionsBaseline(capabilities)
  }

  private async resolveModelCapabilities(providerId: string, modelId?: string | null): Promise<string[]> {
    const provider = normalizeAIConfigProviderId(providerId)
    if (!provider) return [AIConfigRuntimeCapability.chatCompletions]
    const entries = await this.loadGatewayModels()
    const wanted = (modelId ?? '').trim().toLowerCase()
    const match = wanted
      ? entries.find((entry) => entry.provider === provider && (
        entry.model.toLowerCase() === wanted
        || `${entry.provider}/${entry.model}`.toLowerCase() === wanted
      ))
      : undefined
    const capabilities = match
      ? match.capabilities
      : entries.filter((entry) => entry.provider === provider).flatMap((entry) => entry.capabilities)
    return withChatCompletionsBaseline(capabilities)
  }

  private async loadGatewayModels(turnCache?: TurnLookupCache): Promise<GatewayModelEntry[]> {
    const cached = this.runtimeCache.gatewayModels
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value as GatewayModelEntry[]
    }
    if (turnCache?.gatewayModelsPromise) {
      return turnCache.gatewayModelsPromise
    }
    const fetchModels = async (): Promise<GatewayModelEntry[]> => {
      const response = await this.authFetch(`${this.resolveRuntimeBaseUrl()}/models`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (!response.ok) {
        if (response.status === 403 && hasServiceAccessMissingCode(await response.text())) {
          throw new ServiceAccessRequiredError()
        }
        throw new Error(`模型目录读取失败（HTTP ${response.status}）。`)
      }
      const payload = await response.json() as { data?: Array<Record<string, unknown>> }
      const entries = (Array.isArray(payload.data) ? payload.data : []).flatMap((entry) => {
        const rawId = typeof entry.id === 'string' ? entry.id.trim() : ''
        const ownedBy = normalizeAIConfigProviderId(String(entry.provider ?? entry.owned_by ?? ''))
        const separator = rawId.indexOf('/')
        const provider = ownedBy || (separator > 0 ? normalizeAIConfigProviderId(rawId.slice(0, separator)) : '')
        const model = separator > 0 ? rawId.slice(separator + 1) : rawId
        if (!provider || !model) return []
        const stringList = (value: unknown): string[] => (Array.isArray(value)
          ? value.filter((item): item is string => typeof item === 'string')
          : [])
        const structured = entry.capabilities && !Array.isArray(entry.capabilities)
          ? entry.capabilities as Record<string, unknown>
          : {}
        // The gateway surfaces model abilities in three shapes: a plain string
        // list, a structured capability object, and custom capabilities or
        // modalities declared per model. Collapse them into the runtime
        // capability vocabulary so uploads and routing see one list.
        const capabilities = new Set<string>(stringList(entry.capabilities))
        for (const capability of stringList(entry.custom_capabilities)) capabilities.add(capability)
        if (structured.imageInput === true) capabilities.add(AIConfigRuntimeCapability.imageInput)
        if (structured.toolCalls === true) capabilities.add(AIConfigRuntimeCapability.toolCalls)
        if (structured.imageGeneration === true) capabilities.add(AIConfigRuntimeCapability.imageGeneration)
        if (structured.imageEditing === true) capabilities.add(AIConfigRuntimeCapability.imageEditing)
        // Image models are recognised by name too, as resolveImageModel does.
        if (isImageGenerationModel(model)) capabilities.add(AIConfigRuntimeCapability.imageGeneration)
        if (stringList(entry.modalities && typeof entry.modalities === 'object'
          ? (entry.modalities as Record<string, unknown>).input
          : undefined).includes('image')) {
          capabilities.add(AIConfigRuntimeCapability.imageInput)
        }
        return [{ provider, model, capabilities: [...capabilities] }]
      })
      this.runtimeCache.gatewayModels = {
        value: entries,
        expiresAt: Date.now() + PREFLIGHT_CACHE_TTL_MS,
      }
      return entries
    }
    const promise = fetchModels()
    if (turnCache) {
      turnCache.gatewayModelsPromise = promise
      void promise.catch(() => {
        if (turnCache.gatewayModelsPromise === promise) {
          delete turnCache.gatewayModelsPromise
        }
      })
    }
    return promise
  }

  private async loadAllThreadItems(threadId: string, context: StoreContext): Promise<ThreadItem[]> {
    const items: ThreadItem[] = []
    const seen = new Set<string>()
    let after: string | undefined

    while (true) {
      const page = await this.store.loadThreadItems(threadId, after, 250, 'asc', context)
      for (const item of page.data) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        items.push(item)
      }
      if (!page.has_more) break
      if (!page.last_id || page.last_id === after) {
        throw new Error(`Thread pagination did not advance for ${threadId}.`)
      }
      after = page.last_id
    }
    // Persisted items carry the authenticated Pod URL as preview, which the
    // embedded ChatKit surface cannot fetch. Hand attachments fresh
    // session-scoped object URLs so transcripts render and download after
    // reload.
    const merged = this.mergePendingThreadItems(threadId, items)
    return Promise.all(merged.map((item) => this.hydrateItemAttachmentUrls(item)))
  }

  private async hydrateItemAttachmentUrls(item: ThreadItem): Promise<ThreadItem> {
    if (!this.store.loadAttachmentObjectUrl) return item
    let next = item
    const attachments = (next as { attachments?: Attachment[] }).attachments
    if (Array.isArray(attachments) && attachments.length > 0) {
      const hydrated = await Promise.all(attachments.map(async (attachment) => {
        if (typeof attachment?.id !== 'string') return attachment
        try {
          const objectUrl = await this.store.loadAttachmentObjectUrl!(attachment.id)
          return attachment.type === 'image'
            ? { ...attachment, preview_url: objectUrl, download_url: objectUrl }
            : { ...attachment, download_url: objectUrl }
        } catch {
          return attachment
        }
      }))
      next = { ...next, attachments: hydrated } as ThreadItem
    }
    const image = (next as { image?: { id?: string; url?: string } | null }).image
    if (next.type === 'generated_image' && image && typeof image.id === 'string') {
      try {
        const objectUrl = await this.store.loadAttachmentObjectUrl!(image.id)
        next = { ...next, image: { ...image, url: objectUrl } } as ThreadItem
      } catch {
        // Keep the persisted Pod URL when the bytes cannot be re-read.
      }
    }
    return next
  }

  private async fetchServerOriginatedLinxRuntime(requestInit: RequestInit): Promise<Response> {
    if (!this.isServiceMode()) {
      throw new Error('服务端 AI 运行只支持 LinX 桌面或本地服务。请切回客户端运行，或先启动本机空间。')
    }

    return fetch('/api/ai/chat/completions', requestInit)
  }

  private async fetchServerOriginatedLinxResponses(requestInit: RequestInit): Promise<Response> {
    if (!this.isServiceMode()) {
      throw new Error('服务端 AI 运行只支持 LinX 桌面或本地服务。请切回客户端运行，或先启动本机空间。')
    }

    return fetch('/api/ai/responses', requestInit)
  }

  private async *readTextOrSseStream(response: Response): AsyncIterable<ModelStreamChunk> {
    const reader = response.body?.getReader()
    if (!reader) {
      const data = await response.json().catch(() => null)
      const text = data?.choices?.[0]?.message?.content
      const toolCalls = extractToolCallDeltas(data?.choices?.[0]?.message?.tool_calls)
      if ((typeof text === 'string' && text) || toolCalls.length > 0) {
        yield {
          text: typeof text === 'string' ? text : '',
          annotations: normalizeModelAnnotations(data?.choices?.[0]?.message?.annotations, typeof text === 'string' ? text.length : 0),
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
        }
      }
      return
    }

    const decoder = new TextDecoder()
    let buffer = ''
    let streamedTextLength = 0

    const parseChunk = (line: string) => {
      const chunk = this.parseRuntimeStreamLine(line, streamedTextLength)
      streamedTextLength += chunk.text.length
      return chunk
    }

    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      for (const line of lines) {
        const chunk = parseChunk(line)
        if (chunk.text || chunk.annotations.length || chunk.toolCalls?.length || chunk.reasoningDelta) yield chunk
      }
    }

    const tail = decoder.decode()
    if (tail) buffer += tail
    const finalChunk = parseChunk(buffer)
    if (finalChunk.text || finalChunk.annotations.length || finalChunk.toolCalls?.length || finalChunk.reasoningDelta) yield finalChunk
  }

  private parseRuntimeStreamLine(line: string, streamedTextLength = 0): ModelStreamChunk {
    const trimmed = line.trim()
    if (!trimmed || trimmed === 'data: [DONE]' || trimmed === '[DONE]') {
      return { text: '', annotations: [] }
    }

    const payload = trimmed.startsWith('data: ') ? trimmed.slice(6).trim() : trimmed
    if (!payload || payload === '[DONE]') {
      return { text: '', annotations: [] }
    }

    let parsed: any
    try {
      parsed = JSON.parse(payload)
    } catch {
      return { text: payload, annotations: [] }
    }
    // An HTTP-200 SSE response can still end in a provider error. Do not turn
    // it into a successful partial response or retry it as an empty stream.
    if (parsed?.error) {
      throw new Error(`LinX runtime stream error: ${summarizeRuntimeError(payload)}`)
    }
    {
      const deltaObject = parsed.choices?.[0]?.delta
      const messageObject = parsed.choices?.[0]?.message
      const toolCalls = extractToolCallDeltas(deltaObject?.tool_calls ?? messageObject?.tool_calls)
      const reasoningDelta = typeof deltaObject?.reasoning_content === 'string' && deltaObject.reasoning_content
        ? deltaObject.reasoning_content
        : typeof deltaObject?.reasoning === 'string' && deltaObject.reasoning
          ? deltaObject.reasoning
          : undefined
      const delta = deltaObject?.content
      if (typeof delta === 'string') {
        return {
          text: delta,
          annotations: normalizeModelAnnotations(deltaObject?.annotations, streamedTextLength + delta.length),
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(reasoningDelta ? { reasoningDelta } : {}),
        }
      }

      const text = messageObject?.content
      if (typeof text === 'string') {
        return {
          text,
          annotations: normalizeModelAnnotations(messageObject?.annotations, text.length),
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(reasoningDelta ? { reasoningDelta } : {}),
        }
      }

      if (typeof parsed.text === 'string') {
        return {
          text: parsed.text,
          annotations: normalizeModelAnnotations(parsed.annotations, streamedTextLength + parsed.text.length),
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(reasoningDelta ? { reasoningDelta } : {}),
        }
      }

      return {
        text: '',
        annotations: normalizeModelAnnotations(
          deltaObject?.annotations ?? messageObject?.annotations ?? parsed.annotations,
          streamedTextLength,
        ),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(reasoningDelta ? { reasoningDelta } : {}),
      }
    }
  }

  private async *streamFromProviderRuntime(
    provider: string,
    model: string,
    messages: ModelMessage[],
    inferenceOptions?: any,
    signal?: AbortSignal,
    tools?: readonly Record<string, unknown>[],
  ): AsyncIterable<ModelStreamChunk> {
    const reasoningEffort = typeof inferenceOptions?.reasoning_effort === 'string' && inferenceOptions.reasoning_effort
      ? inferenceOptions.reasoning_effort
      : undefined
    const buildInit = (includeReasoningEffort: boolean): RequestInit => ({
      method: 'POST',
      headers: {
        Accept: 'text/event-stream, text/plain, application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        provider,
        model,
        messages,
        stream: true,
        ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
        ...(includeReasoningEffort && reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        temperature: inferenceOptions?.temperature ?? 0.7,
        max_tokens: inferenceOptions?.max_tokens ?? 2048,
      }),
      signal,
    })

    // Retrying without tools leaves the model with instructions it cannot execute.
    let response = await this.authFetch(`${this.resolveRuntimeBaseUrl()}/chat/completions`, buildInit(Boolean(reasoningEffort)))
    let errorText: string | undefined

    if (!response.ok) {
      errorText = await response.text()
      if (reasoningEffort && !signal?.aborted && shouldRetryWithoutReasoningEffort(response.status, errorText)) {
        response = await this.authFetch(`${this.resolveRuntimeBaseUrl()}/chat/completions`, buildInit(false))
        errorText = response.ok ? undefined : await response.text()
      }
    }

    if (!response.ok) {
      const text = errorText ?? await response.text()
      if (response.status === 403 && hasServiceAccessMissingCode(text)) {
        throw new ServiceAccessRequiredError()
      }
      throw new Error(`Xpod AI runtime error ${response.status}: ${summarizeRuntimeError(text)}`)
    }

    yield* this.readTextOrSseStream(response)
  }

  private async buildConversationHistory(
    threadId: string,
    context: StoreContext,
    contextRound?: number,
    anchoredUserItemId?: string,
    preloaded?: { items: ThreadItem[]; thread: ThreadMetadata },
    withdrawnContextPromise?: Promise<string | null>,
    projectContextPromise?: Promise<string>,
  ): Promise<ModelMessage[]> {
    const conversation: ModelMessage[] = []

    const historyLimit = contextRound
      ? Math.min(250, Math.max(32, contextRound * 4 + 8))
      : 100
    const [chronologicalItems, thread] = preloaded
      ? [
          {
            data: this.mergePendingThreadItems(threadId, preloaded.items).slice(-historyLimit),
            has_more: false,
          },
          preloaded.thread,
        ]
      : await Promise.all([
          this.store.loadThreadItems(threadId, undefined, historyLimit, 'desc', context)
            .then((items) => ({
              ...items,
              data: this.mergePendingThreadItems(threadId, [...items.data].reverse()),
            })),
          this.store.loadThread(threadId, context),
        ])
    let activeItems = projectActiveBranchItems(
      chronologicalItems,
      thread.metadata?.active_branch_by_parent,
    ).data
    if (anchoredUserItemId) {
      const anchoredIndex = activeItems.findIndex((item) => item.id === anchoredUserItemId)
      if (anchoredIndex >= 0) activeItems = activeItems.slice(0, anchoredIndex + 1)
    }
    const chatId = readChatIdFromThread(thread)
    const remote = Boolean(readRemoteSuperAgentConfig(thread))
    activeItems = activeItems.filter(item => !relayNotice(chatId, item, remote))
    const userItemIndexes = activeItems
      .map((item, index) => item.type === 'user_message' ? index : -1)
      .filter((index) => index >= 0)
    let firstItemIndex = 0
    if (contextRound) {
      const includesAnchoredUser = activeItems.some((item) => item.id === anchoredUserItemId)
      const retainedUserTurns = includesAnchoredUser
        ? contextRound
        : Math.max(0, contextRound - 1)
      firstItemIndex = retainedUserTurns === 0
        ? activeItems.length
        : userItemIndexes[Math.max(0, userItemIndexes.length - retainedUserTurns)] ?? 0
    }
    for (const item of activeItems.slice(firstItemIndex)) {
      if (item.type === 'user_message') {
        const text = withCitedSource(extractUserMessageText((item as any).content), (item as any).citation)
        const attachmentParts = await this.buildAttachmentModelParts((item as any).attachments)
        if (text || attachmentParts.length > 0) {
          conversation.push({
            role: 'user',
            content: attachmentParts.length > 0
              ? [{ type: 'text', text: text || '请分析附件。' }, ...attachmentParts]
              : text,
          })
        }
      } else if (item.type === 'assistant_message') {
        if (item.status === 'failed' || item.status === 'in_progress') continue
        const text = (item as any).content
          .filter((contentPart: any) => contentPart.type === 'output_text')
          .map((contentPart: any) => contentPart.text)
          .join('\n')
        const trimmed = text.trim()
        if (!trimmed) continue
        if (item.status === 'incomplete' && trimmed === '已停止生成。') continue
        conversation.push({ role: 'assistant', content: text })
      }
    }

    let systemPrompt = this.systemPrompt
    // A thread the runtime started because its predecessor got long or went
    // quiet carries a short note of where the conversation stood (chat-threads.ts).
    const handoff = thread.metadata?.[THREAD_HANDOFF_METADATA.summary]
    if (typeof handoff === 'string' && handoff.trim()) {
      systemPrompt = `${systemPrompt}\n\n## 之前的对话\n这是同一段持续对话的延续。上一段的结尾是：\n${handoff.trim()}`
    }
    const workspaceUri = typeof thread.metadata?.workspace === 'string' ? thread.metadata.workspace : null
    if (workspaceUri) {
      const projectContext = await (projectContextPromise ?? this.readProjectContextCached(workspaceUri))
      if (projectContext) systemPrompt = `${systemPrompt}\n\n${projectContext}`
    }

    const podBaseUrl = resolveCurrentPodBaseUrl(this.db)?.replace(/\/?$/u, '/')
    if (podBaseUrl) {
      systemPrompt = `${systemPrompt}\n\n## 已挂载的个人空间磁盘（远程 AFS）与设备/任务管理工具\n用户的远程 Solid Pod 磁盘已通过 AFS 挂载在 ${podBaseUrl}。\n1. **Pod 文件工具**：pod_list_files（元数据目录枚举，支持 recursive）、pod_search_files（服务端精确关键词搜索）、pod_read_file（HTTP Range 按需分片读取）、files_create、files_edit（编辑已有文件会以草稿提交供确认）。\n2. **设备与任务管理工具**：\n   - list_devices：查看可用的执行设备（已配对的工作站，以及通过 Pod 接任务的 xpod worker）、在线状态、工作区目录和设备实际支持的可用执行器（如 Claude Code、Codex、AGY、CodeBuddy、DeepSeek Harness、Pi 等）。\n   - switch_execution_device：切换当前对话绑定的执行设备（支持 deviceId、可读名称如 "mini"，或 "auto" / "default" 切回默认自动选择）。当用户说“切到 mini 跑”“换到某台电脑”“切回默认”时，直接调用 list_devices / switch_execution_device 完成切换。\n   - dispatch_task：向已配对的设备或 xpod worker 派发真实可执行的后台任务（可通过 runner 指定任意该设备可用的执行器）。派给 xpod worker 的任务，审批和登录卡片会直接出现在当前对话，结束后结果会自动发回，不要让用户去别处查看；用户说“重试”时，先用 list_tasks 和 get_task_result 取回原指令、设备、工作区和执行器，再照原样重新派发，不要凭标题改写。\n   - list_tasks / get_task_result：查询真实宿主写回的任务状态、Run 列表和执行步骤（绝不臆测或编造运行状态）。\n   - approve_run / stop_run：在用户明确同意后批准等待拍板的任务或停止运行中的任务。\n当用户只是普通打招呼或常规问答时，直接用简洁中文回复，不要无故调用工具；绝不要在正文中手写或输出任何 DSML / XML 形式的工具调用标记。当用户需要管理设备、派发或查询后台任务、推进代码迭代时，再调用上述管理工具；如果 list_devices 没有列出任何设备，先告诉用户当前查的是哪个空间（照抄工具返回的完整地址），请他核对电脑上的 xpod worker 是否登录了同一个空间；只有要接入新的工作站时，才引导到「设备与后台任务」或 /device 扫码配对。`
      const activeExecutionDevice = readThreadExecutionDevice(thread.metadata)
      if (activeExecutionDevice) {
        systemPrompt = `${systemPrompt}\n\n## 当前对话已绑定的执行设备\n- ${formatExecutionDeviceSummary(activeExecutionDevice)}\n未指定其他设备时，dispatch_task 会默认派往这台设备。若用户要求切换或取消绑定，调用 switch_execution_device。`
      }
      if (isDefaultSecretaryChatId(chatId)) {
        systemPrompt = `${systemPrompt}\n\n${formatSecretarySkillsPromptSection({ podBaseUrl })}`
      }
    }

    const withdrawnContext = await (withdrawnContextPromise ?? this.readWithdrawnCardsContext())
    if (withdrawnContext) systemPrompt = `${systemPrompt}\n\n${withdrawnContext}`

    return [
      { role: 'system', content: systemPrompt },
      ...conversation,
    ]
  }

  private async readProjectContextCached(workspaceUri: string): Promise<string> {
    const cached = this.runtimeCache.projectContextByWorkspace.get(workspaceUri)
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const snapshot = await Promise.race([
        readProjectContext({ db: this.db, workspaceUri }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), PREFLIGHT_OPTIONAL_CONTEXT_TIMEOUT_MS)
        }),
      ])
      if (!snapshot) return ''
      const rendered = renderProjectSystemContext(snapshot)
      this.runtimeCache.projectContextByWorkspace.set(workspaceUri, {
        value: rendered,
        expiresAt: Date.now() + PREFLIGHT_CACHE_TTL_MS,
      })
      return rendered
    } catch (error) {
      console.warn('[LocalChatKitService] Project context unavailable:', error)
      return ''
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /** K2b 撤回: cards the person withdrew stay out of new work. Null when none or unreadable. */
  private async readWithdrawnCardsContext(): Promise<string | null> {
    const cached = this.runtimeCache.withdrawnCardsContext
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value
    }
    const podBaseUrl = resolveCurrentPodBaseUrl(this.db)
    if (!podBaseUrl) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const cards = await Promise.race([
        readWithdrawnCards(podBaseUrl, this.authFetch),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), PREFLIGHT_OPTIONAL_CONTEXT_TIMEOUT_MS)
        }),
      ])
      const rendered = cards ? renderWithdrawnCardsContext(cards) : null
      if (cards !== null) {
        this.runtimeCache.withdrawnCardsContext = {
          value: rendered,
          expiresAt: Date.now() + PREFLIGHT_CACHE_TTL_MS,
        }
      }
      return rendered
    } catch (error) {
      console.warn('[LocalChatKitService] Withdrawn cards unavailable:', error)
      return null
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private async buildAttachmentModelParts(attachments: Attachment[] | undefined): Promise<ModelContentPart[]> {
    if (!attachments?.length || !this.store.readAttachmentBytes) return []

    const groups = await Promise.all(attachments.map((attachment) => {
      const cached = this.attachmentModelPartCache.get(attachment.id)
      if (cached) return cached
      const pending = (async () => {
        try {
          const bytes = await this.store.readAttachmentBytes!(attachment.id)
          return attachmentToModelParts(attachment, bytes)
        } catch (error) {
          this.attachmentModelPartCache.delete(attachment.id)
          const reason = error instanceof Error ? error.message : String(error)
          return [{ type: 'text', text: `[附件 ${attachment.name} 读取失败：${reason}]` } satisfies ModelContentPart]
        }
      })()
      this.attachmentModelPartCache.set(attachment.id, pending)
      if (this.attachmentModelPartCache.size > 16) {
        const oldestKey = this.attachmentModelPartCache.keys().next().value
        if (oldestKey) this.attachmentModelPartCache.delete(oldestKey)
      }
      return pending
    }))
    return groups.flat()
  }

  private async buildRuntimeUserText(
    item: ThreadItem,
    withdrawnContextPromise?: Promise<string | null>,
  ): Promise<string> {
    const text = withCitedSource(extractUserMessageText((item as any).content), (item as any).citation)
    const parts = await this.buildAttachmentModelParts((item as any).attachments)
    const attachmentText = parts.map((part, index) => (
      part.type === 'text'
        ? part.text
        : `[图片附件 ${index + 1} 已保存到 Pod；当前终端 runtime 仅接收文本，请在支持视觉的模型会话中分析图片内容。]`
    )).join('\n\n')
    const withdrawnContext = await (withdrawnContextPromise ?? this.readWithdrawnCardsContext())
    return [text, attachmentText, withdrawnContext ? `（${withdrawnContext}）` : ''].filter(Boolean).join('\n\n') || '请分析附件。'
  }

  private async createUserMessage(
    threadId: string,
    content: any[],
    attachmentIds: string[] = [],
    inferenceOptions?: Record<string, unknown>,
    thread?: ThreadMetadata,
    context: StoreContext = {},
    parentItem?: ThreadItem,
    citation?: unknown,
  ): Promise<ThreadItem> {
    const fallbackThread = thread || {
      id: threadId,
      status: { type: 'active' as const },
      created_at: nowTimestamp(),
      updated_at: nowTimestamp(),
    }

    const itemId = this.store.generateItemId('user_message', fallbackThread, {})
    const attachments = await Promise.all(attachmentIds.map(async (attachmentId) => {
      const attachment = await this.store.loadAttachment(attachmentId, context)
      const { upload_descriptor: _uploadDescriptor, ...publicAttachment } = attachment
      return publicAttachment
    }))
    return {
      id: itemId,
      thread_id: threadId,
      type: 'user_message',
      content,
      attachments,
      ...(parentItem ? {
        parent_item_id: parentItem.id,
        branch_id: readBranchId(parentItem) ?? `branch:${parentItem.id}`,
      } : {}),
      ...(inferenceOptions && Object.keys(inferenceOptions).length > 0
        ? { inference_options: inferenceOptions }
        : {}),
      ...(normalizeMessageCitation(citation) ? { citation: normalizeMessageCitation(citation) } : {}),
      // The relay only accepts commands strictly after a pairing marker.
      // Preserve subsecond order for successive secretary turns in the Pod.
      created_at: thread && readChatIdFromThread(thread) === '__secretary__'
        ? Date.now() / 1000
        : nowTimestamp(),
    } as ThreadItem
  }
}

function snapshotThread(thread: ThreadMetadata): ThreadMetadata {
  return {
    ...thread,
    ...(thread.metadata ? { metadata: { ...thread.metadata } } : {}),
  }
}

function snapshotThreadItem<T extends ThreadItem>(item: T): T {
  const record = item as T & { content?: unknown; attachments?: unknown[] }
  return {
    ...item,
    ...(Array.isArray(record.content)
      ? { content: record.content.map((part) => (part && typeof part === 'object' ? { ...part } : part)) }
      : {}),
    ...(Array.isArray(record.attachments) ? { attachments: [...record.attachments] } : {}),
  }
}

function withoutSignal(context: StoreContext): StoreContext {
  if (!context.signal) return context
  const { signal: _signal, ...rest } = context
  return rest
}

function readHostedChatKitThreadId(thread: ThreadMetadata, origin: string): string | undefined {
  const normalizedOrigin = origin.replace(/\/+$/u, '')
  const rawHosted = thread.metadata?.hostedChatKit
  if (rawHosted && typeof rawHosted === 'object' && !Array.isArray(rawHosted)) {
    const record = rawHosted as Record<string, unknown>
    const savedOrigin = typeof record.origin === 'string' ? record.origin.trim().replace(/\/+$/u, '') : ''
    const savedThreadId = typeof record.threadId === 'string' ? record.threadId.trim() : ''
    if (savedThreadId && (!savedOrigin || savedOrigin === normalizedOrigin)) {
      return savedThreadId
    }
  }
  const direct = thread.metadata?.chatKitThreadId
  return typeof direct === 'string' && direct.trim() ? direct.trim() : undefined
}

function writeHostedChatKitThreadId(thread: ThreadMetadata, origin: string, remoteThreadId: string): void {
  const normalizedOrigin = origin.replace(/\/+$/u, '')
  thread.metadata = {
    ...(thread.metadata ?? {}),
    chatKitThreadId: remoteThreadId,
    hostedChatKit: {
      origin: normalizedOrigin,
      threadId: remoteThreadId,
    },
  }
}

function readRemoteSuperAgentConfig(thread: ThreadMetadata): RemoteSuperAgentChatConfig | null {
  const raw = thread.metadata?.superagentRemote
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const origin = typeof record.origin === 'string' ? record.origin.trim() : ''
  if (!origin || !/^https?:\/\//iu.test(origin)) return null
  return {
    origin,
    ...(typeof record.deviceId === 'string' && record.deviceId.trim() ? { deviceId: record.deviceId.trim() } : {}),
    ...(typeof record.runner === 'string' && record.runner.trim() ? { runner: record.runner.trim() } : {}),
    ...(typeof record.workspace === 'string' && record.workspace.trim() ? { workspace: record.workspace.trim() } : {}),
    ...(typeof record.remoteThreadId === 'string' && record.remoteThreadId.trim() ? { remoteThreadId: record.remoteThreadId.trim() } : {}),
    ...(typeof record.label === 'string' && record.label.trim() ? { label: record.label.trim() } : {}),
  }
}
