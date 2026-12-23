import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DeferredSend } from './DeferredSend'

afterEach(cleanup)

describe('deferred text send', () => {
  function setup() {
    const send = vi.fn()
    const clear = vi.fn()
    const view = (draft: string, running = true, key = 'first', stopCount = 0) => (
      <DeferredSend key={key} running={running} send={send} draft={draft} clear={clear} stopCount={stopCount} />
    )
    const { rerender } = render(view('第二句'))
    fireEvent.click(screen.getByText('排队发送'))
    return { send, clear, update: (...args: Parameters<typeof view>) => rerender(view(...args)) }
  }

  it('clears queued drafts and sends one per completed run, preserving later edits', () => {
    const { send, clear, update } = setup()
    update('第三句')
    fireEvent.click(screen.getByText('排队发送'))
    expect(clear).toHaveBeenCalledTimes(2)
    expect(send).not.toHaveBeenCalled()
    update('正在写', false)
    update('还在写', false)
    expect(send.mock.calls).toEqual([['第二句']])
    update('', true)
    update('', false)
    expect(send.mock.calls).toEqual([['第二句'], ['第三句']])
    expect(clear).toHaveBeenCalledTimes(2)
  })

  it('cancels an individual item and never crosses destinations', () => {
    const { send, update } = setup()
    update('第三句')
    fireEvent.click(screen.getByText('排队发送'))
    fireEvent.click(screen.getByRole('button', { name: '取消排队 第1条' }))
    update('', false)
    expect(send.mock.calls).toEqual([['第三句']])
    update('第四句')
    fireEvent.click(screen.getByText('排队发送'))
    update('', false, 'second')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('requires explicit resumption after stopping', () => {
    const { send, update } = setup()
    update('', false, 'first', 1)
    expect(send).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('继续发送'))
    expect(send.mock.calls).toEqual([['第二句']])
  })

  it('retains a rejected append until the user resumes', () => {
    const { send, update } = setup()
    send.mockImplementationOnce(() => { throw new Error('offline') })
    update('', false)
    expect(screen.getByRole('alert').textContent).toContain('已保留')
    update('新草稿', false)
    expect(send).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('继续发送'))
    expect(send.mock.calls).toEqual([['第二句'], ['第二句']])
  })

  it('allows one explicit advance when a relay turn has no visible run', () => {
    const { send, update } = setup()
    for (const text of ['第三句', '第四句']) {
      update(text)
      fireEvent.click(screen.getByText('排队发送'))
    }
    update('', false)
    update('新草稿', false)
    expect(send.mock.calls).toEqual([['第二句']])
    fireEvent.click(screen.getByRole('button', { name: '发送下一条' }))
    expect(send.mock.calls).toEqual([['第二句'], ['第三句']])
    update('', true)
    expect(screen.queryByText('发送下一条')).toBeNull()
    update('', false)
    expect(send.mock.calls).toEqual([['第二句'], ['第三句'], ['第四句']])
  })
})
