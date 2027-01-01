import { StrictMode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@inrupt/solid-client-authn-browser'

const sharedRef = {
  roomId: '!room:example',
  roomContainer: 'https://pods.example/alice/.data/chat/r/',
  chatIri: 'https://pods.example/alice/.data/chat/r/index.ttl#this',
  threadIri: 'https://pods.example/alice/.data/chat/r/index.ttl#thread',
  storageBinding: 'https://pods.example/alice/',
  name: 'StrictMode 群聊',
}

const mocks = vi.hoisted(() => ({
  openSharedRoomRuntime: vi.fn(),
  createLocalChatKitFetch: vi.fn(),
  matrixAccess: {
    get: vi.fn(() => null),
    accountOrigin: vi.fn(() => 'https://id.example'),
    authorize: vi.fn(),
    importAuthorization: vi.fn(),
    release: vi.fn(async () => undefined),
  },
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({ db: null }),
}))
vi.mock('@/lib/matrix/usePodInterfaceAccess', () => ({
  usePodInterfaceAccess: () => mocks.matrixAccess,
}))
vi.mock('@tanstack/react-db', () => ({
  useLiveQuery: () => ({ data: [{ id: 'shared-1', metadata: { sharedRoom: sharedRef } }] }),
}))
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))
vi.mock('../../collections', () => ({
  chatCollection: {},
  projectChatSummary: (row: unknown) => row,
  useThreadList: () => ({ data: [] }),
}))
vi.mock('../host-sessions/host-harness-catalog', () => ({
  buildHostHarnessCatalogChats: () => [],
  findHostHarnessCatalogThread: () => null,
  isCatalogOnlyHostHarnessChat: () => false,
  readChatHarnessId: () => null,
  useHostSessionsCatalog: () => ({
    entries: [],
    entriesForChat: () => [],
    isDiscoveredForChat: () => false,
  }),
}))
vi.mock('../../data/shared-room-runtime', () => ({
  isSharedRoomChatRow: () => true,
  sharedRoomReferenceForSelection: () => sharedRef,
  openSharedRoomRuntime: (...args: unknown[]) => mocks.openSharedRoomRuntime(...args),
}))
vi.mock('../../services/chatkit-local/fetch-handler', () => ({
  createLocalChatKitFetch: (...args: unknown[]) => mocks.createLocalChatKitFetch(...args),
  unavailableResponse: () => new Response(null, { status: 503 }),
}))

import { useLocalChatRuntime } from './useLocalChatRuntime'

function Harness() {
  const runtime = useLocalChatRuntime({
    session: { info: { webId: 'https://bob.example/profile/card#me' }, fetch: vi.fn() } as unknown as Session,
    selectedThreadId: 't-1',
    selectedChatId: 'shared-1',
    sendDisabled: false,
  })
  return (
    <div>
      <div data-testid="auth-error">{runtime.matrixAuthorizationError ?? 'none'}</div>
      <div data-testid="item-count">{runtime.threadItems.length}</div>
    </div>
  )
}

describe('useLocalChatRuntime StrictMode lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.openSharedRoomRuntime.mockResolvedValue({
      reference: sharedRef,
      loadMessages: vi.fn(async () => [
        {
          id: '2026/12/30/messages.ttl#m1',
          role: 'user',
          content: 'Alice: hello under StrictMode',
          createdAt: '2026-12-30T18:00:00Z',
        },
      ]),
      send: vi.fn(),
    })
  })

  it('loads shared-room messages cleanly under React StrictMode without throwing 共享群聊已关闭。', async () => {
    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    )

    await waitFor(() => expect(screen.getByTestId('item-count')).toHaveTextContent('1'))
    expect(screen.getByTestId('auth-error')).toHaveTextContent('none')
    expect(mocks.openSharedRoomRuntime).toHaveBeenCalledTimes(2)
  })
})
