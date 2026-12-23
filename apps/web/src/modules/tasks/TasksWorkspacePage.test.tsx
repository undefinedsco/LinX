import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LINX_DEFAULT_SECRETARY } from '@/modules/chat/collections'
import { TasksWorkspacePage } from './TasksWorkspacePage'

const navigateMock = vi.fn()
const selectChatMock = vi.fn()
const selectThreadMock = vi.fn()
const createThreadMock = vi.fn(async (_chatId: string, title?: string) => ({
  id: 'thread-device-1',
  title: title ?? '设备对话',
}))
const authFetchMock = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}))

vi.mock('@/providers/solid-session-provider', () => ({
  useSession: () => ({
    session: {
      info: { isLoggedIn: true, webId: 'https://id.undefineds.cn/gcloud/profile/card#me' },
      fetch: authFetchMock,
    },
  }),
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({
    db: { podBaseUrl: 'https://id.undefineds.cn/gcloud/' },
  }),
}))

vi.mock('@/lib/data/current-pod-base', () => ({
  resolveCurrentPodBaseUrl: () => 'https://id.undefineds.cn/gcloud/',
}))

vi.mock('@/modules/chat/collections', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/chat/collections')>()
  return {
    ...actual,
    chatOps: {
      ...actual.chatOps,
      createThread: (...args: Parameters<typeof createThreadMock>) => createThreadMock(...args),
    },
  }
})

vi.mock('@/modules/chat/store', () => ({
  useChatStore: (selector: (s: { selectChat: typeof selectChatMock; selectThread: typeof selectThreadMock }) => unknown) =>
    selector({ selectChat: selectChatMock, selectThread: selectThreadMock }),
}))

describe('TasksWorkspacePage', () => {
  it('renders discovered workstations, dispatches a bootstrap task, and supports 2-step mobile approval', async () => {
    const API = 'https://api.undefineds.cn'
    const WORKSTATION = 'https://mac-mini.nodes.undefineds.cn'
    let approvedCalled = false

    authFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === `${API}/v1/runs/device-pairings`) {
        return Response.json({
          pairings: [{ id: 'p1', deviceId: 'mac-mini', label: '家里 Mac mini', confirmed: true, origin: WORKSTATION }],
          candidates: [],
        })
      }
      if (url === `${WORKSTATION}/api/tasks/execution`) {
        return Response.json({
          execution: {
            deviceId: 'mac-mini',
            piWorkspace: '/Users/gbb/develop/LinX',
            acceptsManagedSchedules: true,
            executors: [{ runner: 'acp:agy', available: true }],
          },
        })
      }
      if (url === `${API}/api/tasks/execution`) return new Response('', { status: 404 })
      if (url === `${WORKSTATION}/api/tasks` && init?.method === 'POST') {
        return Response.json({
          task: { id: 't-new', title: '自举新功能', instruction: '自举新功能', status: 'running', runner: 'acp:agy', deviceId: 'mac-mini', createdAt: 10, updatedAt: 10 },
        })
      }
      if (url === `${WORKSTATION}/api/tasks/run?id=t-new` && init?.method === 'POST') {
        return Response.json({
          task: { id: 't-new', title: '自举新功能', instruction: '自举新功能', status: 'running', runner: 'acp:agy', deviceId: 'mac-mini', createdAt: 10, updatedAt: 11 },
          run: { id: 'run-new', status: 'running', runner: 'acp:agy', createdAt: 11 },
        })
      }
      if (url === `${WORKSTATION}/api/tasks` || url === `${API}/api/tasks`) {
        return Response.json({
          tasks: [
            { id: 't-wait', title: '发布前审批任务', instruction: 'push PR', status: 'running', waiting: !approvedCalled, runner: 'acp:agy', deviceId: 'mac-mini', createdAt: 1, updatedAt: 5 },
          ],
        })
      }
      if (url === `${WORKSTATION}/api/tasks/runs?id=t-wait`) {
        return Response.json({
          runs: [{ id: 'run-wait', status: approvedCalled ? 'running' : 'waiting_input', runner: 'acp:agy', createdAt: 5 }],
        })
      }
      if (url === `${WORKSTATION}/api/tasks/steps?id=run-wait`) {
        return Response.json({
          steps: [{ id: 'step-1', type: 'tool', message: '单测 502/502 通过，等待确认推送', createdAt: 6 }],
        })
      }
      if (url === `${WORKSTATION}/api/tasks/resume?id=run-wait` && init?.method === 'POST') {
        approvedCalled = true
        return Response.json({ run: { id: 'run-wait', status: 'running', createdAt: 5 }, resumed: true })
      }
      return Response.json({ runs: [], steps: [] })
    })

    render(<TasksWorkspacePage />)

    expect((await screen.findAllByText('家里 Mac mini')).length).toBeGreaterThan(0)
    expect(await screen.findByText('发布前审批任务')).toBeInTheDocument()

    // Expand waiting task and test 2-step mobile approval guard
    fireEvent.click(screen.getByText('发布前审批任务'))
    expect(await screen.findByText('单测 502/502 通过，等待确认推送')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '批准继续' }))
    fireEvent.click(screen.getByRole('button', { name: '二次确认：批准继续' }))
    await waitFor(() => expect(approvedCalled).toBe(true))

    // Submit quick bootstrap dispatch
    fireEvent.change(screen.getByLabelText('任务目标与验收要求'), {
      target: { value: '自举新功能' },
    })
    fireEvent.click(screen.getByRole('button', { name: '派发并立即执行' }))
    expect(await screen.findByText(/已派发到 mac-mini/)).toBeInTheDocument()

    // Direct chat initiation from online workstation card
    fireEvent.click(screen.getByRole('button', { name: '与 家里 Mac mini 发起对话' }))
    await waitFor(() => expect(createThreadMock).toHaveBeenCalledWith(
      LINX_DEFAULT_SECRETARY.chatId,
      '家里 Mac mini 对话',
      expect.objectContaining({
        metadata: expect.objectContaining({
          superagentRemote: expect.objectContaining({
            origin: WORKSTATION,
            deviceId: 'mac-mini',
            label: '家里 Mac mini',
          }),
        }),
      }),
    ))
    expect(selectThreadMock).toHaveBeenCalledWith('thread-device-1')
    expect(navigateMock).toHaveBeenCalledWith({ to: '/$microAppId', params: { microAppId: 'chat' } })
  })
})
