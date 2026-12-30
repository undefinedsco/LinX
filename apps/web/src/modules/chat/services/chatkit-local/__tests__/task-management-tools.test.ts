import { describe, expect, it, vi } from 'vitest'
import {
  createTurnDispatcher,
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
      'switch_execution_device',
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

describe('task visibility under degraded connectivity', () => {
  const query = (status: number, payload: object, offline = false) => executeTaskManagementTool('list_tasks', {}, {
    webId: 'https://id.undefineds.cn/fixture-owner/profile/card#me',
    podRootUri: 'https://id.undefineds.cn/fixture-owner/',
    apiOrigin: 'https://api.undefineds.cn',
    authFetch: async input => {
      const url = String(input)
      if (url.endsWith('/device-pairings')) return Response.json({
        pairings: offline ? [{ deviceId: 'mini', confirmed: true, origin: 'https://mini.nodes.undefineds.cn' }] : [],
        candidates: [],
      })
      if (url.endsWith('/execution')) return new Response(null, { status: 503 })
      return Response.json(payload, { status })
    },
  })
  it('distinguishes an empty response from unavailable or malformed data', async () => {
    expect(await query(200, {tasks: []})).toContain('没有后台任务')
    expect(await query(503, {})).toContain('无法确认')
    expect(await query(200, {})).toContain('无法确认')
  })
  it('identifies incomplete coverage even when the cloud has no records', async () => {
    expect(await query(200, {tasks: []}, true)).toContain('离线')
  })
})

describe('phone workspace discovery before dispatch', () => {
  it.each([200, 503])('distinguishes an empty pairing list from an unavailable one (%i)', async status => {
    const requests: string[] = []
    const ctx = {
      webId: 'https://id.example/phone/profile/card#me',
      podRootUri: 'https://id.example/phone/?secret=hidden',
      apiOrigin: 'https://api.example',
      authFetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        // A SPARQL query is a read, although it is sent with POST.
        if (!String(input).endsWith('/sparql')) requests.push(init?.method ?? 'GET')
        expect(String(input)).not.toContain('hidden')
        return String(input).endsWith('/device-pairings')
          ? Response.json({ pairings: [], candidates: [] }, { status })
          : new Response(null, { status: 404 })
      },
    }
    for (const name of ['list_devices', 'dispatch_task']) {
      const result = await executeTaskManagementTool(name, { instruction: '检查', device_id: 'mini' }, ctx)
      expect(result).toContain('phone')
      expect(result).not.toContain('hidden')
      expect(result).toContain(status === 200 ? '同一空间' : '读取失败')
      expect(result).not.toContain('xpod login')
    }
    expect(requests).toEqual(['GET', 'GET', 'GET', 'GET'])
  })
})

it('does not submit a task to an unconfirmed candidate', async () => {
  const requests: string[] = []
  const result = await executeTaskManagementTool('dispatch_task', { instruction: '检查' }, {
    webId: 'https://id.example/phone/profile/card#me',
    podRootUri: 'https://id.example/phone/',
    apiOrigin: 'https://api.example',
    authFetch: async (input, init) => {
      // A SPARQL query is a read, although it is sent with POST.
      if (!String(input).endsWith('/sparql')) requests.push(init?.method ?? 'GET')
      return String(input).endsWith('/device-pairings')
        ? Response.json({ pairings: [], candidates: [{ deviceId: 'mini' }] })
        : new Response(null, { status: 404 })
    },
  })
  expect(result).toContain('等待授权')
  expect(requests).toEqual(['GET', 'GET'])
})

describe('dispatch acknowledgement loss', () => {
  it.each(['lost', 'wrong-task', 'empty', 'malformed', 'no-id', 'lost-create'])('preserves the receipt without replaying POST (%s)', async mode => {
    const writes: string[] = []
    const reads: string[] = []
    const result = await executeTaskManagementTool('dispatch_task', { instruction: '检查' }, {
      webId: 'https://id.example/phone/profile/card#me',
      apiOrigin: 'https://api.example',
      authFetch: async (input, init) => {
        const url = String(input)
        if (init?.method === 'POST') writes.push(url)
        if (url.endsWith('/device-pairings')) return Response.json({ pairings: [
          { deviceId: 'mini', confirmed: true, origin: 'https://mini.example' },
        ] })
        if (url === 'https://mini.example/api/tasks/execution') return Response.json({
          execution: { deviceId: 'mini', executors: [{ runner: 'acp:codex', available: true }] },
        })
        if (mode === 'lost-create' && url.endsWith('/api/tasks')) throw new TypeError('offline')
        if (url.endsWith('/api/tasks')) return Response.json({ task: mode === 'no-id' ? {} : { id: 't1' } })
        if (url.includes('/run?')) {
          if (mode === 'wrong-task') return Response.json({ task: { id: 'other' }, run: { id: 'wrong', status: 'running' } })
          throw new TypeError('lost response')
        }
        if (url.includes('/runs?')) {
          reads.push(url)
          if (mode === 'malformed') return Response.json({})
          return Response.json({ runs: mode === 'empty' ? [] : [{ id: 'r1', status: 'running' }] })
        }
        return new Response(null, { status: 404 })
      },
    })
    expect(result).not.toContain('已成功派发')
    expect(result).toContain('不要重复派发')
    expect(result).not.toContain('执行 dispatch_task 失败')
    if (mode === 'no-id' || mode === 'lost-create') {
      expect(writes).toHaveLength(1)
      expect(reads).toHaveLength(0)
      return
    }
    expect(writes).toEqual(['https://mini.example/api/tasks', 'https://mini.example/api/tasks/run?id=t1'])
    expect(reads).toEqual(['https://mini.example/api/tasks/runs?id=t1'])
    expect(result).toContain('task_id=t1')
    expect(result).toContain('origin=https://mini.example')
    expect(result).toContain(mode === 'empty' ? '暂未查到' : mode === 'malformed' ? '无法读取' : 'run_id=r1')
  })
})

describe('dispatch identity within one user message', () => {
  it.each([true, false])('shares a single write across tool rounds, lost response=%s', async lost => {
    let creates = 0
    let starts = 0
    const ctx = {
      webId: 'https://id.example/phone/profile/card#me',
      apiOrigin: 'https://api.example',
      dispatch: createTurnDispatcher(),
      authFetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/device-pairings')) return Response.json({ pairings: [] })
        if (url.endsWith('/execution')) return Response.json({
          execution: { deviceId: 'mini', executors: [{ runner: 'acp:codex', available: true }] },
        })
        if (url.endsWith('/api/tasks') && init?.method === 'POST') return Response.json({ task: { id: 't' + ++creates } })
        if (url.includes('/run?')) {
          starts++
          if (lost) throw new TypeError('offline')
          return Response.json({ task: { id: 't' + creates }, run: { id: 'r' + starts, status: 'running' } })
        }
        return Response.json({ runs: [] })
      },
    }
    const send = (args: Record<string, string>) => executeTaskManagementTool('dispatch_task', args, ctx)
    const [first, duplicate] = await Promise.all([
      send({ instruction: '检查', device_id: 'mini' }),
      send({ deviceId: 'mini', prompt: ' 检查 ', title: '重新检查' }),
    ])
    expect(first).toContain(lost ? '启动结果未确认' : '已成功派发')
    expect(duplicate).toBe(first)
    expect(await send({ prompt: '检查', deviceId: 'mini' })).toBe(first)
    expect([creates, starts]).toEqual([1, 1])
    await send({ instruction: '检查', device_id: 'mini', workspace: '/other' })
    await send({ instruction: '另一项', device_id: 'mini' })
    expect([creates, starts]).toEqual([3, 3])
    ctx.dispatch = createTurnDispatcher()
    await send({ instruction: '检查', device_id: 'mini' })
    expect([creates, starts]).toEqual([4, 4])
  })
})

it('rechecks a failed preflight and separates identities within a turn', async () => {
  const dispatch = createTurnDispatcher()
  let probes = 0
  let writes = 0
  const send = (space: string) => executeTaskManagementTool('dispatch_task', { instruction: '检查' }, {
    dispatch,
    webId: `https://id.example/${space}/profile/card#me`,
    apiOrigin: 'https://api.example',
    authFetch: async (input, init) => {
      if (String(input).endsWith('/device-pairings')) return Response.json({ pairings: [] })
      if (String(input).endsWith('/execution')) {
        if (++probes === 1) return new Response(null, { status: 503 })
        return Response.json({ execution: { deviceId: 'mini', executors: [{ runner: 'acp:codex' }] } })
      }
      if (init?.method === 'POST') writes++
      throw new TypeError('lost create response')
    },
  })
  expect(await send('a')).toContain('同一空间')
  expect(writes).toBe(0)
  expect(await send('a')).toContain('创建未确认')
  expect(await send('a')).toContain('创建未确认')
  expect(writes).toBe(1)
  expect(await send('b')).toContain('创建未确认')
  expect(writes).toBe(2)
})
