import { beforeEach, describe, expect, it } from 'vitest'
import linxLogoUrl from '@/assets/linx-logo.png'
import harnessAntigravityIconUrl from '@/assets/icons/harness-antigravity.svg'
import harnessClaudeCodeIconUrl from '@/assets/icons/harness-claude-code.svg'
import harnessCodexIconUrl from '@/assets/icons/harness-codex.svg'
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

    expect(readChatListCache(aliceWebId, 2_000)).toEqual(
      aliceEntries.map((entry) => ({ ...entry, isMultiSessionWorker: false })),
    )
    expect(readChatListCache(bobWebId, 2_000)).toBeNull()
  })

  it('round-trips isMultiSessionWorker and leaves missing legacy field as undefined', () => {
    const webId = 'https://alice.example/profile/card#me'
    const workerEntry = makeEntry('chats/worker', 'Worker Surface', {
      kind: 'assistant',
      isMultiSessionWorker: true,
    })
    const regularEntry = makeEntry('chats/regular', 'Regular Chat', {
      kind: 'person',
      isMultiSessionWorker: false,
    })

    writeChatListCache(webId, [workerEntry, regularEntry], 1_000)
    const loaded = readChatListCache(webId, 2_000)
    expect(loaded?.[0]?.isMultiSessionWorker).toBe(true)
    expect(loaded?.[1]?.isMultiSessionWorker).toBe(false)

    // Legacy cache entry written before isMultiSessionWorker existed.
    const { isMultiSessionWorker: _omitted, ...legacyEntry } = workerEntry
    window.localStorage.setItem('linx:chat-list-cache:v1', JSON.stringify({
      [webId]: {
        cachedAt: 1_000,
        entries: [legacyEntry],
      },
    }))
    const legacyLoaded = readChatListCache(webId, 2_000)
    expect(legacyLoaded).toHaveLength(1)
    expect(legacyLoaded?.[0]?.isMultiSessionWorker).toBeUndefined()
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

  it('normalizes legacy cached protected linx-logo.png and linx-logo.svg avatarUrl to the Vite-bundled asset', () => {
    const webId = 'https://alice.example/profile/card#me'
    const legacyProtectedPng = makeEntry('chats/__secretary__', 'LinX 助手', {
      kind: 'assistant',
      isProtected: true,
      starred: true,
      avatarUrl: '/linx-logo.png',
    })
    const legacyProtectedSvg = makeEntry('chats/__secretary_svg__', 'LinX 助手', {
      kind: 'assistant',
      isProtected: true,
      starred: true,
      avatarUrl: '/linx-logo.svg',
    })
    const regularPerson = makeEntry('chats/bob', 'Bob', {
      kind: 'person',
      isProtected: false,
      avatarUrl: '/linx-logo.png',
    })

    writeChatListCache(webId, [legacyProtectedPng, legacyProtectedSvg, regularPerson], 1_000)
    const loaded = readChatListCache(webId, 2_000)
    expect(loaded?.[0]?.avatarUrl).toBe(linxLogoUrl)
    expect(loaded?.[1]?.avatarUrl).toBe(linxLogoUrl)
    expect(loaded?.[2]?.avatarUrl).toBe('/linx-logo.png')
  })

  it('upgrades cached harness entries with null or legacy unhashed icon URLs to Vite-bundled SVG icons', () => {
    const webId = 'https://alice.example/profile/card#me'
    const workerCodex = makeEntry('chats/codex', 'Codex', {
      kind: 'assistant',
      isMultiSessionWorker: true,
      avatarUrl: null,
    })
    const workerClaude = makeEntry('chats/claude', 'Claude Code', {
      kind: 'assistant',
      isMultiSessionWorker: true,
      avatarUrl: null,
    })
    const workerAntigravity = makeEntry('chats/ag', 'Antigravity', {
      kind: 'assistant',
      isMultiSessionWorker: true,
      avatarUrl: null,
    })
    const legacyCodex = makeEntry('chats/codex-legacy', 'Custom Codex Name', {
      kind: 'assistant',
      isMultiSessionWorker: true,
      avatarUrl: '/icons/harness-codex.svg',
    })
    const legacyClaude = makeEntry('chats/claude-legacy', 'Custom Claude Name', {
      kind: 'assistant',
      isMultiSessionWorker: true,
      avatarUrl: '/icons/harness-claude-code.svg',
    })
    const legacyAntigravity = makeEntry('chats/ag-legacy', 'Custom AG Name', {
      kind: 'assistant',
      isMultiSessionWorker: true,
      avatarUrl: '/icons/harness-antigravity.svg',
    })
    const regularAssistant = makeEntry('chats/regular', 'Codex', {
      kind: 'assistant',
      isMultiSessionWorker: false,
      avatarUrl: null,
    })

    writeChatListCache(webId, [workerCodex, workerClaude, workerAntigravity, legacyCodex, legacyClaude, legacyAntigravity, regularAssistant], 1_000)
    const loaded = readChatListCache(webId, 2_000)
    expect(loaded?.[0]?.avatarUrl).toBe(harnessCodexIconUrl)
    expect(loaded?.[1]?.avatarUrl).toBe(harnessClaudeCodeIconUrl)
    expect(loaded?.[2]?.avatarUrl).toBe(harnessAntigravityIconUrl)
    expect(loaded?.[3]?.avatarUrl).toBe(harnessCodexIconUrl)
    expect(loaded?.[4]?.avatarUrl).toBe(harnessClaudeCodeIconUrl)
    expect(loaded?.[5]?.avatarUrl).toBe(harnessAntigravityIconUrl)
    expect(loaded?.[6]?.avatarUrl).toBeNull()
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
