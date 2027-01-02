import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockUseChatList = vi.fn()
const mockUseThreadList = vi.fn()
const mockUseHostSessionsCatalog = vi.fn()
const storeState = {
  selectedChatId: null as string | null,
  selectedThreadId: null as string | null,
  selectChat: vi.fn(),
  selectThread: vi.fn(),
  showRightSidebar: false,
  toggleRightSidebar: vi.fn(),
}

vi.mock('../store', () => ({
  useChatStore: (selector: (state: unknown) => unknown) => selector(storeState),
}))

vi.mock('../collections', () => ({
  LINX_DEFAULT_SECRETARY: { chatId: '__secretary__/index.ttl#this', title: 'LinX 助手' },
  isLinxDefaultSecretaryChat: (chat: { id?: string; title?: string } | null | undefined) => (
    chat?.id === '__secretary__/index.ttl#this' || chat?.title === 'AI Secretary'
  ),
  useChatList: () => mockUseChatList(),
  useThreadList: () => mockUseThreadList(),
}))

vi.mock('../features/host-sessions/host-harness-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/host-sessions/host-harness-catalog')>()
  return {
    ...actual,
    useHostSessionsCatalog: () => mockUseHostSessionsCatalog(),
  }
})

vi.mock('../data/shared-room-runtime', () => ({
  isSharedRoomChatRow: () => false,
}))

vi.mock('../components/ChatHeader', () => ({ ChatHeader: () => null }))
vi.mock('../components/ChatRightSidebar', () => ({ ChatRightSidebar: () => null }))

import { useChatLayoutConfig } from './useChatLayoutConfig'

describe('useChatLayoutConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    storeState.selectedChatId = null
    storeState.selectedThreadId = null
    mockUseChatList.mockReturnValue({ data: [] })
    mockUseThreadList.mockReturnValue({ data: [] })
    mockUseHostSessionsCatalog.mockReturnValue({ entries: [], isLoading: false, isError: false, isFetching: false, hasResolved: true, refetch: vi.fn() })
  })

  it('sets hideHeaderOnCompact on Level 1 chat list and Level 2 worker list, and clears it on Level 3', () => {
    storeState.selectedChatId = null
    storeState.selectedThreadId = null
    expect(renderHook(() => useChatLayoutConfig()).result.current.hideHeaderOnCompact).toBe(true)

    mockUseChatList.mockReturnValue({
      data: [{
        id: 'hch_worker',
        title: 'Worker Surface',
        metadata: { protocols: { hostHarness: { source: 'host-harness', surfaceRole: 'worker' } } },
      }],
    })
    mockUseThreadList.mockReturnValue({
      data: [{ id: 'hs_1', title: 'Session One' }],
    })

    storeState.selectedChatId = 'hch_worker'
    storeState.selectedThreadId = null
    const level2 = renderHook(() => useChatLayoutConfig())
    expect(level2.result.current.hideHeaderOnCompact).toBe(true)

    storeState.selectedThreadId = 'hs_1'
    const level3 = renderHook(() => useChatLayoutConfig())
    expect(level3.result.current.hideHeaderOnCompact).toBe(false)
  })

  it('keeps hideHeaderOnCompact false for regular chats and LinX 助手', () => {
    mockUseChatList.mockReturnValue({
      data: [
        { id: '__secretary__/index.ttl#this', title: 'LinX 助手' },
        { id: 'chat-1', title: '普通会话' },
      ],
    })

    storeState.selectedChatId = '__secretary__/index.ttl#this'
    expect(renderHook(() => useChatLayoutConfig()).result.current.hideHeaderOnCompact).toBe(false)

    storeState.selectedChatId = 'chat-1'
    expect(renderHook(() => useChatLayoutConfig()).result.current.hideHeaderOnCompact).toBe(false)
  })

  it('hides compact outer header for Zero-Pod catalog harness Level 2 views', () => {
    mockUseChatList.mockReturnValue({ data: [] })
    mockUseHostSessionsCatalog.mockReturnValue({
      entries: [{
        sessionKey: 'sess-1',
        harnessId: 'codex',
        harnessName: 'Codex',
        title: 'Debug CI',
        updatedAt: '2026-12-30T10:00:00.000Z',
        deviceOnline: true,
      }],
      isLoading: false,
      isError: false,
      isFetching: false,
      hasResolved: true,
      refetch: vi.fn(),
    })

    storeState.selectedChatId = 'host-harness:codex'
    storeState.selectedThreadId = null
    expect(renderHook(() => useChatLayoutConfig()).result.current.hideHeaderOnCompact).toBe(true)

    storeState.selectedThreadId = 'sess-1'
    expect(renderHook(() => useChatLayoutConfig()).result.current.hideHeaderOnCompact).toBe(false)
  })
})
