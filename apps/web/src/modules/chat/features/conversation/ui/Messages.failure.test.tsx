import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { AssistantRuntimeProvider, ThreadPrimitive, useAui } from '@assistant-ui/react'
import type { ThreadItem, ThreadStreamEvent } from '@/lib/vendor/xpod-chatkit'
import type { LocalConversationApi } from '../../../services/chatkit-local/fetch-handler'
import { LinxConversationAgent } from '../ag-ui/agent'
import { loadedToRepository } from '../ag-ui/repository'
import { useLinxConversationRuntime } from '../ag-ui/runtime'
import { AssistantMessage, SystemMessage, UserMessage } from './Messages'

vi.mock('./speaker', () => ({ useSpeakerName: () => null }))
vi.mock('./MessageToolbar', () => ({ MessageToolbar: ({ role }: { role: string }) => <div data-testid={`message-toolbar-${role}`} /> }))
vi.mock('./MessageActions', () => ({ MessageActionsBoundary: ({ children }: { children: unknown }) => children }))

const FAIL = '消息生成失败。请稍后重试。'
const THREAD = 'https://alice.example/.data/chat/c1/index.ttl#t1'
const userItem: ThreadItem = { id: 'u1', thread_id: 't1', type: 'user_message', content: [{ type: 'input_text', text: '你好吗' }], created_at: 5 }
const assistant = (text: string, extra: object = {}) => ({
  id: 'a1',
  thread_id: 't1',
  type: 'assistant_message',
  content: text ? [{ type: 'output_text', text }] : [],
  created_at: 6,
  ...extra,
}) as ThreadItem
const failEvents: ThreadStreamEvent[] = [
  { type: 'thread.item.added', item: userItem },
  { type: 'thread.item.done', item: userItem },
  { type: 'thread.item.added', item: assistant('') },
  {
    type: 'thread.item.done',
    item: assistant('', { status: 'failed', error: { code: 'generation_error', message: FAIL, retryable: true } }),
  },
]

function backend(load: LocalConversationApi['load'], events: ThreadStreamEvent[] = failEvents): LocalConversationApi {
  return {
    load,
    resolveItemUri: (id) => `https://alice.example/${id}`,
    uploadAttachment: async (file) => ({ id: 'att', type: 'file', name: file.name, mime_type: file.mimeType }),
    async *run() {
      for (const event of events) yield event
    },
  }
}

const emptyTopic = async () => ({ thread: { id: 't1', status: { type: 'active' as const }, created_at: 0, updated_at: 0 }, threadUri: THREAD, items: [] })

let send: (text: string) => void = () => undefined
function Harness({ agent }: { agent: LinxConversationAgent }) {
  const runtime = useLinxConversationRuntime({
    agent,
    onError: () => undefined,
    adapters: {
      history: {
        load: async () => loadedToRepository(await agent.loadSettled()),
        append: async () => undefined,
      },
    },
  })
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Sender />
      <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage, SystemMessage }} />
    </AssistantRuntimeProvider>
  )
}
function Sender() {
  const aui = useAui()
  send = (text) => aui.thread().append(text)
  return null
}

describe('a failed run in the conversation', () => {
  it('renders an error-only live turn as a quiet error notice without AI avatar or toolbar', async () => {
    const agent = new LinxConversationAgent({ localThreadId: 't1', threadUri: THREAD, backend: backend(emptyTopic) })
    const { container } = render(<Harness agent={agent} />)
    await act(async () => { send('你好吗') })
    await waitFor(() => expect(container.querySelector('[data-role="assistant"]')?.textContent).toContain(FAIL))
    expect(container.querySelector('[data-role="user"]')?.textContent).toContain('你好吗')
    const assistantNode = container.querySelector('[data-role="assistant"]')!
    expect(assistantNode.getAttribute('data-notice')).toBe('error')
    expect(assistantNode.textContent).not.toContain('AI')
    expect(assistantNode.querySelector('[data-testid="message-toolbar-assistant"]')).toBeNull()
    expect(container.textContent?.split(FAIL).length).toBe(2)
    expect(screen.getAllByText('重试')).toHaveLength(1)
  })

  it('renders a reloaded error-only turn identically without AI avatar or toolbar', async () => {
    const agent = new LinxConversationAgent({
      localThreadId: 't1',
      threadUri: THREAD,
      backend: backend(async () => ({
        ...(await emptyTopic()),
        items: [
          { uri: 'https://alice.example/u1', item: userItem },
          {
            uri: 'https://alice.example/a1',
            item: assistant('', { status: 'failed', error: { code: 'generation_error', message: FAIL, retryable: true } }),
          },
        ],
      })),
    })
    const { container } = render(<Harness agent={agent} />)
    await waitFor(() => expect(container.querySelector('[data-role="assistant"]')?.textContent).toContain(FAIL))
    const assistantNode = container.querySelector('[data-role="assistant"]')!
    expect(assistantNode.getAttribute('data-notice')).toBe('error')
    expect(assistantNode.textContent).not.toContain('AI')
    expect(assistantNode.querySelector('[data-testid="message-toolbar-assistant"]')).toBeNull()
    expect(screen.getAllByText('重试')).toHaveLength(1)
  })

  it('keeps partial reply text with AI avatar, toolbar, and inline failure footer when failure occurs mid-stream', async () => {
    const partialEvents: ThreadStreamEvent[] = [
      { type: 'thread.item.added', item: userItem },
      { type: 'thread.item.done', item: userItem },
      { type: 'thread.item.added', item: assistant('') },
      { type: 'thread.item.updated', item_id: 'a1', update: { type: 'assistant_message.content_part.text_delta', delta: '先给你前半段答案' } },
      {
        type: 'thread.item.done',
        item: assistant('先给你前半段答案', { status: 'failed', error: { code: 'retryable_generation_error', message: '连接中断，请重试。', retryable: true } }),
      },
    ]
    const agent = new LinxConversationAgent({ localThreadId: 't1', threadUri: THREAD, backend: backend(emptyTopic, partialEvents) })
    const { container } = render(<Harness agent={agent} />)
    await act(async () => { send('你好吗') })
    await waitFor(() => expect(container.querySelector('[data-role="assistant"]')?.textContent).toContain('连接中断，请重试。'))
    const assistantNode = container.querySelector('[data-role="assistant"]')!
    expect(assistantNode.textContent).toContain('先给你前半段答案')
    expect(assistantNode.textContent).toContain('AI')
    expect(assistantNode.querySelector('[data-testid="message-toolbar-assistant"]')).not.toBeNull()
    expect(screen.getAllByText('重试')).toHaveLength(1)
  })

  it('renders a cancelled zero-text turn as a quiet status line and renders SystemMessage notices', async () => {
    const agent = new LinxConversationAgent({
      localThreadId: 't1',
      threadUri: THREAD,
      backend: backend(async () => ({
        ...(await emptyTopic()),
        items: [
          { uri: 'https://alice.example/sys1', item: { id: 's1', thread_id: 't1', type: 'system_notice', content: '已切换至远程设备', created_at: 4 } },
          { uri: 'https://alice.example/u1', item: userItem },
          { uri: 'https://alice.example/a1', item: assistant('', { status: 'incomplete' }) },
        ],
      })),
    })
    const { container } = render(<Harness agent={agent} />)
    await waitFor(() => expect(container.querySelector('[data-role="assistant"]')?.textContent).toContain('已停止生成'))
    const systemNode = container.querySelector('[data-role="system"]')!
    expect(systemNode.textContent).toContain('已切换至远程设备')
    const assistantNode = container.querySelector('[data-role="assistant"]')!
    expect(assistantNode.getAttribute('data-notice')).toBe('cancelled')
    expect(assistantNode.textContent).not.toContain('AI')
    expect(assistantNode.querySelector('[data-testid="message-toolbar-assistant"]')).toBeNull()
  })

  it('rereads the topic when a send overtakes a slow history read', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    let reads = 0
    const agent = new LinxConversationAgent({
      localThreadId: 't1',
      threadUri: THREAD,
      backend: backend(async () => {
        reads += 1
        if (reads === 1) {
          await gate
          return emptyTopic()
        }
        return { ...(await emptyTopic()), items: [{ uri: 'https://alice.example/u1', item: userItem }, { uri: 'https://alice.example/a1', item: assistant('', { status: 'failed', error: { message: FAIL } }) }] }
      }),
    })
    const loading = agent.loadSettled()
    for await (const _ of agent.stream({
      threadId: THREAD,
      runId: 'r',
      messages: [{ id: 'local-1', role: 'user', content: '你好吗' }],
    })) {
      // drain
    }
    release()
    const loaded = await loading
    expect(reads).toBe(2)
    expect(loaded.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
  })
})
