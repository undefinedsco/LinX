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
  db: {} as unknown,
  dbStatus: 'ready' as 'ready' | 'initializing' | 'idle' | 'error',
  podBaseUrl: 'https://pod.example/bob/' as string | null,
  chatRows: [] as Array<{ id: string; metadata?: Record<string, unknown> | null }>,
  secretaryAgent: { id: 'https://pod.example/bob/.data/agents/__secretary__#this', name: 'LinX 助手' } as { id: string; name?: string } | undefined,
  matrixAccess: null as null | {
    get: () => unknown
    authorize: ReturnType<typeof vi.fn>
    accountOrigin: () => string | null
  },
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
}))

vi.mock('@tanstack/react-db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-db')>()
  return {
    ...actual,
    useLiveQuery: () => ({ data: mocks.chatRows }),
  }
})

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({ db: mocks.db, status: mocks.dbStatus }),
}))

vi.mock('@/lib/data/current-pod-base', () => ({
  resolveCurrentPodBaseUrl: () => mocks.podBaseUrl,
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
  usePodInterfaceAccess: () => mocks.matrixAccess,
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
  LINX_DEFAULT_SECRETARY: { agentId: '__secretary__' },
  chatCollection: {},
}))

vi.mock('../../contacts-port', () => ({
  agentCollection: {
    get: () => mocks.secretaryAgent,
    state: { values: () => (mocks.secretaryAgent ? [mocks.secretaryAgent] : []) },
  },
}))

vi.mock('../../store', () => ({
  useChatStore: (selector: (state: unknown) => unknown) => selector({ selectChat: mocks.selectChat }),
}))

vi.mock('../../data/shared-room-index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/shared-room-index')>()
  return {
    ...actual,
    rememberSharedRoom: mocks.rememberSharedRoom,
  }
})

vi.mock('../../data/matrix-room-invites', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/matrix-room-invites')>()
  return {
    ...actual,
    fetchPublicInvitePreview: mocks.fetchPublicInvitePreview,
    redeemRoomInvite: mocks.redeemRoomInvite,
  }
})

import {
  InviteLandingPage,
  readPendingAutoJoinToken,
  setPendingAutoJoinToken,
} from './InviteLandingPage'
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
    mocks.db = {}
    mocks.dbStatus = 'ready'
    mocks.podBaseUrl = 'https://pod.example/bob/'
    mocks.chatRows = []
    mocks.secretaryAgent = { id: 'https://pod.example/bob/.data/agents/__secretary__#this', name: 'LinX 助手' }
    mocks.matrixAccess = null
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
    expect(screen.getByText('2 个 AI 助手')).toBeInTheDocument()
    expect(screen.getByText('剩余名额：8')).toBeInTheDocument()
    expect(screen.queryByText(/SuperAgent/)).not.toBeInTheDocument()

    const registerLink = screen.getByRole('link', { name: '没有账号？创建账号并直接进群' })
    expect(registerLink.getAttribute('href')).toContain(
      'https://id.undefineds.co/.account/login/password/register/?returnTo=',
    )
    // Prevent real navigation in jsdom while testing click handler side effects.
    registerLink.addEventListener('click', (event) => event.preventDefault())
    fireEvent.click(registerLink)
    expect(readPendingAutoJoinToken()).toBe('tok_hello')
    expect(mocks.setPendingPostLoginPath).toHaveBeenCalledWith(
      '/invite/tok_hello?issuer=https%3A%2F%2Fid.undefineds.co',
    )

    window.sessionStorage.clear()
    mocks.setPendingPostLoginPath.mockClear()

    const downloadLink = screen.getByRole('link', { name: '下载 LinX 客户端' })
    expect(downloadLink).toHaveAttribute('href', 'https://github.com/undefinedsco/LinX/releases/latest')

    // Trigger OIDC login with return path and auto-join token preserved
    fireEvent.click(screen.getByRole('button', { name: '已有账号，登录并加入' }))
    await waitFor(() => {
      expect(readPendingAutoJoinToken()).toBe('tok_hello')
      expect(mocks.setPendingPostLoginPath).toHaveBeenCalledWith(
        '/invite/tok_hello?issuer=https%3A%2F%2Fid.undefineds.co',
      )
      expect(mocks.connect).toHaveBeenCalledWith('https://id.undefineds.co', {
        returnToMicroAppId: 'chat',
        authorizationSurface: 'window',
      })
    })
  })

  it('folds custom space URL under 高级选项 and avoids forcing window auth surface on mobile', async () => {
    mocks.isMobile = true
    render(<InviteLandingPage token="tok_hello" issuer="https://id.undefineds.co" />)
    await screen.findByText('设计评审群')

    expect(screen.queryByLabelText('自定义空间地址')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '高级选项' }))
    expect(screen.getByLabelText('自定义空间地址')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '已有账号，登录并加入' }))
    await waitFor(() => {
      expect(mocks.connect).toHaveBeenCalledWith('https://id.undefineds.co', {
        returnToMicroAppId: 'chat',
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

    fireEvent.click(screen.getByRole('checkbox', { name: '同时携带我的 AI 助手加入群聊' }))
    fireEvent.click(screen.getByRole('button', { name: '立即加入群聊' }))

    await waitFor(() => {
      expect(mocks.redeemRoomInvite).toHaveBeenCalledWith(expect.objectContaining({
        issuerOrigin: 'https://id.undefineds.co',
        token: 'tok_hello',
        input: {
          bringSuperAgent: {
            kind: 'superagent',
            agentUri: 'https://pod.example/bob/.data/agents/__secretary__#this',
            displayName: 'LinX 助手',
          },
        },
      }))
      expect(mocks.rememberSharedRoom).toHaveBeenCalledTimes(1)
      expect(mocks.selectChat).toHaveBeenCalledWith('local-shared-chat-1')
      expect(isInviteJoinBannerPending('local-shared-chat-1')).toBe(true)
      expect(mocks.navigate).toHaveBeenCalledWith({ to: '/$microAppId', params: { microAppId: 'chat' } })
    })
  })

  it('disables SuperAgent checkbox when unavailable and deduplicates existing owner rooms', async () => {
    mocks.isLoggedIn = true
    mocks.secretaryAgent = undefined
    mocks.podBaseUrl = null
    mocks.chatRows = [{
      id: 'existing-owner-chat',
      metadata: { protocols: { matrix: { roomId: '!room:example' } } },
    }]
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

    const checkbox = screen.getByRole('checkbox', { name: /同时携带我的 AI 助手加入群聊/ })
    expect(checkbox).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '立即加入群聊' }))

    await waitFor(() => {
      expect(mocks.redeemRoomInvite).toHaveBeenCalledWith(expect.objectContaining({
        input: undefined,
      }))
      expect(mocks.rememberSharedRoom).not.toHaveBeenCalled()
      expect(mocks.selectChat).toHaveBeenCalledWith('existing-owner-chat')
      expect(mocks.navigate).toHaveBeenCalledWith({ to: '/$microAppId', params: { microAppId: 'chat' } })
    })
  })

  it('hands off joined shared room via sessionStorage when Solid database is not ready yet', async () => {
    const { readPendingSharedRoomJoin } = await import('../../data/shared-room-index')
    mocks.isLoggedIn = true
    mocks.db = null
    mocks.dbStatus = 'error'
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

    fireEvent.click(screen.getByRole('button', { name: '立即加入群聊' }))
    await waitFor(() => {
      expect(mocks.rememberSharedRoom).not.toHaveBeenCalled()
      expect(readPendingSharedRoomJoin()).toMatchObject({
        roomId: '!room:example',
        storageBinding: basePreview.storageBinding,
      })
      expect(mocks.navigate).toHaveBeenCalledWith({ to: '/$microAppId', params: { microAppId: 'chat' } })
    })
  })

  it('authorizes matrixAccess before redeeming when no credential is cached, and aborts on auth failure', async () => {
    mocks.isLoggedIn = true
    let credential: unknown = null
    const authorize = vi.fn().mockImplementation(async () => {
      credential = {
        apiKey: 'sk-authorized',
        webId: 'https://bob.example/profile/card#me',
        accountOrigin: 'https://id.undefineds.co',
        origin: 'https://id.undefineds.co',
        podUrl: 'https://pod.example/bob/',
      }
    })
    const access = {
      get: () => credential,
      authorize,
      accountOrigin: () => 'https://id.undefineds.co',
    }
    mocks.matrixAccess = access
    mocks.redeemRoomInvite.mockResolvedValueOnce({
      status: 'joined',
      roomId: '!room:example',
      roomName: '设计评审群',
      storageBinding: basePreview.storageBinding,
      roomContainer: basePreview.roomContainer,
      chatIri: basePreview.chatIri,
      threadIri: basePreview.threadIri,
      message: null,
    })

    const { unmount } = render(<InviteLandingPage token="tok_hello" issuer="https://id.undefineds.co" />)
    await screen.findByText('设计评审群')
    fireEvent.click(screen.getByRole('button', { name: '立即加入群聊' }))

    await waitFor(() => {
      expect(authorize).toHaveBeenCalledTimes(1)
      expect(mocks.redeemRoomInvite).toHaveBeenCalledWith(expect.objectContaining({
        access,
      }))
    })
    expect(authorize.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.redeemRoomInvite.mock.invocationCallOrder[0],
    )
    unmount()

    // On authorization failure, never fall back to DPoP redeemRoomInvite
    mocks.redeemRoomInvite.mockClear()
    const failAuthorize = vi.fn().mockRejectedValueOnce(new Error('用户取消了授权'))
    mocks.matrixAccess = {
      get: () => null,
      authorize: failAuthorize,
      accountOrigin: () => 'https://id.undefineds.co',
    }
    render(<InviteLandingPage token="tok_hello" issuer="https://id.undefineds.co" />)
    await screen.findByText('设计评审群')
    fireEvent.click(screen.getByRole('button', { name: '立即加入群聊' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('用户取消了授权')
    expect(failAuthorize).toHaveBeenCalledTimes(1)
    expect(mocks.redeemRoomInvite).not.toHaveBeenCalled()
  })

  it('shows waiting state when logged in and matrixAccess is not ready yet during db init', async () => {
    mocks.isLoggedIn = true
    mocks.db = null
    mocks.dbStatus = 'initializing'
    mocks.matrixAccess = null
    render(<InviteLandingPage token="tok_hello" issuer="https://id.undefineds.co" />)
    await screen.findByText('设计评审群')

    const button = screen.getByRole('button', { name: '正在准备空间授权…' })
    expect(button).toBeDisabled()
  })

  it('auto-redeems once when returning signed in with a matching pendingAutoJoinToken on auto_grant', async () => {
    mocks.isLoggedIn = true
    setPendingAutoJoinToken('tok_hello')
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

    await waitFor(() => {
      expect(mocks.redeemRoomInvite).toHaveBeenCalledTimes(1)
      expect(readPendingAutoJoinToken()).toBeNull()
      expect(mocks.selectChat).toHaveBeenCalledWith('local-shared-chat-1')
      expect(mocks.navigate).toHaveBeenCalledWith({ to: '/$microAppId', params: { microAppId: 'chat' } })
    })
  })

  it('shows softened pending_acl waiting state, polls periodically, and cleans up on unmount', async () => {
    vi.useFakeTimers()
    try {
      mocks.isLoggedIn = true
      mocks.redeemRoomInvite.mockResolvedValue({
        status: 'pending_acl',
        roomId: '!room:example',
        roomName: '设计评审群',
        storageBinding: null,
        roomContainer: null,
        chatIri: null,
        threadIri: null,
        message: '已申请，通过后会通知你',
      })

      const { unmount } = render(<InviteLandingPage token="tok_hello" issuer="https://id.undefineds.co" />)
      await vi.waitFor(() => expect(screen.getByText('设计评审群')).toBeInTheDocument())

      fireEvent.click(screen.getByRole('button', { name: '立即加入群聊' }))
      await vi.waitFor(() => expect(screen.getByTestId('invite-pending-acl')).toBeInTheDocument())
      expect(screen.getByText('已申请，通过后会通知你')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '刷新状态' })).toBeInTheDocument()
      expect(mocks.redeemRoomInvite).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(5000)
      expect(mocks.redeemRoomInvite).toHaveBeenCalledTimes(2)

      unmount()
      await vi.advanceTimersByTimeAsync(10000)
      expect(mocks.redeemRoomInvite).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops silent pending_acl polling when the server returns a terminal 404/410 error', async () => {
    vi.useFakeTimers()
    try {
      const { MatrixInviteApiError } = await import('../../data/matrix-room-invites')
      mocks.isLoggedIn = true
      mocks.redeemRoomInvite
        .mockResolvedValueOnce({
          status: 'pending_acl',
          roomId: '!room:example',
          roomName: '设计评审群',
          storageBinding: null,
          roomContainer: null,
          chatIri: null,
          threadIri: null,
          message: '已申请，通过后会通知你',
        })
        .mockRejectedValueOnce(new MatrixInviteApiError('邀请已过期', 410))

      render(<InviteLandingPage token="tok_hello" issuer="https://id.undefineds.co" />)
      await vi.waitFor(() => expect(screen.getByText('设计评审群')).toBeInTheDocument())

      fireEvent.click(screen.getByRole('button', { name: '立即加入群聊' }))
      await vi.waitFor(() => expect(screen.getByTestId('invite-pending-acl')).toBeInTheDocument())

      await vi.advanceTimersByTimeAsync(5000)
      await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('邀请已过期'))
      expect(mocks.redeemRoomInvite).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(15000)
      expect(mocks.redeemRoomInvite).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects insecure issuer query parameters before fetching with plain Chinese copy', async () => {
    render(<InviteLandingPage token="tok_hello" issuer="http://insecure.example.com" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('请输入有效的 https:// 地址')
    expect(mocks.fetchPublicInvitePreview).not.toHaveBeenCalled()
  })
})
