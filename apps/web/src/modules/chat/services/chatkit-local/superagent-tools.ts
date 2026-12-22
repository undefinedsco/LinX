/**
 * SuperAgent orchestration tools exposed to LinX Assistant on mobile & web.
 *
 * Bridges the conversational assistant directly to Xpod's verified execution
 * devices, Tasks, Runs, Steps, and Approval endpoints so users can converse
 * with SuperAgent from their phone and dispatch real self-bootstrapping tasks
 * onto paired workstations (Mac mini / Linux runner).
 */

import {
  resolveXpodApiOrigin,
  XpodTasksClient,
  type DiscoveredExecutionNode,
  type XpodTaskSummary,
} from '@/modules/tasks/xpod-tasks-client'

export interface SuperAgentToolContext {
  webId: string
  podRootUri?: string | null
  authFetch?: typeof fetch
  apiOrigin?: string | null
}

const SUPERAGENT_TOOL_NAMES = [
  'superagent_list_devices',
  'superagent_dispatch_task',
  'superagent_list_tasks',
  'superagent_get_task_result',
  'superagent_approve_run',
  'superagent_stop_run',
] as const

export const SUPERAGENT_ORCHESTRATION_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'superagent_list_devices',
      description: '查看当前账号已配对的执行工作站（如 Mac mini）、在线状态、工作区目录和可用执行器（acp:agy / acp:claude / acp:codex / pi:pi）。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'superagent_dispatch_task',
      description: '向在线的已配对工作站派发一个真实可执行的代码/自举后台任务（SuperAgent 主脑统筹或 Worker 专项执行），并立即启动 Run。',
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
            description: '可选，指定目标工作站的 deviceId（留空则自动选择在线工作站）。',
          },
          runner: {
            type: 'string',
            description: '可选，指定执行器（如 "acp:agy"、"acp:claude"、"acp:codex"、"pi:pi"）。',
          },
          workspace: {
            type: 'string',
            description: '可选，工作区目录路径或 URI（留空则使用工作站默认授权目录）。',
          },
          role: {
            type: 'string',
            enum: ['superagent', 'worker'],
            description: '执行角色：superagent（主脑拆单统筹，默认）或 worker（专项执行）。',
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
      name: 'superagent_list_tasks',
      description: '查看云端与已配对工作站上正在运行或最近完成的后台任务列表及其真实宿主状态。',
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
      name: 'superagent_get_task_result',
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
            description: '可选，任务所在工作站或云端的服务地址（origin）。',
          },
        },
        required: ['task_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'superagent_approve_run',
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
            description: '可选，Run 所在工作站或云端的服务地址（origin）。',
          },
        },
        required: ['run_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'superagent_stop_run',
      description: '在用户要求停止时，取消一个正在运行中的后台 Run。',
      parameters: {
        type: 'object',
        properties: {
          run_id: {
            type: 'string',
            description: '要停止的 Run ID。',
          },
          origin: {
            type: 'string',
            description: '可选，Run 所在工作站或云端的服务地址（origin）。',
          },
        },
        required: ['run_id'],
      },
    },
  },
] as const

export function isSuperAgentTool(name: string): boolean {
  return (SUPERAGENT_TOOL_NAMES as readonly string[]).includes(name)
}

export function describeSuperAgentToolProgress(name: string): string {
  switch (name) {
    case 'superagent_list_devices': return '正在查看已配对的执行设备…'
    case 'superagent_dispatch_task': return '正在向工作站派发执行任务…'
    case 'superagent_list_tasks': return '正在查看后台任务列表…'
    case 'superagent_get_task_result': return '正在读取真实执行步骤与结果…'
    case 'superagent_approve_run': return '正在提交批准并恢复任务…'
    case 'superagent_stop_run': return '正在停止后台任务…'
    default: return '正在协调后台任务…'
  }
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function formatNodeLine(node: DiscoveredExecutionNode): string {
  const status = node.online ? '在线' : node.confirmed ? '离线' : '待确认'
  const runners = node.runners.length > 0 ? node.runners.join(', ') : '无可用执行器'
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

function buildClient(ctx: SuperAgentToolContext): XpodTasksClient | null {
  if (!ctx.authFetch) return null
  const apiOrigin = ctx.apiOrigin?.trim() || resolveXpodApiOrigin(ctx.podRootUri, ctx.webId)
  if (!apiOrigin) return null
  return new XpodTasksClient({
    apiOrigin,
    podUrl: ctx.podRootUri,
    authFetch: ctx.authFetch,
  })
}

export async function executeSuperAgentTool(
  name: string,
  args: Record<string, unknown>,
  ctx: SuperAgentToolContext,
): Promise<string> {
  const client = buildClient(ctx)
  if (!client) {
    return '无法访问后台任务服务：缺少已认证的 Solid 会话或服务端地址。'
  }

  try {
    if (name === 'superagent_list_devices') {
      const { nodes, candidates } = await client.discoverExecutionNodes()
      if (nodes.length === 0 && candidates.length === 0) {
        return '当前还没有已配对的执行工作站。请在 Mac mini 或开发机终端运行 `xpod login --device`，然后用手机打开 /device 扫码批准接入，再启动工作站 Xpod 服务。'
      }
      const lines: string[] = []
      if (nodes.length > 0) {
        lines.push(`已发现 ${nodes.length} 台执行设备：`)
        lines.push(...nodes.map(formatNodeLine))
      }
      if (candidates.length > 0) {
        lines.push(`待授权绑定的候选设备（可在「设备与后台任务」一键绑定）：`)
        lines.push(...candidates.map((c) => `- ${c.label || c.deviceId} [deviceId=${c.deviceId}]`))
      }
      return lines.join('\n')
    }

    if (name === 'superagent_dispatch_task') {
      const instruction = str(args.instruction) ?? str(args.prompt)
      if (!instruction) return '缺少任务执行指令 instruction。'
      const role = str(args.role) === 'worker' ? 'worker' : 'superagent'
      const result = await client.dispatchBootstrapTask({
        instruction,
        title: str(args.title),
        deviceId: str(args.device_id) ?? str(args.deviceId),
        runner: str(args.runner),
        workspace: str(args.workspace),
        role,
        model: str(args.model),
        origin: str(args.origin),
      })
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

    if (name === 'superagent_list_tasks') {
      const targetDevice = str(args.device_id) ?? str(args.deviceId)
      const { nodes } = await client.discoverExecutionNodes()
      const origins = new Set<string>([client.apiOrigin])
      for (const node of nodes) {
        if (node.online && node.origin) {
          if (!targetDevice || node.deviceId === targetDevice) {
            origins.add(node.origin)
          }
        }
      }
      const allTasks = new Map<string, XpodTaskSummary>()
      await Promise.all([...origins].map(async (origin) => {
        try {
          const listed = await client.listTasks(origin)
          for (const task of listed.tasks) {
            if (targetDevice && task.deviceId && task.deviceId !== targetDevice) continue
            allTasks.set(task.id, task)
          }
        } catch {
          // Skip unreachable origin; others still render.
        }
      }))
      const sorted = [...allTasks.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      if (sorted.length === 0) {
        return '当前没有后台任务记录。'
      }
      return `当前共有 ${sorted.length} 个后台任务（按最近更新排序）：\n${sorted.slice(0, 20).map(formatTaskLine).join('\n')}`
    }

    if (name === 'superagent_get_task_result') {
      const taskId = str(args.task_id) ?? str(args.taskId)
      if (!taskId) return '缺少 task_id。'
      const explicitOrigin = str(args.origin)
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
        ...(latestRun.waitingToolCallId ? [`- 等待审批工具调用: ${latestRun.waitingToolCallId}（可调用 superagent_approve_run 批准继续）`] : []),
        stepLines.length > 0 ? `- 最近执行步骤（${steps.length} 步）：\n${stepLines.join('\n')}` : '- 暂无步骤记录。',
      ].join('\n')
    }

    if (name === 'superagent_approve_run') {
      const runId = str(args.run_id) ?? str(args.runId)
      if (!runId) return '缺少 run_id。'
      const approval = str(args.approval) ?? 'approved'
      const origin = str(args.origin) ?? client.apiOrigin
      const res = await client.resumeRun(runId, approval, origin)
      return `已批准并恢复运行：run_id=${res.run.id}，当前状态=${res.run.status}${res.duplicate ? '（重复确认已去重）' : ''}。`
    }

    if (name === 'superagent_stop_run') {
      const runId = str(args.run_id) ?? str(args.runId)
      if (!runId) return '缺少 run_id。'
      const origin = str(args.origin) ?? client.apiOrigin
      const res = await client.stopRun(runId, origin)
      return `已发送停止指令：run_id=${res.run.id}，当前状态=${res.run.status}。`
    }

    return `未知的 SuperAgent 工具：${name}`
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return `执行 ${name} 失败：${message}`
  }
}
