import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  useLocalRuntime,
  type AppendMessage,
  type ThreadMessage,
} from '@assistant-ui/react'
import { ask, useAskLinx } from '@/lib/ask-linx'
import { useCardDialog } from '@/lib/card-dialog'
import { setComposerCitation, takeComposerCitation } from '../../domain/message-citation'

vi.mock('../../store', () => ({
  useChatStore: (select: (state: unknown) => unknown) => select({ messageAnchorId: null, clearMessageAnchor: () => undefined }),
}))
vi.mock('./cards/TailDecisions', () => ({ TailDecisions: () => null }))
vi.mock('./ui/Messages', () => ({ UserMessage: () => null, AssistantMessage: () => null, SystemMessage: () => null }))
vi.mock('../../collections', () => ({ useThreadList: () => ({ data: [] }), LINX_DEFAULT_SECRETARY: { chatId: 'linx-chat' } }))

import { ConversationThread } from './ConversationThread'

function Harness({ chatId }: { chatId: string }) {
  const runtime = useLocalRuntime({ run: async () => ({ content: [{ type: 'text', text: 'ok' }] }) })
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ConversationThread chatId={chatId} threadId="t" sendDisabled={false} pendingComposerDraft={null} onComposerDraftApplied={() => undefined} />
    </AssistantRuntimeProvider>
  )
}

describe('问 LinX into the composer', () => {
  afterEach(() => {
    useAskLinx.setState({ pending: null, listeners: 0 })
    useCardDialog.getState().close()
    setComposerCitation(null)
  })

  it('has no listener until the chat registers one, so callers can fall back', () => {
    expect(ask({ text: '关于这段' })).toBe(false)
    expect(useAskLinx.getState().pending).toBeNull()
  })

  it('puts the quoted prompt into the LinX composer, focused, with a citation chip, without sending', async () => {
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
    useAskLinx.getState().listen()
    render(<Harness chatId="linx-chat" />)
    const input = screen.getByLabelText('消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '先看看' } })
    act(() => {
      expect(ask({
        text: '关于「周报」第 2 页里的这段：\n> 本周完成\n\n',
        sourceUri: 'https://alice.example/files/weekly.pdf',
        locator: { page: 2 },
        title: '周报',
      })).toBe(true)
    })
    await waitFor(() => expect(input.value).toBe('先看看\n\n关于「周报」第 2 页里的这段：\n> 本周完成\n\n'))
    await waitFor(() => expect(document.activeElement).toBe(input))
    expect(useAskLinx.getState().pending).toBeNull()
    expect(screen.queryByTestId('composer-citation')).toHaveTextContent('周报')

    fireEvent.click(screen.getByTitle('打开引用的内容'))
    expect(useCardDialog.getState().request).toEqual({ uri: 'https://alice.example/files/weekly.pdf', locator: { page: 2 }, from: 'chat' })
    fireEvent.click(screen.getByLabelText('移除引用 周报'))
    expect(screen.queryByTestId('composer-citation')).toBeNull()
    expect(input.value).toContain('本周完成') // removing the chip keeps the words
  })

  it('keeps the citation chip when async history hydrates a prior user message, and clears it on send', async () => {
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
    Element.prototype.scrollTo ??= (() => undefined) as never
    useAskLinx.getState().listen()

    let setSnapshot!: (next: { isLoading: boolean; messages: ThreadMessage[] }) => void
    const onNew = vi.fn(async (message: AppendMessage) => {
      const userMessage: ThreadMessage = {
        id: 'sent-user-1',
        role: 'user',
        createdAt: new Date(),
        content: message.content.filter((part) => part.type === 'text'),
        attachments: [],
        metadata: { custom: {} },
      }
      setSnapshot({ isLoading: false, messages: [userMessage] })
    })

    function AsyncHistoryHarness() {
      const [snapshot, update] = useState<{ isLoading: boolean; messages: ThreadMessage[] }>({
        isLoading: false,
        messages: [],
      })
      setSnapshot = update
      const runtime = useExternalStoreRuntime({
        isLoading: snapshot.isLoading,
        messages: snapshot.messages,
        convertMessage: (message) => message,
        onNew,
      })
      return (
        <AssistantRuntimeProvider runtime={runtime}>
          <ConversationThread
            chatId="linx-chat"
            threadId="t"
            sendDisabled={false}
            isLoadingHistory={snapshot.isLoading}
            pendingComposerDraft={null}
            onComposerDraftApplied={() => undefined}
          />
        </AssistantRuntimeProvider>
      )
    }

    render(<AsyncHistoryHarness />)
    const input = screen.getByLabelText('消息') as HTMLTextAreaElement

    // Navigate from Files -> /chat before history load starts (messages=[], isLoading=false).
    act(() => {
      expect(ask({
        text: '请围绕这段推进：1. 移动端 PWA 验收',
        sourceUri: 'https://alice.example/files/product-blueprint.md',
        title: 'product-blueprint.md',
      })).toBe(true)
    })
    await waitFor(() => expect(screen.getByTestId('composer-citation')).toHaveTextContent('product-blueprint.md'))
    expect(input.value).toBe('请围绕这段推进：1. 移动端 PWA 验收')

    // Async history load starts (isLoading: false -> true).
    act(() => {
      setSnapshot({ isLoading: true, messages: [] })
    })
    expect(screen.getByTestId('composer-citation')).toHaveTextContent('product-blueprint.md')

    // History finishes loading and hydrates a prior user message in the same publish (isLoading: true -> false).
    const historicalUser: ThreadMessage = {
      id: 'hist-user-1',
      role: 'user',
      createdAt: new Date(),
      content: [{ type: 'text', text: '你好，请简短回复收到' }],
      attachments: [],
      metadata: { custom: {} },
    }
    act(() => {
      setSnapshot({ isLoading: false, messages: [historicalUser] })
    })
    expect(screen.getByTestId('composer-citation')).toHaveTextContent('product-blueprint.md')
    expect(input.value).toBe('请围绕这段推进：1. 移动端 PWA 验收')

    // Background Pod refresh updates messages while isLoading remains false.
    const refreshedUser: ThreadMessage = {
      id: 'hist-user-2',
      role: 'user',
      createdAt: new Date(),
      content: [{ type: 'text', text: '上一条刷新消息' }],
      attachments: [],
      metadata: { custom: {} },
    }
    act(() => {
      setSnapshot({ isLoading: false, messages: [historicalUser, refreshedUser] })
    })
    expect(screen.getByTestId('composer-citation')).toHaveTextContent('product-blueprint.md')
    expect(input.value).toBe('请围绕这段推进：1. 移动端 PWA 验收')

    // Actually sending clears the chip while keeping the pending citation payload for agent send().
    fireEvent.click(screen.getByLabelText('发送'))
    await waitFor(() => expect(onNew).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByTestId('composer-citation')).toBeNull())
    expect(takeComposerCitation()).toEqual({
      sourceUri: 'https://alice.example/files/product-blueprint.md',
      title: 'product-blueprint.md',
    })
  })

  it('leaves other chats alone', () => {
    useAskLinx.getState().listen()
    render(<Harness chatId="someone-else" />)
    act(() => { ask({ text: '关于这段' }) })
    expect((screen.getByLabelText('消息') as HTMLTextAreaElement).value).toBe('')
    expect(useAskLinx.getState().pending).not.toBeNull()
  })
})
