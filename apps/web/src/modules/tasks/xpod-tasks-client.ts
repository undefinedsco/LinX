/**
 * Browser-safe Solid-authenticated client for Xpod SuperAgent, Tasks, Runs,
 * and Device Pairing endpoints (`api.undefineds.cn`, `api.undefineds.co`,
 * or a paired local workstation node `https://<nodeId>.nodes.undefineds.cn`).
 *
 * Every request uses the caller's Solid DPoP `authFetch` and passes
 * `X-Xpod-Pod-Url` so Xpod verifies exact owner/Pod scope without ever
 * exposing stored credentials to the browser.
 */

import { resolveLinxRuntimeApiBaseUrlForIssuerUrl } from '@undefineds.co/models/client'
import type { ThreadStreamEvent } from '@/lib/vendor/xpod-chatkit'

export interface XpodDevicePairing {
  id: string
  deviceId: string
  label?: string
  confirmed: boolean
  origin?: string
  expiresAt?: string | number
  needsRepair?: boolean
}

export interface XpodDeviceCandidate {
  deviceId: string
  label?: string
}

export interface XpodDevicePairingsResponse {
  pairingUnavailable?: boolean
  pairings: XpodDevicePairing[]
  candidates: XpodDeviceCandidate[]
}

export interface XpodTaskExecutorEntry {
  runner?: string
  label?: string
  version?: string
  protocol?: string
  type?: string
  installed?: boolean
  probed?: boolean
  availability?: 'unavailable' | 'update-required' | 'unverified' | 'available' | string
  available?: boolean
  enabled?: boolean
  reason?: string | { code?: string }
  reasonCode?: string
  workspace?: string
}

export interface XpodDeviceTaskExecutors {
  deviceId?: string
  piWorkspace?: string
  acceptsManagedSchedules?: boolean
  executors?: XpodTaskExecutorEntry[]
  workspaces?: Array<{ workspace: string; runner: string }>
  reason?: string
  reasonCode?: string
}

export interface DiscoveredExecutionNode {
  deviceId: string
  label: string
  origin: string
  isCloud: boolean
  confirmed: boolean
  online: boolean
  needsRepair?: boolean
  workspace?: string
  acceptsManagedSchedules: boolean
  runners: string[]
  runnerLabels?: Record<string, string>
  executorWorkspaces?: Array<{ workspace: string; runner: string }>
  error?: string
}

export interface XpodTaskSummary {
  id: string
  iri?: string
  title?: string
  instruction: string
  assignedTo?: string
  source?: string
  runner?: string
  deviceId?: string
  status: string
  waiting?: boolean
  createdAt: number
  updatedAt: number
  origin?: string
  schedule?: {
    kind: 'once' | 'cron' | 'interval' | 'event'
    cron?: string
    intervalSeconds?: number
    eventName?: string
    nextRunAt?: number
    paused: boolean
  }
}

export interface XpodTaskRun {
  id: string
  task?: string
  runner?: string
  thread?: string
  waitingToolCallId?: string
  status: string
  deliveryState?: 'pending' | 'accepted'
  error?: string
  createdAt: number
  completedAt?: number
  cancelRequestedAt?: number
}

function hasRunReceipt(run: XpodTaskRun | null | undefined): boolean {
  return typeof run?.id === 'string' && !!run.id.trim()
    && typeof run.status === 'string' && !!run.status.trim()
}

export interface XpodTaskStep {
  id: string
  type: string
  message?: string
  createdAt: number
}

export interface XpodTasksListResponse {
  tasks: XpodTaskSummary[]
  execution?: XpodDeviceTaskExecutors
  capabilities?: {
    createAi: boolean
    resumeStep: boolean
    handoff: boolean
    approve: boolean
  }
}

export interface DispatchBootstrapTaskInput {
  instruction: string
  title?: string
  workspace?: string
  deviceId?: string
  runner?: string
  role?: 'superagent' | 'worker'
  model?: string
  origin?: string
}

export interface DispatchBootstrapTaskResult {
  task: XpodTaskSummary
  run: XpodTaskRun
  deviceId: string
  origin: string
  runner: string
  workspace: string
  role: 'superagent' | 'worker'
}

export interface RemoteSuperAgentChatConfig {
  origin: string
  deviceId?: string
  runner?: string
  workspace?: string
  remoteThreadId?: string
  label?: string
  agentId?: string
  role?: 'superagent' | 'worker'
}

export function normalizeChatKitWorkspaceRef(workspace?: string | null, fallbackPodUrl?: string | null): string | undefined {
  const candidate = workspace?.trim()
  if (candidate) {
    if (/^(?:https?|file):\/\//iu.test(candidate)) return candidate
    if (candidate.startsWith('/')) return `file://${encodeURI(candidate)}`
  }
  const pod = fallbackPodUrl?.trim()
  if (pod && /^https?:\/\//iu.test(pod)) return pod
  return undefined
}

export function parseChatKitRunnerObject(runner?: string | null): { protocol: 'pi' | 'acp'; type: string } | undefined {
  const trimmed = runner?.trim()
  if (!trimmed) return undefined
  if (trimmed === 'pi' || trimmed === 'pi:pi') {
    return { protocol: 'pi', type: 'pi' }
  }
  const colonIdx = trimmed.indexOf(':')
  if (colonIdx > 0) {
    const protocol = trimmed.slice(0, colonIdx).toLowerCase()
    const type = trimmed.slice(colonIdx + 1).trim()
    if ((protocol === 'pi' || protocol === 'acp') && type) {
      return { protocol, type }
    }
  }
  return { protocol: 'acp', type: trimmed }
}

function normalizeOrigin(raw: string): string {
  return raw.trim().replace(/\/+$/u, '')
}

function normalizePodRoot(podUrl?: string | null): string | null {
  const trimmed = podUrl?.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    parsed.hash = ''
    parsed.search = ''
    if (!parsed.pathname.endsWith('/')) parsed.pathname = `${parsed.pathname}/`
    return parsed.toString()
  } catch {
    return null
  }
}

const CLOUD_API_ORIGIN_BY_HOST: Readonly<Record<string, string>> = {
  'id.undefineds.cn': 'https://api.undefineds.cn',
  'pods.undefineds.cn': 'https://api.undefineds.cn',
  'id.undefineds.co': 'https://api.undefineds.co',
  'pods.undefineds.co': 'https://api.undefineds.co',
}

/**
 * Resolves the Xpod Cloud API origin (`https://api.undefineds.cn` or
 * `https://api.undefineds.co`) ONLY when the active Pod URL is hosted on
 * Xpod Cloud. Returns `null` for Local SP nodes, localhost, or custom hosts.
 */
export function resolveXpodCloudApiOrigin(podUrl?: string | null): string | null {
  const candidate = podUrl?.trim()
  if (!candidate) return null
  try {
    const parsed = new URL(candidate)
    const host = parsed.host.toLowerCase()
    if (host === 'api.undefineds.cn' || host === 'api.undefineds.co') {
      return `${parsed.protocol}//${host}`
    }
    return CLOUD_API_ORIGIN_BY_HOST[host] ?? null
  } catch {
    return null
  }
}

/**
 * Resolves the Xpod Cloud/Local API origin (without trailing `/v1`) from the
 * active Pod URL or WebID.
 */
export function resolveXpodApiOrigin(podUrl?: string | null, webId?: string | null): string | null {
  const candidate = podUrl?.trim() || webId?.trim()
  if (!candidate) return null
  try {
    const parsed = new URL(candidate)
    const mapped = CLOUD_API_ORIGIN_BY_HOST[parsed.host.toLowerCase()]
    if (mapped) return mapped
    const runtimeApi = resolveLinxRuntimeApiBaseUrlForIssuerUrl(parsed.origin)
    return normalizeOrigin(runtimeApi.replace(/\/v1\/?$/u, ''))
  } catch {
    return null
  }
}

export const DEFAULT_RUNNER_LABELS: Readonly<Record<string, string>> = {
  'acp:agy': 'AGY',
  'acp:claude': 'Claude Code',
  'acp:codex': 'Codex',
  'acp:codebuddy': 'CodeBuddy',
  'acp:dsh': 'DeepSeek Harness',
  'pi:pi': 'Pi 内置执行器',
}

function isExecutorEntrySelectable(entry: XpodTaskExecutorEntry): boolean {
  if (entry.available === false || entry.enabled === false || entry.installed === false) {
    return false
  }
  const availability = entry.availability?.trim().toLowerCase()
  if (availability === 'unavailable' || availability === 'update-required') {
    return false
  }
  return true
}

function resolveExecutorRunnerId(entry: XpodTaskExecutorEntry): string | null {
  const explicit = entry.runner?.trim()
  if (explicit) return explicit
  if (entry.protocol?.trim() && entry.type?.trim()) {
    return `${entry.protocol.trim()}:${entry.type.trim()}`
  }
  return null
}

export function extractRunnerLabels(execution?: XpodDeviceTaskExecutors | null): Record<string, string> {
  const labels: Record<string, string> = { ...DEFAULT_RUNNER_LABELS }
  const entries = Array.isArray(execution?.executors) ? execution.executors : []
  for (const entry of entries) {
    const runner = resolveExecutorRunnerId(entry)
    const label = entry.label?.trim()
    if (runner && label) {
      labels[runner.toLowerCase()] = label
    }
  }
  return labels
}

export function extractAvailableRunners(execution?: XpodDeviceTaskExecutors | null): string[] {
  if (!execution) return []
  const runners = new Set<string>()
  const unavailable = new Set<string>()
  const entries = Array.isArray(execution.executors) ? execution.executors : []
  for (const entry of entries) {
    const runner = resolveExecutorRunnerId(entry)
    if (!runner) continue
    if (!isExecutorEntrySelectable(entry)) {
      unavailable.add(runner.toLowerCase())
      continue
    }
    runners.add(runner)
  }
  const workspaces = Array.isArray(execution.workspaces) ? execution.workspaces : []
  for (const item of workspaces) {
    const runner = item.runner?.trim()
    if (runner && !unavailable.has(runner.toLowerCase())) {
      runners.add(runner)
    }
  }
  if (typeof execution.piWorkspace === 'string' && execution.piWorkspace.trim().length > 0) {
    runners.add('pi:pi')
  }
  return [...runners]
}

export function pickPreferredRunner(runners: readonly string[], requested?: string): string | null {
  const trimmed = requested?.trim()
  if (trimmed) {
    const exact = runners.find((item) => item.toLowerCase() === trimmed.toLowerCase())
    if (exact) return exact
    const bySuffix = runners.find((item) => item.toLowerCase().endsWith(`:${trimmed.toLowerCase()}`))
    if (bySuffix) return bySuffix
    return trimmed
  }
  return runners.find((item) => item.toLowerCase() !== 'pi:pi') ?? runners[0] ?? null
}

function summarizeErrorBody(status: number, rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody) as { error?: string | { message?: string }; message?: string }
    const msg = typeof parsed.error === 'string'
      ? parsed.error
      : typeof parsed.error?.message === 'string'
        ? parsed.error.message
        : typeof parsed.message === 'string'
          ? parsed.message
          : ''
    if (msg.trim()) return msg.trim()
  } catch {
    // plain text fallback
  }
  if (status === 401) return '登录态已过期，请重新登录后再试。'
  if (status === 403) return '当前会话缺少访问该设备或空间的授权。'
  if (status === 404) return '目标服务未启用该任务接口。'
  return rawBody.trim().slice(0, 200) || `请求失败（HTTP ${status}）`
}

function extractErrorCode(rawBody: string): string | undefined {
  try {
    const parsed = JSON.parse(rawBody) as {
      code?: unknown
      error?: string | { code?: unknown; type?: unknown }
    }
    if (typeof parsed.code === 'string' && parsed.code.trim()) return parsed.code.trim()
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim()
    if (parsed.error && typeof parsed.error === 'object') {
      if (typeof parsed.error.code === 'string' && parsed.error.code.trim()) return parsed.error.code.trim()
      if (typeof parsed.error.type === 'string' && parsed.error.type.trim()) return parsed.error.type.trim()
    }
  } catch {
    // plain text fallback
  }
  return undefined
}

export class ChatKitTurnHttpError extends Error {
  public readonly status: number
  public readonly code?: string
  public readonly rawBody: string

  public constructor(status: number, rawBody: string, code?: string) {
    super(summarizeErrorBody(status, rawBody))
    this.name = 'ChatKitTurnHttpError'
    this.status = status
    this.code = code
    this.rawBody = rawBody
  }
}

export class DispatchUnconfirmedError extends Error {
  constructor(message: string, options?: { cause: unknown }) {
    super(message)
    // The web target is ES2020. Keep the cause out of serialized dispatch errors.
    if (options) Object.defineProperty(this, 'cause', { value: options.cause, configurable: true, writable: true })
  }
}

export class XpodTasksClient {
  public readonly apiOrigin: string
  public readonly podUrl: string | null
  private readonly authFetch: typeof fetch

  public constructor(options: {
    apiOrigin: string
    podUrl?: string | null
    authFetch: typeof fetch
  }) {
    this.apiOrigin = normalizeOrigin(options.apiOrigin)
    this.podUrl = normalizePodRoot(options.podUrl)
    this.authFetch = options.authFetch
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Accept: 'application/json',
      ...(this.podUrl ? { 'X-Xpod-Pod-Url': this.podUrl } : {}),
      ...(extra ?? {}),
    }
  }

  private async requestJson<T>(
    origin: string,
    path: string,
    init: { method?: string; body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    const controller = new AbortController()
    const timeoutMs = init.timeoutMs ?? 12_000
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null
    const onParentAbort = () => controller.abort(init.signal?.reason)
    init.signal?.addEventListener('abort', onParentAbort, { once: true })
    try {
      const response = await this.authFetch(`${normalizeOrigin(origin)}${path}`, {
        method: init.method ?? 'GET',
        cache: 'no-store',
        headers: this.buildHeaders(init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined),
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: controller.signal,
      })
      const raw = await response.text()
      if (!response.ok) {
        throw new Error(summarizeErrorBody(response.status, raw))
      }
      if (!raw.trim()) return {} as T
      return JSON.parse(raw) as T
    } finally {
      if (timer) clearTimeout(timer)
      init.signal?.removeEventListener('abort', onParentAbort)
    }
  }

  public pairingHint(unavailable = false): string {
    const pod = this.podUrl ? new URL(this.podUrl) : null
    const space = pod ? `当前空间（${pod.host}${pod.pathname}）` : '当前空间'
    return unavailable
      ? `${space}的设备配对列表读取失败，请稍后重试。暂时无法确认工作站是否已配对。`
      : `${space}没有找到可用的设备。最常见的原因是设备登录了另一个空间：运行 xpod worker 的电脑必须和这里登录同一空间，不需要扫码配对。请先核对空间；如果用的是工作站，再到「设备与后台任务」查看配对状态。`
  }

  public async listDevicePairings(): Promise<XpodDevicePairingsResponse> {
    try {
      const payload = await this.requestJson<Partial<XpodDevicePairingsResponse>>(
        this.apiOrigin,
        '/v1/runs/device-pairings',
        { timeoutMs: 8_000 },
      )
      return {
        pairingUnavailable: !Array.isArray(payload.pairings),
        pairings: Array.isArray(payload.pairings) ? payload.pairings : [],
        candidates: Array.isArray(payload.candidates) ? payload.candidates : [],
      }
    } catch {
      return { pairings: [], candidates: [], pairingUnavailable: true }
    }
  }

  public async requestDevicePairing(deviceId: string): Promise<{ pairing?: XpodDevicePairing }> {
    return this.requestJson<{ pairing?: XpodDevicePairing }>(
      this.apiOrigin,
      '/v1/runs/device-pairings',
      { method: 'POST', body: { deviceId } },
    )
  }

  public async revokeDevicePairing(pairingId: string): Promise<void> {
    await this.requestJson<void>(
      this.apiOrigin,
      `/v1/runs/device-pairings/${encodeURIComponent(pairingId)}`,
      { method: 'DELETE' },
    )
  }

  public async getExecutionCatalog(origin = this.apiOrigin, timeoutMs = 5_000): Promise<XpodDeviceTaskExecutors | null> {
    try {
      const payload = await this.requestJson<{ execution?: XpodDeviceTaskExecutors }>(
        origin,
        '/api/tasks/execution',
        { timeoutMs },
      )
      return payload.execution ?? null
    } catch {
      return null
    }
  }

  /**
   * Discovers all execution nodes reachable for the signed-in Pod:
   * - Confirmed paired edge workstations (Mac mini, Linux runner, etc.)
   * - Cloud/current Xpod origin itself if it advertises an execution device
   */
  public async discoverExecutionNodes(): Promise<{
    nodes: DiscoveredExecutionNode[]
    pairingUnavailable?: boolean
    candidates: XpodDeviceCandidate[]
  }> {
    const { pairings, candidates, pairingUnavailable } = await this.listDevicePairings()
    const nodes: DiscoveredExecutionNode[] = []
    const seenOrigins = new Set<string>()

    const probePairing = async (pairing: XpodDevicePairing): Promise<DiscoveredExecutionNode> => {
      const origin = pairing.origin ? normalizeOrigin(pairing.origin) : ''
      if (origin) seenOrigins.add(origin)
      if (!pairing.confirmed || !origin || pairing.needsRepair) {
        return {
          deviceId: pairing.deviceId,
          label: pairing.label?.trim() || pairing.deviceId,
          origin,
          isCloud: false,
          confirmed: Boolean(pairing.confirmed),
          online: false,
          needsRepair: pairing.needsRepair,
          acceptsManagedSchedules: false,
          runners: [],
          error: pairing.needsRepair
            ? '设备地址已变化，需要重新配对。'
            : pairing.confirmed
              ? '缺少设备公网入口地址。'
              : '等待工作站端确认绑定。',
        }
      }
      try {
        const payload = await this.requestJson<{ execution?: XpodDeviceTaskExecutors }>(
          origin,
          '/api/tasks/execution',
          { timeoutMs: 5_000 },
        )
        const execution = payload.execution
        const runners = extractAvailableRunners(execution)
        const runnerLabels = extractRunnerLabels(execution)
        const executorWorkspaces = Array.isArray(execution?.workspaces) ? execution.workspaces : undefined
        return {
          deviceId: execution?.deviceId || pairing.deviceId,
          label: pairing.label?.trim() || pairing.deviceId,
          origin,
          isCloud: false,
          confirmed: true,
          online: true,
          workspace: execution?.piWorkspace || executorWorkspaces?.[0]?.workspace,
          acceptsManagedSchedules: Boolean(execution?.acceptsManagedSchedules || runners.length > 0),
          runners,
          runnerLabels,
          ...(executorWorkspaces ? { executorWorkspaces } : {}),
        }
      } catch (error) {
        return {
          deviceId: pairing.deviceId,
          label: pairing.label?.trim() || pairing.deviceId,
          origin,
          isCloud: false,
          confirmed: true,
          online: false,
          acceptsManagedSchedules: false,
          runners: [],
          error: error instanceof Error ? error.message : '设备当前离线或不可达。',
        }
      }
    }

    const probedPairings = await Promise.all(pairings.map(probePairing))
    nodes.push(...probedPairings)

    // Also probe the primary Xpod origin (works in local/standalone Xpod or Cloud with managed executors).
    if (!seenOrigins.has(this.apiOrigin)) {
      const primaryExec = await this.getExecutionCatalog(this.apiOrigin, 4_000)
      if (primaryExec?.deviceId) {
        const runners = extractAvailableRunners(primaryExec)
        const runnerLabels = extractRunnerLabels(primaryExec)
        const executorWorkspaces = Array.isArray(primaryExec.workspaces) ? primaryExec.workspaces : undefined
        nodes.push({
          deviceId: primaryExec.deviceId,
          label: primaryExec.deviceId === 'cloud' ? 'Xpod 云端' : `当前节点 (${primaryExec.deviceId})`,
          origin: this.apiOrigin,
          isCloud: true,
          confirmed: true,
          online: true,
          workspace: primaryExec.piWorkspace || executorWorkspaces?.[0]?.workspace,
          acceptsManagedSchedules: Boolean(primaryExec.acceptsManagedSchedules || runners.length > 0),
          runners,
          runnerLabels,
          ...(executorWorkspaces ? { executorWorkspaces } : {}),
        })
      }
    }

    return { nodes, candidates, pairingUnavailable }
  }

  public async readTaskOverview(targetDevice?: string) {
    const discovered = await this.discoverExecutionNodes()
    const origins = new Set([this.apiOrigin])
    let offline = 0
    for (const node of discovered.nodes) {
      if (targetDevice && node.deviceId !== targetDevice) continue
      if (node.confirmed && !node.online) offline++
      if (node.online && node.origin) origins.add(node.origin)
    }
    const results = await Promise.allSettled([...origins].map(origin => this.listTasks(origin)))
    const merged = new Map<string, XpodTaskSummary>()
    let failed = 0
    for (const result of results) {
      if (result.status === 'rejected') {
        failed++
        continue
      }
      for (const task of result.value.tasks) {
        if (targetDevice && task.deviceId && task.deviceId !== targetDevice) continue
        merged.set(task.id, task)
      }
    }
    const tasks = [...merged.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    const warnings = [
      discovered.pairingUnavailable ? '设备配对列表读取失败' : '',
      failed ? `${failed} 个任务接口读取失败` : '',
      offline ? `${offline} 台已配对设备离线` : '',
    ].filter(Boolean)
    const warning = warnings.length ? `${warnings.join('，')}，无法确认全部任务状态。` : null
    return { ...discovered, tasks, warning }
  }

  public async listTasks(origin = this.apiOrigin): Promise<XpodTasksListResponse> {
    const payload = await this.requestJson<XpodTasksListResponse>(origin, '/api/tasks', { timeoutMs: 10_000 })
    if (!Array.isArray(payload?.tasks)) throw new Error('任务列表响应格式错误')
    const normalizedOrigin = normalizeOrigin(origin)
    return {
      ...payload,
      tasks: payload.tasks.map((task) => ({
        ...task,
        origin: normalizedOrigin,
      })),
    }
  }

  public async createTask(
    input: {
      prompt: string
      title?: string
      workspace: string
      kind: 'todo' | 'cron' | 'interval' | 'event'
      runner?: string
      deviceId?: string
      eventName?: string
      cron?: string
      intervalSeconds?: number
      agentId?: string
      agentRole?: 'superagent' | 'worker'
      model?: string
      source?: string
    },
    origin = this.apiOrigin,
  ): Promise<{ task: XpodTaskSummary }> {
    const payload = await this.requestJson<{ task: XpodTaskSummary }>(
      origin,
      '/api/tasks',
      { method: 'POST', body: input, timeoutMs: 15_000 },
    )
    return {
      task: { ...payload.task, origin: normalizeOrigin(origin) },
    }
  }

  public async runTaskNow(
    taskId: string,
    origin = this.apiOrigin,
  ): Promise<{ task: XpodTaskSummary; run: XpodTaskRun }> {
    const invocation = {
      requestId: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      requestedAt: Math.floor(Date.now() / 1000),
    }
    const payload = await this.requestJson<{ task: XpodTaskSummary; run: XpodTaskRun }>(
      origin,
      `/api/tasks/run?id=${encodeURIComponent(taskId)}`,
      { method: 'POST', body: invocation, timeoutMs: 20_000 },
    )
    return {
      task: { ...payload.task, origin: normalizeOrigin(origin) },
      run: payload.run,
    }
  }

  public async listTaskRuns(taskId: string, origin = this.apiOrigin): Promise<XpodTaskRun[]> {
    const payload = await this.requestJson<{ runs?: XpodTaskRun[] }>(
      origin,
      `/api/tasks/runs?id=${encodeURIComponent(taskId)}`,
      { timeoutMs: 10_000 },
    )
    if (!Array.isArray(payload?.runs) || !payload.runs.every(hasRunReceipt)) {
      throw new Error('执行记录响应格式错误')
    }
    return payload.runs
  }

  public async listRunSteps(runId: string, origin = this.apiOrigin): Promise<XpodTaskStep[]> {
    const payload = await this.requestJson<{ steps?: XpodTaskStep[] }>(
      origin,
      `/api/tasks/steps?id=${encodeURIComponent(runId)}`,
      { timeoutMs: 10_000 },
    )
    return Array.isArray(payload.steps) ? payload.steps : []
  }

  public async resumeRun(
    runId: string,
    approval: string,
    origin = this.apiOrigin,
  ): Promise<{ run: XpodTaskRun; resumed: boolean; duplicate?: boolean }> {
    return this.requestJson<{ run: XpodTaskRun; resumed: boolean; duplicate?: boolean }>(
      origin,
      `/api/tasks/resume?id=${encodeURIComponent(runId)}`,
      { method: 'POST', body: { approval }, timeoutMs: 15_000 },
    )
  }

  public async stopRun(runId: string, origin = this.apiOrigin): Promise<{ run: XpodTaskRun }> {
    return this.requestJson<{ run: XpodTaskRun }>(
      origin,
      `/api/tasks/stop?id=${encodeURIComponent(runId)}`,
      { method: 'POST', body: {}, timeoutMs: 15_000 },
    )
  }

  /**
   * High-level one-shot dispatch for SuperAgent / Worker bootstrap tasks:
   * selects an online paired workstation (or explicit `deviceId`), validates
   * runner & workspace, creates a manual-event Task, and immediately starts a Run.
   */
  public async dispatchBootstrapTask(input: DispatchBootstrapTaskInput): Promise<DispatchBootstrapTaskResult> {
    const instruction = input.instruction.trim()
    if (!instruction) {
      throw new Error('任务指令不能为空。')
    }

    const { nodes, candidates, pairingUnavailable } = await this.discoverExecutionNodes()
    if (!nodes.length) {
      if (pairingUnavailable || !candidates.length) throw new Error(this.pairingHint(pairingUnavailable))
      throw new Error('有工作站等待授权，请到「设备与后台任务」确认配对。')
    }
    const onlineNodes = nodes.filter((node) => node.online && node.runners.length > 0)

    let targetNode: DiscoveredExecutionNode | undefined
    if (input.deviceId?.trim()) {
      targetNode = onlineNodes.find((node) => node.deviceId === input.deviceId?.trim())
      if (!targetNode) {
        const offlineMatch = nodes.find((node) => node.deviceId === input.deviceId?.trim())
        if (offlineMatch) {
          throw new Error(`设备 ${offlineMatch.label} 当前离线或未就绪（${offlineMatch.error ?? '请检查工作站 Xpod 运行状态'}）。`)
        }
        throw new Error(`未找到已授权的在线设备 ${input.deviceId}。请先到「设备与后台任务」确认配对状态。`)
      }
    } else if (input.origin?.trim()) {
      const wanted = normalizeOrigin(input.origin)
      targetNode = onlineNodes.find((node) => node.origin === wanted)
    } else {
      // Prefer paired workstation nodes over cloud fallback.
      targetNode = onlineNodes.find((node) => !node.isCloud) ?? onlineNodes[0]
    }

    if (!targetNode) {
      if (input.origin?.trim()) throw new Error('指定的工作站地址没有可用的执行器。')
      const pairingHint = `当前已发现 ${nodes.length} 台设备但均离线或未就绪（${nodes.map((n) => `${n.label}: ${n.error ?? '无可用执行器'}`).join('；')}）。`
      throw new Error(pairingHint)
    }

    const runner = pickPreferredRunner(targetNode.runners, input.runner)
    if (!runner) {
      throw new Error(`设备 ${targetNode.label} 未检测到可用的执行器。`)
    }

    const runnerWorkspace = targetNode.executorWorkspaces?.find(
      (item) => item.runner.toLowerCase() === runner.toLowerCase(),
    )?.workspace
    const workspace = input.workspace?.trim() || runnerWorkspace || targetNode.workspace || this.podUrl || '/'
    const role: 'superagent' | 'worker' = input.role === 'worker' ? 'worker' : 'superagent'
    const title = input.title?.trim() || instruction.slice(0, 60)

    const created = await this.createTask({
      kind: 'event',
      eventName: 'manual',
      title,
      prompt: instruction,
      workspace,
      runner,
      deviceId: targetNode.deviceId,
      agentRole: role,
      agentId: role === 'superagent' ? 'superagent' : 'worker',
      ...(input.model?.trim() ? { model: input.model.trim() } : {}),
    }, targetNode.origin).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : '未收到创建回执'
      throw new DispatchUnconfirmedError(`任务创建未确认（${detail}）。请先查询任务列表（origin=${targetNode.origin}），不要重复派发。`, { cause: error })
    })

    const taskId = created.task.id
    if (typeof taskId !== 'string' || !taskId.trim()) {
      throw new DispatchUnconfirmedError(`未收到有效任务编号，请先查询任务列表（origin=${targetNode.origin}），不要重复派发。`)
    }

    let started: Awaited<ReturnType<XpodTasksClient['runTaskNow']>>
    try {
      started = await this.runTaskNow(taskId, targetNode.origin)
      if (started.task.id !== taskId || !hasRunReceipt(started.run)) {
        throw new Error('启动回执与任务不匹配')
      }
    } catch (error) {
      // A lost POST response does not imply that execution failed. A task's
      // runs show observed state, but cannot identify this invocation by ID.
      let observation: string
      try {
        const runs = await this.listTaskRuns(taskId, targetNode.origin)
        observation = runs.length
          ? `查到 ${runs.length} 条执行记录（${runs.slice(0, 3).map(run => `run_id=${run.id} ${run.status}`).join('，')}）`
          : '暂未查到执行记录'
      } catch {
        observation = '无法读取执行记录'
      }
      throw new DispatchUnconfirmedError(`任务已创建（task_id=${taskId}，origin=${targetNode.origin}），启动结果未确认。${observation}。请按任务编号查询进度，不要重复派发。`, { cause: error })
    }

    return {
      task: started.task,
      run: started.run,
      deviceId: targetNode.deviceId,
      origin: targetNode.origin,
      runner,
      workspace,
      role,
    }
  }

  /**
   * Streams a direct turn against a remote Xpod `/v1/chatkit` host (either the
   * user's paired workstation/local Xpod or Cloud Xpod) using the canonical
   * Xpod ChatKit wire contract (`WorkspaceRef`, `{ protocol, type }` runner
   * object, and `inference_options` with `model` / `reasoning_effort`).
   */
  public async *streamChatKitTurn(input: {
    config: RemoteSuperAgentChatConfig
    userText: string
    model?: string
    reasoningEffort?: string
    signal?: AbortSignal
  }): AsyncGenerator<ThreadStreamEvent, void> {
    const { config, userText, model, reasoningEffort, signal } = input
    const targetOrigin = normalizeOrigin(config.origin)
    const inferenceOptions = {
      ...(model?.trim() ? { model: model.trim() } : {}),
      ...(reasoningEffort?.trim() ? { reasoning_effort: reasoningEffort.trim() } : {}),
    }
    const workspaceRef = normalizeChatKitWorkspaceRef(config.workspace, this.podUrl)
    const runnerObj = parseChatKitRunnerObject(config.runner)
    const hasExplicitRuntimeOrAgent = Boolean(
      runnerObj
      || config.deviceId?.trim()
      || config.agentId?.trim()
      || config.role,
    )
    const agentId = config.agentId?.trim() || 'superagent'
    const agentRole = config.role ?? 'superagent'
    const createMetadata = hasExplicitRuntimeOrAgent
      ? {
          agentId,
          agentRole,
          ...(runnerObj ? {
            runtime: {
              agentId,
              agentRole,
              runner: runnerObj,
              ...(config.deviceId ? { executionDeviceId: config.deviceId } : {}),
            },
          } : {}),
        }
      : undefined
    const body = config.remoteThreadId
      ? {
          type: 'threads.add_user_message',
          params: {
            thread_id: config.remoteThreadId,
            input: {
              content: [{ type: 'input_text', text: userText }],
              ...(Object.keys(inferenceOptions).length > 0 ? { inference_options: inferenceOptions } : {}),
            },
          },
        }
      : {
          type: 'threads.create',
          params: {
            ...(workspaceRef ? { workspace: workspaceRef } : {}),
            ...(config.deviceId ? { execution_device_id: config.deviceId } : {}),
            input: {
              content: [{ type: 'input_text', text: userText }],
              ...(Object.keys(inferenceOptions).length > 0 ? { inference_options: inferenceOptions } : {}),
            },
          },
          ...(createMetadata ? { metadata: createMetadata } : {}),
        }

    const response = await this.authFetch(`${targetOrigin}/v1/chatkit`, {
      method: 'POST',
      cache: 'no-store',
      headers: this.buildHeaders({
        Accept: 'text/event-stream, application/json',
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify(body),
      signal,
    })

    if (!response.ok) {
      const raw = await response.text()
      throw new ChatKitTurnHttpError(response.status, raw, extractErrorCode(raw))
    }

    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    if (!contentType.includes('text/event-stream') || !response.body) {
      const payload = await response.json().catch(() => null) as ThreadStreamEvent | null
      if (payload) yield payload
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    const parseChunk = (rawEvent: string): ThreadStreamEvent | null => {
      const data = rawEvent
        .split(/\r?\n/u)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n')
        .trim()
      if (!data || data === '[DONE]') return null
      try {
        return JSON.parse(data) as ThreadStreamEvent
      } catch {
        return null
      }
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split(/\r?\n\r?\n/u)
        buffer = parts.pop() ?? ''
        for (const part of parts) {
          const event = parseChunk(part)
          if (event) yield event
        }
      }
      buffer += decoder.decode()
      if (buffer.trim()) {
        const tail = parseChunk(buffer)
        if (tail) yield tail
      }
    } finally {
      reader.releaseLock()
    }
  }

  /** Backward-compatible alias for `streamChatKitTurn`. */
  public streamRemoteSuperAgentTurn(input: {
    config: RemoteSuperAgentChatConfig
    userText: string
    model?: string
    reasoningEffort?: string
    signal?: AbortSignal
  }): AsyncGenerator<ThreadStreamEvent, void> {
    return this.streamChatKitTurn(input)
  }
}
