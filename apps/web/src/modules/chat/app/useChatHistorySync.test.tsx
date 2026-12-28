import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from '../store'
import {
  LINX_CHAT_NAV_STATE_KEY,
  navigateChatBack,
  readChatNavHistoryState,
  resolveChatNavLevel,
  useChatHistorySync,
} from './useChatHistorySync'

describe('useChatHistorySync', () => {
  let pushStateSpy: ReturnType<typeof vi.spyOn>
  let replaceStateSpy: ReturnType<typeof vi.spyOn>
  let backSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    window.sessionStorage.clear()
    window.history.replaceState({ __TSR_index: 2, key: 'tsr-key-1', custom: 'keep-me' }, '', '/chat?foo=bar')

    useChatStore.setState({
      selectedChatId: null,
      selectedThreadId: null,
      lastThreadByChat: {},
      compactListRequested: false,
      messageAnchorId: null,
      activeBranchByParent: {},
    })

    pushStateSpy = vi.spyOn(window.history, 'pushState')
    replaceStateSpy = vi.spyOn(window.history, 'replaceState')
    backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => undefined)
  })

  afterEach(() => {
    pushStateSpy.mockRestore()
    replaceStateSpy.mockRestore()
    backSpy.mockRestore()
  })

  it('computes navigation levels correctly', () => {
    expect(resolveChatNavLevel({ selectedChatId: null, selectedThreadId: null, isMultiSessionWorker: false })).toBe(1)
    expect(resolveChatNavLevel({ selectedChatId: null, selectedThreadId: 't1', isMultiSessionWorker: true })).toBe(1)
    expect(resolveChatNavLevel({ selectedChatId: 'w1', selectedThreadId: null, isMultiSessionWorker: true })).toBe(2)
    expect(resolveChatNavLevel({ selectedChatId: 'w1', selectedThreadId: 'hs_1', isMultiSessionWorker: true })).toBe(3)
    expect(resolveChatNavLevel({ selectedChatId: 'c1', selectedThreadId: null, isMultiSessionWorker: false })).toBe(3)
    expect(resolveChatNavLevel({ selectedChatId: 'c1', selectedThreadId: 't1', isMultiSessionWorker: false })).toBe(3)
  })

  it('syncs 1 -> 2 -> 3 -> popstate -> 2 -> popstate -> 1 without duplicate pushes', () => {
    const initialHref = window.location.href

    const { rerender } = renderHook(
      ({ isCompact, isMultiSessionWorker }: { isCompact: boolean; isMultiSessionWorker: boolean }) => {
        const selectedChatId = useChatStore((state) => state.selectedChatId)
        const selectedThreadId = useChatStore((state) => state.selectedThreadId)
        useChatHistorySync({
          isCompact,
          selectedChatId,
          selectedThreadId,
          isMultiSessionWorker,
        })
      },
      { initialProps: { isCompact: true, isMultiSessionWorker: false } },
    )

    // Level 1 on mount: no pushState.
    expect(pushStateSpy).not.toHaveBeenCalled()
    expect(readChatNavHistoryState(window.history.state)).toBeNull()

    // 1 -> 2: enter multi-session worker chat.
    act(() => {
      useChatStore.getState().selectChat('hch_worker', { resetThread: true })
    })
    rerender({ isCompact: true, isMultiSessionWorker: true })

    expect(pushStateSpy).toHaveBeenCalledTimes(1)
    const level2State = window.history.state as Record<string, unknown>
    expect(level2State).toEqual({
      __TSR_index: 2,
      key: 'tsr-key-1',
      custom: 'keep-me',
      [LINX_CHAT_NAV_STATE_KEY]: { chatId: 'hch_worker', threadId: null },
    })
    expect(window.location.href).toBe(initialHref)

    // 2 -> 3: enter specific session thread.
    act(() => {
      useChatStore.getState().selectThread('hs_1')
    })

    expect(pushStateSpy).toHaveBeenCalledTimes(2)
    const level3State = window.history.state as Record<string, unknown>
    expect(level3State).toEqual({
      __TSR_index: 2,
      key: 'tsr-key-1',
      custom: 'keep-me',
      [LINX_CHAT_NAV_STATE_KEY]: { chatId: 'hch_worker', threadId: 'hs_1' },
    })
    expect(window.location.href).toBe(initialHref)

    // Simulate popstate from Level 3 -> Level 2.
    act(() => {
      window.history.replaceState(level2State, '', initialHref)
      window.dispatchEvent(new PopStateEvent('popstate', { state: level2State }))
    })

    expect(useChatStore.getState().selectedChatId).toBe('hch_worker')
    expect(useChatStore.getState().selectedThreadId).toBeNull()
    expect(pushStateSpy).toHaveBeenCalledTimes(2)
    expect(backSpy).not.toHaveBeenCalled()

    // Simulate popstate from Level 2 -> Level 1 (no __linxChatNav).
    const level1State = { __TSR_index: 2, key: 'tsr-key-1', custom: 'keep-me' }
    act(() => {
      window.history.replaceState(level1State, '', initialHref)
      window.dispatchEvent(new PopStateEvent('popstate', { state: level1State }))
    })

    expect(useChatStore.getState().selectedChatId).toBeNull()
    expect(useChatStore.getState().selectedThreadId).toBeNull()
    expect(pushStateSpy).toHaveBeenCalledTimes(2)
    expect(backSpy).not.toHaveBeenCalled()
    expect(window.location.href).toBe(initialHref)
  })

  it('syncs direct 1 -> 3 -> popstate -> 1 for regular chats', () => {
    const baseState = { __TSR_index: 5, key: 'tsr-regular', extra: { nested: true } }
    window.history.replaceState(baseState, '', '/chat')
    pushStateSpy.mockClear()
    replaceStateSpy.mockClear()

    renderHook(() => {
      const selectedChatId = useChatStore((state) => state.selectedChatId)
      const selectedThreadId = useChatStore((state) => state.selectedThreadId)
      useChatHistorySync({
        isCompact: true,
        selectedChatId,
        selectedThreadId,
        isMultiSessionWorker: false,
      })
    })

    const initialHref = window.location.href

    // 1 -> 3 directly.
    act(() => {
      useChatStore.getState().selectChat('chat-1')
    })

    expect(pushStateSpy).toHaveBeenCalledTimes(1)
    expect(window.history.state).toEqual({
      ...baseState,
      [LINX_CHAT_NAV_STATE_KEY]: { chatId: 'chat-1', threadId: null },
    })
    expect(window.location.href).toBe(initialHref)

    // Thread hydration at the same level replaces state instead of pushing a duplicate entry.
    act(() => {
      useChatStore.getState().selectThread('thread-1')
    })

    expect(pushStateSpy).toHaveBeenCalledTimes(1)
    expect(replaceStateSpy).toHaveBeenCalledTimes(1)
    expect(window.history.state).toEqual({
      ...baseState,
      [LINX_CHAT_NAV_STATE_KEY]: { chatId: 'chat-1', threadId: 'thread-1' },
    })

    // popstate -> Level 1 clears selectedChatId without pushing.
    act(() => {
      window.history.replaceState(baseState, '', initialHref)
      window.dispatchEvent(new PopStateEvent('popstate', { state: baseState }))
    })

    expect(useChatStore.getState().selectedChatId).toBeNull()
    expect(useChatStore.getState().selectedThreadId).toBeNull()
    expect(pushStateSpy).toHaveBeenCalledTimes(1)
    expect(backSpy).not.toHaveBeenCalled()
  })

  it('preserves TanStack Router history.state keys and location href on push', () => {
    const tsrState = { __TSR_index: 9, key: 'abc-123', __TSR_key: 'route-key' }
    window.history.replaceState(tsrState, '', '/chat?tab=all#top')
    pushStateSpy.mockClear()

    renderHook(() => {
      const selectedChatId = useChatStore((state) => state.selectedChatId)
      const selectedThreadId = useChatStore((state) => state.selectedThreadId)
      useChatHistorySync({
        isCompact: true,
        selectedChatId,
        selectedThreadId,
        isMultiSessionWorker: false,
      })
    })

    const expectedHref = window.location.href

    act(() => {
      useChatStore.getState().selectChat('chat-tsr')
    })

    expect(pushStateSpy).toHaveBeenCalledWith(
      {
        __TSR_index: 9,
        key: 'abc-123',
        __TSR_key: 'route-key',
        [LINX_CHAT_NAV_STATE_KEY]: { chatId: 'chat-tsr', threadId: null },
      },
      '',
      expectedHref,
    )
    expect(window.location.href).toBe(expectedHref)
  })

  it('avoids push/pop loops on redundant popstate and handles forward popstate cleanly', () => {
    const { rerender } = renderHook(
      ({ isMultiSessionWorker }: { isMultiSessionWorker: boolean }) => {
        const selectedChatId = useChatStore((state) => state.selectedChatId)
        const selectedThreadId = useChatStore((state) => state.selectedThreadId)
        useChatHistorySync({
          isCompact: true,
          selectedChatId,
          selectedThreadId,
          isMultiSessionWorker,
        })
      },
      { initialProps: { isMultiSessionWorker: true } },
    )

    // Redundant Level 1 popstate at Level 1.
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: { __TSR_index: 2, key: 'tsr-key-1' } }))
    })
    expect(pushStateSpy).not.toHaveBeenCalled()
    expect(backSpy).not.toHaveBeenCalled()

    // Forward popstate: 1 -> 2 -> 3 without re-pushing.
    act(() => {
      const s2 = { __TSR_index: 2, key: 'tsr-key-1', [LINX_CHAT_NAV_STATE_KEY]: { chatId: 'w1', threadId: null } }
      window.history.replaceState(s2, '', window.location.href)
      window.dispatchEvent(new PopStateEvent('popstate', { state: s2 }))
    })
    expect(useChatStore.getState().selectedChatId).toBe('w1')
    expect(useChatStore.getState().selectedThreadId).toBeNull()
    expect(pushStateSpy).not.toHaveBeenCalled()

    act(() => {
      const s3 = { __TSR_index: 2, key: 'tsr-key-1', [LINX_CHAT_NAV_STATE_KEY]: { chatId: 'w1', threadId: 'hs_9' } }
      window.history.replaceState(s3, '', window.location.href)
      window.dispatchEvent(new PopStateEvent('popstate', { state: s3 }))
    })
    expect(useChatStore.getState().selectedChatId).toBe('w1')
    expect(useChatStore.getState().selectedThreadId).toBe('hs_9')
    expect(pushStateSpy).not.toHaveBeenCalled()

    // Same-state redundant popstate at Level 3.
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
    })
    expect(pushStateSpy).not.toHaveBeenCalled()
    expect(backSpy).not.toHaveBeenCalled()

    // Re-rendering without level change still does not push.
    rerender({ isMultiSessionWorker: true })
    expect(pushStateSpy).not.toHaveBeenCalled()
  })

  it('handles async isMultiSessionWorker resolution without pushing a duplicate entry', () => {
    const { rerender } = renderHook(
      ({ isMultiSessionWorker }: { isMultiSessionWorker: boolean }) => {
        const selectedChatId = useChatStore((state) => state.selectedChatId)
        const selectedThreadId = useChatStore((state) => state.selectedThreadId)
        useChatHistorySync({
          isCompact: true,
          selectedChatId,
          selectedThreadId,
          isMultiSessionWorker,
        })
      },
      { initialProps: { isMultiSessionWorker: false } },
    )

    // Enter worker chat before threads resolve isMultiSessionWorker=true.
    act(() => {
      useChatStore.getState().selectChat('hch_async', { resetThread: true })
    })
    expect(pushStateSpy).toHaveBeenCalledTimes(1)

    // Threads resolve -> isMultiSessionWorker flips true (level adjusts 3 -> 2 internally).
    rerender({ isMultiSessionWorker: true })
    expect(pushStateSpy).toHaveBeenCalledTimes(1)
    expect(readChatNavHistoryState(window.history.state)).toEqual({ chatId: 'hch_async', threadId: null })

    // Now entering a thread pushes Level 3 cleanly.
    act(() => {
      useChatStore.getState().selectThread('hs_async_1')
    })
    expect(pushStateSpy).toHaveBeenCalledTimes(2)
    expect(readChatNavHistoryState(window.history.state)).toEqual({ chatId: 'hch_async', threadId: 'hs_async_1' })
  })

  it('is a complete no-op on desktop (non-compact)', () => {
    renderHook(() => {
      const selectedChatId = useChatStore((state) => state.selectedChatId)
      const selectedThreadId = useChatStore((state) => state.selectedThreadId)
      useChatHistorySync({
        isCompact: false,
        selectedChatId,
        selectedThreadId,
        isMultiSessionWorker: true,
      })
    })

    act(() => {
      useChatStore.getState().selectChat('hch_worker', { resetThread: true })
      useChatStore.getState().selectThread('hs_1')
    })

    expect(pushStateSpy).not.toHaveBeenCalled()
    expect(replaceStateSpy).not.toHaveBeenCalled()

    // popstate is completely ignored on desktop.
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: { __TSR_index: 2 } }))
    })

    expect(useChatStore.getState().selectedChatId).toBe('hch_worker')
    expect(useChatStore.getState().selectedThreadId).toBe('hs_1')
  })

  it('navigateChatBack calls history.back() on pushed compact state and falls back directly otherwise', () => {
    const selectChat = vi.fn()
    const selectThread = vi.fn()

    // No pushed __linxChatNav state -> fallback directly.
    window.history.replaceState({ __TSR_index: 2 }, '', '/chat')
    expect(navigateChatBack({ isCompact: true, backToSessionList: true, selectChat, selectThread })).toBe(false)
    expect(backSpy).not.toHaveBeenCalled()
    expect(selectThread).toHaveBeenCalledWith(null)
    expect(selectChat).not.toHaveBeenCalled()

    selectThread.mockClear()
    expect(navigateChatBack({ isCompact: true, backToSessionList: false, selectChat, selectThread })).toBe(false)
    expect(backSpy).not.toHaveBeenCalled()
    expect(selectChat).toHaveBeenCalledWith(null)

    // Pushed __linxChatNav state on compact -> delegates to window.history.back().
    selectChat.mockClear()
    selectThread.mockClear()
    window.history.replaceState(
      { __TSR_index: 2, [LINX_CHAT_NAV_STATE_KEY]: { chatId: 'hch_worker', threadId: 'hs_1' } },
      '',
      '/chat',
    )
    expect(navigateChatBack({ isCompact: true, backToSessionList: true, selectChat, selectThread })).toBe(true)
    expect(backSpy).toHaveBeenCalledTimes(1)
    expect(selectThread).not.toHaveBeenCalled()
    expect(selectChat).not.toHaveBeenCalled()

    // Desktop with __linxChatNav still clears directly without touching history.
    backSpy.mockClear()
    expect(navigateChatBack({ isCompact: false, backToSessionList: true, selectChat, selectThread })).toBe(false)
    expect(backSpy).not.toHaveBeenCalled()
    expect(selectThread).toHaveBeenCalledWith(null)
  })
})
