import { describe, expect, it, vi } from 'vitest'
import {
  executeTaskManagementTool,
  isTaskManagementTool,
  TASK_MANAGEMENT_TOOLS,
} from '../task-management-tools'

describe('Task management tools', () => {
  const WEB_ID = 'https://id.undefineds.cn/gcloud/profile/card#me'
  const POD = 'https://id.undefineds.cn/gcloud/'
  const API = 'https://api.undefineds.cn'
  const WORKSTATION = 'https://mac-mini.nodes.undefineds.cn'

  it('exposes plain management tool names without superagent prefix and executes full workflow', async () => {
    const toolNames = TASK_MANAGEMENT_TOOLS.map((t) => t.function.name)
    expect(toolNames).toEqual([
      'list_devices',
      'dispatch_task',
      'list_tasks',
      'get_task_result',
      'approve_run',
      'stop_run',
    ])
    expect(isTaskManagementTool('list_devices')).toBe(true)
    expect(isTaskManagementTool('dispatch_task')).toBe(true)
    expect(isTaskManagementTool('superagent_list_devices')).toBe(false)
    expect(isTaskManagementTool('unknown_tool')).toBe(false)

    const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === `${API}/v1/runs/device-pairings`) {
        return Response.json({
          pairings: [{ id: 'p1', deviceId: 'mac-mini', label: 'Mac mini', confirmed: true, origin: WORKSTATION }],
          candidates: [],
        })
      }
      if (url === `${WORKSTATION}/api/tasks/execution`) {
        return Response.json({
          execution: {
            deviceId: 'mac-mini',
            piWorkspace: '/Users/gbb/develop/LinX',
            acceptsManagedSchedules: true,
            executors: [
              { runner: 'acp:claude', label: 'Claude Code', installed: true, availability: 'unverified' },
              { runner: 'acp:codex', label: 'Codex', installed: true, availability: 'unverified' },
              { runner: 'acp:dsh', label: 'DeepSeek Harness', installed: true, availability: 'unverified' },
              { runner: 'acp:agy', label: 'AGY', installed: true, availability: 'unverified' },
            ],
          },
        })
      }
      if (url === `${API}/api/tasks/execution`) return new Response('', { status: 404 })
      if (url === `${WORKSTATION}/api/tasks` && init?.method === 'POST') {
        return Response.json({
          task: { id: 't1', title: '自举任务', instruction: '加新功能', status: 'active', runner: 'acp:agy', deviceId: 'mac-mini', createdAt: 1, updatedAt: 2 },
        })
      }
      if (url === `${WORKSTATION}/api/tasks/run?id=t1` && init?.method === 'POST') {
        return Response.json({
          task: { id: 't1', title: '自举任务', instruction: '加新功能', status: 'running', runner: 'acp:agy', deviceId: 'mac-mini', createdAt: 1, updatedAt: 3 },
          run: { id: 'r1', status: 'running', runner: 'acp:agy', createdAt: 3 },
        })
      }
      if (url === `${WORKSTATION}/api/tasks` || url === `${API}/api/tasks`) {
        return Response.json({
          tasks: [{ id: 't1', title: '自举任务', instruction: '加新功能', status: 'running', waiting: true, runner: 'acp:agy', deviceId: 'mac-mini', createdAt: 1, updatedAt: 3 }],
        })
      }
      if (url === `${WORKSTATION}/api/tasks/runs?id=t1`) {
        return Response.json({
          runs: [{ id: 'r1', status: 'waiting_input', waitingToolCallId: 'tc-9', runner: 'acp:agy', createdAt: 3 }],
        })
      }
      if (url === `${WORKSTATION}/api/tasks/steps?id=r1`) {
        return Response.json({
          steps: [{ id: 's1', type: 'tool', message: '运行 vitest 全部通过', createdAt: 4 }],
        })
      }
      if (url === `${WORKSTATION}/api/tasks/resume?id=r1` && init?.method === 'POST') {
        return Response.json({ run: { id: 'r1', status: 'running', createdAt: 3 }, resumed: true })
      }
      if (url === `${WORKSTATION}/api/tasks/stop?id=r1` && init?.method === 'POST') {
        return Response.json({ run: { id: 'r1', status: 'cancelled', createdAt: 3 } })
      }
      return new Response('', { status: 404 })
    })

    const ctx = { webId: WEB_ID, podRootUri: POD, authFetch: authFetch as unknown as typeof fetch }

    const devices = await executeTaskManagementTool('list_devices', {}, ctx)
    expect(devices).toContain('Mac mini')
    expect(devices).toContain('Claude Code (acp:claude)')
    expect(devices).toContain('Codex (acp:codex)')
    expect(devices).toContain('DeepSeek Harness (acp:dsh)')
    expect(devices).toContain('AGY (acp:agy)')

    const dispatched = await executeTaskManagementTool('dispatch_task', { title: '自举任务', instruction: '加新功能' }, ctx)
    expect(dispatched).toContain('task_id: t1')
    expect(dispatched).toContain('run_id: r1')

    const listed = await executeTaskManagementTool('list_tasks', {}, ctx)
    expect(listed).toContain('自举任务')
    expect(listed).toContain('[等你拍板]')

    const result = await executeTaskManagementTool('get_task_result', { task_id: 't1' }, ctx)
    expect(result).toContain('waiting_input')
    expect(result).toContain('运行 vitest 全部通过')
    expect(result).toContain('approve_run')
    expect(result).not.toContain('superagent_approve_run')

    const approved = await executeTaskManagementTool('approve_run', { run_id: 'r1', origin: WORKSTATION }, ctx)
    expect(approved).toContain('已批准并恢复运行')

    const stopped = await executeTaskManagementTool('stop_run', { run_id: 'r1', origin: WORKSTATION }, ctx)
    expect(stopped).toContain('已发送停止指令')
  })
})
