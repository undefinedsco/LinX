import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { approvalItem, inbox, inputItem, resetInbox } from './card-test-support'
import { TailDecisions } from './TailDecisions'

const append = vi.fn()
const thread = { messages: [] as Array<{ content: Array<{ type: string; toolCallId?: string }> }> }

vi.mock('@assistant-ui/react', () => ({
  useAui: () => ({ thread: () => ({ append }) }),
  useAuiState: (select: (state: unknown) => unknown) => select({ thread }),
}))
vi.mock('@/modules/inbox/collections', () => ({
  useInboxItems: () => ({ data: inbox.items, isLoading: inbox.isLoading }),
  useResolveInboxApproval: () => ({ mutateAsync: (input: unknown) => inbox.resolveApproval(input) }),
  useResolveInboxInputRequest: () => ({ mutateAsync: (input: unknown) => inbox.resolveInput(input) }),
}))
const db = { value: null as object | null }
const sources = vi.fn(async () => new Map<string, string>())
vi.mock('@/lib/data/current-pod-base', () => ({ resolveCurrentPodBaseUrl: () => 'https://alice.example/' }))
vi.mock('@/modules/tasks/pod-worker-tasks', () => ({ PodWorkerTasksClient: class { listExecutionSources = () => sources() } }))
vi.mock('@/providers/solid-database-provider', () => ({ useSolidDatabase: () => ({ db: db.value }) }))
vi.mock('@/providers/solid-session-context', () => ({ useSession: () => ({ session }) }))

const session = { info: { webId: 'https://alice.example/profile/card#me' }, fetch: vi.fn() }

beforeEach(() => {
  db.value = null
  sources.mockReset()
  resetInbox()
  append.mockReset()
  thread.messages = []
})

describe('requests no message shows', () => {
  it('lists this topic\'s pending requests as cards and writes the answer', async () => {
    resetInbox([approvalItem(), inputItem(), approvalItem('pending', { id: 'approval:other', chatId: 'other', title: '别的聊天' })])
    // The chat list selects chats by their resource id.
    render(<TailDecisions chatId="c1/index.ttl#this" threadId="t1" />)
    expect(screen.getByRole('region', { name: '等你处理' })).toBeTruthy()
    expect(screen.getByText('发送周报给王芳？')).toBeTruthy()
    expect(screen.getByText('周报发给谁？')).toBeTruthy()
    expect(screen.queryByText('别的聊天')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '批准这一次' }))
    await waitFor(() => expect(inbox.resolveApproval).toHaveBeenCalledTimes(1))
  })

  it('shows what a device asks in the chat that gave it the task, and nowhere else', async () => {
    db.value = {}
    sources.mockResolvedValue(new Map([['task_offer_1', 'https://alice.example/.data/chat/c1/index.ttl#t1']]))
    const raised = approvalItem('pending', {
      chatId: null,
      thread: 'https://alice.example/.data/task/task_offer_1/index.ttl#thread_offer_1',
    })
    resetInbox([raised])
    const view = render(<TailDecisions chatId="c1" threadId="t1" />)
    expect(await screen.findByText('发送周报给王芳？')).toBeTruthy()
    view.unmount()
    const other = render(<TailDecisions chatId="c2" threadId="t1" />)
    await waitFor(() => expect(sources).toHaveBeenCalledTimes(2))
    expect(other.container.firstChild).toBeNull()
  })

  it('skips a request that a message card already shows', () => {
    resetInbox([approvalItem()])
    thread.messages = [{ content: [{ type: 'tool-call', toolCallId: 'a2ui:https://alice.example/.data/approvals/2026/10/16.ttl#ap1' }] }]
    const { container } = render(<TailDecisions chatId="c1" threadId="t1" />)
    expect(container.firstChild).toBeNull()
  })

  it('shows nothing for decided requests it never showed as pending', () => {
    resetInbox([approvalItem('approved')])
    const { container } = render(<TailDecisions chatId="c1" threadId="t1" />)
    expect(container.firstChild).toBeNull()
  })

  it('keeps a request visible with its outcome after it was answered', async () => {
    resetInbox([inputItem()])
    const view = render(<TailDecisions chatId="c1" threadId="t1" />)
    expect(screen.getByText('周报发给谁？')).toBeTruthy()
    resetInbox([inputItem('resolved')])
    view.rerender(<TailDecisions chatId="c1" threadId="t1" />)
    expect((await screen.findByRole('status')).textContent).toContain('周报发给谁？')
  })

  it('reads downwards: answered first, what still waits last', async () => {
    const older = approvalItem('pending', { id: 'approval:old', title: '先来的' })
    const newer = approvalItem('pending', { id: 'approval:new', title: '后来的', timestamp: '2026-10-16T09:00:00Z' })
    const shows = (first: string, second: string) => expect(screen.getByRole('region').textContent).toMatch(new RegExp(`${first}.*${second}`, 'su'))
    resetInbox([newer, older])
    const view = render(<TailDecisions chatId="c1" threadId="t1" />)
    shows('先来的', '后来的')
    resetInbox([{ ...newer, status: 'approved', approval: { ...newer.approval, status: 'approved' } as never }, older])
    view.rerender(<TailDecisions chatId="c1" threadId="t1" />)
    await waitFor(() => shows('后来的', '先来的'))
  })

  it('lets a person interject into the running work from an input card', () => {
    resetInbox([inputItem()])
    render(<TailDecisions chatId="c1" threadId="t1" />)
    fireEvent.change(screen.getByLabelText('其他回答'), { target: { value: '先发给自己' } })
    fireEvent.click(screen.getByRole('button', { name: '立即插话' }))
    expect(append).toHaveBeenCalledWith('先发给自己')
  })

  it('asks the assistant to ask again when a request expired', async () => {
    resetInbox([inputItem()])
    const view = render(<TailDecisions chatId="c1" threadId="t1" />)
    resetInbox([inputItem('expired')])
    view.rerender(<TailDecisions chatId="c1" threadId="t1" />)
    fireEvent.click(await screen.findByRole('button', { name: '让助手重新问一次' }))
    expect(append).toHaveBeenCalledWith('请重新问我：周报发给谁？')
  })
})
