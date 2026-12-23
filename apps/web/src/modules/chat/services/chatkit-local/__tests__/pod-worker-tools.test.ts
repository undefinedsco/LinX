import { describe, expect, it, vi } from 'vitest'
import { executeTaskManagementTool } from '../task-management-tools'

const POD = 'https://id.undefineds.cn/gcloud/'
const API = 'https://api.undefineds.cn'
const INDEX = `${POD}.data/task/index.ttl`
const LINX = `${POD}workspaces/linx-12345678/`
const XPOD = `${POD}workspaces/xpod-87654321/`

type Row = Partial<Record<'task' | 'title' | 'status' | 'notes' | 'device' | 'runner' | 'workspace' | 'modified', string>>

const finished: Row = {
  task: `${INDEX}#task-aaa`,
  title: '第一次试跑',
  status: 'completed',
  notes: 'Finished on worker-1 with status completed\n\n改好了',
  device: 'worker-1',
  runner: 'acp:claude',
  workspace: LINX,
  modified: '2026-12-22T10:00:00.000Z',
}

function setup(rows: Row[], options: { pairedOnline?: boolean; podStatus?: number } = {}) {
  const patches: Array<{ url: string; body: string }> = []
  const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === `${POD}.data/task/-/sparql`) {
      if (options.podStatus) return new Response('', { status: options.podStatus })
      return Response.json({
        results: {
          bindings: rows.map((row) =>
            Object.fromEntries(Object.entries(row).map(([key, value]) => [key, { type: 'literal', value }]))),
        },
      })
    }
    if (init?.method === 'PATCH') {
      patches.push({ url, body: String(init.body) })
      return new Response(null, { status: 205 })
    }
    if (url === `${API}/v1/runs/device-pairings`) {
      return Response.json({
        pairings: options.pairedOnline
          ? [{ id: 'p1', deviceId: 'mini', label: 'Mini', confirmed: true, origin: 'https://mini.example' }]
          : [],
        candidates: [],
      })
    }
    if (url === 'https://mini.example/api/tasks/execution') {
      return Response.json({ execution: { deviceId: 'mini', executors: [{ runner: 'acp:agy', available: true }] } })
    }
    return new Response('', { status: 404 })
  })
  const ctx = {
    webId: `${POD}profile/card#me`,
    podRootUri: POD,
    authFetch: authFetch as unknown as typeof fetch,
  }
  return {
    patches,
    run: (name: string, args: Record<string, unknown> = {}) => executeTaskManagementTool(name, args, ctx),
  }
}

describe('Task management tools with Pod workers', () => {
  it('lists a worker that answered before without calling it online', async () => {
    const output = await setup([finished]).run('list_devices')
    expect(output).toContain('deviceId=worker-1')
    expect(output).toContain('acp:claude')
    expect(output).toContain('无法探测是否在线')
  })

  it('does not offer a directory from a task that was blocked or never answered', async () => {
    const output = await setup([
      { ...finished, status: 'blocked', notes: 'not approved on this device' },
      { ...finished, task: `${INDEX}#task-bbb`, status: 'active', notes: undefined },
    ]).run('list_devices')
    expect(output).toContain('还没有已配对的执行设备')
  })

  it('writes the task to the Pod for the only known worker', async () => {
    const { run, patches } = setup([finished])
    const output = await run('dispatch_task', { instruction: '修复 "登录"\n并跑测试' })
    expect(patches).toHaveLength(1)
    expect(patches[0].url).toBe(INDEX)
    expect(patches[0].body).toContain('udfs:instruction "修复 \\"登录\\"\\n并跑测试"')
    expect(patches[0].body).toContain('udfs:executionDeviceId "worker-1"')
    expect(patches[0].body).toContain('udfs:runner "acp:claude"')
    expect(patches[0].body).toContain(`udfs:workspace <${LINX}>`)
    const id = /<#(task-[0-9a-f]{12})> a udfs:Task/u.exec(patches[0].body)?.[1]
    expect(output).toContain(`task_id: ${id}`)
    expect(output).toContain('尚未确认设备已开始')
  })

  it('asks which directory to use instead of guessing', async () => {
    const { run, patches } = setup([finished, { ...finished, task: `${INDEX}#task-ccc`, workspace: XPOD }])
    const output = await run('dispatch_task', { instruction: '修复登录' })
    expect(output).toContain('请指明')
    expect(output).toContain(LINX)
    expect(output).toContain(XPOD)
    expect(patches).toHaveLength(0)

    expect(await run('dispatch_task', { instruction: '修复登录', workspace: XPOD })).toContain(XPOD)
    expect(patches[0].body).toContain(`udfs:workspace <${XPOD}>`)
  })

  it('leaves an unaddressed task to a paired device that is online', async () => {
    const { run, patches } = setup([finished], { pairedOnline: true })
    await run('dispatch_task', { instruction: '修复登录' })
    expect(patches).toHaveLength(0)

    await run('dispatch_task', { instruction: '修复登录', device_id: 'worker-1' })
    expect(patches).toHaveLength(1)
  })

  it('reports what the worker wrote back', async () => {
    const { run } = setup([finished])
    expect(await run('list_tasks')).toContain('[已完成] 第一次试跑 (task_id=task-aaa')
    expect(await run('get_task_result', { task_id: 'task-aaa' })).toContain('改好了')
  })

  it('says when no device has answered yet', async () => {
    const output = await setup([{ ...finished, status: 'active', notes: undefined }])
      .run('get_task_result', { task_id: 'task-aaa' })
    expect(output).toContain('等待设备接收')
    expect(output).toContain('可能不在线')
  })

  it('cancels a running task and leaves a finished one alone', async () => {
    const running = setup([{ ...finished, status: 'active' }])
    expect(await running.run('stop_run', { run_id: 'task-aaa' })).toContain('标记为取消')
    expect(running.patches[0].url).toBe(INDEX)
    expect(running.patches[0].body).toContain(`INSERT { <${INDEX}#task-aaa> udfs:status "cancelled" . }`)

    const done = setup([finished])
    expect(await done.run('stop_run', { run_id: 'task-aaa' })).toContain('已经结束')
    expect(done.patches).toHaveLength(0)
  })

  it('shows a failed Pod read instead of claiming there are no devices', async () => {
    expect(await setup([], { podStatus: 503 }).run('list_devices')).toContain('HTTP 503')
  })
})
