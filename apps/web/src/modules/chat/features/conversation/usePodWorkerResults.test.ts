import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import type { PodWorkerTask } from '@/modules/tasks/pod-worker-tasks'
import { describeWorkerOutcome, usePodWorkerResults } from './usePodWorkerResults'

const listTasks = vi.fn<() => Promise<PodWorkerTask[]>>()
vi.mock('@/modules/tasks/pod-worker-tasks', () => ({ PodWorkerTasksClient: class { listTasks = () => listTasks() } }))

const refreshInboxRequests = vi.fn()
vi.mock('@/modules/inbox/collections', () => ({ refreshInboxRequests: () => refreshInboxRequests() }))

const POD = 'https://alice.example/'
const task = (fields: Partial<PodWorkerTask> = {}): PodWorkerTask => ({
  id: 'task-1',
  uri: `${POD}.data/task/index.ttl#task-1`,
  title: '修复登录',
  status: 'completed',
  notes: 'Finished on worker-1 with status completed (index.ttl#task_offer_1)\n\n改好了，测试通过。',
  deviceId: 'worker-1',
  source: `${POD}.data/chat/c1/index.ttl#t1`,
  updatedAt: new Date().toISOString(),
  ...fields,
})

const runEnded = new Set<() => void>()
const agent = {
  whenIdle: async () => undefined,
  onRunEnded: (listener: () => void) => { runEnded.add(listener); return () => runEnded.delete(listener) },
  sendThreadId: 't2',
}
const authFetch = vi.fn()

type AddNotes = Parameters<typeof usePodWorkerResults>[0]['runtime']['conversation']['addNotes']

function open(addNotes: AddNotes = vi.fn(async () => undefined), writable = true) {
  const refresh = vi.fn(async () => undefined)
  const props = {
    agent, runtime: { conversation: writable ? { addNotes } : {}, authFetch }, refresh, podBaseUrl: POD, chatId: 'c1', webId: 'alice', ready: true, messageCount: 1,
  }
  const view = renderHook((current: typeof props) => usePodWorkerResults(current), { initialProps: props })
  return { ...view, props, addNotes, refresh }
}

beforeEach(() => {
  window.localStorage.clear()
  listTasks.mockReset()
  refreshInboxRequests.mockReset()
})

describe('describeWorkerOutcome', () => {
  it('tells what the device answered without its bookkeeping line', () => {
    expect(describeWorkerOutcome(task())).toMatchObject({ id: 'task-1-completed', text: '「修复登录」已完成。\n\n改好了，测试通过。' })
  })

  it('gives the reason of a failure and how to retry', () => {
    const note = describeWorkerOutcome(task({ status: 'failed', notes: 'Finished on worker-1 with status failed (x)\n\nReason: sign-in-required' }))
    expect(note?.text).toContain('原因：设备上的账号没有登录')
    expect(note?.text).toContain('回复“重试”')
  })

  it('reports every reason a task is blocked for once, apart from its final outcome', () => {
    const blocked = (notes: string) => describeWorkerOutcome(task({ status: 'blocked', notes }))?.id
    const first = blocked('acp:claude cannot start on this device')
    expect(first).toMatch(/^task-1-blocked-/u)
    expect(blocked('acp:claude cannot start on this device')).toBe(first)
    expect(blocked('This task names no workspace')).not.toBe(first)
  })

  it.each([
    ['acp:codex cannot start on this device', '设备上的 codex 现在启动不了'],
    ['acp:claude in https://alice.example/workspaces/a/ is not approved on this device', '没有批准 claude 使用这个目录：https://alice.example/workspaces/a/'],
    ['https://alice.example/workspaces/a/ is not approved on this device', '没有批准使用这个目录'],
    ['Model opus is not approved on this device; it runs sonnet', '没有批准使用模型 opus，批准的是 sonnet。'],
    ['Model opus is not approved on this device', '没有批准使用模型 opus。'],
    ['A reason from a newer device', 'A reason from a newer device'],
  ])('explains why a device holds a task back: %s', (notes, expected) => {
    expect(describeWorkerOutcome(task({ status: 'blocked', notes }))?.text).toContain(expected)
  })

  it('says nothing about running, cancelled, old or undated tasks', () => {
    expect(describeWorkerOutcome(task({ status: 'active' }))).toBeNull()
    expect(describeWorkerOutcome(task({ status: 'cancelled' }))).toBeNull()
    expect(describeWorkerOutcome(task({ updatedAt: '2026-01-01T00:00:00Z' }))).toBeNull()
    expect(describeWorkerOutcome(task({ updatedAt: undefined }))).toBeNull()
  })
})

describe('usePodWorkerResults', () => {
  it('writes the outcome into the open thread once, also after reopening the chat', async () => {
    listTasks.mockResolvedValue([task()])
    const first = open()
    await waitFor(() => expect(first.refresh).toHaveBeenCalledTimes(1))
    expect(first.addNotes).toHaveBeenCalledWith('c1', 't2', [expect.objectContaining({ id: 'task-1-completed' })])
    first.unmount()
    const again = open()
    await waitFor(() => expect(listTasks).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(again.addNotes).not.toHaveBeenCalled()
  })

  it('finds the tasks of a chat that is named by its resource', async () => {
    listTasks.mockResolvedValue([task()])
    const { rerender, props, addNotes } = open()
    await waitFor(() => expect(addNotes).toHaveBeenCalledTimes(1))
    window.localStorage.clear()
    rerender({ ...props, chatId: 'c1/index.ttl#this' })
    await waitFor(() => expect(addNotes).toHaveBeenCalledTimes(2))
  })

  it('leaves tasks of other chats and tasks without a chat alone', async () => {
    listTasks.mockResolvedValue([task({ source: `${POD}.data/chat/c2/index.ttl#t1` }), task({ source: undefined })])
    const { addNotes } = open()
    await waitFor(() => expect(listTasks).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(addNotes).not.toHaveBeenCalled()
  })

  it('tries again when the message could not be saved', async () => {
    listTasks.mockResolvedValue([task()])
    const { addNotes, refresh, rerender, props } = open(vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined))
    await waitFor(() => expect(addNotes).toHaveBeenCalledTimes(1))
    rerender({ ...props, messageCount: 2 })
    await waitFor(() => expect(addNotes).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  })

  it('looks again after a new message, which may have started a task', async () => {
    listTasks.mockResolvedValue([])
    const { rerender, props } = open()
    await waitFor(() => expect(listTasks).toHaveBeenCalledTimes(1))
    rerender({ ...props, messageCount: 2 })
    await waitFor(() => expect(listTasks).toHaveBeenCalledTimes(2))
  })

  it('looks again when a run of this chat ended, also while an earlier look is still going', async () => {
    let answer: (tasks: PodWorkerTask[]) => void = () => undefined
    listTasks.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    listTasks.mockResolvedValue([task({ status: 'active' })])
    const { unmount } = open()
    await waitFor(() => expect(listTasks).toHaveBeenCalledTimes(1))
    for (const listener of runEnded) listener()
    answer([])
    await waitFor(() => expect(refreshInboxRequests).toHaveBeenCalledTimes(1))
    for (const listener of runEnded) listener()
    await waitFor(() => expect(listTasks).toHaveBeenCalledTimes(3))
    unmount()
    expect(runEnded.size).toBe(0)
  })

  it('looks at once when the person comes back to the chat', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    try {
      listTasks.mockResolvedValue([task()])
      const { refresh } = open()
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(listTasks).not.toHaveBeenCalled()
      hidden.mockReturnValue(false)
      document.dispatchEvent(new Event('visibilitychange'))
      await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    } finally {
      hidden.mockRestore()
    }
  })

  it('looks for questions of the device while a task of this chat is open', async () => {
    listTasks.mockResolvedValue([task()])
    const { rerender, props, refresh } = open()
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(refreshInboxRequests).not.toHaveBeenCalled()
    listTasks.mockResolvedValue([task({ status: 'active' })])
    rerender({ ...props, messageCount: 2 })
    await waitFor(() => expect(refreshInboxRequests).toHaveBeenCalledTimes(1))
  })

  it('stays quiet where the chat is not ours to write to', async () => {
    open(undefined, false)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(listTasks).not.toHaveBeenCalled()
  })
})
