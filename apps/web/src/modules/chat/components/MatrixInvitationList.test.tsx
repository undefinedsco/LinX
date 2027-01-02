import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  usePodInterfaceAccess: vi.fn(),
  useSolidDatabase: vi.fn(),
  loadMatrixInvitations: vi.fn(),
  acceptMatrixInvitation: vi.fn(),
  isInvitationBindingUsable: vi.fn(),
  rememberSharedRoom: vi.fn(async () => ({ id: 'shared-room:x' })),
  sharedRoomReferenceFromInvitation: vi.fn(),
  selectChat: vi.fn(),
}))

vi.mock('@/lib/matrix/usePodInterfaceAccess', () => ({
  usePodInterfaceAccess: mocks.usePodInterfaceAccess,
}))
vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: mocks.useSolidDatabase,
}))
vi.mock('../data/matrix-invitations', () => ({
  loadMatrixInvitations: mocks.loadMatrixInvitations,
  acceptMatrixInvitation: mocks.acceptMatrixInvitation,
  isInvitationBindingUsable: mocks.isInvitationBindingUsable,
}))
vi.mock('../data/shared-room-index', () => ({
  rememberSharedRoom: mocks.rememberSharedRoom,
}))
vi.mock('@tanstack/react-db', () => ({
  useLiveQuery: () => ({ data: [] }),
}))
vi.mock('../collections', () => ({ chatCollection: {} }))
vi.mock('../data/shared-room-reference', () => ({
  sharedRoomReferenceFromInvitation: mocks.sharedRoomReferenceFromInvitation,
}))
vi.mock('../store', () => ({
  useChatStore: (selector: (state: { selectChat: typeof mocks.selectChat }) => unknown) => (
    selector({ selectChat: mocks.selectChat })
  ),
}))

import { MatrixInterfaceAuthorizeUnavailableError } from '@/lib/matrix/pod-interface-access'
import { SWITCH_ACCOUNT_EVENT } from '@/modules/login/login-utils'
import { MatrixInvitationList } from './MatrixInvitationList'

const INVITE = {
  roomId: '!room:api.cloud.example',
  name: 'Alice Room',
  inviterWebId: 'https://alice.example/#me',
  storageBinding: 'https://pods.example/alice/',
  roomContainer: 'https://pods.example/alice/.data/chat/r/',
  chatIri: 'https://pods.example/alice/.data/chat/r/index.ttl#this',
  threadIri: 'https://pods.example/alice/.data/chat/r/index.ttl#thread',
  bindingSource: 'backend_event' as const,
  backendVerified: true,
}

const ACCESS = {
  get: () => ({ apiKey: 'sk-bob', webId: 'https://bob.example/#id', accountOrigin: 'https://id.cloud.example', origin: 'https://api.cloud.example', podUrl: 'https://pods.cloud.example/bob/' }),
  authorize: vi.fn(),
  importAuthorization: vi.fn(),
  accountOrigin: () => 'https://id.cloud.example',
  release: vi.fn(),
}

const COLD_ACCESS = {
  ...ACCESS,
  get: () => null,
  authorize: vi.fn(),
  importAuthorization: vi.fn(),
}

describe('MatrixInvitationList', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.removeItem('linx:dismiss-matrix-invite-banner:v1')
    mocks.usePodInterfaceAccess.mockReturnValue(ACCESS)
    mocks.useSolidDatabase.mockReturnValue({ db: {} })
    mocks.isInvitationBindingUsable.mockReturnValue(true)
    mocks.loadMatrixInvitations.mockResolvedValue([])
    mocks.acceptMatrixInvitation.mockResolvedValue({ roomId: INVITE.roomId, storageBinding: INVITE.storageBinding })
    mocks.sharedRoomReferenceFromInvitation.mockReturnValue({
      roomId: INVITE.roomId,
      roomContainer: INVITE.roomContainer,
      chatIri: INVITE.chatIri,
      threadIri: INVITE.threadIri,
      storageBinding: INVITE.storageBinding,
      name: INVITE.name,
    })
    mocks.rememberSharedRoom.mockResolvedValue({ id: 'shared-room:x' })
  })

  it('discovers invitations without joining', async () => {
    mocks.loadMatrixInvitations.mockResolvedValue([INVITE])
    render(<MatrixInvitationList />)

    expect(await screen.findByText('Alice Room')).toBeInTheDocument()
    expect(screen.getByText('群主邀请你加入这个群聊')).toBeInTheDocument()
    expect(mocks.acceptMatrixInvitation).not.toHaveBeenCalled()
  })

  it('joins only on explicit accept and shows a plain joined state', async () => {
    const onOpenChat = vi.fn()
    mocks.loadMatrixInvitations.mockResolvedValue([INVITE])
    render(<MatrixInvitationList onOpenChat={onOpenChat} />)

    fireEvent.click(await screen.findByRole('button', { name: '接受' }))

    await waitFor(() => expect(mocks.acceptMatrixInvitation).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(mocks.rememberSharedRoom).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('已加入群聊')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '打开' }))
    expect(mocks.selectChat).toHaveBeenCalledWith('shared-room:x')
    expect(onOpenChat).toHaveBeenCalledWith('shared-room:x')
    expect(screen.queryByText('Alice Room')).not.toBeInTheDocument()
    // No implementation details in the product flow.
    expect(screen.queryByText(/pods\.cloud\.example|不会复制/)).not.toBeInTheDocument()
  })

  it('offers explicit authorization on cold start without auto-granting', async () => {
    mocks.usePodInterfaceAccess.mockReturnValue(COLD_ACCESS)
    render(<MatrixInvitationList />)

    const button = await screen.findByRole('button', { name: '授权群聊' })
    expect(COLD_ACCESS.authorize).not.toHaveBeenCalled()
    expect(mocks.loadMatrixInvitations).not.toHaveBeenCalled()
    expect(mocks.acceptMatrixInvitation).not.toHaveBeenCalled()

    COLD_ACCESS.authorize.mockResolvedValue(undefined)
    fireEvent.click(button)
    await waitFor(() => expect(COLD_ACCESS.authorize).toHaveBeenCalledTimes(1))
  })

  it('falls back to the native grant panel when programmatic authorization is unavailable', async () => {
    mocks.usePodInterfaceAccess.mockReturnValue(COLD_ACCESS)
    COLD_ACCESS.authorize.mockRejectedValue(new MatrixInterfaceAuthorizeUnavailableError('https://id.cloud.example'))
    render(<MatrixInvitationList />)

    fireEvent.click(await screen.findByRole('button', { name: '授权群聊' }))
    expect(await screen.findByText('群聊需要一次空间授权')).toBeInTheDocument()
  })

  it('preserves pendingPostLoginPath when triggering mobile re-auth via MatrixNativeGrantPanel', async () => {
    const originalMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      onchange: null,
    }))
    window.history.replaceState({}, '', '/chat?view=invites')
    const events: Array<CustomEvent<{ preservePostLoginPath?: boolean; returnPath?: string }>> = []
    const listener = (event: Event) => {
      events.push(event as CustomEvent<{ preservePostLoginPath?: boolean; returnPath?: string }>)
    }
    window.addEventListener(SWITCH_ACCOUNT_EVENT, listener)
    try {
      mocks.usePodInterfaceAccess.mockReturnValue(COLD_ACCESS)
      COLD_ACCESS.authorize.mockRejectedValue(new MatrixInterfaceAuthorizeUnavailableError('https://id.cloud.example'))
      render(<MatrixInvitationList />)

      fireEvent.click(await screen.findByRole('button', { name: '授权群聊' }))
      fireEvent.click(await screen.findByRole('button', { name: '重新登录授权' }))

      expect(events).toHaveLength(1)
      expect(events[0]?.detail).toEqual({
        preservePostLoginPath: true,
        returnPath: '/chat?view=invites',
      })
      expect(window.sessionStorage.getItem('linx-post-login-path')).toBe('/chat?view=invites')
    } finally {
      window.removeEventListener(SWITCH_ACCOUNT_EVENT, listener)
      window.matchMedia = originalMatchMedia
      window.sessionStorage.clear()
      window.history.replaceState({}, '', '/')
    }
  })

  it('disables accept and explains an unverified binding', async () => {
    mocks.isInvitationBindingUsable.mockReturnValue(false)
    mocks.loadMatrixInvitations.mockResolvedValue([{ ...INVITE, backendVerified: false }])
    render(<MatrixInvitationList />)

    expect(await screen.findByText('这个邀请暂时不能加入')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '接受' })).toBeDisabled()
    expect(mocks.acceptMatrixInvitation).not.toHaveBeenCalled()
  })

  it('shows accept errors and retries discovery', async () => {
    mocks.loadMatrixInvitations
      .mockResolvedValueOnce([INVITE])
      .mockRejectedValueOnce(new Error('群聊服务拒绝了这次邀请'))
    mocks.acceptMatrixInvitation.mockRejectedValueOnce(new Error('邀请已失效'))
    render(<MatrixInvitationList />)

    fireEvent.click(await screen.findByRole('button', { name: '接受' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('邀请已失效')

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(mocks.loadMatrixInvitations).toHaveBeenCalledTimes(2))
    expect(await screen.findByRole('alert')).toHaveTextContent('群聊服务拒绝了这次邀请')
  })

  it('allows dismissing the optional group authorization banner', async () => {
    mocks.usePodInterfaceAccess.mockReturnValue(COLD_ACCESS)
    render(<MatrixInvitationList />)

    expect(await screen.findByRole('button', { name: '授权群聊' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '暂不显示群聊授权提示' }))

    expect(screen.queryByRole('button', { name: '授权群聊' })).not.toBeInTheDocument()
    expect(window.localStorage.getItem('linx:dismiss-matrix-invite-banner:v1')).toBe('true')
  })

  it('returns null when unauthorized and hideWhenUnauthorized is true', () => {
    mocks.usePodInterfaceAccess.mockReturnValue(COLD_ACCESS)
    const { container } = render(<MatrixInvitationList hideWhenUnauthorized />)

    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole('button', { name: '授权群聊' })).not.toBeInTheDocument()
    expect(window.localStorage.getItem('linx:dismiss-matrix-invite-banner:v1')).toBeNull()
  })

  it('renders real invitations when authorized even if hideWhenUnauthorized is true', async () => {
    mocks.loadMatrixInvitations.mockResolvedValue([INVITE])
    render(<MatrixInvitationList hideWhenUnauthorized />)

    expect(await screen.findByText('Alice Room')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '接受' })).toBeInTheDocument()
  })

  it('calls onDismiss instead of persisting dismissal when controlled', async () => {
    mocks.usePodInterfaceAccess.mockReturnValue(COLD_ACCESS)
    window.localStorage.setItem('linx:dismiss-matrix-invite-banner:v1', 'true')
    const onDismiss = vi.fn()
    render(<MatrixInvitationList hideWhenUnauthorized={false} onDismiss={onDismiss} />)

    expect(await screen.findByRole('button', { name: '授权群聊' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '暂不显示群聊授权提示' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('calls onAuthorized after explicit authorization completes', async () => {
    mocks.usePodInterfaceAccess.mockReturnValue(COLD_ACCESS)
    COLD_ACCESS.authorize.mockResolvedValue(undefined)
    const onAuthorized = vi.fn()
    render(<MatrixInvitationList hideWhenUnauthorized={false} onAuthorized={onAuthorized} />)

    fireEvent.click(await screen.findByRole('button', { name: '授权群聊' }))
    await waitFor(() => expect(onAuthorized).toHaveBeenCalledTimes(1))
  })

  it('renders nothing without an authorized access or database', () => {
    mocks.usePodInterfaceAccess.mockReturnValue(null)
    const { container } = render(<MatrixInvitationList />)
    expect(container).toBeEmptyDOMElement()
  })

  it('finds an invitation that could not be read at first, and one that arrives later', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      mocks.usePodInterfaceAccess.mockReturnValue(ACCESS)
      mocks.useSolidDatabase.mockReturnValue({ db: {} })
      mocks.isInvitationBindingUsable.mockReturnValue(true)
      mocks.loadMatrixInvitations
        .mockRejectedValueOnce(new Error('暂时读不到'))
        .mockResolvedValueOnce([INVITE])
        .mockRejectedValueOnce(new Error('暂时读不到'))
        .mockResolvedValue([INVITE, { ...INVITE, roomId: '!later:api.cloud.example', name: 'Later Room' }])
      const view = render(<MatrixInvitationList />)
      expect(await screen.findByRole('alert')).toHaveTextContent('暂时读不到')

      await vi.advanceTimersByTimeAsync(15_000)
      expect(await screen.findByText('Alice Room')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).toBeNull()

      // A look that fails in between changes nothing on screen.
      await vi.advanceTimersByTimeAsync(15_000)
      expect(screen.getByText('Alice Room')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).toBeNull()

      await vi.advanceTimersByTimeAsync(15_000)
      expect(await screen.findByText('Later Room')).toBeInTheDocument()

      view.unmount()
      const looks = mocks.loadMatrixInvitations.mock.calls.length
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mocks.loadMatrixInvitations).toHaveBeenCalledTimes(looks)
    } finally {
      vi.useRealTimers()
    }
  })
})
