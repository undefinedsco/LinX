import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  connect: vi.fn(),
  selectChat: vi.fn(),
  rememberSharedRoom: vi.fn(),
  fetchPublicInvitePreview: vi.fn(),
  redeemRoomInvite: vi.fn(),
  setPendingPostLoginPath: vi.fn(),
  isMobile: false,
  isLoggedIn: false,
  sessionFetch: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
}))

vi.mock('@tanstack/react-db', () => ({
  useLiveQuery: () => ({ data: [] }),
}))

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({
    session: {
      info: { isLoggedIn: mocks.isLoggedIn, webId: mocks.isLoggedIn ? 'https://bob.example/profile/card#me' : undefined },
      fetch: mocks.sessionFetch,
    },
    sessionRequestInProgress: false,
  }),
}))

vi.mock('@/modules/login/hooks/use-oidc-connect', () => ({
  useOidcConnect: () => ({ connect: mocks.connect }),
}))

vi.mock('@/modules/login/login-utils', () => ({
  setPendingPostLoginPath: mocks.setPendingPostLoginPath,
}))

vi.mock('@/lib/matrix/usePodInterfaceAccess', () => ({
  usePodInterfaceAccess: () => null,
}))

vi.mock('@/lib/pwa/pwa-runtime', () => ({
  usePwaEnvironment: () => ({
    env: {
      platform: mocks.isMobile ? 'ios' : 'desktop',
      isMobile: mocks.isMobile,
      isStandalone: false,
      isNativeApp: false,
      supportsServiceWorker: true,
      supportsWebPush: false,
      notificationPermission: 'default',
    },
    canInstall: false,
    promptInstall: vi.fn(),
    requestNotifications: vi.fn(),
  }),
}))

vi.mock('@/modules/layout/PwaGuideDialog', () => ({
  PwaGuideDialog: ({ open }: { open: boolean }) => (open ? <div data-testid="pwa-guide-dialog">PWA Guide</div> : null),
}))

vi.mock('../../collections', () => ({
  chatCollection: {},
}))

vi.mock('../../store', () => ({
  useChatStore: (selector: (state: unknown) => unknown) => selector({ selectChat: mocks.selectChat }),
}))

vi.mock('../../data/shared-room-index', () => ({
  rememberSharedRoom: mocks.rememberSharedRoom,
}))

vi.mock('../../data/matrix-room-invites', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/matrix-room-invites')>()
  return {
    ...actual,
    fetchPublicInvitePreview: mocks.fetchPublicInvitePreview,
    redeemRoomInvite: mocks.redeemRoomInvite,
  }
})

import { InviteLandingPage } from './InviteLandingPage'
import { isInviteJoinBannerPending } from '../../data/matrix-room-invites'

const basePreview = {
  token: 'tok_hello',
  roomId: '!room:example',
  roomName: '设计评审群',
  inviterName: 'Alice',
  memberCount: 5,
  superAgentCount: 2,
  joinMode: 'auto_grant' as const,
  allowSuperAgentJoin: true,
  status: 'active' as const,
  expiresAt: '2027-01-10T00:00:00.000Z',
  maxUses: 10,
  usedCount: 2,
  remainingUses: 8,
  issuerOrigin: 'https://id.undefineds.co',
  storageBinding: 'https://pod.example/alice/',
  roomContainer: 'https://pod.example/alice/chats/room-1/',
  chatIri: 'https://pod.example/alice/chats/room-1/index.ttl#this',
  threadIri: 'https://pod.example/alice/chats/room-1/threads/t1.ttl#this',
}

describe('InviteLandingPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.sessionStorage.clear()
    mocks.isLoggedIn = false
    mocks.isMobile = false
    mocks.fetchPublicInvitePreview.mockResolvedValue(basePreview)
    mocks.connect.mockResolvedValue(undefined)
    mocks.rememberSharedRoom.mockResolvedValue({ id: 'local-shared-chat-1' })
    mocks.navigate.mockResolvedValue(undefined)
  })

  it('renders public preview and unauthenticated register/login/download CTAs', async () => {
    render(<InviteLandingPage token="tok_hello" issuer="https://id.undefineds.co" />)

    expect(await screen.findByText('设计评审群')).toBeInTheDocument()
    expect(screen.getByText('Alice')).toBeInTheDocument()
    expect(screen.getByText('5 位成员')).toBeInTheDocument()
    expect(screen.getByText('2 个 SuperAgent')).toBeInTheDocument()
    expect(screen.getByText('剩余名额：8')).toBeInTheDocument()

    const registerLink = screen.getByRole('link', { name: '没有账号？创建账号并直接进群' })
    expect(registerLink.getAttribute('href')).toContain(
      'https://id.undefineds.co/.account/login/password/register/?returnTo=',
    )

    const downloadLink = screen.getByRole('link', { name: '下载 LinX 客户端' })
    expect(downloadLink).toHaveAttribute('href', 'https://github.com/undefinedsco/LinX/releases/latest')

    // Trigger OIDC login with return path preserved
    fireEvent.click(screen.getByRole('button', { name: '已有账号，登录并加入' }))
    await waitFor(() => {
      expect(mocks.setPendingPostLoginPath).toHaveBeenCalledWith(
        '/invite/tok_hello?issuer=https%3A%2F%2Fid.undefineds.co',
      )
      expect(mocks.connect).toHaveBeenCalledWith('https://id.undefineds.co', {
        returnToMicroAppId: 'chat',
        authorizationSurface: 'window',
      })
    })
  })

  it('opens PwaGuideDialog on mobile when tapping download link', async () => {
    mocks.isMobile = true
    render(<InviteLandingPage token="tok_hello" issuer="https://id.undefineds.co" />)
    await screen.findByText('设计评审群')

    fireEvent.click(screen.getByRole('button', { name: '下载 LinX 客户端' }))
    expect(screen.getByTestId('pwa-guide-dialog')).toBeInTheDocument()
  })

  it('redeems invite when logged in, remembers shared room, sets join banner flag, and navigates to /chat', async () => {
    mocks.isLoggedIn = true
    mocks.redeemRoomInvite.mockResolvedValue({
      status: 'joined',
      roomId: '!room:example',
      roomName: '设计评审群',
      storageBinding: basePreview.storageBinding,
      roomContainer: basePreview.roomContainer,
      chatIri: basePreview.chatIri,
      threadIri: basePreview.threadIri,
      message: null,
    })

    render(<InviteLandingPage token="tok_hello" issuer="https://id.undefineds.co" />)
    await screen.findByText('设计评审群')

    fireEvent.click(screen.getByRole('checkbox', { name: '同时携带我的 SuperAgent 加入群聊' }))
    fireEvent.click(screen.getByRole('button', { name: '立即加入群聊' }))

    await waitFor(() => {
      expect(mocks.redeemRoomInvite).toHaveBeenCalledWith(expect.objectContaining({
        issuerOrigin: 'https://id.undefineds.co',
        token: 'tok_hello',
        input: { bringSuperAgent: true },
      }))
      expect(mocks.rememberSharedRoom).toHaveBeenCalledTimes(1)
      expect(mocks.selectChat).toHaveBeenCalledWith('local-shared-chat-1')
      expect(isInviteJoinBannerPending('local-shared-chat-1')).toBe(true)
      expect(mocks.navigate).toHaveBeenCalledWith({ to: '/$microAppId', params: { microAppId: 'chat' } })
    })
  })

  it('shows friendly pending_acl waiting state when owner approval is required', async () => {
    mocks.isLoggedIn = true
    mocks.redeemRoomInvite.mockResolvedValue({
      status: 'pending_acl',
      roomId: '!room:example',
      roomName: '设计评审群',
      storageBinding: null,
      roomContainer: null,
      chatIri: null,
      threadIri: null,
      message: '已提交入群申请，等待群主确认',
    })

    render(<InviteLandingPage token="tok_hello" issuer="https://id.undefineds.co" />)
    await screen.findByText('设计评审群')

    fireEvent.click(screen.getByRole('button', { name: '立即加入群聊' }))
    expect(await screen.findByTestId('invite-pending-acl')).toBeInTheDocument()
    expect(screen.getByText('已提交入群申请，等待群主确认')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '刷新状态' })).toBeInTheDocument()
  })

  it('rejects insecure issuer query parameters before fetching', async () => {
    render(<InviteLandingPage token="tok_hello" issuer="http://insecure.example.com" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('仅支持 HTTPS 或本机回环地址')
    expect(mocks.fetchPublicInvitePreview).not.toHaveBeenCalled()
  })
})
