import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AssistantRuntimeProvider, useLocalRuntime } from '@assistant-ui/react'
import { loadChatDraft, saveChatDraft } from '../../draft-store'
import type { HostDraftIdentity } from './host-draft-scope'
import { webcrypto } from 'node:crypto'
import type { PendingComposerDraft } from '../../domain/conversation-workbench'

vi.mock('../../store', () => ({
  useChatStore: (select: (state: unknown) => unknown) => select({
    messageAnchorId: null,
    clearMessageAnchor: () => undefined,
    requestExecutionConditions: () => undefined,
  }),
}))
vi.mock('./cards/TailDecisions', () => ({ TailDecisions: () => null }))
vi.mock('./ui/Messages', () => ({ UserMessage: () => null, AssistantMessage: () => null, SystemMessage: () => null }))
vi.mock('../../collections', () => ({ useThreadList: () => ({ data: [] }), LINX_DEFAULT_SECRETARY: { chatId: 'linx-chat' } }))

import { ConversationThread } from './ConversationThread'

const runSpy = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }))

function Harness({
  draftAccountScope = 'acct',
  chatId = 'chat-1',
  threadId = 'thread-1',
  pendingComposerDraft = null,
  onComposerDraftApplied = () => undefined,
  sendDisabled = false,
  hostDraftIdentity,
}: {
  draftAccountScope?: string
  chatId?: string
  threadId?: string
  pendingComposerDraft?: PendingComposerDraft | null
  onComposerDraftApplied?: (draft: PendingComposerDraft) => void
  sendDisabled?: boolean
  hostDraftIdentity?: HostDraftIdentity
}) {
  const runtime = useLocalRuntime({ run: runSpy })
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ConversationThread
        hostDraftIdentity={hostDraftIdentity}
        chatId={chatId}
        threadId={threadId}
        draftAccountScope={draftAccountScope}
        sendDisabled={sendDisabled}
        pendingComposerDraft={pendingComposerDraft}
        onComposerDraftApplied={onComposerDraftApplied}
      />
    </AssistantRuntimeProvider>
  )
}

const scope = { accountScope: 'acct', chatId: 'chat-1', threadId: 'thread-1' }

function composer(): HTMLTextAreaElement {
  return screen.getByLabelText('消息') as HTMLTextAreaElement
}

describe('ConversationThread local draft', () => {
  beforeEach(() => {
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
    Element.prototype.scrollTo ??= (() => undefined) as never
    Element.prototype.scrollIntoView ??= (() => undefined) as never
    window.localStorage.clear()
    runSpy.mockClear()
  })

  it('preserves canonical old drafts and does not expose them to another host identity', async () => {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
    const identity = { podBaseUrl: 'https://pod.example', deviceId: 'device', harnessId: 'codex', nativeSessionId: 'native', sessionKey: 'hs_b620e8fd0e6d2051a26e' }
    const thread = identity.sessionKey
    saveChatDraft({ accountScope: 'acct', chatId: 'chat-1', threadId: thread }, '旧宿主草稿')
    const first = render(<Harness threadId={thread} hostDraftIdentity={identity} />)
    await waitFor(() => expect(composer().value).toBe('旧宿主草稿'))
    first.rerender(<Harness threadId={thread} hostDraftIdentity={{ ...identity, harnessId: 'other' }} />)
    await waitFor(() => expect(composer().value).toBe(''))
    expect(screen.getByText('存在身份无法确认的旧草稿，请在原设备查看。')).toBeTruthy()
    expect(loadChatDraft({ accountScope: 'acct', chatId: 'chat-1', threadId: thread })).toBe('旧宿主草稿')
    first.rerender(<Harness threadId={thread} hostDraftIdentity={identity} />)
    await waitFor(() => expect(composer().value).toBe('旧宿主草稿'))
  })

  it('clears in-memory input when two incomplete host identities change', async () => {
    const identity = { podBaseUrl: 'https://pod.example', deviceId: null, harnessId: null, nativeSessionId: null, sessionKey: 'a' }
    const mounted = render(<Harness hostDraftIdentity={identity} />)
    await waitFor(() => expect(composer().disabled).toBe(false))
    fireEvent.change(composer(), { target: { value: '仅属于会话 A' } })
    mounted.rerender(<Harness hostDraftIdentity={{ ...identity, sessionKey: 'b' }} />)
    await waitFor(() => expect(composer().value).toBe(''))
  })

  it('restores an unsent plain-text draft after leaving to the chat list and reopening', async () => {
    const first = render(<Harness />)
    fireEvent.change(composer(), { target: { value: '未发送的本地草稿' } })
    await waitFor(() => expect(loadChatDraft(scope)).toBe('未发送的本地草稿'))
    expect(runSpy).not.toHaveBeenCalled()
    first.unmount()

    render(<Harness />)
    await waitFor(() => expect(composer().value).toBe('未发送的本地草稿'))
    expect(runSpy).not.toHaveBeenCalled()
  })

  it('keeps account, chat and thread drafts isolated', async () => {
    saveChatDraft(scope, '当前线程草稿')
    saveChatDraft({ accountScope: 'acct', chatId: 'chat-1', threadId: 'thread-2' }, '另一线程草稿')
    saveChatDraft({ accountScope: 'other-acct', chatId: 'chat-1', threadId: 'thread-1' }, '其他账号草稿')

    const first = render(<Harness />)
    await waitFor(() => expect(composer().value).toBe('当前线程草稿'))
    first.unmount()

    const otherThread = render(<Harness threadId="thread-3" />)
    await waitFor(() => expect(composer().value).toBe(''))
    otherThread.unmount()

    const otherAccount = render(<Harness draftAccountScope="other-acct" />)
    await waitFor(() => expect(composer().value).toBe('其他账号草稿'))
    otherAccount.unmount()

    render(<Harness chatId="chat-2" />)
    await waitFor(() => expect(composer().value).toBe(''))
  })

  it('does not resurrect an explicitly cleared draft', async () => {
    const first = render(<Harness />)
    fireEvent.change(composer(), { target: { value: '先写一点' } })
    await waitFor(() => expect(loadChatDraft(scope)).toBe('先写一点'))

    fireEvent.change(composer(), { target: { value: '' } })
    await waitFor(() => expect(loadChatDraft(scope)).toBe(''))
    first.unmount()

    render(<Harness />)
    await waitFor(() => expect(composer().value).toBe(''))
    expect(loadChatDraft(scope)).toBe('')
  })

  it('lets a pending composer handoff win over an older saved draft', async () => {
    saveChatDraft(scope, '更旧的本地草稿')
    const onApplied = vi.fn()
    const pending: PendingComposerDraft = {
      text: '从欢迎页交来的草稿',
      attempt: 0,
      chatId: 'chat-1',
      scopeKey: 'acct',
    }

    render(<Harness pendingComposerDraft={pending} onComposerDraftApplied={onApplied} />)

    await waitFor(() => expect(composer().value).toBe('从欢迎页交来的草稿'))
    expect(onApplied).toHaveBeenCalledWith(pending)
    expect(composer().value).not.toBe('更旧的本地草稿')
    expect(runSpy).not.toHaveBeenCalled()
  })

  it('keeps existing same-thread draft and sends a pending handoff that asked to auto-send once', async () => {
    saveChatDraft(scope, '已有草稿')
    const onApplied = vi.fn()
    const pending: PendingComposerDraft = {
      text: '从欢迎页交来的草稿',
      attempt: 0,
      chatId: 'chat-1',
      scopeKey: 'acct',
      autoSend: true,
    }

    render(<Harness pendingComposerDraft={pending} onComposerDraftApplied={onApplied} />)

    await waitFor(() => expect(runSpy).toHaveBeenCalledTimes(1))
    expect(onApplied).toHaveBeenCalledWith(pending)
    expect(loadChatDraft(scope)).toBe('已有草稿')
  })

  it('keeps text and skips sending when a pending auto-send arrives while sending is disabled', async () => {
    const onApplied = vi.fn()
    const pending: PendingComposerDraft = {
      text: '发送被禁用时的欢迎页草稿',
      attempt: 0,
      chatId: 'chat-1',
      scopeKey: 'acct',
      autoSend: true,
    }

    render(<Harness pendingComposerDraft={pending} onComposerDraftApplied={onApplied} sendDisabled />)

    await waitFor(() => expect(composer().value).toBe('发送被禁用时的欢迎页草稿'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(composer().value).toBe('发送被禁用时的欢迎页草稿')
    expect(onApplied).toHaveBeenCalledTimes(1)
    expect(onApplied).toHaveBeenCalledWith(pending)
    expect(runSpy).not.toHaveBeenCalled()
    expect(loadChatDraft(scope)).toBe('')
  })

  it('does not resend or resurrect the user text when the model fails', async () => {
    runSpy.mockRejectedValueOnce(new Error('model failed'))
    render(<Harness />)
    fireEvent.change(composer(), { target: { value: '模型会失败的消息' } })
    await waitFor(() => expect(loadChatDraft(scope)).toBe('模型会失败的消息'))

    fireEvent.click(screen.getByLabelText('发送'))

    await waitFor(() => expect(runSpy).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(composer().value).toBe(''))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(runSpy).toHaveBeenCalledTimes(1)
    expect(composer().value).toBe('')
    expect(loadChatDraft(scope)).toBe('')
  })

  it('clears the saved draft when the composer is cleared by sending', async () => {
    render(<Harness />)
    fireEvent.change(composer(), { target: { value: '要发送的内容' } })
    await waitFor(() => expect(loadChatDraft(scope)).toBe('要发送的内容'))

    fireEvent.click(screen.getByLabelText('发送'))

    await waitFor(() => expect(runSpy).toHaveBeenCalled())
    await waitFor(() => expect(composer().value).toBe(''))
    await waitFor(() => expect(loadChatDraft(scope)).toBe(''))
  })
})
