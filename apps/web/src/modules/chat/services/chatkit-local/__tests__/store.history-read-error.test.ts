import { describe, expect, it, vi } from 'vitest'
import { LocalChatKitStore } from '../store'

// Synthetic host session: no network, private content, or real resource identifiers.
const root = 'https://phone-view.example/'
const threadId = 'synthetic-host-thread'
const recoveredRow = {
  id: 'chat/synthetic-host-chat/1970/01/01/messages.ttl#reply',
  chat: `${root}.data/chat/synthetic-host-chat/index.ttl#this`,
  thread: `${root}.data/chat/synthetic-host-chat/index.ttl#${threadId}`,
  role: 'assistant', content: 'Synthetic recovered reply', status: 'completed',
  createdAt: new Date(1000),
}

function createStore(execute: ReturnType<typeof vi.fn>) {
  const query = {
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    whereCursor: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    execute,
  }
  const db = {
    getDialect: () => ({ getPodUrl: () => root }),
    select: vi.fn(() => ({ from: vi.fn(() => query) })),
  }
  return new LocalChatKitStore(db as never, `${root}profile/card#me`, vi.fn() as never, {
    id: threadId,
    status: { type: 'active' },
    created_at: 1,
    updated_at: 1,
    metadata: { chat_id: 'synthetic-host-chat' },
  })
}

describe('history read failure', () => {
  it('still returns a successful empty page for a new or truly empty conversation', async () => {
    const execute = vi.fn().mockResolvedValue([])
    const store = createStore(execute)
    await expect(store.loadThreadItems(threadId, undefined, 50, 'desc', {})).resolves.toMatchObject({
      data: [], has_more: false,
    })
    await expect(store.loadThreadItems(threadId, undefined, 50, 'desc', {})).resolves.toMatchObject({
      data: [], has_more: false,
    })
    expect(execute).toHaveBeenCalledOnce()
  })

  it('does not convert a failed later page into a successful end of history', async () => {
    const failure = new Error('synthetic later page unavailable')
    const store = createStore(vi.fn().mockRejectedValue(failure))
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await expect(store.loadThreadItems(threadId, 'synthetic-cursor', 50, 'asc', {})).rejects.toBe(failure)
    } finally {
      log.mockRestore()
    }
  })

  it('preserves a failed first read so the existing detail error and retry state can run', async () => {
    const failure = new Error('synthetic history read timed out')
    const execute = vi.fn().mockRejectedValueOnce(failure).mockRejectedValueOnce(failure).mockResolvedValueOnce([recoveredRow])
    const store = createStore(execute)
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await expect(store.loadThreadItems(threadId, undefined, 50, 'desc', {})).rejects.toBe(failure)
      await expect(store.loadThreadItems(threadId, undefined, 50, 'desc', {})).resolves.toMatchObject({
        data: [expect.objectContaining({ type: 'assistant_message', content: [expect.objectContaining({ text: 'Synthetic recovered reply' })] })], has_more: false,
      })
      expect(execute).toHaveBeenCalledTimes(3)
    } finally {
      log.mockRestore()
    }
  })
})
