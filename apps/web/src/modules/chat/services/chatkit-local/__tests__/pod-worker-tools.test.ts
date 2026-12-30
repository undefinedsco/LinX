import { describe, expect, it, vi } from 'vitest'
import { createPodWorkerTurnDispatcher, executeTaskManagementTool } from '../task-management-tools'

const POD = 'https://id.undefineds.cn/gcloud/'
const API = 'https://api.undefineds.cn'
const INDEX = `${POD}.data/task/index.ttl`
const LINX = `${POD}workspaces/linx-12345678/`
const XPOD = `${POD}workspaces/xpod-87654321/`

type Row = Partial<Record<'task' | 'instruction' | 'title' | 'status' | 'notes' | 'device' | 'runner' | 'workspace' | 'source' | 'modified', string>>

type AnnouncedRow = Partial<Record<'device' | 'label' | 'workspace' | 'runner' | 'model' | 'modified', string>>

const announced = (row: AnnouncedRow = {}): AnnouncedRow =>
  ({ device: 'worker-1', workspace: LINX, runner: 'acp:codex', modified: new Date().toISOString(), ...row })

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

function setup(rows: Row[], options: { pairedOnline?: boolean; pairingsStatus?: number; patchStatus?: number; podStatus?: number; statusOnWrite?: string; threadUri?: string; announced?: AnnouncedRow[] | number } = {}) {
  const patches: Array<{ url: string; body: string }> = []
  const puts: string[] = []
  let version = 1
  const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === `${POD}.data/task/-/sparql`) {
      if (options.podStatus) return new Response('', { status: options.podStatus })
      if (String(init?.body).includes('SELECT ?instruction')) {
        const wanted = rows.find((row) => String(init?.body).includes(`<${row.task}>`))?.instruction
        return Response.json({ results: { bindings: wanted ? [{ instruction: { type: 'literal', value: wanted } }] : [] } })
      }
      return Response.json({
        results: {
          bindings: rows.map((row) =>
            Object.fromEntries(Object.entries(row).map(([key, value]) => [key, { type: 'literal', value }]))),
        },
      })
    }
    if (url === `${POD}.data/worker/-/sparql` && options.announced !== undefined) {
      if (typeof options.announced === 'number') return new Response('', { status: options.announced })
      return Response.json({
        results: {
          bindings: options.announced.map((row) =>
            Object.fromEntries(Object.entries(row).map(([key, value]) => [key, { type: 'literal', value }]))),
        },
      })
    }
    if (init?.method === 'PATCH') {
      patches.push({ url, body: String(init.body) })
      return new Response(null, { status: options.patchStatus ?? 205 })
    }
    if (url === INDEX && init?.method === 'PUT') {
      if (options.statusOnWrite && version === 1) {
        version += 1
        rows = rows.map((row) => ({ ...row, status: options.statusOnWrite }))
      }
      if (new Headers(init.headers).get('If-Match') !== `"v${version}"`) return new Response('', { status: 412 })
      puts.push(String(init.body))
      return new Response(null, { status: 205 })
    }
    if (url === INDEX) {
      const body = rows.map((row) =>
        `<${row.task}> <https://undefineds.co/ns#status> "${row.status}" ; <http://purl.org/dc/terms/title> "${row.title}" .`)
      const response = new Response(body.join('\n'), { headers: { 'Content-Type': 'text/turtle', ETag: `"v${version}"` } })
      Object.defineProperty(response, 'url', { value: url })
      return response
    }
    if (url === `${API}/v1/runs/device-pairings`) {
      if (options.pairingsStatus) return new Response('', { status: options.pairingsStatus })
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
    dispatchToPodWorker: createPodWorkerTurnDispatcher(),
    threadUri: options.threadUri,
  }
  return {
    patches,
    puts,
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

  it('offers a directory that never took a task, once the worker announced it', async () => {
    const { run, patches } = setup([], { announced: [announced()] })
    const devices = await run('list_devices')
    expect(devices).toContain('deviceId=worker-1')
    expect(devices).toContain('· 在线 ·')
    await run('dispatch_task', { instruction: '修复登录' })
    expect(patches[0].body).toContain('udfs:runner "acp:codex"')
    expect(patches[0].body).toContain(`udfs:workspace <${LINX}>`)
  })

  it('displays dcterms:title worker labels, switches execution device by fuzzy name, resets to auto, and defaults dispatch_task', async () => {
    let activeDevice: any = null
    const setExecutionDevice = vi.fn(async (next: any) => { activeDevice = next })
    const env = setup([], {
      pairedOnline: true,
      announced: [
        announced({ device: 'worker-mini', label: 'GBB’s Mac mini', workspace: LINX, runner: 'acp:claude' }),
        announced({ device: 'worker-mini', label: 'GBB’s Mac mini', workspace: XPOD, runner: 'acp:codex' }),
      ],
    })
    const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === `${POD}.data/worker/-/sparql`) {
        expect(String(init?.body)).toContain('OPTIONAL { ?target dcterms:title ?label . }')
        return Response.json({
          results: {
            bindings: [
              {
                target: { type: 'uri', value: `${POD}.data/worker/t1.ttl#t` },
                device: { type: 'literal', value: 'worker-mini' },
                label: { type: 'literal', value: 'GBB’s Mac mini' },
                workspace: { type: 'uri', value: LINX },
                runner: { type: 'literal', value: 'acp:claude' },
                modified: { type: 'literal', value: new Date().toISOString() },
              },
              {
                target: { type: 'uri', value: `${POD}.data/worker/t2.ttl#t` },
                device: { type: 'literal', value: 'worker-mini' },
                label: { type: 'literal', value: 'GBB’s Mac mini' },
                workspace: { type: 'uri', value: XPOD },
                runner: { type: 'literal', value: 'acp:codex' },
                modified: { type: 'literal', value: new Date().toISOString() },
              },
            ],
          },
        })
      }
      if (url === `${POD}.data/task/-/sparql`) return Response.json({ results: { bindings: [] } })
      if (init?.method === 'PATCH') {
        env.patches.push({ url, body: String(init.body) })
        return new Response(null, { status: 205 })
      }
      if (url === `${API}/v1/runs/device-pairings`) {
        return Response.json({
          pairings: [{ id: 'p1', deviceId: 'node-studio', label: 'Mac Studio', confirmed: true, origin: 'https://studio.example' }],
          candidates: [],
        })
      }
      if (url === 'https://studio.example/api/tasks/execution') {
        return Response.json({ execution: { deviceId: 'node-studio', executors: [{ runner: 'acp:agy', available: true }] } })
      }
      return new Response('', { status: 404 })
    })
    const runTool = (name: string, args: Record<string, unknown> = {}) => executeTaskManagementTool(name, args, {
      webId: `${POD}profile/card#me`,
      podRootUri: POD,
      authFetch: authFetch as unknown as typeof fetch,
      dispatchToPodWorker: createPodWorkerTurnDispatcher(),
      activeExecutionDevice: activeDevice,
      setExecutionDevice,
    })

    const listed = await runTool('list_devices')
    expect(listed).toContain('GBB’s Mac mini [deviceId=worker-mini]')

    // Switch by fuzzy name "mini" collapses 2 workspaces into 1 worker device.
    const switchedWorker = await runTool('switch_execution_device', { device: 'mini', runner: 'acp:codex' })
    expect(switchedWorker).toContain('GBB’s Mac mini')
    expect(switchedWorker).toContain('worker-mini')
    expect(activeDevice).toMatchObject({ kind: 'pod-worker', deviceId: 'worker-mini', label: 'GBB’s Mac mini', workspace: XPOD, runner: 'acp:codex' })

    // dispatch_task without device_id uses activeExecutionDevice defaults.
    await runTool('dispatch_task', { instruction: '跑单测' })
    expect(env.patches[0].body).toContain('udfs:executionDeviceId "worker-mini"')
    expect(env.patches[0].body).toContain(`udfs:workspace <${XPOD}>`)
    expect(env.patches[0].body).toContain('udfs:runner "acp:codex"')

    // Switch to paired node by label.
    const switchedNode = await runTool('switch_execution_device', { device: 'studio' })
    expect(switchedNode).toContain('Mac Studio')
    expect(activeDevice).toMatchObject({ kind: 'paired-node', deviceId: 'node-studio', origin: 'https://studio.example' })

    // Reset to auto.
    const reset = await runTool('switch_execution_device', { device: 'auto' })
    expect(reset).toContain('默认')
    expect(activeDevice).toBeNull()
  })

  it('drops what an announcing worker no longer offers, but keeps workers that never announce', async () => {
    const output = await setup(
      [finished, { ...finished, task: `${INDEX}#task-old`, device: 'worker-old', workspace: XPOD }],
      { announced: [announced()] },
    ).run('list_devices')
    expect(output).not.toContain('worker-1] · 在线 · 执行器: acp:claude')
    expect(output).toContain('worker-old] · 无法探测是否在线 · 执行器: acp:claude')
  })

  it('still takes a task for a worker that stopped announcing, and says so', async () => {
    const { run, patches } = setup([], { announced: [announced({ modified: '2026-12-22T10:00:00.000Z' })] })
    expect(await run('list_devices')).toContain('可能离线，最近在线 2026-12-22T10:00:00.000Z')
    expect(await run('dispatch_task', { instruction: '修复登录' })).toContain('可能离线，任务会等它上线')
    expect(patches).toHaveLength(1)
  })

  it('records the chat that asked, and says the result comes back there', async () => {
    const threadUri = `${POD}.data/chat/linx/index.ttl#thread-1`
    const { run, patches } = setup([finished], { threadUri })
    expect(await run('dispatch_task', { instruction: '修复登录' })).toContain('结果会自动发回这个对话')
    expect(patches[0].body).toContain(`dcterms:source <${threadUri}> ;`)
    const without = setup([finished])
    expect(await without.run('dispatch_task', { instruction: '修复登录' })).toContain('会出现在收件箱')
    expect(without.patches[0].body).not.toContain('dcterms:source')
  })

  it('names the approved model instead of sending a task the worker would block', async () => {
    const { run, patches } = setup([], { announced: [announced({ model: 'model-a' })] })
    expect(await run('dispatch_task', { instruction: '修复登录', model: 'model-b' })).toContain('只批准了模型 model-a')
    expect(patches).toHaveLength(0)
    await run('dispatch_task', { instruction: '修复登录', model: 'model-a' })
    expect(patches).toHaveLength(1)
  })

  it('falls back to earlier tasks when announcements cannot be read', async () => {
    const output = await setup([finished], { announced: 503 }).run('list_devices')
    expect(output).toContain('读取设备登记失败（HTTP 503）')
    expect(output).toContain('deviceId=worker-1')
  })

  it('does not offer a directory from a task that was blocked or never answered', async () => {
    const output = await setup([
      { ...finished, status: 'blocked', notes: 'not approved on this device' },
      { ...finished, task: `${INDEX}#task-bbb`, status: 'active', notes: undefined },
    ]).run('list_devices')
    expect(output).toContain('没有找到可用的设备')
    expect(output).toMatch(/当前空间（[^）]+\/）/)
    expect(output).toContain('登录同一空间')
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
    const id = /#(task-[0-9a-f]{12})> a udfs:Task/u.exec(patches[0].body)?.[1]
    expect(patches[0].body).toContain(`<${INDEX}#${id}> a udfs:Task`)
    expect(patches[0].body).toContain(`udfs:metadata <${INDEX}#${id}-meta>`)
    expect(patches[0].body).not.toContain('<#')
    expect(output).toContain(`task_id: ${id}`)
    expect(output).toContain('尚未确认设备已开始')
  })

  it('writes one task when the model repeats the call in the same turn', async () => {
    const { run, patches } = setup([finished])
    const first = await run('dispatch_task', { instruction: '修复登录', title: '修登录' })
    expect(await run('dispatch_task', { instruction: '修复登录', title: '修一下登录' })).toBe(first)
    expect(patches).toHaveLength(1)
  })

  it('does not write again after the Pod timed out on the first write', async () => {
    const { run, patches } = setup([finished], { patchStatus: 504 })
    expect(await run('dispatch_task', { instruction: '修复登录' })).toContain('任务写入未确认（task_id=task-')
    expect(await run('dispatch_task', { instruction: '修复登录' })).toContain('不要重复派发')
    expect(patches).toHaveLength(1)
  })

  it('allows another attempt after the Pod refused the write', async () => {
    const { run, patches } = setup([finished], { patchStatus: 403 })
    expect(await run('dispatch_task', { instruction: '修复登录' })).toContain('HTTP 403')
    await run('dispatch_task', { instruction: '修复登录' })
    expect(patches).toHaveLength(2)
  })

  it('still lists workers and their tasks when device pairings cannot be read', async () => {
    const { run } = setup([finished], { pairingsStatus: 500 })
    const devices = await run('list_devices')
    expect(devices).toContain('设备配对列表读取失败')
    expect(devices).toContain('deviceId=worker-1')
    const tasks = await run('list_tasks')
    expect(tasks).toContain('无法确认全部任务状态')
    expect(tasks).toContain('第一次试跑')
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

  it('returns the full instruction and its place, which a retry needs', async () => {
    const output = await setup([{ ...finished, status: 'failed', instruction: '修复登录页，\n并补上测试' }])
      .run('get_task_result', { task_id: 'task-aaa' })
    expect(output).toContain('原指令:\n修复登录页，\n并补上测试')
    expect(output).toContain(`工作区: ${LINX}`)
  })

  it('asks before a retry whose instruction cannot be read', async () => {
    expect(await setup([finished]).run('get_task_result', { task_id: 'task-aaa' })).toContain('重试前请先向用户确认')
  })

  it('says when no device has answered yet', async () => {
    const output = await setup([{ ...finished, status: 'active', notes: undefined }])
      .run('get_task_result', { task_id: 'task-aaa' })
    expect(output).toContain('等待设备接收')
    expect(output).toContain('可能不在线')
  })

  it('says that a running task may be stuck when its device went silent', async () => {
    const running = { ...finished, status: 'active', notes: 'Running on worker-1 as task_x' }
    const silent = setup([running], { announced: [announced({ modified: '2026-12-22T10:00:00.000Z' })] })
    expect(await silent.run('get_task_result', { task_id: 'task-aaa' })).toContain('可能离线，最近在线 2026-12-22T10:00:00.000Z')
    expect(await silent.run('list_tasks')).toContain('设备 worker-1（可能离线）')
    const online = setup([running], { announced: [announced()] })
    expect(await online.run('get_task_result', { task_id: 'task-aaa' })).not.toContain('可能离线')
    const ended = setup([finished], { announced: [announced({ modified: '2026-12-22T10:00:00.000Z' })] })
    expect(await ended.run('list_tasks')).not.toContain('可能离线')
  })

  it('cancels a running task and keeps the rest of the document', async () => {
    const running = setup([{ ...finished, status: 'active' }, { ...finished, task: `${INDEX}#task-bbb`, title: '另一个', status: 'blocked' }])
    expect(await running.run('stop_run', { run_id: 'task-aaa' })).toContain('标记为取消')
    expect(running.puts).toHaveLength(1)
    expect(running.puts[0]).toContain('"cancelled"')
    expect(running.puts[0]).not.toContain('"active"')
    expect(running.puts[0]).toContain('"blocked"')
    expect(running.puts[0]).toContain('另一个')
  })

  it('leaves a finished task alone, also when it finishes while being cancelled', async () => {
    const done = setup([finished])
    expect(await done.run('stop_run', { run_id: 'task-aaa' })).toContain('已经结束')
    const racing = setup([{ ...finished, status: 'active' }], { statusOnWrite: 'completed' })
    expect(await racing.run('stop_run', { run_id: 'task-aaa' })).toContain('已经结束')
    expect([...done.puts, ...racing.puts]).toHaveLength(0)
  })

  it('shows a failed Pod read instead of claiming there are no devices', async () => {
    expect(await setup([], { podStatus: 503 }).run('list_devices')).toContain('HTTP 503')
  })
})
