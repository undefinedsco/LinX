import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatConnectivity } from './useChatConnectivity'

const probeChatConnectivityMock = vi.fn()

vi.mock('../../domain/chat-connectivity', () => ({
  probeChatConnectivity: (...args: unknown[]) => probeChatConnectivityMock(...args),
}))

describe('useChatConnectivity', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const createOptions = () => ({
    podBaseUrl: 'https://id.undefineds.cn/alice/',
    sessionFetch: vi.fn() as unknown as typeof fetch,
    localFetch: {
      refreshThreadItems: vi.fn().mockResolvedValue(undefined),
    } as never,
    selectedThreadId: 'thread-1',
    setReconnectStatus: vi.fn(),
    refreshSurface: vi.fn().mockResolvedValue(undefined),
    refreshMessages: vi.fn().mockResolvedValue(undefined),
  })

  it('does not flash offline on a single transient probe failure when confirmation succeeds', async () => {
    probeChatConnectivityMock
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)

    const options = createOptions()
    const { result } = renderHook(() => useChatConnectivity(options))

    await act(async () => {
      await Promise.resolve()
    })

    expect(result.current.isOnline).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })

    expect(probeChatConnectivityMock).toHaveBeenCalledTimes(2)
    expect(result.current.isOnline).toBe(true)
  })

  it('marks offline after two consecutive probe failures and recovers cleanly', async () => {
    probeChatConnectivityMock
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)

    const options = createOptions()
    const { result } = renderHook(() => useChatConnectivity(options))

    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.isOnline).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(result.current.isOnline).toBe(false)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(result.current.isOnline).toBe(true)
    expect(options.refreshSurface).toHaveBeenCalledTimes(1)
  })

  it('marks offline immediately when the browser offline event fires and probe fails', async () => {
    probeChatConnectivityMock
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)

    const options = createOptions()
    const { result } = renderHook(() => useChatConnectivity(options))

    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.isOnline).toBe(true)

    await act(async () => {
      window.dispatchEvent(new Event('offline'))
      await Promise.resolve()
    })
    expect(result.current.isOnline).toBe(false)
  })

  it('does not fire an extra connectivity probe when switching threads in the same Pod', async () => {
    probeChatConnectivityMock.mockResolvedValue(true)

    const base = createOptions()
    const { rerender } = renderHook(
      ({ threadId }: { threadId: string }) => useChatConnectivity({ ...base, selectedThreadId: threadId }),
      { initialProps: { threadId: 'thread-1' } },
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(probeChatConnectivityMock).toHaveBeenCalledTimes(1)

    rerender({ threadId: 'thread-2' })
    rerender({ threadId: 'thread-3' })
    await act(async () => {
      await Promise.resolve()
    })
    expect(probeChatConnectivityMock).toHaveBeenCalledTimes(1)
  })
})
