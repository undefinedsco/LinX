import { describe, expect, it, vi } from 'vitest'
import { LocalChatKitService } from '../service'

describe('chat history thread identity', () => {
  it.each(['listed', 'seeded'] as const)('loads a legacy short current thread once with %s threads', async (source) => {
    const chatId = 'chat-1'
    const relative = 'chat/chat-1/index.ttl#old-thread'
    const other = 'chat/chat-1/index.ttl#other-thread'
    const makeThread = (id: string) => ({ id, status: { type: 'active' as const }, created_at: 1, updated_at: 1, metadata: { chat_id: chatId } })
    const store = {
      ...(source === 'seeded' ? { getSeededThreadIdsForChat: () => [relative, other] } : {}),
      loadThreads: vi.fn(async () => ({ data: [makeThread(relative), makeThread(other)], has_more: false })),
      loadThread: vi.fn(async (id: string) => makeThread(id)),
      loadThreadItems: vi.fn(async (id: string) => ({ data: [{ id: id === other ? 'other-message' : 'old-message', thread_id: id,
        type: 'user_message', content: [{ type: 'input_text', text: id }], attachments: [], created_at: 1 }], has_more: false })),
      resolveThreadUri: vi.fn(async (id: string) => id), resolveItemUri: (id: string) => id,
    }
    const db = { getDialect: () => ({ getPodUrl: () => 'https://example.test/alice/' }) }
    const service = new LocalChatKitService({ store: store as never, db: db as never,
      webId: 'https://example.test/alice/profile/card#me', authFetch: vi.fn() as never })
    const loaded = await service.loadChatConversation(chatId, 'old-thread', {})
    expect(loaded.items.map(({ item }) => item.id)).toEqual(['old-message', 'other-message'])
    expect(store.loadThreadItems).toHaveBeenCalledTimes(2)
    expect(loaded.thread.id).toBe('old-thread')
  })
  it('does not merge equal fragment IDs from distinct explicit chat scopes', async () => {
    const listed = 'chat/chat-1/index.ttl#same'
    const current = 'chat/chat-2/index.ttl#same'
    const thread = (id: string) => ({ id, status: { type: 'active' as const }, created_at: 1, updated_at: 1, metadata: { chat_id: 'chat-1' } })
    const store = {
      loadThreads: vi.fn(async () => ({ data: [thread(listed)], has_more: false })),
      loadThread: vi.fn(async (id: string) => thread(id)),
      loadThreadItems: vi.fn(async (id: string) => ({ data: [{ id, thread_id: id, type: 'user_message',
        content: [{ type: 'input_text', text: id }], attachments: [], created_at: 1 }], has_more: false })),
      resolveThreadUri: vi.fn(async (id: string) => id), resolveItemUri: (id: string) => id,
    }
    const service = new LocalChatKitService({ store: store as never,
      db: { getDialect: () => ({ getPodUrl: () => 'https://example.test/alice/' }) } as never,
      webId: 'https://example.test/alice/profile/card#me', authFetch: vi.fn() as never })
    const loaded = await service.loadChatConversation('chat-1', current, {})
    expect(loaded.items.map(({ item }) => item.id)).toEqual([listed, current])
    expect(store.loadThreadItems).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['https://example.test/alice/.data/chat/chat-1/index.ttl#same', 1],
    ['https://example.test/bob/.data/chat/chat-1/index.ttl#same', 2],
    ['https://other.test/alice/.data/chat/chat-1/index.ttl#same', 2],
    ['https://example.test/alice-evil/.data/chat/chat-1/index.ttl#same', 2],
  ] as const)('keeps Pod boundaries for %s', async (current, expected) => {
    const listed = 'chat/chat-1/index.ttl#same'
    const thread = (id: string) => ({ id, status: { type: 'active' as const }, created_at: 1, updated_at: 1, metadata: { chat_id: 'chat-1' } })
    const store = {
      loadThreads: vi.fn(async () => ({ data: [thread(listed)], has_more: false })),
      loadThread: vi.fn(async (id: string) => thread(id)),
      loadThreadItems: vi.fn(async (id: string) => ({ data: [{ id, thread_id: id, type: 'user_message',
        content: [{ type: 'input_text', text: id }], attachments: [], created_at: 1 }], has_more: false })),
      resolveThreadUri: vi.fn(async (id: string) => id), resolveItemUri: (id: string) => id,
    }
    const service = new LocalChatKitService({ store: store as never,
      db: { getDialect: () => ({ getPodUrl: () => 'https://example.test/alice/' }) } as never,
      webId: 'https://example.test/alice/profile/card#me', authFetch: vi.fn() as never })
    const result = await service.loadChatConversation('chat-1', current, {})
    expect(result.items).toHaveLength(expected)
    expect(store.loadThreadItems).toHaveBeenCalledTimes(expected)
  })

})
