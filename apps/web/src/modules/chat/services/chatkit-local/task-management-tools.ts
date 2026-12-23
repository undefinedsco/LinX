/**
 * Device & background task management tools exposed to LinX Assistant on mobile & web.
 *
 * Bridges the conversational assistant to Xpod's execution devices, tasks,
 * runs, steps, and approval endpoints as standard management tools.
 */

import {
  DispatchUnconfirmedError,
  resolveXpodApiOrigin,
  XpodTasksClient,
  type DiscoveredExecutionNode,
  type DispatchBootstrapTaskInput,
  type DispatchBootstrapTaskResult,
  type XpodTaskSummary,
} from '@/modules/tasks/xpod-tasks-client'
import {
  describePodWorkerStatus,
  isPodWorkerRunning,
  knownPodWorkerTargets,
  PodWorkerTasksClient,
  type PodWorkerDispatchInput,
  type PodWorkerTarget,
  type PodWorkerTask,
} from '@/modules/tasks/pod-worker-tasks'

// One dispatcher per user turn. A provider can repeat a call with a different
// call ID or display title, including after a workstation lost its response.
export function createTurnDispatcher() {
  const requests = new Map<string, Promise<DispatchBootstrapTaskResult>>()
  return (client: XpodTasksClient, webId: string, task: DispatchBootstrapTaskInput) => {
    const key = JSON.stringify([
      webId, client.podUrl, client.apiOrigin, task.instruction, task.deviceId,
      task.runner, task.workspace, task.role, task.model, task.origin,
    ])
    const existing = requests.get(key)
    if (existing) return existing
    const request = client.dispatchBootstrapTask(task).catch((error: unknown) => {
      // A preflight failure made no write and may be retried after discovery.
      if (!(error instanceof DispatchUnconfirmedError)) requests.delete(key)
      throw error
    })
    requests.set(key, request)
    return request
  }
}

// The same guard for Tasks written to the Pod, which have no execution receipt.
export function createPodWorkerTurnDispatcher() {
  const requests = new Map<string, Promise<{ id: string }>>()
  return (client: PodWorkerTasksClient, task: PodWorkerDispatchInput) => {
    const key = JSON.stringify([client.podUrl, task.instruction, task.deviceId, task.runner, task.workspace, task.model, task.source])
    const existing = requests.get(key)
    if (existing) return existing
    const request = client.dispatch(task).catch((error: unknown) => {
      if (!(error instanceof DispatchUnconfirmedError)) requests.delete(key)
      throw error
    })
    requests.set(key, request)
    return request
  }
}

export interface TaskManagementToolContext {
  dispatchToPodWorker?: ReturnType<typeof createPodWorkerTurnDispatcher>
  dispatch?: ReturnType<typeof createTurnDispatcher>
  webId: string
  /** The chat thread the person is talking in. */
  threadUri?: string
  podRootUri?: string | null
  authFetch?: typeof fetch
  apiOrigin?: string | null
}

const TASK_MANAGEMENT_TOOL_NAMES = [
  'list_devices',
  'dispatch_task',
  'list_tasks',
  'get_task_result',
  'approve_run',
  'stop_run',
] as const

export const TASK_MANAGEMENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_devices',
      description: '查看当前账号可用的执行设备（已配对的工作站，以及通过 Pod 接任务的 xpod worker）、在线状态、工作区目录和设备实际支持的全部可用执行器（如 Claude Code、Codex、AGY、CodeBuddy、DeepSeek Harness、Pi 等）。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'dispatch_task',
      description: '向已配对的设备或通过 Pod 接任务的 xpod worker 派发一个后台任务。',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: '简短的任务标题（如「优化移动端任务审批条」）。',
          },
          instruction: {
            type: 'string',
            description: '完整、自包含的任务执行指令（含目标仓库/验收标准/测试要求）。',
          },
          device_id: {
            type: 'string',
            description: '可选，指定目标设备的 deviceId（留空则自动选择在线设备）。',
          },
          runner: {
            type: 'string',
            description: '可选，指定执行器标识（以 list_devices 返回为准，如 "acp:claude"、"acp:codex"、"acp:agy"、"acp:codebuddy"、"acp:dsh"、"pi:pi" 等）。',
          },
          workspace: {
            type: 'string',
            description: '可选，工作区目录路径或 URI（留空则使用设备默认授权目录）。',
          },
          role: {
            type: 'string',
            enum: ['superagent', 'worker'],
            description: '可选，执行模式：superagent（统筹拆解，默认）或 worker（直接执行）。',
          },
          model: {
            type: 'string',
            description: '可选，覆盖执行模型标识。',
          },
        },
        required: ['instruction'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_tasks',
      description: '查看云端与已配对设备上正在运行或最近完成的后台任务列表及其真实宿主状态。',
      parameters: {
        type: 'object',
        properties: {
          device_id: {
            type: 'string',
            description: '可选，仅查看指定设备上的任务。',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_task_result',
      description: '读取指定任务（task_id）的真实运行记录（Runs）和宿主写回的执行步骤（Steps / 报错 / 等待审批状态），绝不臆测进度。',
      parameters: {
        type: 'object',
        properties: {
          task_id: {
            type: 'string',
            description: '要查询的任务 ID。',
          },
          origin: {
            type: 'string',
            description: '可选，任务所在设备或云端的服务地址（origin）。',
          },
        },
        required: ['task_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'approve_run',
      description: '在用户明确同意后，批准并继续执行一个处于 waiting_input（等待拍板）状态的 Run。',
      parameters: {
        type: 'object',
        properties: {
          run_id: {
            type: 'string',
            description: '处于 waiting_input 状态的 Run ID。',
          },
          approval: {
            type: 'string',
            description: '批准说明或指令（默认 "approved"）。',
          },
          origin: {
            type: 'string',
            description: '可选，Run 所在设备或云端的服务地址（origin）。',
          },
        },
        required: ['run_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'stop_run',
      description: '在用户要求停止时，取消一个正在运行中的后台 Run。',
      parameters: {
        type: 'object',
        properties: {
          run_id: {
            type: 'string',
            description: '要停止的 Run ID；通过 Pod 派给设备的任务填 task_id。',
          },
          origin: {
            type: 'string',
            description: '可选，Run 所在设备或云端的服务地址（origin）。',
          },
        },
        required: ['run_id'],
      },
    },
  },
] as const

export function isTaskManagementTool(name: string): boolean {
  return (TASK_MANAGEMENT_TOOL_NAMES as readonly string[]).includes(name)
}

export function describeTaskManagementToolProgress(name: string): string {
  switch (name) {
    case 'list_devices': return '正在查看已配对的执行设备…'
    case 'dispatch_task': return '正在向设备派发执行任务…'
    case 'list_tasks': return '正在查看后台任务列表…'
    case 'get_task_result': return '正在读取真实执行步骤与结果…'
    case 'approve_run': return '正在提交批准并恢复任务…'
    case 'stop_run': return '正在停止后台任务…'
    default: return '正在管理后台任务…'
  }
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function formatNodeLine(node: DiscoveredExecutionNode): string {
  const status = node.online ? '在线' : node.confirmed ? '离线' : '待确认'
  const runners = node.runners.length > 0
    ? node.runners.map((runner) => {
        const label = node.runnerLabels?.[runner.toLowerCase()]
        return label && label !== runner ? `${label} (${runner})` : runner
      }).join(', ')
    : '无可用执行器'
  const ws = node.workspace ? ` · 目录 ${node.workspace}` : ''
  const err = !node.online && node.error ? `（${node.error}）` : ''
  return `- ${node.label} [deviceId=${node.deviceId}] · ${status} · 执行器: ${runners}${ws} · origin=${node.origin || '未配置'}${err}`
}

function formatTaskLine(task: XpodTaskSummary): string {
  const waitingMark = task.waiting ? ' [等你拍板]' : ''
  const runnerInfo = task.runner ? ` · ${task.runner}` : ''
  const deviceInfo = task.deviceId ? ` · 设备 ${task.deviceId}` : ''
  const originInfo = task.origin ? ` · origin=${task.origin}` : ''
  return `- [${task.status}${waitingMark}] ${task.title || task.instruction.slice(0, 48)} (task_id=${task.id}${runnerInfo}${deviceInfo}${originInfo})`
}

function formatPodWorkerTarget(target: PodWorkerTarget): string {
  const running = isPodWorkerRunning(target)
  const status = running === undefined ? '无法探测是否在线' : running ? '在线' : `可能离线，最近在线 ${target.announcedAt}`
  const model = target.model ? ` · 模型 ${target.model}` : ''
  const answered = target.lastAnsweredAt ? ` · 最近响应 ${target.lastAnsweredAt}` : ''
  return `- [deviceId=${target.deviceId}] · ${status} · 执行器: ${target.runner ?? '未指定'}${model} · workspace=${target.workspace}${answered}`
}

function formatPodWorkerTask(task: PodWorkerTask, silentSince: ReadonlyMap<string, string>): string {
  const runnerInfo = task.runner ? ` · ${task.runner}` : ''
  const silent = isOpenPodWorkerTask(task) && silentSince.has(task.deviceId) ? '（可能离线）' : ''
  return `- [${describePodWorkerStatus(task)}] ${task.title} (task_id=${task.id}${runnerInfo} · 设备 ${task.deviceId}${silent})`
}

function isOpenPodWorkerTask(task: PodWorkerTask): boolean {
  return task.status === 'active' || task.status === 'blocked'
}

/** Devices that stopped announcing themselves, with when they last did: a Task they took still says it is running. */
async function readSilentDevices(
  podWorkers: PodWorkerTasksClient | null,
  tasks: readonly PodWorkerTask[],
): Promise<Map<string, string>> {
  if (!podWorkers || !tasks.some(isOpenPodWorkerTask)) return new Map()
  const announced = await podWorkers.listTargets([]).catch(() => [])
  const running = new Set(announced.filter((target) => isPodWorkerRunning(target)).map((target) => target.deviceId))
  return new Map(announced.flatMap((target) => (
    target.announcedAt && !running.has(target.deviceId) ? [[target.deviceId, target.announcedAt] as const] : []
  )))
}

/** For overviews: a Pod that cannot be read must not hide what the other sources returned. */
async function readPodWorkerTasks(
  podWorkers: PodWorkerTasksClient | null,
): Promise<{ tasks: PodWorkerTask[]; warning: string | null }> {
  if (!podWorkers) return { tasks: [], warning: null }
  try {
    return { tasks: await podWorkers.listTasks(), warning: null }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return { tasks: [], warning: `${detail}，无法确认通过 Pod 派给设备的任务。` }
  }
}

async function readPodWorkerTargets(
  podWorkers: PodWorkerTasksClient | null,
): Promise<{ targets: PodWorkerTarget[]; warning: string | null }> {
  const { tasks, warning } = await readPodWorkerTasks(podWorkers)
  if (!podWorkers) return { targets: [], warning }
  try {
    return { targets: await podWorkers.listTargets(tasks), warning }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return { targets: knownPodWorkerTargets(tasks), warning: [warning, `${detail}，新批准的目录可能没有列出。`].filter(Boolean).join('\n') }
  }
}

/** Where a new task goes when a Pod worker should take it; null leaves it to the paired devices. */
async function choosePodWorkerTarget(
  args: Record<string, unknown>,
  client: XpodTasksClient,
  podWorkers: PodWorkerTasksClient,
): Promise<PodWorkerTarget | null> {
  if (str(args.origin)) return null
  const known = await podWorkers.listTargets(await podWorkers.listTasks())
  const deviceId = str(args.device_id) ?? str(args.deviceId)
  const onDevice = deviceId ? known.filter((target) => target.deviceId === deviceId) : known
  if (onDevice.length === 0) return null
  if (!deviceId) {
    const { nodes } = await client.discoverExecutionNodes()
    if (nodes.some((node) => node.online && !node.isCloud && node.runners.length > 0)) return null
  }
  const runner = str(args.runner)
  const workspace = str(args.workspace)
  const matching = onDevice.filter((target) =>
    (!runner || target.runner === runner) && (!workspace || target.workspace === workspace))
  if (matching.length === 1) {
    const [target] = matching
    const model = str(args.model)
    // The worker would only block the task later, when nobody is looking at this answer any more.
    if (model && target.model && model !== target.model) {
      throw new Error(`设备 ${target.deviceId} 只批准了模型 ${target.model}，请去掉 model 参数或改用它。`)
    }
    return target
  }
  throw new Error([
    matching.length === 0 ? '没有符合条件的目录和执行器，已知可用的有：' : '有多个可用的目录或执行器，请指明 device_id、workspace 和 runner：',
    ...onDevice.map(formatPodWorkerTarget),
  ].join('\n'))
}

function buildClient(ctx: TaskManagementToolContext): XpodTasksClient | null {
  if (!ctx.authFetch) return null
  const apiOrigin = ctx.apiOrigin?.trim() || resolveXpodApiOrigin(ctx.podRootUri, ctx.webId)
  if (!apiOrigin) return null
  return new XpodTasksClient({
    apiOrigin,
    podUrl: ctx.podRootUri,
    authFetch: ctx.authFetch,
  })
}

export async function executeTaskManagementTool(
  name: string,
  args: Record<string, unknown>,
  ctx: TaskManagementToolContext,
): Promise<string> {
  const client = buildClient(ctx)
  if (!client) {
    return '无法访问后台任务服务：缺少已认证的 Solid 会话或服务端地址。'
  }

  const podWorkers = client.podUrl && ctx.authFetch
    ? new PodWorkerTasksClient({ podUrl: client.podUrl, authFetch: ctx.authFetch })
    : null

  try {
    if (name === 'list_devices') {
      const [{ nodes, candidates, pairingUnavailable }, { targets: workers, warning: podWarning }] = await Promise.all([
        client.discoverExecutionNodes(),
        readPodWorkerTargets(podWorkers),
      ])
      if (workers.length === 0) {
        const hint = pairingUnavailable || (nodes.length === 0 && candidates.length === 0)
          ? client.pairingHint(pairingUnavailable)
          : null
        if (hint) return [hint, podWarning].filter(Boolean).join('\n')
      }
      const lines: string[] = []
      if (pairingUnavailable) lines.push(client.pairingHint(true))
      if (podWarning) lines.push(podWarning)
      if (nodes.length > 0) {
        lines.push(`已发现 ${nodes.length} 台执行设备：`)
        lines.push(...nodes.map(formatNodeLine))
      }
      if (candidates.length > 0) {
        lines.push(`待授权绑定的候选设备（可在「设备与后台任务」一键绑定）：`)
        lines.push(...candidates.map((c) => `- ${c.label || c.deviceId} [deviceId=${c.deviceId}]`))
      }
      if (workers.length > 0) {
        lines.push('通过 Pod 接任务的设备（xpod worker，可直接用 dispatch_task 派活；离线时任务会等它上线）：')
        lines.push(...workers.map(formatPodWorkerTarget))
      }
      return lines.join('\n')
    }

    if (name === 'dispatch_task') {
      const instruction = str(args.instruction) ?? str(args.prompt)
      if (!instruction) return '缺少任务执行指令 instruction。'
      const target = podWorkers ? await choosePodWorkerTarget(args, client, podWorkers) : null
      if (podWorkers && target) {
        const { id } = await (ctx.dispatchToPodWorker ?? createPodWorkerTurnDispatcher())(podWorkers, {
          instruction,
          title: str(args.title),
          deviceId: target.deviceId,
          workspace: target.workspace,
          runner: target.runner,
          model: str(args.model),
          source: ctx.threadUri,
        })
        return [
          '任务已写入 Pod，等待设备接收（设备在线时通常十几秒内开始）：',
          `- task_id: ${id}`,
          `- 设备: ${target.deviceId}${isPodWorkerRunning(target) === false ? '（可能离线，任务会等它上线）' : ''}`,
          `- 执行器: ${target.runner ?? '由设备决定'}`,
          `- 工作区: ${target.workspace}`,
          '尚未确认设备已开始，请用 get_task_result 查询。',
          ctx.threadUri
            ? '执行中需要用户确认或登录时，卡片会出现在这个对话里；任务结束后结果会自动发回这个对话，不需要反复查询。'
            : '执行中需要用户确认的操作会出现在收件箱。',
        ].join('\n')
      }
      const role = str(args.role) === 'worker' ? 'worker' : 'superagent'
      const task: DispatchBootstrapTaskInput = {
        instruction,
        title: str(args.title),
        deviceId: str(args.device_id) ?? str(args.deviceId),
        runner: str(args.runner),
        workspace: str(args.workspace),
        role,
        model: str(args.model),
        origin: str(args.origin),
      }
      const result = await (ctx.dispatch ?? createTurnDispatcher())(client, ctx.webId, task)
      return [
        `已成功派发后台任务并启动执行：`,
        `- task_id: ${result.task.id}`,
        `- run_id: ${result.run.id}`,
        `- 状态: ${result.run.status}`,
        `- 角色: ${result.role}`,
        `- 设备: ${result.deviceId} (${result.origin})`,
        `- 执行器: ${result.runner}`,
        `- 工作区: ${result.workspace}`,
        `你可以随时让我查询进度，或在「设备与后台任务」页面查看实时步骤与审批。`,
      ].join('\n')
    }

    if (name === 'list_tasks') {
      const targetDevice = str(args.device_id) ?? str(args.deviceId)
      const [overview, listedWorkerTasks] = await Promise.all([
        client.readTaskOverview(targetDevice),
        readPodWorkerTasks(podWorkers),
      ])
      const warning = [overview.warning, listedWorkerTasks.warning].filter(Boolean).join('') || null
      const workerTasks = listedWorkerTasks.tasks.filter((task) => !targetDevice || task.deviceId === targetDevice)
      const silentSince = await readSilentDevices(podWorkers, workerTasks)
      const workerTaskIds = new Set(workerTasks.map((task) => task.id))
      // The cloud lists the same Pod Task without what the worker wrote on it.
      const sorted = overview.tasks.filter((task) => !workerTaskIds.has(task.id.slice(task.id.indexOf('#') + 1)))
      if (warning && workerTasks.length === 0) {
        return [`${warning}已查到 ${sorted.length} 条记录。`, ...sorted.slice(0, 20).map(formatTaskLine)].join('\n')
      }
      if (sorted.length === 0 && workerTasks.length === 0) {
        return '当前没有后台任务记录。'
      }
      return [
        ...(warning ? [warning] : []),
        ...(workerTasks.length > 0
          ? [`通过 Pod 派给设备的任务 ${workerTasks.length} 个（按最近更新排序）：`, ...workerTasks.slice(0, 20).map((task) => formatPodWorkerTask(task, silentSince))]
          : []),
        ...(sorted.length > 0
          ? [`当前共有 ${sorted.length} 个后台任务（按最近更新排序）：`, ...sorted.slice(0, 20).map(formatTaskLine)]
          : []),
      ].join('\n')
    }

    if (name === 'get_task_result') {
      const taskId = str(args.task_id) ?? str(args.taskId)
      if (!taskId) return '缺少 task_id。'
      const explicitOrigin = str(args.origin)
      const workerTask = explicitOrigin ? undefined : await podWorkers?.findTask(taskId)
      if (podWorkers && workerTask) {
        // Earlier tool calls are not part of the chat history, so a retry reads the instruction here.
        const [instruction, silentSince] = await Promise.all([
          podWorkers.readInstruction(workerTask).catch(() => undefined),
          readSilentDevices(podWorkers, [workerTask]),
        ])
        const lastSeen = isOpenPodWorkerTask(workerTask) ? silentSince.get(workerTask.deviceId) : undefined
        return [
          `任务 ${workerTask.id}（${workerTask.title}）：`,
          `- 状态: ${describePodWorkerStatus(workerTask)}`,
          `- 设备: ${workerTask.deviceId}${lastSeen ? `（可能离线，最近在线 ${lastSeen}，上面的状态可能已经过时，要等它上线才会更新）` : ''}`,
          ...(workerTask.runner ? [`- 执行器: ${workerTask.runner}`] : []),
          ...(workerTask.workspace ? [`- 工作区: ${workerTask.workspace}`] : []),
          ...(workerTask.updatedAt ? [`- 最近更新: ${workerTask.updatedAt}`] : []),
          workerTask.notes ? `- 设备写回:\n${workerTask.notes}` : '- 设备还没有响应，可能不在线。',
          instruction ? `- 原指令:\n${instruction}` : '- 没有读到原指令，重试前请先向用户确认任务内容。',
        ].join('\n')
      }
      const candidateOrigins: string[] = []
      if (explicitOrigin) {
        candidateOrigins.push(explicitOrigin)
      } else {
        const { nodes } = await client.discoverExecutionNodes()
        for (const node of nodes) {
          if (node.online && node.origin && !candidateOrigins.includes(node.origin)) {
            candidateOrigins.push(node.origin)
          }
        }
        if (!candidateOrigins.includes(client.apiOrigin)) {
          candidateOrigins.push(client.apiOrigin)
        }
      }

      let foundOrigin = ''
      let runs: Awaited<ReturnType<XpodTasksClient['listTaskRuns']>> = []
      let lastError: unknown
      for (const origin of candidateOrigins) {
        try {
          runs = await client.listTaskRuns(taskId, origin)
          foundOrigin = origin
          break
        } catch (error) {
          lastError = error
        }
      }
      if (!foundOrigin) {
        throw lastError instanceof Error ? lastError : new Error(`未找到任务 ${taskId}`)
      }
      if (runs.length === 0) {
        return `任务 ${taskId}（origin=${foundOrigin}）尚无执行记录（Run）。`
      }
      const latestRun = [...runs].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0]
      const steps = await client.listRunSteps(latestRun.id, foundOrigin).catch(() => [])
      const stepLines = steps.slice(-15).map((step, idx) =>
        `  ${idx + 1}. [${step.type}] ${(step.message ?? '').slice(0, 280)}`,
      )
      return [
        `任务 ${taskId} 最新运行结果（共 ${runs.length} 次 Run，origin=${foundOrigin}）：`,
        `- run_id: ${latestRun.id}`,
        `- 状态: ${latestRun.status}${latestRun.deliveryState ? ` (delivery=${latestRun.deliveryState})` : ''}`,
        ...(latestRun.runner ? [`- 执行器: ${latestRun.runner}`] : []),
        ...(latestRun.error ? [`- 错误: ${latestRun.error}`] : []),
        ...(latestRun.waitingToolCallId ? [`- 等待审批工具调用: ${latestRun.waitingToolCallId}（可调用 approve_run 批准继续）`] : []),
        stepLines.length > 0 ? `- 最近执行步骤（${steps.length} 步）：\n${stepLines.join('\n')}` : '- 暂无步骤记录。',
      ].join('\n')
    }

    if (name === 'approve_run') {
      const runId = str(args.run_id) ?? str(args.runId)
      if (!runId) return '缺少 run_id。'
      const approval = str(args.approval) ?? 'approved'
      const origin = str(args.origin) ?? client.apiOrigin
      const res = await client.resumeRun(runId, approval, origin)
      return `已批准并恢复运行：run_id=${res.run.id}，当前状态=${res.run.status}${res.duplicate ? '（重复确认已去重）' : ''}。`
    }

    if (name === 'stop_run') {
      const runId = str(args.run_id) ?? str(args.runId)
      if (!runId) return '缺少 run_id。'
      const workerTask = str(args.origin) ? undefined : await podWorkers?.findTask(runId)
      if (podWorkers && workerTask) {
        await podWorkers.cancel(workerTask)
        return `已把任务 ${workerTask.id} 标记为取消，设备在线时会在十几秒内停止执行。`
      }
      const origin = str(args.origin) ?? client.apiOrigin
      const res = await client.stopRun(runId, origin)
      return `已发送停止指令：run_id=${res.run.id}，当前状态=${res.run.status}。`
    }

    return `未知的管理工具：${name}`
  } catch (error) {
    if (error instanceof DispatchUnconfirmedError) return error.message
    const message = error instanceof Error ? error.message : String(error)
    return `执行 ${name} 失败：${message}`
  }
}
