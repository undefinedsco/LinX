import { describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useConversationPoll, useConversationUpdates, useLiveChatSync } from './useLiveChatSync'

function fakeAgent(knownIds: Set<string>, idle: Promise<void> = Promise.resolve()) {
  return { messageKnower: () => (id: string) => knownIds.has(id), whenIdle: () => idle }
}

describe('useLiveChatSync', () => {
  it('refreshes once when a row the surface has not seen shows up', async () => {
    const known = new Set(['a'])
    const agent = fakeAgent(known)
    const refresh = vi.fn(async () => { known.add('b') })
    const { rerender } = renderHook((props: { rows: Array<{ id: string }> }) => (
      useLiveChatSync({ agent, rows: props.rows, ready: true, refresh })
    ), { initialProps: { rows: [{ id: 'a' }] } })
    expect(refresh).not.toHaveBeenCalled()
    rerender({ rows: [{ id: 'a' }, { id: 'b' }] })
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    rerender({ rows: [{ id: 'a' }, { id: 'b' }] })
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('does not loop on rows that never become messages', async () => {
    const agent = fakeAgent(new Set())
    const refresh = vi.fn(async () => undefined)
    const { rerender } = renderHook((props: { rows: Array<{ id: string }> }) => (
      useLiveChatSync({ agent, rows: props.rows, ready: true, refresh })
    ), { initialProps: { rows: [{ id: 'tool-row' }] } })
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    rerender({ rows: [{ id: 'tool-row' }] })
    rerender({ rows: [{ id: 'tool-row' }, { id: 'tool-row' }] })
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('waits for the surface\'s own run before looking, and skips rows the run produced', async () => {
    const known = new Set<string>()
    let finish: () => void = () => undefined
    const agent = fakeAgent(known, new Promise<void>((resolve) => { finish = resolve }))
    const refresh = vi.fn(async () => undefined)
    renderHook(() => useLiveChatSync({ agent, rows: [{ id: 'mine' }], ready: true, refresh }))
    known.add('mine') // the run registered its message while it was streaming
    finish()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(refresh).not.toHaveBeenCalled()
  })

  it('stays quiet until the first load is done', () => {
    const refresh = vi.fn(async () => undefined)
    renderHook(() => useLiveChatSync({ agent: fakeAgent(new Set()), rows: [{ id: 'x' }], ready: false, refresh }))
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('useConversationUpdates', () => {
  it('keeps the pending command subscription when initial history finishes and waits for the current run', async () => {
    let notify!: () => void
    let finish!: () => void
    const agent = fakeAgent(new Set(), new Promise(resolve => { finish = resolve }))
    const stop = vi.fn()
    const conversation = { subscribe: vi.fn((listener: () => void) => { notify = listener; return stop }) }
    const refresh = vi.fn(async () => undefined)
    const { rerender, unmount } = renderHook((ready: boolean) => (
      useConversationUpdates(conversation, agent, refresh, ready)
    ), { initialProps: false })
    rerender(true)
    expect(conversation.subscribe).toHaveBeenCalledOnce()
    expect(stop).not.toHaveBeenCalled()
    notify()
    expect(refresh).not.toHaveBeenCalled()
    finish()
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
    unmount()
    expect(stop).toHaveBeenCalledOnce()
  })

  it('ignores an old conversation while its refresh is waiting for idle', async () => {
    let finish!: () => void
    const agent = fakeAgent(new Set(), new Promise(resolve => { finish = resolve }))
    const stop = vi.fn()
    const conversation = { subscribe: () => stop }
    const refresh = vi.fn(async () => undefined)
    const { unmount } = renderHook(() => useConversationUpdates(conversation, agent, refresh, true))
    unmount()
    finish()
    await agent.whenIdle()
    expect(refresh).not.toHaveBeenCalled()
    expect(stop).toHaveBeenCalledOnce()
  })
})

describe('useConversationPoll', () => {
  it('polls on interval while visible, pauses while hidden or streaming, and cleans up on unmount', async () => {
    vi.useFakeTimers()
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    let visibility: DocumentVisibilityState = 'visible'
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    })

    try {
      let finishRun: (() => void) | null = null
      let idlePromise: Promise<void> = Promise.resolve()
      const agent = { whenIdle: () => idlePromise }
      const onPoll = vi.fn(async () => undefined)
      const { unmount } = renderHook(() => useConversationPoll({
        agent,
        enabled: true,
        intervalMs: 3_000,
        onPoll,
      }))

      // First visible tick triggers a poll.
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
      expect(onPoll).toHaveBeenCalledTimes(1)

      // Hidden tab skips polling.
      visibility = 'hidden'
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
      expect(onPoll).toHaveBeenCalledTimes(1)

      // Visible again but agent is busy streaming: pauses until idle.
      visibility = 'visible'
      idlePromise = new Promise<void>((resolve) => { finishRun = resolve })
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
      expect(onPoll).toHaveBeenCalledTimes(1)
      await act(async () => {
        finishRun?.()
        await Promise.resolve()
      })
      expect(onPoll).toHaveBeenCalledTimes(2)

      // Unmount stops further polls.
      unmount()
      await act(async () => { await vi.advanceTimersByTimeAsync(9_000) })
      expect(onPoll).toHaveBeenCalledTimes(2)
    } finally {
      if (originalVisibility) {
        Object.defineProperty(document, 'visibilityState', originalVisibility)
      } else {
        delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState
      }
      vi.useRealTimers()
    }
  })

  it('does not poll when disabled', async () => {
    vi.useFakeTimers()
    try {
      const onPoll = vi.fn(async () => undefined)
      renderHook(() => useConversationPoll({
        agent: fakeAgent(new Set()),
        enabled: false,
        intervalMs: 3_000,
        onPoll,
      }))
      await act(async () => { await vi.advanceTimersByTimeAsync(9_000) })
      expect(onPoll).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
