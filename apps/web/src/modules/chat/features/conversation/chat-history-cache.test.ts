import { beforeEach, describe, expect, it } from 'vitest'
import type { LoadedConversation } from './ag-ui/agent'
import { readChatHistoryCache, writeChatHistoryCache } from './chat-history-cache'

function makeLoaded(count: number): LoadedConversation {
  const messages = Array.from({ length: count }, (_, index) => ({
    id: `https://pod.example/m-${index}`,
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `消息 ${index}`,
  })) as LoadedConversation['messages']

  return {
    messages,
    itemIdByUri: new Map(messages.map((m, i) => [m.id, `item-${i}`])),
    makerByUri: new Map(messages.map((m) => [m.id, 'https://alice.example/#me'])),
    failedByUri: new Map(),
    feedbackByUri: new Map(),
    alternates: [],
    createdAtByUri: new Map(messages.map((m, i) => [m.id, 1000 + i])),
  }
}

describe('chat-history-cache', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('scopes cached history strictly by WebID and canonical chatId', () => {
    const alice = 'https://alice.example/profile/card#me'
    const bob = 'https://bob.example/profile/card#me'
    const loaded = makeLoaded(2)

    writeChatHistoryCache(alice, '__secretary__/index.ttl#this', loaded, 'https://pod.example/t1', 1_000)

    const hit = readChatHistoryCache(alice, '__secretary__', 2_000)
    expect(hit?.threadUri).toBe('https://pod.example/t1')
    expect(hit?.loaded.messages).toHaveLength(2)
    expect(hit?.loaded.messages[0]).toMatchObject({ role: 'user', content: '消息 0' })
    expect(readChatHistoryCache(bob, '__secretary__', 2_000)).toBeNull()
  })

  it('caps messages per chat, clears empty history, and ignores corrupted JSON', () => {
    const alice = 'https://alice.example/profile/card#me'
    writeChatHistoryCache(alice, 'c1', makeLoaded(45), null, 1_000)
    expect(readChatHistoryCache(alice, 'c1', 2_000)?.loaded.messages).toHaveLength(30)

    writeChatHistoryCache(alice, 'c1', makeLoaded(0), null, 2_000)
    expect(readChatHistoryCache(alice, 'c1', 3_000)).toBeNull()

    window.localStorage.setItem('linx:chat-history-cache:v1', '{broken')
    expect(readChatHistoryCache(alice, 'c1', 3_000)).toBeNull()
  })

  it('isolates cached history per thread when threadId is provided without breaking chat-wide cache', () => {
    const alice = 'https://alice.example/profile/card#me'
    const sessionA = makeLoaded(1)
    const sessionB = makeLoaded(3)
    const chatWide = makeLoaded(2)

    writeChatHistoryCache(alice, 'hch_1', chatWide, 'https://pod.example/wide', 1_000)
    writeChatHistoryCache(alice, 'hch_1', sessionA, 'https://pod.example/hs_1', 1_000, 'hs_1')
    writeChatHistoryCache(alice, 'hch_1', sessionB, 'https://pod.example/hs_2', 1_000, 'hs_2')

    expect(readChatHistoryCache(alice, 'hch_1', 2_000)?.loaded.messages).toHaveLength(2)
    expect(readChatHistoryCache(alice, 'hch_1', 2_000, 'hs_1')?.loaded.messages).toHaveLength(1)
    expect(readChatHistoryCache(alice, 'hch_1', 2_000, 'hs_2')?.loaded.messages).toHaveLength(3)
    expect(readChatHistoryCache(alice, 'hch_1', 2_000, 'hs_3')).toBeNull()
  })
})
