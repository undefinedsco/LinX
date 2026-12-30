/**
 * Tasks offered through the owner's Pod to machines running `xpod worker`.
 *
 * Such a machine has no address of its own, so it never shows up in the device
 * pairings. It polls the Pod for Tasks that name its device id, runs them in the
 * directories its owner approved there, and writes status and result back onto
 * the same Task. The fields match `xpod task dispatch` / `xpod task cancel`.
 */

import {
  getSolidDataset,
  getStringNoLocaleAll,
  getThing,
  setStringNoLocale,
  setThing,
  solidDatasetAsTurtle,
} from '@inrupt/solid-client'
import { DispatchUnconfirmedError } from './xpod-tasks-client'

const TASK_CONTAINER = '.data/task/'
const WORKER_CONTAINER = '.data/worker/'
const TASK_LIST_LIMIT = 100
const CANCEL_ATTEMPTS = 3
/** A running worker announces itself again every five minutes. */
const WORKER_SEEN_WITHIN_MS = 15 * 60_000
const STATUS = 'https://undefineds.co/ns#status'

const PREFIXES = [
  'PREFIX dcterms: <http://purl.org/dc/terms/>',
  'PREFIX udfs: <https://undefineds.co/ns#>',
  'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
].join('\n')

const ENDED_STATUSES = new Set(['completed', 'failed', 'cancelled', 'canceled', 'archived'])

export interface PodWorkerTask {
  /** Fragment of the Task subject, e.g. `task-0123456789ab`. */
  id: string
  uri: string
  title: string
  status: string
  /** What the worker last wrote: why it is blocked, where it runs, or the result. */
  notes?: string
  deviceId: string
  runner?: string
  workspace?: string
  /** The chat thread that asked for it. */
  source?: string
  updatedAt?: string
}

/** A place that takes Tasks: announced by the worker itself, or known from a Task it answered. */
export interface PodWorkerTarget {
  deviceId: string
  deviceLabel?: string
  workspace: string
  runner?: string
  /** The only model the owner approved there, when they chose one. */
  model?: string
  announcedAt?: string
  lastAnsweredAt?: string
}

export interface PodWorkerDispatchInput {
  instruction: string
  title?: string
  deviceId: string
  workspace: string
  runner?: string
  model?: string
  /** The chat thread that asks, so approvals and the result can go back there. */
  source?: string
}

export function describePodWorkerStatus(task: Pick<PodWorkerTask, 'status' | 'notes'>): string {
  if (task.status === 'active') return task.notes ? '执行中' : '等待设备接收'
  if (task.status === 'blocked') return '受阻'
  if (task.status === 'completed') return '已完成'
  if (task.status === 'failed') return '失败'
  if (task.status === 'cancelled') return '已取消'
  return task.status
}

/** Undefined for a worker that never announced itself, so nothing is known about it now. */
export function isPodWorkerRunning(target: Pick<PodWorkerTarget, 'announcedAt'>, now = Date.now()): boolean | undefined {
  return target.announcedAt === undefined ? undefined : now - Date.parse(target.announcedAt) < WORKER_SEEN_WITHIN_MS
}

function literal(value: string): string {
  // JSON escapes are valid SPARQL string escapes, including \uXXXX for control characters.
  return JSON.stringify(value)
}

function iri(value: string, label = '工作区'): string {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`${label}必须是完整的 URI：${value}`)
  }
  if (/[\s<>"{}|\\^`]/u.test(value)) throw new Error(`${label} URI 含有非法字符：${value}`)
  return `<${parsed.href}>`
}

export class PodWorkerQueryError extends Error {
  public readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'PodWorkerQueryError'
    this.status = status
  }
}

export class PodWorkerTasksClient {
  public readonly podUrl: string
  private readonly authFetch: typeof fetch

  constructor(options: { podUrl: string; authFetch: typeof fetch }) {
    this.podUrl = options.podUrl.replace(/\/?$/u, '/')
    this.authFetch = options.authFetch
  }

  public async listTasks(): Promise<PodWorkerTask[]> {
    const query = `${PREFIXES}
SELECT ?task ?title ?status ?notes ?device ?runner ?workspace ?source ?modified WHERE {
  ?task a udfs:Task ; udfs:status ?status ; udfs:metadata ?meta .
  ?meta udfs:executionDeviceId ?device .
  OPTIONAL { ?meta udfs:runner ?runner . }
  OPTIONAL { ?task udfs:workspace ?workspace . }
  OPTIONAL { ?task dcterms:source ?source . }
  OPTIONAL { ?task dcterms:title ?title . }
  OPTIONAL { ?task dcterms:description ?notes . }
  OPTIONAL { ?task dcterms:modified ?modified . }
} ORDER BY DESC(?modified) LIMIT ${TASK_LIST_LIMIT}`
    const tasks = new Map<string, PodWorkerTask>()
    for (const row of await this.select(TASK_CONTAINER, query, '读取 Pod 任务失败')) {
      const uri = row.task?.value
      const deviceId = row.device?.value
      const status = row.status?.value
      if (!uri || !deviceId || !status || tasks.has(uri)) continue
      const id = uri.includes('#') ? uri.slice(uri.indexOf('#') + 1) : uri
      tasks.set(uri, {
        id,
        uri,
        title: row.title?.value || id,
        status,
        deviceId,
        ...(row.notes?.value ? { notes: row.notes.value } : {}),
        ...(row.runner?.value ? { runner: row.runner.value } : {}),
        ...(row.workspace?.value ? { workspace: row.workspace.value } : {}),
        ...(row.source?.value ? { source: row.source.value } : {}),
        ...(row.modified?.value ? { updatedAt: row.modified.value } : {}),
      })
    }
    return [...tasks.values()]
  }

  /**
   * The chat threads behind running Tasks, keyed by execution Task. A worker runs an offered Task as
   * an execution Task of its own and raises approvals and sign-ins in that one's thread.
   */
  public async listExecutionSources(): Promise<Map<string, string>> {
    const query = `${PREFIXES}
SELECT ?execution ?parent WHERE {
  ?execution udfs:metadata ?meta .
  ?meta udfs:parentTaskId ?parent .
  OPTIONAL { ?execution dcterms:modified ?modified . }
} ORDER BY DESC(?modified) LIMIT ${TASK_LIST_LIMIT}`
    const [rows, tasks] = await Promise.all([this.select(TASK_CONTAINER, query, '读取 Pod 任务失败'), this.listTasks()])
    const sourceOf = new Map(tasks.flatMap((task) => (task.source ? [[task.id, task.source] as const] : [])))
    return new Map(rows.flatMap((row) => {
      // The worker names the parent relative to the Pod, so only the fragments are comparable.
      const source = sourceOf.get(row.parent?.value.split('#').pop() ?? '')
      const execution = row.execution?.value.split('#').pop()
      return source && execution ? [[execution, source] as const] : []
    }))
  }

  /** Where a Task can go now, most recently seen first. */
  public async listTargets(tasks: readonly PodWorkerTask[]): Promise<PodWorkerTarget[]> {
    const announced = await this.listAnnouncedTargets()
    // A device that announces itself no longer offers what it leaves out.
    const devices = new Set(announced.map((target) => target.deviceId))
    return [...announced, ...knownPodWorkerTargets(tasks).filter((target) => !devices.has(target.deviceId))]
  }

  private async listAnnouncedTargets(): Promise<PodWorkerTarget[]> {
    const query = `${PREFIXES}
SELECT ?target ?device ?label ?workspace ?runner ?model ?modified WHERE {
  ?target a udfs:WorkerTarget ;
    udfs:executionDeviceId ?device ;
    udfs:workspace ?workspace ;
    udfs:runner ?runner ;
    dcterms:modified ?modified .
  OPTIONAL { ?target dcterms:title ?label . }
  OPTIONAL { ?target udfs:model ?model . }
} ORDER BY DESC(?modified)`
    const targets: PodWorkerTarget[] = []
    for (const row of await this.select(WORKER_CONTAINER, query, '读取设备登记失败')) {
      if (!row.device?.value || !row.workspace?.value || !row.runner?.value || !row.modified?.value) continue
      targets.push({
        deviceId: row.device.value,
        ...(row.label?.value ? { deviceLabel: row.label.value } : {}),
        workspace: row.workspace.value,
        runner: row.runner.value,
        ...(row.model?.value ? { model: row.model.value } : {}),
        announcedAt: row.modified.value,
      })
    }
    return targets
  }

  private async select(
    container: string, query: string, failure: string,
  ): Promise<Array<Record<string, { value: string } | undefined>>> {
    const response = await this.authFetch(`${this.podUrl}${container}-/sparql`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Accept: 'application/sparql-results+json',
        'Content-Type': 'application/sparql-query',
      },
      body: query,
    })
    // The container only exists once something was written to it.
    if (response.status === 404) return []
    if (!response.ok) throw new PodWorkerQueryError(`${failure}（HTTP ${response.status}）`, response.status)
    const payload = await response.json() as {
      results?: { bindings?: Array<Record<string, { value: string } | undefined>> }
    }
    return payload.results?.bindings ?? []
  }

  public async findTask(taskId: string): Promise<PodWorkerTask | undefined> {
    const wanted = taskId.trim().replace(/^#/u, '')
    return (await this.listTasks()).find((task) => task.id === wanted || task.uri === wanted)
  }

  /** What the Task asked for. Read on its own, because instructions are long and lists are polled. */
  public async readInstruction(task: Pick<PodWorkerTask, 'uri'>): Promise<string | undefined> {
    const query = `${PREFIXES}
SELECT ?instruction WHERE { ${iri(task.uri, '任务')} udfs:instruction ?instruction . } LIMIT 1`
    const [row] = await this.select(TASK_CONTAINER, query, '读取任务指令失败')
    return row?.instruction?.value
  }

  public async dispatch(input: PodWorkerDispatchInput): Promise<{ id: string }> {
    const id = `task-${crypto.randomUUID().replace(/-/gu, '').slice(0, 12)}`
    const document = `${this.podUrl}${TASK_CONTAINER}index.ttl`
    // Full IRIs: the server returned a freshly written `<#id>` unresolved, so readers could not match it.
    const subject = `<${document}#${id}>`
    const meta = `<${document}#${id}-meta>`
    const now = `${literal(new Date().toISOString())}^^xsd:dateTime`
    const title = input.title?.trim() || input.instruction.slice(0, 60)
    await this.insertTask(id, document, `${PREFIXES}
INSERT DATA {
  ${subject} a udfs:Task ;
    udfs:instruction ${literal(input.instruction)} ;
    udfs:prompt ${literal(input.instruction)} ;
    udfs:status "active" ;
    dcterms:created ${now} ;
    dcterms:modified ${now} ;
    dcterms:title ${literal(title)} ;
    udfs:workspace ${iri(input.workspace)} ;
    ${input.source ? `dcterms:source ${iri(input.source, '来源对话')} ;\n    ` : ''}udfs:metadata ${meta} .
  ${meta} udfs:agentId "worker" ;
    ${input.runner ? `udfs:runner ${literal(input.runner)} ;\n    ` : ''}${input.model ? `udfs:model ${literal(input.model)} ;\n    ` : ''}udfs:executionDeviceId ${literal(input.deviceId)} ;
    udfs:notifyOnFinish true .
}`)
    return { id }
  }

  /**
   * The worker sees the cancelled Task on its next poll and stops the run.
   *
   * Replaces the document it read instead of sending a PATCH: the hosted Pod
   * kept the old status next to the new one, and the worker writes this
   * document too, so a write based on a stale read has to be refused.
   */
  public async cancel(task: PodWorkerTask): Promise<void> {
    const document = task.uri.split('#')[0]
    for (let attempt = 0; attempt < CANCEL_ATTEMPTS; attempt += 1) {
      let etag: string | null = null
      const dataset = await getSolidDataset(document, {
        fetch: async (input, init) => {
          const response = await this.authFetch(input, { ...init, cache: 'no-store' })
          etag = response.headers.get('ETag')
          return response
        },
      })
      const thing = getThing(dataset, task.uri)
      if (!thing) throw new Error(`Pod 里已经没有任务 ${task.id}。`)
      const status = getStringNoLocaleAll(thing, STATUS).find((value) => ENDED_STATUSES.has(value))
      if (status) {
        throw new Error(`任务 ${task.id} 已经结束（${describePodWorkerStatus({ status })}），不需要停止。`)
      }
      if (!etag) throw new Error('Pod 没有返回版本标识（ETag），无法安全取消任务。')
      const response = await this.authFetch(document, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/turtle', 'If-Match': etag },
        body: await solidDatasetAsTurtle(setThing(dataset, setStringNoLocale(thing, STATUS, 'cancelled'))),
      })
      if (response.ok) return
      if (response.status !== 412) throw new Error(`写入 Pod 任务失败（HTTP ${response.status}）`)
    }
    throw new Error(`任务 ${task.id} 正在被频繁更新，取消没有写入，请重试。`)
  }

  /** The Pod may apply a write whose answer is lost or times out, so only a 4xx proves nothing was written. */
  private async insertTask(id: string, url: string, body: string): Promise<void> {
    const unconfirmed = (detail: string, cause?: unknown) => new DispatchUnconfirmedError(
      `任务写入未确认（task_id=${id}，${detail}）。请先查询任务列表，不要重复派发。`,
      { cause },
    )
    let response: Response
    try {
      response = await this.authFetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/sparql-update' },
        body,
      })
    } catch (error) {
      throw unconfirmed(error instanceof Error ? error.message : '未收到 Pod 响应', error)
    }
    if (response.status >= 500) throw unconfirmed(`HTTP ${response.status}`)
    if (!response.ok) throw new Error(`写入 Pod 任务失败（HTTP ${response.status}）`)
  }
}

/** Directories and executors that took a Task before, most recent first. */
export function knownPodWorkerTargets(tasks: readonly PodWorkerTask[]): PodWorkerTarget[] {
  const targets = new Map<string, PodWorkerTarget>()
  for (const task of tasks) {
    // Without a note nothing answered; a blocked Task may name a directory nobody approved.
    if (!task.notes || !task.workspace || task.status === 'blocked') continue
    const key = [task.deviceId, task.workspace, task.runner ?? ''].join('\n')
    if (targets.has(key)) continue
    targets.set(key, {
      deviceId: task.deviceId,
      workspace: task.workspace,
      ...(task.runner ? { runner: task.runner } : {}),
      ...(task.updatedAt ? { lastAnsweredAt: task.updatedAt } : {}),
    })
  }
  return [...targets.values()]
}
