import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'
import { AssistantRuntimeProvider, ThreadPrimitive } from '@assistant-ui/react'
import type { ThreadItem } from '@/lib/vendor/xpod-chatkit'
import type { LocalConversationApi } from '../../../services/chatkit-local/fetch-handler'
import { LinxConversationAgent } from '../ag-ui/agent'
import { loadedToRepository } from '../ag-ui/repository'
import { useLinxConversationRuntime } from '../ag-ui/runtime'
import { ConversationProvider, type ConversationIdentity } from '../ConversationContext'
import { AssistantMessage, formatToolLineText, SystemMessage, UserMessage } from './Messages'

const speakerState = vi.hoisted(() => ({
  assistant: null as string | null,
  user: null as string | null,
}))

vi.mock('./speaker', () => ({
  useSpeakerName: (role: 'user' | 'assistant') => speakerState[role],
}))
vi.mock('./MessageToolbar', () => ({ MessageToolbar: ({ role }: { role: string }) => <div data-testid={`message-toolbar-${role}`} /> }))
vi.mock('./MessageActions', () => ({ MessageActionsBoundary: ({ children }: { children: unknown }) => children }))

const THREAD = 'https://alice.example/.data/chat/c1/index.ttl#t1'
const baseIdentity: ConversationIdentity = {
  chatId: 'c1',
  threadId: 't1',
  threadUri: THREAD,
  agentId: 'agent-1',
  agentUri: 'https://alice.example/agents/agent-1',
  agentName: '小助',
  contactId: 'contact-1',
  isSecretary: false,
  isGroup: false,
  podBaseUrl: 'https://alice.example/',
  rememberedUrl: null,
  selfName: '张三',
}

function makeAgent(items: Array<{ uri: string; item: ThreadItem }>) {
  const backend: LocalConversationApi = {
    load: async () => ({
      thread: { id: 't1', status: { type: 'active' as const }, created_at: 0, updated_at: 0 },
      threadUri: THREAD,
      items,
    }),
    resolveItemUri: (id) => `https://alice.example/${id}`,
    uploadAttachment: async (file) => ({ id: 'att', type: 'file', name: file.name, mime_type: file.mimeType }),
    async *run() {
      // no live stream needed
    },
  }
  return new LinxConversationAgent({ localThreadId: 't1', threadUri: THREAD, backend })
}

function Harness({ agent, identity }: { agent: LinxConversationAgent; identity: ConversationIdentity }) {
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
    <ConversationProvider value={identity}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage, SystemMessage }} />
      </AssistantRuntimeProvider>
    </ConversationProvider>
  )
}

function tokensOf(el: Element | null): Set<string> {
  return new Set((el?.className ?? '').split(/\s+/u).filter(Boolean))
}

describe('mobile full-width message layout', () => {
  it('renders 1-on-1 assistant messages as full-width frameless prose on mobile and card bubbles on sm+', async () => {
    speakerState.assistant = null
    speakerState.user = null
    const agent = makeAgent([
      {
        uri: 'https://alice.example/a1',
        item: {
          id: 'a1',
          thread_id: 't1',
          type: 'assistant_message',
          content: [{ type: 'output_text', text: '回答内容\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```ts\nconst x = 1\n```' }],
          created_at: 1,
        },
      },
    ])
    const { container } = render(<Harness agent={agent} identity={{ ...baseIdentity, isGroup: false }} />)
    await waitFor(() => expect(container.querySelector('[data-role="assistant"]')?.textContent).toContain('回答内容'))

    const root = container.querySelector('[data-role="assistant"]')!
    const sideAvatar = root.querySelector(':scope > span[aria-hidden="true"]')!
    const sideAvatarClasses = tokensOf(sideAvatar)
    expect(sideAvatarClasses.has('hidden')).toBe(true)
    expect(sideAvatarClasses.has('sm:inline-flex')).toBe(true)
    expect(sideAvatarClasses.has('h-9')).toBe(true)
    expect(sideAvatarClasses.has('w-9')).toBe(true)

    const contentWrapper = root.querySelector(':scope > div')!
    const wrapperClasses = tokensOf(contentWrapper)
    expect(wrapperClasses.has('w-full')).toBe(true)
    expect(wrapperClasses.has('max-w-full')).toBe(true)
    expect(wrapperClasses.has('sm:w-auto')).toBe(true)
    expect(wrapperClasses.has('sm:max-w-[72%]')).toBe(true)

    expect(root.querySelectorAll('[data-testid="speaker-name"]')).toHaveLength(0)

    const markdown = contentWrapper.querySelector('table')?.closest('div')?.parentElement
    const mdClasses = tokensOf(markdown ?? null)
    for (const cls of [
      'w-full',
      'min-w-0',
      'max-w-full',
      'overflow-x-hidden',
      'break-words',
      '[&_a]:break-all',
      '[&_code]:break-words',
      'border-0',
      'bg-transparent',
      'px-0',
      'py-0.5',
      'sm:w-auto',
      'sm:max-w-[560px]',
      'sm:rounded-lg',
      'sm:border',
      'sm:border-border',
      'sm:bg-card',
      'sm:px-3',
      'sm:py-2',
    ]) {
      expect(mdClasses.has(cls), `expected MarkdownText to include ${cls}`).toBe(true)
    }

    const tableWrapper = contentWrapper.querySelector('table')?.parentElement
    const tableWrapperClasses = tokensOf(tableWrapper ?? null)
    expect(tableWrapperClasses.has('max-w-full')).toBe(true)
    expect(tableWrapperClasses.has('overflow-x-auto')).toBe(true)
    expect(mdClasses.has('[&_pre]:max-w-full')).toBe(true)
    expect(mdClasses.has('[&_pre]:overflow-x-auto')).toBe(true)
  })

  it('removes mobile left padding and widens error-only and cancelled-only notices', async () => {
    speakerState.assistant = null
    speakerState.user = null
    const agent = makeAgent([
      {
        uri: 'https://alice.example/a-err',
        item: {
          id: 'a-err',
          thread_id: 't1',
          type: 'assistant_message',
          content: [],
          status: 'failed',
          error: { code: 'generation_error', message: '生成失败', retryable: true },
          created_at: 1,
        } as ThreadItem,
      },
      {
        uri: 'https://alice.example/a-cancel',
        item: {
          id: 'a-cancel',
          thread_id: 't1',
          type: 'assistant_message',
          content: [],
          status: 'incomplete',
          created_at: 2,
        } as ThreadItem,
      },
    ])
    const { container } = render(<Harness agent={agent} identity={{ ...baseIdentity, isGroup: false }} />)
    await waitFor(() => expect(container.querySelector('[data-notice="error"]')).not.toBeNull())

    const errorNotice = container.querySelector('[data-notice="error"]')!
    expect(tokensOf(errorNotice).has('pl-11')).toBe(false)
    expect(tokensOf(errorNotice).has('sm:pl-11')).toBe(true)
    const alertEl = errorNotice.querySelector('[role="alert"]')!
    const alertClasses = tokensOf(alertEl)
    expect(alertClasses.has('max-w-full')).toBe(true)
    expect(alertClasses.has('flex-wrap')).toBe(true)
    expect(alertClasses.has('sm:max-w-[72%]')).toBe(true)
    const retryClasses = tokensOf(alertEl.querySelector('button'))
    expect(retryClasses.has('max-md:min-h-11')).toBe(true)

    const cancelledNotice = container.querySelector('[data-notice="cancelled"]')!
    expect(tokensOf(cancelledNotice).has('pl-11')).toBe(false)
    expect(tokensOf(cancelledNotice).has('sm:pl-11')).toBe(true)
  })

  it('renders a compact mobile speaker header with exactly one speaker-name in group chats', async () => {
    speakerState.assistant = '小助'
    speakerState.user = '张三'
    const agent = makeAgent([
      {
        uri: 'https://alice.example/u1',
        item: { id: 'u1', thread_id: 't1', type: 'user_message', content: [{ type: 'input_text', text: '大家好' }], created_at: 1 },
      },
      {
        uri: 'https://alice.example/a1',
        item: { id: 'a1', thread_id: 't1', type: 'assistant_message', content: [{ type: 'output_text', text: '你好！' }], created_at: 2 },
      },
    ])
    const { container } = render(<Harness agent={agent} identity={{ ...baseIdentity, isGroup: true }} />)
    await waitFor(() => expect(container.querySelector('[data-role="assistant"]')?.textContent).toContain('你好！'))

    const assistantRoot = container.querySelector('[data-role="assistant"]')!
    const assistantSideAvatar = assistantRoot.querySelector(':scope > span[aria-hidden="true"]')!
    expect(tokensOf(assistantSideAvatar).has('hidden')).toBe(true)
    expect(tokensOf(assistantSideAvatar).has('sm:inline-flex')).toBe(true)

    const assistantSpeakers = assistantRoot.querySelectorAll('[data-testid="speaker-name"]')
    expect(assistantSpeakers).toHaveLength(1)
    expect(assistantSpeakers[0].textContent).toBe('小助')

    const headerRow = assistantSpeakers[0].parentElement!
    const headerRowClasses = tokensOf(headerRow)
    expect(headerRowClasses.has('flex')).toBe(true)
    expect(headerRowClasses.has('items-center')).toBe(true)
    expect(headerRowClasses.has('gap-1.5')).toBe(true)

    const compactAvatar = headerRow.querySelector('span[aria-hidden="true"]')!
    const compactClasses = tokensOf(compactAvatar)
    expect(compactClasses.has('h-5')).toBe(true)
    expect(compactClasses.has('w-5')).toBe(true)
    expect(compactClasses.has('text-[10px]')).toBe(true)
    expect(compactClasses.has('sm:hidden')).toBe(true)

    const userRoot = container.querySelector('[data-role="user"]')!
    const userSpeakers = userRoot.querySelectorAll('[data-testid="speaker-name"]')
    expect(userSpeakers).toHaveLength(1)
    expect(userSpeakers[0].textContent).toBe('张三')
  })

  it('widens user message bubbles to 88% on mobile while keeping 68% on sm+ and hides side avatar on mobile', async () => {
    speakerState.assistant = null
    speakerState.user = null
    const agent = makeAgent([
      {
        uri: 'https://alice.example/u1',
        item: { id: 'u1', thread_id: 't1', type: 'user_message', content: [{ type: 'input_text', text: '测试消息' }], created_at: 1 },
      },
    ])
    const { container } = render(<Harness agent={agent} identity={{ ...baseIdentity, isGroup: false }} />)
    await waitFor(() => expect(container.querySelector('[data-role="user"]')?.textContent).toContain('测试消息'))

    const userRoot = container.querySelector('[data-role="user"]')!
    const bubbleWrapper = userRoot.querySelector(':scope > div')!
    const wrapperClasses = tokensOf(bubbleWrapper)
    expect(wrapperClasses.has('max-w-[88%]')).toBe(true)
    expect(wrapperClasses.has('sm:max-w-[68%]')).toBe(true)

    const sideAvatar = userRoot.querySelector(':scope > span[aria-hidden="true"]')!
    const avatarClasses = tokensOf(sideAvatar)
    expect(avatarClasses.has('hidden')).toBe(true)
    expect(avatarClasses.has('sm:inline-flex')).toBe(true)
    expect(avatarClasses.has('h-9')).toBe(true)
    expect(avatarClasses.has('w-9')).toBe(true)

    expect(userRoot.querySelectorAll('[data-testid="speaker-name"]')).toHaveLength(0)
  })

  it('maps raw tool names to plain Chinese and falls back cleanly', () => {
    expect(formatToolLineText('pod_read_file', true)).toBe('正在读取文件…')
    expect(formatToolLineText('pod_read_file', false)).toBe('已读取文件')
    expect(formatToolLineText('web_search', true)).toBe('正在联网搜索…')
    expect(formatToolLineText('unknown_mcp_tool', true)).toBe('正在执行操作…')
    expect(formatToolLineText('unknown_mcp_tool', false)).toBe('已完成操作')
  })

  it('renders host_activity_group as a collapsed quiet disclosure that expands to show labels, details, and status indicators', async () => {
    speakerState.assistant = null
    speakerState.user = null
    const agent = makeAgent([
      {
        uri: 'https://alice.example/a-tools',
        item: {
          id: 'a-tools',
          thread_id: 't1',
          type: 'assistant_message',
          content: [
            {
              type: 'tool_call',
              call_id: 'm1:activities',
              name: 'host_activity_group',
              arguments: {
                summary: '运行了 1 条命令，读取了 1 个文件，修改了 1 个文件',
                activities: [
                  { id: 'act-1', kind: 'command', toolName: 'sh', label: 'yarn test', detail: '3 passed', status: 'completed' },
                  { id: 'act-2', kind: 'read', toolName: 'read_file', label: 'Messages.tsx', status: 'running' },
                  { id: 'act-3', kind: 'edit', toolName: 'edit_file', label: 'host-session-api.ts', detail: 'line 12 error', status: 'failed' },
                ],
              },
              output: { status: 'failed', count: 3 },
            },
          ],
          created_at: 1,
        } as unknown as ThreadItem,
      },
      {
        uri: 'https://alice.example/a-normal-tool',
        item: {
          id: 'a-normal-tool',
          thread_id: 't1',
          type: 'client_tool_call',
          name: 'pod_read_file',
          call_id: 'normal-1',
          arguments: {},
          output: 'ok',
          created_at: 2,
        } as unknown as ThreadItem,
      },
    ])

    const { container } = render(<Harness agent={agent} identity={{ ...baseIdentity, isGroup: false }} />)
    await waitFor(() => expect(container.querySelector('[data-testid="host-activity-group"]')).not.toBeNull())

    const details = container.querySelector('[data-testid="host-activity-group"]') as HTMLDetailsElement
    expect(details.open).toBe(false)
    const summary = details.querySelector('summary')!
    expect(summary.textContent).toContain('运行了 1 条命令，读取了 1 个文件，修改了 1 个文件')
    expect(tokensOf(summary).has('max-md:min-h-11')).toBe(true)

    fireEvent.click(summary)
    details.open = true
    expect(details.textContent).toContain('yarn test')
    expect(details.textContent).toContain('3 passed')
    expect(details.textContent).toContain('Messages.tsx')
    expect(details.textContent).toContain('host-session-api.ts')
    expect(details.textContent).toContain('line 12 error')
    expect(details.querySelector('[aria-label="已完成"]')).not.toBeNull()
    expect(details.querySelector('[aria-label="进行中"]')).not.toBeNull()
    expect(details.querySelector('[aria-label="失败"]')).not.toBeNull()

    // Ordinary ToolLine stays untouched.
    expect(container.textContent).toContain('已读取文件')
  })
})
