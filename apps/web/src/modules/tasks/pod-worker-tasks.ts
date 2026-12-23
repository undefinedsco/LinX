/**
 * Tasks offered through the owner's Pod to machines running `xpod worker`.
 *
 * Such a machine has no address of its own, so it never shows up in the device
 * pairings. It polls the Pod for Tasks that name its device id, runs them in the
 * directories its owner approved there, and writes status and result back onto
 * the same Task. The wire format matches `xpod task dispatch` / `xpod task cancel`.
 */

const TASK_CONTAINER = '.data/task/'
const TASK_LIST_LIMIT = 200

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
  updatedAt?: string
}

/** A place that took a Task before. The Pod holds no other record of a worker. */
export interface PodWorkerTarget {
  deviceId: string
  workspace: string
  runner?: string
  lastAnsweredAt?: string
}

export interface PodWorkerDispatchInput {
  instruction: string
  title?: string
  deviceId: string
  workspace: string
  runner?: string
  model?: string
}

export function describePodWorkerStatus(task: Pick<PodWorkerTask, 'status' | 'notes'>): string {
  if (task.status === 'active') return task.notes ? '执行中' : '等待设备接收'
  if (task.status === 'blocked') return '受阻'
  if (task.status === 'completed') return '已完成'
  if (task.status === 'failed') return '失败'
  if (task.status === 'cancelled') return '已取消'
  return task.status
}

function literal(value: string): string {
  // JSON escapes are valid SPARQL string escapes, including \uXXXX for control characters.
  return JSON.stringify(value)
}

function iri(value: string): string {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`工作区必须是完整的 URI：${value}`)
  }
  if (/[\s<>"{}|\\^`]/u.test(value)) throw new Error(`工作区 URI 含有非法字符：${value}`)
  return `<${parsed.href}>`
}

export class PodWorkerTasksClient {
  private readonly podUrl: string
  private readonly authFetch: typeof fetch

  constructor(options: { podUrl: string; authFetch: typeof fetch }) {
    this.podUrl = options.podUrl.replace(/\/?$/u, '/')
    this.authFetch = options.authFetch
  }

  public async listTasks(): Promise<PodWorkerTask[]> {
    const query = `${PREFIXES}
SELECT ?task ?title ?status ?notes ?device ?runner ?workspace ?modified WHERE {
  ?task a udfs:Task ; udfs:status ?status ; udfs:metadata ?meta .
  ?meta udfs:executionDeviceId ?device .
  OPTIONAL { ?meta udfs:runner ?runner . }
  OPTIONAL { ?task udfs:workspace ?workspace . }
  OPTIONAL { ?task dcterms:title ?title . }
  OPTIONAL { ?task dcterms:description ?notes . }
  OPTIONAL { ?task dcterms:modified ?modified . }
} ORDER BY DESC(?modified) LIMIT ${TASK_LIST_LIMIT}`
    const response = await this.authFetch(`${this.podUrl}${TASK_CONTAINER}-/sparql`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Accept: 'application/sparql-results+json',
        'Content-Type': 'application/sparql-query',
      },
      body: query,
    })
    // A Pod that never held a Task has no Task container yet.
    if (response.status === 404) return []
    if (!response.ok) throw new Error(`读取 Pod 任务失败（HTTP ${response.status}）`)
    const payload = await response.json() as {
      results?: { bindings?: Array<Record<string, { value: string } | undefined>> }
    }
    const tasks = new Map<string, PodWorkerTask>()
    for (const row of payload.results?.bindings ?? []) {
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
        ...(row.modified?.value ? { updatedAt: row.modified.value } : {}),
      })
    }
    return [...tasks.values()]
  }

  public async findTask(taskId: string): Promise<PodWorkerTask | undefined> {
    const wanted = taskId.trim().replace(/^#/u, '')
    return (await this.listTasks()).find((task) => task.id === wanted || task.uri === wanted)
  }

  public async dispatch(input: PodWorkerDispatchInput): Promise<{ id: string }> {
    const id = `task-${crypto.randomUUID().replace(/-/gu, '').slice(0, 12)}`
    const now = `${literal(new Date().toISOString())}^^xsd:dateTime`
    const title = input.title?.trim() || input.instruction.slice(0, 60)
    await this.patch(`${this.podUrl}${TASK_CONTAINER}index.ttl`, `${PREFIXES}
INSERT DATA {
  <#${id}> a udfs:Task ;
    udfs:instruction ${literal(input.instruction)} ;
    udfs:prompt ${literal(input.instruction)} ;
    udfs:status "active" ;
    dcterms:created ${now} ;
    dcterms:modified ${now} ;
    dcterms:title ${literal(title)} ;
    udfs:workspace ${iri(input.workspace)} ;
    udfs:metadata <#${id}-meta> .
  <#${id}-meta> udfs:agentId "worker" ;
    ${input.runner ? `udfs:runner ${literal(input.runner)} ;\n    ` : ''}${input.model ? `udfs:model ${literal(input.model)} ;\n    ` : ''}udfs:executionDeviceId ${literal(input.deviceId)} ;
    udfs:notifyOnFinish true .
}`)
    return { id }
  }

  /** The worker sees the cancelled Task on its next poll and stops the run. */
  public async cancel(task: PodWorkerTask): Promise<void> {
    if (ENDED_STATUSES.has(task.status)) {
      throw new Error(`任务 ${task.id} 已经结束（${describePodWorkerStatus(task)}），不需要停止。`)
    }
    const subject = `<${task.uri}>`
    await this.patch(task.uri.split('#')[0], `${PREFIXES}
DELETE { ${subject} udfs:status ?oldStatus . }
INSERT { ${subject} udfs:status "cancelled" . }
WHERE {
  ${subject} a udfs:Task .
  OPTIONAL { ${subject} udfs:status ?oldStatus . }
}`)
  }

  private async patch(url: string, body: string): Promise<void> {
    const response = await this.authFetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/sparql-update' },
      body,
    })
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
