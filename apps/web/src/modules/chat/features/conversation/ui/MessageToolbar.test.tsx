import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'
import { AssistantRuntimeProvider, ThreadPrimitive } from '@assistant-ui/react'
import type { ThreadItem } from '@/lib/vendor/xpod-chatkit'
import type { LocalConversationApi } from '../../../services/chatkit-local/fetch-handler'
import { LinxConversationAgent } from '../ag-ui/agent'
import { loadedToRepository } from '../ag-ui/repository'
import { useLinxConversationRuntime } from '../ag-ui/runtime'
import { AssistantMessage, SystemMessage, UserMessage } from './Messages'

vi.mock('./speaker', () => ({ useSpeakerName: () => null }))
vi.mock('./useRememberMessage', () => ({ useRememberMessage: () => ({ canRemember: false, status: { kind: 'idle' }, remember: vi.fn(), undo: vi.fn() }) }))
vi.mock('@/modules/favorites/collections', () => ({ favoriteHooks: { onStarredChange: vi.fn(async () => undefined) }, useFavoriteList: () => ({ data: [] }) }))
vi.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock('../../../collections', () => ({ useChatList: () => ({ data: [] }) }))

const THREAD = 'https://alice.example/.data/chat/c1/index.ttl#t1'

function makeAgent(items: Array<{ uri: string; item: ThreadItem }>) {
  const backend: LocalConversationApi = {
    load: async () => ({
      thread: { id: 't1', status: { type: 'active' as const }, created_at: 0, updated_at: 0 },
      threadUri: THREAD,
      items,
    }),
    resolveItemUri: (id) => `https://alice.example/${id}`,
    uploadAttachment: async (file) => ({ id: 'att', type: 'file', name: file.name, mime_type: file.mimeType }),
    async *run() {},
  }
  return new LinxConversationAgent({ localThreadId: 't1', threadUri: THREAD, backend })
}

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
      <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage, SystemMessage }} />
    </AssistantRuntimeProvider>
  )
}

describe('MessageToolbar touch visibility', () => {
  it('keeps toolbar visible on the latest assistant message on touch and toggles older messages on tap', async () => {
    const agent = makeAgent([
      { uri: 'https://alice.example/u1', item: { id: 'u1', thread_id: 't1', type: 'user_message', content: [{ type: 'input_text', text: '第一问' }], created_at: 1 } },
      { uri: 'https://alice.example/a1', item: { id: 'a1', thread_id: 't1', type: 'assistant_message', content: [{ type: 'output_text', text: '第一答' }], created_at: 2 } },
      { uri: 'https://alice.example/u2', item: { id: 'u2', thread_id: 't1', type: 'user_message', content: [{ type: 'input_text', text: '第二问' }], created_at: 3 } },
      { uri: 'https://alice.example/a2', item: { id: 'a2', thread_id: 't1', type: 'assistant_message', content: [{ type: 'output_text', text: '最新回答' }], created_at: 4 } },
    ])
    const { container } = render(<Harness agent={agent} />)
    await waitFor(() => expect(container.textContent).toContain('最新回答'))

    const toolbars = Array.from(container.querySelectorAll('[data-toolbar-touch-visible]'))
    expect(toolbars).toHaveLength(4)
    expect(toolbars[0]).toHaveAttribute('data-toolbar-touch-visible', 'false')
    expect(toolbars[1]).toHaveAttribute('data-toolbar-touch-visible', 'false')
    expect(toolbars[2]).toHaveAttribute('data-toolbar-touch-visible', 'false')
    expect(toolbars[3]).toHaveAttribute('data-toolbar-touch-visible', 'true')
    expect(toolbars[3]).toHaveClass('max-md:opacity-100', '[@media(hover:none)]:opacity-100')
    // Desktop hover behavior stays intact.
    expect(toolbars[3]).toHaveClass('opacity-0', 'group-hover/message:opacity-100')

    // Tap earlier assistant message to reveal, tap again to hide.
    const olderAssistantText = Array.from(container.querySelectorAll('[data-role="assistant"]'))[0]!
      .querySelector('p, div')!
    fireEvent.click(olderAssistantText)
    expect(toolbars[1]).toHaveAttribute('data-toolbar-touch-visible', 'true')
    fireEvent.click(olderAssistantText)
    expect(toolbars[1]).toHaveAttribute('data-toolbar-touch-visible', 'false')
  })
})
