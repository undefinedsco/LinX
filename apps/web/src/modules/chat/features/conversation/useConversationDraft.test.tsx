import { StrictMode, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { loadChatDraft, saveChatDraft, type ChatDraftScope } from '../../draft-store'
import { useConversationDraft } from './useConversationDraft'

const scopeA: ChatDraftScope = { accountScope: 'acct-a', chatId: 'chat-1', threadId: 'thread-1' }
const scopeB: ChatDraftScope = { accountScope: 'acct-b', chatId: 'chat-1', threadId: 'thread-1' }
const scopeOtherThread: ChatDraftScope = { accountScope: 'acct-a', chatId: 'chat-1', threadId: 'thread-2' }

function renderDraft(initial: {
  scope: ChatDraftScope | null
  initialText?: string
  suspended?: boolean
}) {
  return renderHook(
    ({ scope, initialText = '', suspended = false }: typeof initial) => {
      const [text, setText] = useState(initialText)
      useConversationDraft({ scope, text, setText, suspended })
      return { text, setText }
    },
    { initialProps: initial },
  )
}

describe('useConversationDraft', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('restores a saved draft without overwriting it with the initial empty mount', async () => {
    saveChatDraft(scopeA, '旧草稿')

    const { result } = renderDraft({ scope: scopeA })

    await waitFor(() => expect(result.current.text).toBe('旧草稿'))
    expect(loadChatDraft(scopeA)).toBe('旧草稿')
  })

  it('does not read, write, or restore any draft for an empty scope', () => {
    saveChatDraft(scopeA, '已有草稿')
    const getItem = vi.spyOn(Storage.prototype, 'getItem')
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem')

    const view = renderDraft({ scope: null })
    expect(view.result.current.text).toBe('')
    act(() => view.result.current.setText('临时输入'))
    act(() => view.result.current.setText(''))

    expect(getItem).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    expect(removeItem).not.toHaveBeenCalled()

    getItem.mockRestore()
    setItem.mockRestore()
    removeItem.mockRestore()
    expect(loadChatDraft(scopeA)).toBe('已有草稿')
  })

  it('saves edits and keeps an explicit clear cleared across remounts', async () => {
    const first = renderDraft({ scope: scopeA })
    act(() => first.result.current.setText('未发送的草稿'))
    await waitFor(() => expect(loadChatDraft(scopeA)).toBe('未发送的草稿'))

    act(() => first.result.current.setText(''))
    await waitFor(() => expect(loadChatDraft(scopeA)).toBe(''))
    first.unmount()

    const second = renderDraft({ scope: scopeA })
    await waitFor(() => expect(second.result.current.text).toBe(''))
    expect(loadChatDraft(scopeA)).toBe('')
  })

  it('isolates accounts, chats and threads, and never overwrites active input', async () => {
    saveChatDraft(scopeA, 'A 草稿')
    saveChatDraft(scopeB, 'B 草稿')
    saveChatDraft(scopeOtherThread, '另一线程草稿')

    const first = renderDraft({ scope: scopeA })
    await waitFor(() => expect(first.result.current.text).toBe('A 草稿'))
    first.unmount()

    const second = renderDraft({ scope: scopeB })
    await waitFor(() => expect(second.result.current.text).toBe('B 草稿'))
    second.unmount()

    const empty = renderDraft({ scope: { accountScope: 'acct-a', chatId: 'chat-2', threadId: 'thread-1' } })
    await waitFor(() => expect(empty.result.current.text).toBe(''))
    empty.unmount()
    expect(loadChatDraft(scopeOtherThread)).toBe('另一线程草稿')

    const active = renderDraft({ scope: scopeOtherThread, initialText: '正在输入' })
    expect(active.result.current.text).toBe('正在输入')
    expect(loadChatDraft(scopeOtherThread)).toBe('另一线程草稿')
  })

  it('switches scope without leaking active text or overwriting either draft', async () => {
    saveChatDraft(scopeA, 'A 旧草稿')
    saveChatDraft(scopeB, 'B 草稿')
    const view = renderDraft({ scope: scopeA })
    await waitFor(() => expect(view.result.current.text).toBe('A 旧草稿'))

    act(() => view.result.current.setText('A 正在输入'))
    await waitFor(() => expect(loadChatDraft(scopeA)).toBe('A 正在输入'))

    view.rerender({ scope: scopeB })
    await waitFor(() => expect(view.result.current.text).toBe('B 草稿'))
    expect(loadChatDraft(scopeA)).toBe('A 正在输入')
    expect(loadChatDraft(scopeB)).toBe('B 草稿')

    view.rerender({ scope: { accountScope: 'acct-a', chatId: 'chat-2', threadId: 'thread-1' } })
    await waitFor(() => expect(view.result.current.text).toBe(''))
  })

  it('does not overwrite or persist a suspended pending handoff', async () => {
    saveChatDraft(scopeA, '旧草稿')
    const view = renderDraft({ scope: scopeA, initialText: '欢迎页交来的草稿', suspended: true })

    expect(view.result.current.text).toBe('欢迎页交来的草稿')
    expect(loadChatDraft(scopeA)).toBe('旧草稿')

    act(() => view.result.current.setText('欢迎页草稿更新'))
    expect(loadChatDraft(scopeA)).toBe('旧草稿')

    view.rerender({ scope: scopeA, initialText: '', suspended: false })
    await waitFor(() => expect(loadChatDraft(scopeA)).toBe('欢迎页草稿更新'))
    expect(view.result.current.text).toBe('欢迎页草稿更新')
  })

  it('clears memory text on logout without writing guest or leaking into the next login', async () => {
    saveChatDraft(scopeA, 'A 草稿')
    saveChatDraft(scopeB, 'B 草稿')
    const view = renderDraft({ scope: scopeA })
    await waitFor(() => expect(view.result.current.text).toBe('A 草稿'))

    act(() => view.result.current.setText('A 正在输入'))
    await waitFor(() => expect(loadChatDraft(scopeA)).toBe('A 正在输入'))

    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem')
    view.rerender({ scope: null })
    await waitFor(() => expect(view.result.current.text).toBe(''))
    act(() => view.result.current.setText('访客输入'))
    expect(setItem).not.toHaveBeenCalled()
    expect(removeItem).not.toHaveBeenCalled()
    expect(loadChatDraft(scopeA)).toBe('A 正在输入')
    setItem.mockRestore()
    removeItem.mockRestore()

    view.rerender({ scope: scopeB })
    await waitFor(() => expect(view.result.current.text).toBe('B 草稿'))
    expect(loadChatDraft(scopeA)).toBe('A 正在输入')
  })

  it('keeps new input on the first unauthenticated mount without writing storage', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const view = renderDraft({ scope: null, initialText: '访客首次输入' })
    expect(view.result.current.text).toBe('访客首次输入')
    act(() => view.result.current.setText('访客继续输入'))
    expect(view.result.current.text).toBe('访客继续输入')
    expect(setItem).not.toHaveBeenCalled()
    setItem.mockRestore()
  })

  it('does not clear a restored draft on StrictMode effect replay', async () => {
    saveChatDraft(scopeA, '严格模式草稿')
    const view = renderHook(
      ({ scope }: { scope: ChatDraftScope }) => {
        const [text, setText] = useState('')
        useConversationDraft({ scope, text, setText })
        return { text, setText }
      },
      { initialProps: { scope: scopeA }, wrapper: StrictMode },
    )

    await waitFor(() => expect(view.result.current.text).toBe('严格模式草稿'))
    expect(loadChatDraft(scopeA)).toBe('严格模式草稿')
  })

  it('keeps a newer draft saved by another tab when an old tab clears its stale value', async () => {
    saveChatDraft(scopeA, '旧草稿')
    const oldTab = renderDraft({ scope: scopeA })
    await waitFor(() => expect(oldTab.result.current.text).toBe('旧草稿'))

    const newTab = renderDraft({ scope: scopeA })
    await waitFor(() => expect(newTab.result.current.text).toBe('旧草稿'))
    act(() => newTab.result.current.setText('新标签页草稿'))
    await waitFor(() => expect(loadChatDraft(scopeA)).toBe('新标签页草稿'))

    act(() => oldTab.result.current.setText(''))
    await waitFor(() => expect(oldTab.result.current.text).toBe(''))
    expect(loadChatDraft(scopeA)).toBe('新标签页草稿')
  })
})
