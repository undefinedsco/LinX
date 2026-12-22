import { beforeEach, describe, expect, it } from 'vitest'
import { projectChatListEntry } from '../../domain/chat-list-model'
import { clearChatListCache, readChatListCache, writeChatListCache } from './chat-list-cache'

function makeEntry(id: string, title: string, overrides: Partial<Parameters<typeof projectChatListEntry>[0]> = {}) {
  return projectChatListEntry({
    id,
    title,
    kind: 'person',
    starred: false,
    muted: false,
    unreadCount: 0,
    isProtected: false,
    ...overrides,
  })
}

describe('chat-list-cache', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('stores and reads entries scoped strictly by WebID', () => {
    const aliceWebId = 'https://alice.example/profile/card#me'
    const bobWebId = 'https://bob.example/profile/card#me'
    const aliceEntries = [
      makeEntry('chats/__secretary__', 'LinX 助手', { kind: 'assistant', isProtected: true, starred: true }),
      makeEntry('chats/bob', 'Bob', { preview: '明天见', unreadCount: 2 }),
    ]

    writeChatListCache(aliceWebId, aliceEntries, 1_000)

    expect(readChatListCache(aliceWebId, 2_000)).toEqual(aliceEntries)
    expect(readChatListCache(bobWebId, 2_000)).toBeNull()
  })

  it('expires stale snapshots after 7 days', () => {
    const webId = 'https://alice.example/profile/card#me'
    const entries = [makeEntry('chats/1', '周禾')]

    writeChatListCache(webId, entries, 1_000)
    expect(readChatListCache(webId, 1_000 + 8 * 24 * 60 * 60 * 1000)).toBeNull()
  })

  it('caps stored entries and tolerates corrupted storage payloads', () => {
    const webId = 'https://alice.example/profile/card#me'
    const many = Array.from({ length: 65 }, (_, index) => makeEntry(`chats/${index}`, `Chat ${index}`))

    writeChatListCache(webId, many, 1_000)
    expect(readChatListCache(webId, 2_000)).toHaveLength(50)

    window.localStorage.setItem('linx:chat-list-cache:v1', '{not-json')
    expect(readChatListCache(webId, 2_000)).toBeNull()
  })

  it('clears a single account without touching others', () => {
    const alice = 'https://alice.example/#me'
    const bob = 'https://bob.example/#me'
    writeChatListCache(alice, [makeEntry('c1', 'Alice Chat')], 1_000)
    writeChatListCache(bob, [makeEntry('c2', 'Bob Chat')], 1_000)

    clearChatListCache(alice)
    expect(readChatListCache(alice, 2_000)).toBeNull()
    expect(readChatListCache(bob, 2_000)).toHaveLength(1)
  })
})
