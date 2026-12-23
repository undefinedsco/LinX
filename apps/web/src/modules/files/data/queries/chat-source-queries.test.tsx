import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ refetch: vi.fn(async () => undefined) }))

vi.mock('@/modules/chat/collections', () => ({
  useChatInit: () => undefined,
  useChatList: () => ({ data: [] }),
  // Like the real hook: a new `refetch` on every render.
  useMessageIndex: () => ({ data: [], refetch: () => mocks.refetch() }),
  useMessageList: () => ({ data: [] }),
  useThreadList: () => ({ data: [] }),
}))
vi.mock('@/modules/chat/store', () => ({ useChatStore: () => null }))

import { useFilesCitingWork } from './chat-source-queries'

const note = 'https://pod.example/notes/meeting-notes.md'

describe('useFilesCitingWork', () => {
  let now = Date.parse('2026-12-23T00:00:00Z')

  beforeEach(() => {
    vi.useFakeTimers()
    // Past the previous test's read window.
    now += 60_000
    vi.setSystemTime(now)
    mocks.refetch.mockClear()
  })
  afterEach(() => { vi.useRealTimers() })

  it('reads again when the card is reopened right after a question was sent', () => {
    const first = renderHook(() => useFilesCitingWork(note, true))
    expect(mocks.refetch).toHaveBeenCalledTimes(1)
    first.unmount()

    act(() => { vi.advanceTimersByTime(900) })
    const second = renderHook(() => useFilesCitingWork(note, true))
    expect(mocks.refetch).toHaveBeenCalledTimes(1)
    second.rerender()
    act(() => { vi.advanceTimersByTime(3_000) })
    expect(mocks.refetch).toHaveBeenCalledTimes(2)
    act(() => { vi.advanceTimersByTime(30_000) })
    expect(mocks.refetch).toHaveBeenCalledTimes(2)
  })

  it('does not read after the card is closed', () => {
    const view = renderHook(() => useFilesCitingWork(note, true))
    view.unmount()
    act(() => { vi.advanceTimersByTime(30_000) })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)
  })
})
