import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  notifyUserMessagePersisted,
  resetUserMessagePersistedStateForTest,
} from '@/modules/chat/data/message-sync-events'

import {
  resetFilesCitingWorkRefetchStateForTest,
  useFilesCitingWork,
} from './chat-source-queries'

const mocks = vi.hoisted(() => ({
  refetch: vi.fn<() => Promise<unknown>>(),
  messages: [] as Array<{
    id?: string
    chat?: string
    thread?: string
    richContent?: string
    createdAt?: string
  }>,
  chats: [] as Array<{ id: string; title?: string }>,
  freshRefetchClosurePerRender: false,
}))

vi.mock('@/modules/chat/collections', () => ({
  useChatInit: vi.fn(),
  useChatList: () => ({ data: mocks.chats }),
  useThreadList: () => ({ data: [] }),
  useMessageList: () => ({ data: [] }),
  useMessageIndex: () => ({
    data: mocks.messages,
    refetch: mocks.freshRefetchClosurePerRender
      ? () => mocks.refetch()
      : mocks.refetch,
  }),
}))

vi.mock('@/modules/chat/store', () => ({
  useChatStore: () => null,
}))

const NOTE_URI = 'https://pod.example/alice/notes/meeting-notes.md'

describe('useFilesCitingWork', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-23T12:00:00.000Z'))
    vi.clearAllMocks()
    resetFilesCitingWorkRefetchStateForTest()
    resetUserMessagePersistedStateForTest()
    mocks.refetch.mockResolvedValue([])
    mocks.messages = []
    mocks.chats = [{ id: 'chat/__secretary__/index.ttl#this', title: 'LinX 主理人' }]
    mocks.freshRefetchClosurePerRender = false
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('schedules a deferred refetch instead of dropping it when reopened within 3 seconds', async () => {
    const first = renderHook(
      ({ enabled }) => useFilesCitingWork(NOTE_URI, enabled),
      { initialProps: { enabled: true } },
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    // Close and reopen 1.2s later (faster than MESSAGE_REFETCH_MS = 3_000ms).
    first.rerender({ enabled: false })
    await act(async () => {
      vi.advanceTimersByTime(1_200)
    })
    first.rerender({ enabled: true })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    // Still before the remaining 1.8s elapses.
    await act(async () => {
      vi.advanceTimersByTime(1_799)
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    // Once the remaining window finishes, the deferred refetch runs.
    await act(async () => {
      vi.advanceTimersByTime(1)
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(2)
  })

  it('cancels a pending deferred refetch if the card closes before the timer fires', async () => {
    const { rerender } = renderHook(
      ({ enabled }) => useFilesCitingWork(NOTE_URI, enabled),
      { initialProps: { enabled: true } },
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    rerender({ enabled: false })
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    rerender({ enabled: true })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    rerender({ enabled: false })
    await act(async () => {
      vi.advanceTimersByTime(5_000)
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)
  })

  it('does not trigger redundant refetches when useMessageIndex returns a fresh refetch closure per render', async () => {
    mocks.freshRefetchClosurePerRender = true
    const { rerender } = renderHook(
      ({ enabled }) => useFilesCitingWork(NOTE_URI, enabled),
      { initialProps: { enabled: true } },
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    // Re-render after the throttle window with same enabled/uri should NOT re-run effect.
    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    rerender({ enabled: true })
    await act(async () => {
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)
  })

  it('refetches immediately when a user message finishes persisting while a card is open', async () => {
    const { rerender } = renderHook(
      ({ enabled }) => useFilesCitingWork(NOTE_URI, enabled),
      { initialProps: { enabled: true } },
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    // Reopen quickly (within 1s): deferred timer is pending, no immediate refetch yet.
    rerender({ enabled: false })
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    rerender({ enabled: true })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    // The in-flight Pod write finishes 200ms later: triggers immediate refetch and cancels timer.
    await act(async () => {
      vi.advanceTimersByTime(200)
      notifyUserMessagePersisted()
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(2)

    // Advancing past the old deferred timer must NOT double-refetch.
    await act(async () => {
      vi.advanceTimersByTime(5_000)
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(2)
  })

  it('bypasses the 3s throttle on the next card open when a user message was persisted while closed', async () => {
    const { rerender } = renderHook(
      ({ enabled }) => useFilesCitingWork(NOTE_URI, enabled),
      { initialProps: { enabled: true } },
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    // User leaves card, sends citing message in chat, and returns in 800ms.
    rerender({ enabled: false })
    await act(async () => {
      vi.advanceTimersByTime(500)
      notifyUserMessagePersisted()
      vi.advanceTimersByTime(300)
    })

    rerender({ enabled: true })
    await act(async () => {
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(2)
  })

  it('queues a follow-up refetch when a user message finishes persisting during an in-flight refetch', async () => {
    let resolveFirstRefetch!: () => void
    mocks.refetch
      .mockImplementationOnce(
        () => new Promise<void>((resolve) => { resolveFirstRefetch = resolve }),
      )
      .mockResolvedValueOnce([])

    renderHook(() => useFilesCitingWork(NOTE_URI, true))
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    // Message finishes persisting to Pod while the first refetch is still in flight.
    act(() => {
      notifyUserMessagePersisted()
    })
    // Still only 1 active refetch (does not overlap with in-flight query).
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    // Once the stale in-flight refetch resolves, a fresh follow-up refetch starts immediately.
    await act(async () => {
      resolveFirstRefetch()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(2)
  })

  it('resets throttle on a failed refetch without looping infinitely', async () => {
    mocks.refetch.mockRejectedValueOnce(new Error('network error')).mockResolvedValueOnce([])

    act(() => {
      notifyUserMessagePersisted()
    })

    const { rerender } = renderHook(
      ({ enabled }) => useFilesCitingWork(NOTE_URI, enabled),
      { initialProps: { enabled: true } },
    )
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    // Failed once and did NOT spin in an infinite retry loop.
    expect(mocks.refetch).toHaveBeenCalledTimes(1)

    // Reopening retries immediately because throttle was reset.
    rerender({ enabled: false })
    rerender({ enabled: true })
    await act(async () => {
      await Promise.resolve()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(2)
  })
})
