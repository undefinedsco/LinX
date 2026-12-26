import type { Session } from '@inrupt/solid-client-authn-browser'
import type { StreamingReq, ThreadItem, ThreadStreamEvent } from '@/lib/vendor/xpod-chatkit'
import type { MatrixInterfaceAccess } from '@/lib/matrix/pod-interface-access'
import { resolveXpodApiOrigin } from '@/modules/tasks/xpod-tasks-client'
import type { LocalConversationApi } from '../../services/chatkit-local/fetch-handler'

export const HOST_HARNESS_SESSION_BUSY_MESSAGE =
  '该会话正在宿主机活跃写入中，请稍候重试或在宿主机使用 fork 模式续聊'

export const HOST_HARNESS_PENDING_HANDOFF_MESSAGE =
  '宿主机设备尚未连接，无法立即续聊。请先在宿主机连接设备后重试。'

export const DEFAULT_HOST_HARNESS_WAIT_MS = 25_000
export const DEFAULT_HOST_HARNESS_POLL_INTERVAL_MS = 2_000
export const DEFAULT_HOST_HARNESS_POLL_TIMEOUT_MS = 180_000

export interface HostHarnessMetadataCandidate {
  metadata?: Record<string, unknown> | string | null
}

export interface HostHarnessConversationOptions {
  baseConversation: LocalConversationApi
  session: Session
  threadId: string
  podBaseUrl: string
  gatewayOrigin?: string | null
  matrixAccess?: Pick<MatrixInterfaceAccess, 'accountOrigin'> | null
  pollIntervalMs?: number
  pollTimeoutMs?: number
  waitMs?: number
}

function parseMetadataRecord(value: unknown): Record<string, unknown> | null {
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

function readHostHarnessProtocol(metadata: unknown): Record<string, unknown> | null {
  const meta = parseMetadataRecord(metadata)
  const protocols = parseMetadataRecord(meta?.protocols)
  return parseMetadataRecord(protocols?.hostHarness)
}

/**
 * Checks whether a chat row explicitly declares itself as a hideable worker
 * surface via structured metadata. Never infers from IDs or filenames.
 */
export function isHideableWorkerChat(chat: HostHarnessMetadataCandidate | null | undefined): boolean {
  const meta = parseMetadataRecord(chat?.metadata)
  if (!meta) return false
  if (meta.hideableAsWorker === true || meta.surfaceRole === 'worker') return true
  const hostHarness = readHostHarnessProtocol(meta)
  return hostHarness?.hideableAsWorker === true || hostHarness?.surfaceRole === 'worker'
}

/**
 * Checks whether the selected thread or chat belongs to a host-harness session
 * using structured metadata only. Never infers from IDs or filenames.
 */
export function isHostHarnessThread(
  thread: HostHarnessMetadataCandidate | null | undefined,
  chat?: HostHarnessMetadataCandidate | null,
): boolean {
  const threadProtocol = readHostHarnessProtocol(thread?.metadata)
  if (threadProtocol?.source === 'host-harness') return true
  const chatMeta = parseMetadataRecord(chat?.metadata)
  const chatProtocol = readHostHarnessProtocol(chatMeta)
  if (chatProtocol?.source === 'host-harness') return true
  return chatMeta?.source === 'host-harness'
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
} {
  if (!payload) return {}
  const nested = parseMetadataRecord(payload.error)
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
  return {
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
  }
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
): LocalConversationApi {
  const {
    baseConversation,
    session,
    threadId,
    podBaseUrl,
    pollIntervalMs = DEFAULT_HOST_HARNESS_POLL_INTERVAL_MS,
    pollTimeoutMs = DEFAULT_HOST_HARNESS_POLL_TIMEOUT_MS,
    waitMs = DEFAULT_HOST_HARNESS_WAIT_MS,
  } = options

  return {
    load: (requestedThreadId, chatId) => baseConversation.load(requestedThreadId, chatId),
    resolveItemUri: (itemId) => baseConversation.resolveItemUri(itemId),
    uploadAttachment: async () => {
      throw new Error('宿主机直连续聊暂不支持附件上传。')
    },
    async *run(request: StreamingReq, signal?: AbortSignal): AsyncIterable<ThreadStreamEvent> {
      if (request.type !== 'threads.add_user_message') {
        throw new Error('宿主机直连会话暂仅支持继续发送文本消息。')
      }
      const prompt = extractPromptText(request)
      if (!prompt) return
      if (signal?.aborted) throw createAbortError()

      const gatewayOrigin = resolveGatewayOrigin({
        gatewayOrigin: options.gatewayOrigin,
        podBaseUrl,
        webId: session.info?.webId,
        matrixAccess: options.matrixAccess,
      })

      const continueUrl = `${gatewayOrigin}/api/host-sessions/${encodeURIComponent(threadId)}/continue`
      const response = await session.fetch(continueUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Xpod-Pod-Url': podBaseUrl,
        },
        body: JSON.stringify({ prompt, mode: 'resume', waitMs }),
        ...(signal ? { signal } : {}),
      })

      const payload = await readJsonSafely(response)
      if (signal?.aborted) throw createAbortError()
      if (response.status === 409) {
        throw new Error(HOST_HARNESS_SESSION_BUSY_MESSAGE)
      }

      if (response.status === 200) {
        const replyText = extractReplyText(payload)
        yield* yieldAssistantReply(threadId, replyText)
        return
      }

      if (response.status === 202) {
        const status = typeof payload?.status === 'string' ? payload.status : ''
        if (status === 'pending_handoff') {
          throw new Error(HOST_HARNESS_PENDING_HANDOFF_MESSAGE)
        }
        if (status !== 'queued' && status !== 'running') {
          throw new Error(`宿主机续聊返回了暂不支持的状态：${status || 'unknown'}。`)
        }

        const pollUrl = resolvePollUrl(gatewayOrigin, payload)
        const deadline = Date.now() + pollTimeoutMs
        yield { type: 'progress_update', text: '宿主机正在处理中，等待回复…' }

        while (true) {
          if (Date.now() >= deadline) {
            throw new Error('等待宿主机续聊回复超时，请稍后刷新查看会话记录。')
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
          if (pollResponse.status === 409) {
            throw new Error(HOST_HARNESS_SESSION_BUSY_MESSAGE)
          }
          if (!pollResponse.ok) {
            const { code, message } = extractErrorDetails(pollPayload)
            if (code === 'session_busy') {
              throw new Error(HOST_HARNESS_SESSION_BUSY_MESSAGE)
            }
            throw new Error(message || `查询宿主机续聊任务状态失败（HTTP ${pollResponse.status}）。`)
          }

          const job = parseMetadataRecord(pollPayload?.job)
          if (!job) {
            throw new Error('宿主机续聊任务状态响应缺少 job 字段。')
          }

          const jobStatus = typeof job.status === 'string' ? job.status : ''
          if (jobStatus === 'completed') {
            yield* yieldAssistantReply(threadId, extractReplyText(job))
            return
          }
          if (jobStatus === 'busy') {
            throw new Error(HOST_HARNESS_SESSION_BUSY_MESSAGE)
          }
          if (jobStatus === 'failed') {
            const { message } = extractErrorDetails(job)
            throw new Error(message ? `宿主机续聊执行失败：${message}` : '宿主机续聊执行失败，请稍后重试。')
          }
          if (jobStatus === 'expired') {
            throw new Error('宿主机续聊请求已超时过期，请重新发送。')
          }
          if (jobStatus !== 'queued' && jobStatus !== 'running') {
            throw new Error(`宿主机续聊返回未知任务状态：${jobStatus || 'unknown'}。`)
          }
        }
      }

      const { code, message } = extractErrorDetails(payload)
      if (code === 'session_busy') {
        throw new Error(HOST_HARNESS_SESSION_BUSY_MESSAGE)
      }
      throw new Error(message || `宿主机续聊请求失败（HTTP ${response.status}）。`)
    },
  }
}
