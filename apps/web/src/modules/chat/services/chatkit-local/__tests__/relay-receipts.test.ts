import { afterEach, expect, it, vi } from 'vitest'
import { createRelayReceipts } from '../relay-receipts'

const root = 'https://example.org/alice/'
const doc = root + '.data/chat/__secretary__/2026/12/23/messages.ttl'
const flush = async () => { await vi.advanceTimersByTimeAsync(0) }
afterEach(() => vi.useRealTimers())

function setup(stream = true) {
  vi.useFakeTimers()
  const unsubscribe = vi.fn()
  let notify = () => {}
  const subscribe = vi.fn(async (_resource, options) => {
    expect(options.iri).toBe(doc)
    notify = options.onNotification
    return { unsubscribe }
  })
  const read = vi.fn(async (_thread: string, _uri: string) => false)
  const changed = vi.fn()
  const receipts = createRelayReceipts({
    getDialect: () => ({ getPodUrl: () => root }), subscribe: stream ? subscribe : undefined,
  } as never, read)
  const stop = receipts.subscribe(changed)
  return { receipts, read, changed, notify: () => notify(), subscribe, unsubscribe, stop }
}

it('uses one exact document channel, reconciles a missed early reply, stops on the final reply', async () => {
  const x = setup()
  x.read.mockImplementation(async (_thread, uri) => uri.endsWith('#one'))
  x.receipts.expectReply('t', doc + '#one')
  x.receipts.expectReply('t', doc + '#two')
  await flush()
  expect(x.subscribe).toHaveBeenCalledOnce()
  expect(x.changed).toHaveBeenCalledOnce()
  expect(x.unsubscribe).not.toHaveBeenCalled()
  x.read.mockResolvedValue(true)
  x.notify()
  x.notify()
  await flush()
  expect(x.changed).toHaveBeenCalledTimes(2)
  expect(x.read.mock.calls.filter(([, uri]) => uri.endsWith('#one'))).toHaveLength(1)
  expect(x.unsubscribe).toHaveBeenCalledOnce()
  const count = x.read.mock.calls.length
  await vi.advanceTimersByTimeAsync(100_000)
  expect(x.read).toHaveBeenCalledTimes(count)
})

it('keeps a notification that arrives during the first read and ignores a late one after disposal', async () => {
  const x = setup()
  let finish!: (result: boolean) => void
  x.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue(true)
  x.receipts.expectReply('t', doc + '#one')
  await flush()
  x.notify()
  x.notify()
  finish(false)
  await flush()
  expect(x.read).toHaveBeenCalledTimes(2)
  expect(x.changed).toHaveBeenCalledOnce()
  x.stop()
  x.notify()
  await flush()
  expect(x.changed).toHaveBeenCalledOnce()
})

it('ignores foreign documents and checks a pending command on a non-streaming Pod', async () => {
  const x = setup(false)
  x.receipts.expectReply('t', doc.replace('alice', 'other') + '#one')
  x.receipts.expectReply('t', doc.replace('__secretary__', 'elsewhere') + '#other')
  x.receipts.expectReply('t', doc + '#two')
  await flush()
  expect(x.read).toHaveBeenCalledTimes(1)
  expect(x.read).toHaveBeenCalledWith('t', doc + '#two', expect.any(AbortSignal))
  x.read.mockResolvedValue(true)
  await vi.advanceTimersByTimeAsync(4_000)
  expect(x.changed).toHaveBeenCalledOnce()
  expect(x.subscribe).not.toHaveBeenCalled()
})

it('closes a subscription that finishes after a switch and suppresses stale callbacks', async () => {
  const x = setup()
  x.receipts.expectReply('t', doc + '#one')
  x.stop()
  await flush()
  expect(x.unsubscribe).toHaveBeenCalledOnce()
  expect(x.changed).not.toHaveBeenCalled()
})

it('rechecks missed replies on foregrounding, without polling in the background', async () => {
  const x = setup(false)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  try {
    x.receipts.expectReply('t', doc + '#one')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(x.read).not.toHaveBeenCalled()
    hidden.mockReturnValue(false)
    x.read.mockResolvedValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(x.changed).toHaveBeenCalledOnce()
    expect(x.read).toHaveBeenCalledOnce()
  } finally {
    hidden.mockRestore()
    x.stop()
  }
})

it('stops checking when the original 24-hour command window expires, including after reload', async () => {
  const x = setup()
  const created = Date.now() / 1000 - 86_399
  x.receipts.expectReply('t', doc + '#one', created)
  await flush()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(x.unsubscribe).toHaveBeenCalledOnce()
  expect(x.read).toHaveBeenCalledOnce()
  expect(x.changed).not.toHaveBeenCalled()
  x.receipts.expectReply('t', doc + '#one', created)
  await flush()
  expect(x.subscribe).toHaveBeenCalledOnce()
  x.stop()
})

it.each([true, false])('renders a later reply without waiting for an earlier lookup (stream %s)', async (stream) => {
  const x = setup(stream)
  let finish!: (result: boolean) => void
  x.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue(true)
  x.receipts.expectReply('t', doc + '#slow')
  await flush()
  x.receipts.expectReply('t', doc + '#fast')
  await flush()
  expect(x.changed).toHaveBeenCalledOnce()
  expect(x.unsubscribe).not.toHaveBeenCalled()
  expect(x.read.mock.calls.map(([, uri]) => uri)).toEqual([doc + '#slow', doc + '#fast'])
  finish(true)
  await flush()
  expect(x.changed).toHaveBeenCalledTimes(2)
  if (stream) expect(x.unsubscribe).toHaveBeenCalledOnce()
  x.stop()
})

it('limits an unresolved burst to two lookups and discards queued work when the view closes', async () => {
  const x = setup()
  const finish: Array<(found: boolean) => void> = []
  x.read.mockImplementation(() => new Promise(resolve => { finish.push(resolve) }))
  for (const suffix of ['one', 'two', 'three', 'four']) x.receipts.expectReply('t', doc + '#' + suffix)
  await flush()
  x.notify()
  x.notify()
  expect(x.read).toHaveBeenCalledTimes(2)
  finish[1](true)
  await flush()
  expect(x.read.mock.calls.map(([, uri]) => uri)).toEqual([doc + '#one', doc + '#two', doc + '#three'])
  expect(x.changed).toHaveBeenCalledOnce()
  x.stop()
  finish[0](true)
  finish[2](false)
  await flush()
  expect(x.read).toHaveBeenCalledTimes(3)
  expect(x.changed).toHaveBeenCalledOnce()
})

it('keeps polling the available slot while an older read stalls without push', async () => {
  const x = setup(false)
  let finish!: (result: boolean) => void
  x.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  x.receipts.expectReply('t', doc + '#slow')
  x.receipts.expectReply('t', doc + '#fast')
  await flush()
  x.read.mockResolvedValue(true)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(x.read.mock.calls.map(([, uri]) => uri)).toEqual([doc + '#slow', doc + '#fast', doc + '#fast'])
  expect(x.changed).toHaveBeenCalledOnce()
  x.stop()
  finish(false)
  await flush()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not publish an answer after its original window expired during the lookup', async () => {
  const x = setup()
  let finish!: (result: boolean) => void
  x.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  x.receipts.expectReply('t', doc + '#one', Date.now() / 1000 - 86_399)
  await flush()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(x.unsubscribe).toHaveBeenCalledOnce()
  finish(true)
  await flush()
  expect(x.changed).not.toHaveBeenCalled()
})

it('coalesces simultaneous answers and closes their shared channel', async () => {
  const x = setup()
  x.read.mockResolvedValue(true)
  x.receipts.expectReply('t', doc + '#one')
  x.receipts.expectReply('t', doc + '#two')
  await flush()
  expect(x.changed).toHaveBeenCalledOnce()
  expect(x.unsubscribe).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('discards an in-flight read on leaving the conversation', async () => {
  const x = setup()
  let finish!: (result: boolean) => void
  x.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  x.receipts.expectReply('t', doc + '#one')
  await flush()
  x.stop()
  finish(true)
  await flush()
  expect(x.changed).not.toHaveBeenCalled()
  expect(x.unsubscribe).toHaveBeenCalledOnce()
})
