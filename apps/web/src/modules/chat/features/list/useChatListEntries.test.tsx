import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { projectChatListEntry } from '../../domain/chat-list-model'
import { readChatListCache, writeChatListCache } from './chat-list-cache'

const WEB_ID = 'https://alice.example/profile/card#me'
const SECRETARY_ID = '__secretary__/index.ttl#this'

const mockDbStatus = { value: 'ready' as 'idle' | 'initializing' | 'ready' | 'error' }
const mockChatQuery = vi.fn()
const mockThreadIndex = vi.fn(() => ({ data: [] as any[] }))
const mockHostCatalog = vi.fn(() => ({
  entries: [] as any[],
  isLoading: false,
  isError: false,
  isFetching: false,
  hasResolved: true,
  refetch: vi.fn(),
}))

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({ session: { info: { webId: WEB_ID } } }),
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({ status: mockDbStatus.value }),
}))

vi.mock('../host-sessions/host-harness-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../host-sessions/host-harness-catalog')>()
  return {
    ...actual,
    useHostSessionsCatalog: () => mockHostCatalog(),
  }
})

vi.mock('../../collections', () => ({
  LINX_DEFAULT_SECRETARY: { chatId: '__secretary__/index.ttl#this', title: 'LinX 助手' },
  useChatList: () => mockChatQuery(),
  useThreadIndex: () => mockThreadIndex(),
}))

vi.mock('../identity/useChatIdentity', () => ({
  identityOf: (chat: { id: string; title?: string; metadata?: Record<string, unknown> }) => ({
    name: chat.title ?? chat.id,
    kind: 'assistant' as const,
    avatarUrl: null,
  }),
  isSecretaryChat: (chat: { id?: string; metadata?: { linx?: { role?: string } } }) => (
    chat.id === SECRETARY_ID || chat.metadata?.linx?.role === 'secretary'
  ),
  useContactLookup: () => ({ secretaryName: 'LinX 助手' }),
}))

vi.mock('../threads/useTopicStatuses', () => ({
  useTopicStatuses: () => ({ byThread: new Map(), byChat: new Map() }),
}))

import linxLogoUrl from '@/assets/linx-logo.png'
import harnessCodexIconUrl from '@/assets/icons/harness-codex.svg'
import { useChatListEntries } from './useChatListEntries'

describe('useChatListEntries instant harness cache', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.clearAllMocks()
    mockDbStatus.value = 'ready'
    mockThreadIndex.mockReturnValue({ data: [] })
    mockHostCatalog.mockReturnValue({
      entries: [],
      isLoading: false,
      isError: false,
      isFetching: false,
      hasResolved: true,
      refetch: vi.fn(),
    })
  })

  it('keeps cached harness entries and does not overwrite localStorage when only staged placeholder __secretary__ is present before real fetch finishes', () => {
    const cached = [
      projectChatListEntry({
        id: SECRETARY_ID,
        title: 'LinX 助手',
        kind: 'assistant',
        isProtected: true,
        starred: true,
        muted: false,
        unreadCount: 0,
      }),
      projectChatListEntry({
        id: 'harness-1/index.ttl#this',
        title: 'Harness Entry A',
        kind: 'assistant',
        isMultiSessionWorker: true,
        isProtected: false,
        starred: false,
        muted: false,
        unreadCount: 0,
      }),
    ]
    writeChatListCache(WEB_ID, cached, Date.now())

    // Simulate stageDefaultSecretaryRows populating __secretary__ before Pod fetch returns.
    mockChatQuery.mockReturnValue({
      data: [{
        id: SECRETARY_ID,
        title: 'LinX 助手',
        metadata: { linx: { role: 'secretary' } },
      }],
      isLoading: false,
      isReady: true,
      isError: false,
      hasFetchedFromPod: false,
      refetch: vi.fn(),
    })

    const { result, rerender } = renderHook(() => useChatListEntries())
    expect(result.current.entries.map((entry) => entry.id)).toEqual([
      SECRETARY_ID,
      'harness-1/index.ttl#this',
    ])
    // Cache must NOT be overwritten with placeholder-only [__secretary__].
    expect(readChatListCache(WEB_ID)?.map((entry) => entry.id)).toEqual([
      SECRETARY_ID,
      'harness-1/index.ttl#this',
    ])

    // Once the real Pod fetch finishes, live rows take over and refresh the cache.
    mockChatQuery.mockReturnValue({
      data: [
        {
          id: SECRETARY_ID,
          title: 'LinX 助手',
          metadata: { linx: { role: 'secretary' } },
        },
        {
          id: 'harness-2/index.ttl#this',
          title: 'Harness Entry B',
          metadata: { source: 'host-harness', surfaceRole: 'worker' },
        },
      ],
      isLoading: false,
      isReady: true,
      isError: false,
      hasFetchedFromPod: true,
      refetch: vi.fn(),
    })
    rerender()

    expect(result.current.entries.map((entry) => entry.id)).toEqual([
      SECRETARY_ID,
      'harness-2/index.ttl#this',
    ])
    expect(readChatListCache(WEB_ID)?.map((entry) => entry.id)).toEqual([
      SECRETARY_ID,
      'harness-2/index.ttl#this',
    ])
  })

  it('assigns declarative harness SVG icon URLs to multi-session worker chats without custom avatars', () => {
    mockChatQuery.mockReturnValue({
      data: [
        {
          id: SECRETARY_ID,
          title: 'LinX 助手',
          metadata: { linx: { role: 'secretary' } },
        },
        {
          id: 'harness-codex/index.ttl#this',
          title: 'Codex',
          metadata: { source: 'host-harness', surfaceRole: 'worker', harnessId: 'codex' },
        },
        {
          id: 'harness-custom/index.ttl#this',
          title: 'Other Worker',
          metadata: { source: 'host-harness', surfaceRole: 'worker' },
        },
      ],
      isLoading: false,
      isReady: true,
      isError: false,
      hasFetchedFromPod: true,
      refetch: vi.fn(),
    })

    const { result } = renderHook(() => useChatListEntries())
    const byId = new Map(result.current.entries.map((entry) => [entry.id, entry]))
    expect(byId.get(SECRETARY_ID)?.avatarUrl).toBe(linxLogoUrl)
    expect(byId.get('harness-codex/index.ttl#this')?.avatarUrl).toBe(harnessCodexIconUrl)
    expect(byId.get('harness-custom/index.ttl#this')?.avatarUrl).toBeNull()
  })

  it('merges live zero-Pod catalog harness chats into Level-1, survives Pod settling, and sets canDelete/canLeave false', () => {
    mockChatQuery.mockReturnValue({
      data: [{
        id: SECRETARY_ID,
        title: 'LinX 助手',
        metadata: { linx: { role: 'secretary' } },
      }],
      isLoading: false,
      isReady: true,
      isError: false,
      hasFetchedFromPod: true,
      isRebinding: false,
      isFetching: false,
      refetch: vi.fn(),
    })
    mockHostCatalog.mockReturnValue({
      entries: [
        {
          sessionKey: 'codex:dev-1:s1',
          harnessId: 'codex',
          harnessName: 'Codex',
          nativeSessionId: 's1',
          title: 'Zero-Pod Codex Session',
          deviceId: 'dev-1',
          status: 'completed',
          resumable: true,
          updatedAt: '2026-12-30T05:00:00.000Z',
          deviceOnline: true,
        },
        {
          sessionKey: 'ag:dev-1:s2',
          harnessId: 'antigravity',
          harnessName: 'Antigravity',
          nativeSessionId: 's2',
          title: 'Zero-Pod AG Session',
          deviceId: 'dev-1',
          status: 'active',
          resumable: false,
          updatedAt: '2026-12-30T06:00:00.000Z',
          deviceOnline: true,
        },
      ],
      isLoading: false,
      isError: false,
      isFetching: false,
      hasResolved: true,
      refetch: vi.fn(),
    })

    const { result } = renderHook(() => useChatListEntries())
    const byId = new Map(result.current.entries.map((entry) => [entry.id, entry]))
    expect(byId.has(SECRETARY_ID)).toBe(true)
    expect(byId.get('host-harness:codex')?.canDelete).toBe(false)
    expect(byId.get('host-harness:codex')?.canLeave).toBe(false)
    expect(byId.get('host-harness:codex')?.isMultiSessionWorker).toBe(true)
    expect(byId.get('host-harness:antigravity')?.title).toBe('Antigravity')
    expect(readChatListCache(WEB_ID)?.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([SECRETARY_ID, 'host-harness:codex', 'host-harness:antigravity']),
    )
  })

  it('keeps previously confirmed Pod chats (e.g. coroom) during transient rebind/empty drop and does not overwrite cache', () => {
    const coroom = {
      id: 'matrix-d3b2fa65f06eba56',
      title: 'coroom',
      metadata: { protocol: 'matrix', protocols: { matrix: { roomId: '!coroom:hs' } } },
    }
    mockChatQuery.mockReturnValue({
      data: [
        { id: SECRETARY_ID, title: 'LinX 助手', metadata: { linx: { role: 'secretary' } } },
        coroom,
      ],
      isLoading: false,
      isReady: true,
      isError: false,
      hasFetchedFromPod: true,
      isRebinding: false,
      isFetching: false,
      refetch: vi.fn(),
    })

    const { result, rerender } = renderHook(() => useChatListEntries())
    expect(result.current.entries.map((entry) => entry.id)).toEqual([SECRETARY_ID, 'matrix-d3b2fa65f06eba56'])
    expect(readChatListCache(WEB_ID)?.map((entry) => entry.id)).toEqual([SECRETARY_ID, 'matrix-d3b2fa65f06eba56'])

    // Transient empty drop during rebind must not flash coroom out or overwrite localStorage.
    mockChatQuery.mockReturnValue({
      data: [],
      isLoading: false,
      isReady: true,
      isError: false,
      hasFetchedFromPod: true,
      isRebinding: true,
      isFetching: true,
      refetch: vi.fn(),
    })
    rerender()
    expect(result.current.entries.map((entry) => entry.id)).toEqual([SECRETARY_ID, 'matrix-d3b2fa65f06eba56'])
    expect(readChatListCache(WEB_ID)?.map((entry) => entry.id)).toEqual([SECRETARY_ID, 'matrix-d3b2fa65f06eba56'])
  })
})
