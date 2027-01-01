import { describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { ExportedMessageRepository } from '@assistant-ui/react'
import type { AgUiEvent } from '@linx/agent-runtime/ag-ui'
import type { ConversationRunInput } from './agent'
import { fromAgUiMessages, useLinxConversationRuntime } from './runtime'

const THREAD = 'https://alice.example/.data/chat/c1/index.ttl#t1'

describe('fromAgUiMessages', () => {
  it('converts user attachments, tool calls with results, and sources activities', () => {
    const messages = fromAgUiMessages([
      {
        id: 'u1',
        role: 'user',
        content: [
          { type: 'text', text: '看看这个文件' },
          { type: 'document', source: { type: 'url', value: 'https://alice.example/doc.pdf', mimeType: 'application/pdf' }, metadata: { filename: 'doc.pdf' } },
        ],
      },
      {
        id: 'a1',
        role: 'assistant',
        content: '已读取。',
        toolCalls: [{ id: 'tc1', type: 'function', function: { name: 'pod_read', arguments: '{"path":"/doc.pdf"}' } }],
      },
      { id: 'a1#result', role: 'tool', toolCallId: 'tc1', content: '{"ok":true}' },
      { id: 'a1#sources', role: 'activity', activityType: 'linx-sources', content: { sources: [{ uri: 'https://alice.example/doc.pdf', title: 'doc.pdf' }] } },
    ])

    expect(messages).toHaveLength(2)
    expect(messages[0]).toMatchObject({
      id: 'u1',
      role: 'user',
      content: '看看这个文件',
      attachments: [expect.objectContaining({ name: 'doc.pdf', type: 'document', contentType: 'application/pdf' })],
    })
    expect(messages[1]).toMatchObject({
      id: 'a1',
      role: 'assistant',
      content: [
        { type: 'text', text: '已读取。' },
        { type: 'tool-call', toolCallId: 'tc1', toolName: 'pod_read', args: { path: '/doc.pdf' }, result: { ok: true } },
        { type: 'data', name: 'agui-activity/linx-sources', data: { sources: [{ uri: 'https://alice.example/doc.pdf', title: 'doc.pdf' }] } },
      ],
    })
  })
})

describe('useLinxConversationRuntime', () => {
  it('streams reasoning, tool call args/results, progress updates, and text', async () => {
    const events: AgUiEvent[] = [
      { type: 'RUN_STARTED', threadId: THREAD, runId: 'r1' },
      { type: 'REASONING_START', messageId: 'reason-1' },
      { type: 'REASONING_MESSAGE_START', messageId: 'reason-1', role: 'reasoning' },
      { type: 'REASONING_MESSAGE_CONTENT', messageId: 'reason-1', delta: '先查资料' },
      { type: 'REASONING_MESSAGE_END', messageId: 'reason-1' },
      { type: 'REASONING_END', messageId: 'reason-1' },
      { type: 'ACTIVITY_SNAPSHOT', messageId: 'r1#progress', activityType: 'linx-progress', content: { phase: 'running', steps: [{ title: '检索', status: 'running' }] } },
      { type: 'TOOL_CALL_START', toolCallId: 'call-1', toolCallName: 'web_search' },
      { type: 'TOOL_CALL_ARGS', toolCallId: 'call-1', delta: '{"q":"linx"}' },
      { type: 'TOOL_CALL_END', toolCallId: 'call-1' },
      { type: 'TOOL_CALL_RESULT', messageId: 'call-1#result', toolCallId: 'call-1', content: '{"hits":2}', role: 'tool' },
      { type: 'ACTIVITY_SNAPSHOT', messageId: 'r1#progress', activityType: 'linx-progress', content: { phase: 'done', steps: [{ title: '检索', status: 'done' }] } },
      { type: 'TEXT_MESSAGE_START', messageId: 'https://alice.example/a1', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'https://alice.example/a1', delta: '查到了' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'https://alice.example/a1', delta: ' 2 条。' },
      { type: 'TEXT_MESSAGE_END', messageId: 'https://alice.example/a1' },
      { type: 'RUN_FINISHED', threadId: THREAD, runId: 'r1' },
    ]
    const agent = {
      threadId: THREAD,
      abortRun: vi.fn(),
      async *stream(_input: ConversationRunInput) {
        for (const event of events) yield event
      },
    }

    const { result } = renderHook(() => useLinxConversationRuntime({ agent }))
    await act(async () => {
      result.current.thread.append('帮我搜一下')
    })

    await waitFor(() => expect(result.current.thread.getState().isRunning).toBe(false))
    expect(result.current.thread.getState().messages).toHaveLength(2)
    const assistant = result.current.thread.getState().messages[1]!
    expect(assistant.id).toBe('https://alice.example/a1')
    expect(assistant.role).toBe('assistant')
    expect(assistant.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'reasoning', text: '先查资料' }),
        expect.objectContaining({ type: 'tool-call', toolCallId: 'call-1', toolName: 'web_search', args: { q: 'linx' }, result: { hits: 2 } }),
        expect.objectContaining({ type: 'data', name: 'agui-activity/linx-progress', data: { phase: 'done', steps: [{ title: '检索', status: 'done' }] } }),
        expect.objectContaining({ type: 'text', text: '查到了 2 条。' }),
      ]),
    )
    // Progress activity snapshot updated in place rather than duplicated.
    expect(assistant.content.filter((part) => part.type === 'data')).toHaveLength(1)
  })

  it('converts system messages in fromAgUiMessages and marks inline RUN_ERROR in onError', async () => {
    const converted = fromAgUiMessages([
      { id: 'sys-1', role: 'system', content: '已切换工作区' },
      { id: 'sys-empty', role: 'system', content: '   ' },
    ])
    expect(converted).toEqual([{ id: 'sys-1', role: 'system', content: '已切换工作区' }])

    const onError = vi.fn()
    const agent = {
      threadId: THREAD,
      abortRun: vi.fn(),
      async *stream(_input: ConversationRunInput): AsyncGenerator<AgUiEvent, void, void> {
        yield { type: 'RUN_STARTED', threadId: THREAD, runId: 'r-err' }
        yield { type: 'TEXT_MESSAGE_START', messageId: 'https://alice.example/a-err', role: 'assistant' }
        yield { type: 'TEXT_MESSAGE_END', messageId: 'https://alice.example/a-err' }
        yield { type: 'RUN_ERROR', message: '服务暂不可用' }
      },
    }
    const { result } = renderHook(() => useLinxConversationRuntime({ agent, onError }))
    await act(async () => {
      result.current.thread.append('你好')
    })
    await waitFor(() => expect(result.current.thread.getState().isRunning).toBe(false))
    expect(onError).toHaveBeenCalledWith(expect.any(Error), { inlineRendered: true })
    expect(result.current.thread.getState().messages[1]?.status).toEqual({
      type: 'incomplete',
      reason: 'error',
      error: '服务暂不可用',
    })
  })

  it('creates a sibling branch on reload and delegates cancel to agent.abortRun', async () => {
    let releaseSecondRun: (() => void) | null = null
    const abortRun = vi.fn(() => { releaseSecondRun?.() })
    let runCount = 0
    const agent = {
      threadId: THREAD,
      abortRun,
      async *stream(_input: ConversationRunInput): AsyncGenerator<AgUiEvent, void, void> {
        runCount += 1
        yield { type: 'RUN_STARTED', threadId: THREAD, runId: `r${runCount}` }
        yield { type: 'TEXT_MESSAGE_START', messageId: `https://alice.example/a${runCount + 1}`, role: 'assistant' }
        yield { type: 'TEXT_MESSAGE_CONTENT', messageId: `https://alice.example/a${runCount + 1}`, delta: `版本 ${runCount + 1}` }
        if (runCount === 2) {
          await new Promise<void>((resolve) => { releaseSecondRun = resolve })
          yield { type: 'RUN_FINISHED', threadId: THREAD, runId: `r${runCount}`, outcome: { type: 'cancelled' } }
          return
        }
        yield { type: 'TEXT_MESSAGE_END', messageId: `https://alice.example/a${runCount + 1}` }
        yield { type: 'RUN_FINISHED', threadId: THREAD, runId: `r${runCount}` }
      },
    }

    const history = {
      load: async () => ExportedMessageRepository.fromArray(fromAgUiMessages([
        { id: 'https://alice.example/u1', role: 'user', content: '你好' },
        { id: 'https://alice.example/a1', role: 'assistant', content: '版本 1' },
      ])),
      append: async () => undefined,
    }

    const { result } = renderHook(() => useLinxConversationRuntime({ agent, adapters: { history } }))
    await waitFor(() => expect(result.current.thread.getState().messages).toHaveLength(2))

    await act(async () => {
      result.current.thread.startRun({ parentId: 'https://alice.example/u1' })
    })
    await waitFor(() => expect(result.current.thread.getState().messages[1].id).toBe('https://alice.example/a2'))
    expect(result.current.thread.getMessageByIndex(1).getState().branchCount).toBe(2)

    act(() => {
      result.current.thread.startRun({ parentId: 'https://alice.example/u1' })
    })
    await waitFor(() => expect(result.current.thread.getState().isRunning).toBe(true))
    await act(async () => {
      result.current.thread.cancelRun()
    })
    expect(abortRun).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(result.current.thread.getState().isRunning).toBe(false))
    expect(result.current.thread.getState().messages[1].status).toEqual({ type: 'incomplete', reason: 'cancelled' })
  })
  it('imports a branch snapshot without dispatching or replacing the composer', async () => {
    const stream = vi.fn(async function* () {})
    const agent = { threadId: THREAD, stream, abortRun: vi.fn() }
    const { result } = renderHook(() => useLinxConversationRuntime({ agent }))
    const composer = result.current.thread.composer
    act(() => composer.setText('unsent draft'))
    const repository = ExportedMessageRepository.fromBranchableArray([
      { parentId: null, message: { id: 'user', role: 'user', content: 'pending request' } },
      { parentId: 'user', message: { id: 'old', role: 'assistant', content: 'old version' } },
      { parentId: 'user', message: { id: 'new', role: 'assistant', content: 'new version' } },
    ], { headId: 'old' })
    act(() => result.current.importHistory(repository))
    expect(result.current.thread.getState().messages.map((message) => message.id)).toEqual(['user', 'old'])
    expect(result.current.thread.getMessageById('old').getState().branchCount).toBe(2)
    expect(result.current.thread.export()).toMatchObject({ headId: 'old', messages: expect.arrayContaining([
      expect.objectContaining({ parentId: 'user', message: expect.objectContaining({ id: 'new' }) }),
      expect.objectContaining({ parentId: null, message: expect.objectContaining({ id: 'user', content: [{ type: 'text', text: 'pending request' }] }) }),
    ]) })
    expect(result.current.thread.composer).toBe(composer)
    expect(composer.getState().text).toBe('unsent draft')
    expect(stream).not.toHaveBeenCalled()
    expect(agent.abortRun).not.toHaveBeenCalled()
  })

  it.each([['short', ['old']], ['replacement', ['new']], ['empty', []]])(
    'keeps synchronous message subscribers consistent during %s imports', async (_name, ids) => {
      const repository = (values: string[]) => ExportedMessageRepository.fromArray(values.map((id) => ({ id, role: 'assistant' as const, content: id })))
      const agent = { threadId: THREAD, abortRun: vi.fn(), stream: vi.fn(async function* () {}) }
      const history = { load: async () => repository(['old', 'user', 'reply']), append: async () => undefined }
      const { result } = renderHook(() => useLinxConversationRuntime({ agent, adapters: { history } }))
      await waitFor(() => expect(result.current.thread.getState().messages).toHaveLength(3))
      const binding = (result.current.thread as unknown as { __internal_threadBinding: {
        getState: () => { messages: readonly { id: string }[]; getMessageById: (id: string) => unknown }
        subscribe: (listener: () => void) => () => void
      } }).__internal_threadBinding
      const snapshots: string[][] = []
      const missing: string[] = []
      const unsubscribe = binding.subscribe(() => {
        const core = binding.getState()
        const ids = core.messages.map((message) => message.id)
        missing.push(...ids.filter((id) => !core.getMessageById(id)))
        snapshots.push(ids)
      })
      try {
        act(() => result.current.importHistory(repository(ids as string[])))
        expect(result.current.thread.getState().messages.map((message) => message.id)).toEqual(ids)
        expect(snapshots.length).toBeGreaterThan(0)
        expect(missing).toEqual([])
        expect(agent.stream).not.toHaveBeenCalled()
      } finally { unsubscribe() }
    },
  )

  it('preserves only locally appended unsaved messages during host history replacement', async () => {
    const agent = { threadId: THREAD, abortRun: vi.fn(), stream: vi.fn(async function* () {}) }
    const history = { load: async () => ExportedMessageRepository.fromArray([{ id: 'cached-old', role: 'assistant', content: 'stale cache' }]), append: async () => undefined }
    const { result } = renderHook(() => useLinxConversationRuntime({ agent, adapters: { history } }))
    await waitFor(() => expect(result.current.thread.getState().messages).toHaveLength(1))
    await act(async () => { result.current.thread.append({ role: 'user', content: [{ type: 'text', text: 'not yet saved' }], startRun: false }) })
    const localId = result.current.thread.getState().messages[1].id
    const fresh = ExportedMessageRepository.fromArray([{ id: 'saved', role: 'assistant', content: 'authoritative' }])
    act(() => result.current.importHistory(fresh, { preserveLocal: true }))
    expect(result.current.thread.getState().messages.map((message) => message.id)).toEqual(['saved', localId])
    expect(result.current.thread.export().messages.find((entry) => entry.message.id === localId)?.parentId).toBe('saved')
    expect(agent.stream).not.toHaveBeenCalled()
  })

  it('retires a local message only when its exact saved identity appears', async () => {
    const identity = { savedId: undefined as string | undefined }
    const agent = { threadId: THREAD, abortRun: vi.fn(), stream: vi.fn(async function* () {}), resolveHistoryMessageId: (id: string) => identity.savedId ?? id }
    const { result } = renderHook(() => useLinxConversationRuntime({ agent }))
    await act(async () => { result.current.thread.append({ role: 'user', content: [{ type: 'text', text: 'pending' }], startRun: false }) })
    const localId = result.current.thread.getState().messages[0].id
    act(() => result.current.importHistory({ messages: [] }, { preserveLocal: true }))
    expect(result.current.thread.getState().messages.map((message) => message.id)).toEqual([localId])
    identity.savedId = 'https://alice.example/saved-user'
    act(() => result.current.importHistory(ExportedMessageRepository.fromArray([{ id: identity.savedId, role: 'user', content: 'pending' }]), { preserveLocal: true }))
    expect(result.current.thread.getState().messages.map((message) => message.id)).toEqual([identity.savedId])
    act(() => result.current.importHistory({ messages: [] }, { preserveLocal: true }))
    expect(result.current.thread.getState().messages).toEqual([])
    expect(agent.stream).not.toHaveBeenCalled()
  })

  it('keeps a completed but unsaved streamed turn without dispatching again', async () => {
    const stream = vi.fn(async function* (): AsyncGenerator<AgUiEvent> {
      yield { type: 'REASONING_MESSAGE_CONTENT', messageId: 'reasoning', delta: 'thinking' }
      yield { type: 'TEXT_MESSAGE_START', messageId: 'https://alice.example/unsaved-reply', role: 'assistant' }
      yield { type: 'TEXT_MESSAGE_CONTENT', messageId: 'https://alice.example/unsaved-reply', delta: 'local answer' }
      yield { type: 'RUN_FINISHED', threadId: THREAD, runId: 'run' }
    })
    const agent = { threadId: THREAD, abortRun: vi.fn(), stream }
    const { result } = renderHook(() => useLinxConversationRuntime({ agent }))
    await act(async () => { result.current.thread.append('local request') })
    await waitFor(() => expect(result.current.thread.getState().isRunning).toBe(false))
    const before = result.current.thread.getState().messages
    act(() => result.current.importHistory({ messages: [] }, { preserveLocal: true }))
    expect(result.current.thread.getState().messages).toEqual(before)
    expect(before[1].id).toBe('https://alice.example/unsaved-reply')
    expect(stream).toHaveBeenCalledTimes(1)
    act(() => result.current.importHistory({ messages: [] }))
    expect(result.current.thread.getState().messages).toEqual([])
  })

})
