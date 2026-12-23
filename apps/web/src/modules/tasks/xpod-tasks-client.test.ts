import { describe, expect, it, vi } from 'vitest'
import {
  ChatKitTurnHttpError,
  DispatchUnconfirmedError,
  extractAvailableRunners,
  pickPreferredRunner,
  resolveXpodApiOrigin,
  resolveXpodCloudApiOrigin,
  XpodTasksClient,
} from './xpod-tasks-client'

describe('XpodTasksClient', () => {
  const POD = 'https://id.undefineds.cn/gcloud/'
  const API = 'https://api.undefineds.cn'
  const WORKSTATION = 'https://mac-mini.nodes.undefineds.cn'

  it('resolves Cloud API origin from WebID or Pod URL', () => {
    expect(resolveXpodApiOrigin(POD)).toBe('https://api.undefineds.cn')
    expect(resolveXpodApiOrigin('https://id.undefineds.co/alice/')).toBe('https://api.undefineds.co')
    expect(resolveXpodApiOrigin(null, 'https://id.undefineds.cn/gcloud/profile/card#me')).toBe('https://api.undefineds.cn')
    expect(resolveXpodCloudApiOrigin(POD)).toBe('https://api.undefineds.cn')
    expect(resolveXpodCloudApiOrigin('https://pods.undefineds.co/alice/')).toBe('https://api.undefineds.co')
    expect(resolveXpodCloudApiOrigin('https://node-0000.undefineds.co/alice/')).toBeNull()
    expect(resolveXpodCloudApiOrigin('http://localhost:5737/alice/')).toBeNull()
  })

  it('omits metadata.runtime for hosted Cloud Pi turns and throws structured ChatKitTurnHttpError on failure', async () => {
    const authFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'))
      expect(body).toEqual({
        type: 'threads.create',
        params: {
          workspace: POD,
          input: {
            content: [{ type: 'input_text', text: 'hello cloud' }],
            inference_options: { model: 'linx-lite', reasoning_effort: 'none' },
          },
        },
      })
      expect(body.metadata).toBeUndefined()
      return new Response(JSON.stringify({
        error: { code: 'runtime_required', message: 'Hosted Pi runtime unavailable' },
      }), { status: 422, headers: { 'Content-Type': 'application/json' } })
    })

    const client = new XpodTasksClient({
      apiOrigin: API,
      podUrl: POD,
      authFetch: authFetch as unknown as typeof fetch,
    })

    let caught: unknown
    try {
      for await (const _ of client.streamChatKitTurn({
        config: { origin: API, workspace: POD },
        userText: 'hello cloud',
        model: 'linx-lite',
        reasoningEffort: 'none',
      })) {
        // unreachable
      }
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ChatKitTurnHttpError)
    expect((caught as ChatKitTurnHttpError).status).toBe(422)
    expect((caught as ChatKitTurnHttpError).code).toBe('runtime_required')
  })

  it('extracts all selectable Xpod executors without AGY bias and respects availability status', () => {
    const runners = extractAvailableRunners({
      deviceId: 'mac-mini',
      piWorkspace: '/Users/gbb/develop/LinX',
      executors: [
        { runner: 'acp:claude', label: 'Claude Code', installed: true, availability: 'unverified' },
        { runner: 'acp:codex', label: 'Codex', installed: true, availability: 'unverified' },
        { runner: 'acp:codebuddy', label: 'CodeBuddy', installed: true, availability: 'unverified' },
        { runner: 'acp:dsh', label: 'DeepSeek Harness', installed: true, availability: 'unverified' },
        { runner: 'acp:agy', label: 'AGY', installed: false, availability: 'unavailable' },
      ],
    })
    expect(runners).toEqual(['acp:claude', 'acp:codex', 'acp:codebuddy', 'acp:dsh', 'pi:pi'])
    expect(pickPreferredRunner(runners)).toBe('acp:claude')
    expect(pickPreferredRunner(runners, 'codex')).toBe('acp:codex')
    expect(pickPreferredRunner(runners, 'dsh')).toBe('acp:dsh')
    expect(pickPreferredRunner(runners, 'codebuddy')).toBe('acp:codebuddy')
  })

  it('discovers paired workstations, dispatches a bootstrap task, and streams remote SuperAgent SSE', async () => {
    const seenHeaders: Array<{ url: string; podHeader: string | null }> = []
    const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      seenHeaders.push({ url, podHeader: headers.get('X-Xpod-Pod-Url') })

      if (url === `${API}/v1/runs/device-pairings`) {
        return Response.json({
          pairings: [
            { id: 'p1', deviceId: 'mac-mini', label: '家里 Mac mini', confirmed: true, origin: WORKSTATION },
          ],
          candidates: [{ deviceId: 'mbp', label: 'MacBook Pro' }],
        })
      }
      if (url === `${WORKSTATION}/api/tasks/execution`) {
        return Response.json({
          execution: {
            deviceId: 'mac-mini',
            piWorkspace: '/Users/gbb/develop/LinX',
            acceptsManagedSchedules: true,
            executors: [{ runner: 'acp:agy', available: true }, { runner: 'acp:claude', available: true }],
          },
        })
      }
      if (url === `${API}/api/tasks/execution`) {
        return new Response('', { status: 404 })
      }
      if (url === `${WORKSTATION}/api/tasks` && init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        expect(body).toMatchObject({
          kind: 'event',
          eventName: 'manual',
          deviceId: 'mac-mini',
          runner: 'acp:agy',
          agentRole: 'superagent',
          agentId: 'superagent',
          workspace: '/Users/gbb/develop/LinX',
        })
        return Response.json({
          task: {
            id: 'task-boot-1',
            title: body.title,
            instruction: body.prompt,
            runner: body.runner,
            deviceId: body.deviceId,
            status: 'active',
            createdAt: 1700000000,
            updatedAt: 1700000001,
          },
        })
      }
      if (url === `${WORKSTATION}/api/tasks/run?id=task-boot-1` && init?.method === 'POST') {
        return Response.json({
          task: {
            id: 'task-boot-1',
            instruction: '自举优化',
            status: 'running',
            deviceId: 'mac-mini',
            runner: 'acp:agy',
            createdAt: 1700000000,
            updatedAt: 1700000002,
          },
          run: {
            id: 'run-boot-1',
            status: 'running',
            runner: 'acp:agy',
            createdAt: 1700000002,
          },
        })
      }
      if (url === `${WORKSTATION}/v1/chatkit` && init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        expect(body.type).toBe('threads.create')
        expect(body.params.workspace).toBe('file:///Users/gbb/develop/LinX')
        expect(body.params.input.inference_options).toEqual({
          model: 'linx-lite',
          reasoning_effort: 'none',
        })
        expect(body.metadata.runtime.runner).toEqual({ protocol: 'acp', type: 'agy' })
        const stream = new ReadableStream({
          start(controller) {
            const enc = new TextEncoder()
            controller.enqueue(enc.encode('data: {"type":"thread.created","thread":{"id":"remote-th-1"}}\n\n'))
            controller.enqueue(enc.encode('data: {"type":"thread.item.updated","item_id":"a1","update":{"type":"assistant_message.content_part.text_delta","delta":"已收到，开始自举。"}}\n\n'))
            controller.close()
          },
        })
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }
      return new Response('', { status: 404 })
    })

    const client = new XpodTasksClient({
      apiOrigin: API,
      podUrl: POD,
      authFetch: authFetch as unknown as typeof fetch,
    })

    const dispatched = await client.dispatchBootstrapTask({
      instruction: '给移动端加上任务进度页并跑单测',
    })
    expect(dispatched.task.id).toBe('task-boot-1')
    expect(dispatched.run.id).toBe('run-boot-1')
    expect(dispatched.deviceId).toBe('mac-mini')
    expect(dispatched.runner).toBe('acp:agy')
    expect(seenHeaders.every((entry) => entry.podHeader === POD)).toBe(true)

    const events: unknown[] = []
    for await (const event of client.streamChatKitTurn({
      config: { origin: WORKSTATION, deviceId: 'mac-mini', runner: 'acp:agy', workspace: '/Users/gbb/develop/LinX' },
      userText: '帮我检查状态',
      model: 'linx-lite',
      reasoningEffort: 'none',
    })) {
      events.push(event)
    }
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ type: 'thread.created', thread: { id: 'remote-th-1' } })
  })
})

it('reports a failed device lookup without losing readable cloud tasks', async () => {
  const client = new XpodTasksClient({
    apiOrigin: 'https://api.undefineds.cn',
    podUrl: 'https://id.undefineds.cn/fixture-owner/',
    authFetch: async input => String(input).endsWith('/api/tasks')
      ? Response.json({ tasks: [{ id: 'cloud-task', status: 'running' }] })
      : new Response(null, { status: 503 }),
  })
  const result = await client.readTaskOverview()
  expect(result.warning).toContain('配对列表读取失败')
  expect(result.tasks.map(task => task.id)).toEqual(['cloud-task'])
})

it('preserves a dispatch cause without serializing its private fields', () => {
  const cause = { detail: 'private transport data' }
  const error = new DispatchUnconfirmedError('unconfirmed', { cause })
  expect(error).toBeInstanceOf(Error)
  expect(Reflect.get(error, 'cause')).toBe(cause)
  expect(JSON.stringify(error)).not.toContain(cause.detail)
})
