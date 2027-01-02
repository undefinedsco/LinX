import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listRoomInvites: vi.fn(),
  createRoomInvite: vi.fn(),
  revokeRoomInvite: vi.fn(),
  sessionFetch: vi.fn(),
  toast: vi.fn(),
  matrixAccess: {
    get: vi.fn(() => ({
      apiKey: 'sk-test',
      webId: 'https://alice.example/profile/card#me',
      accountOrigin: 'https://id.undefineds.co',
      origin: 'https://id.undefineds.co',
      podUrl: 'https://pod.example/alice/',
    })),
    accountOrigin: vi.fn(() => 'https://id.undefineds.co'),
    authorize: vi.fn(),
    importAuthorization: vi.fn(),
    release: vi.fn(),
  },
}))

vi.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }))
vi.mock('@/lib/matrix/usePodInterfaceAccess', () => ({ usePodInterfaceAccess: () => mocks.matrixAccess }))
vi.mock('@/providers/solid-database-provider', () => ({ useSolidDatabase: () => ({ db: null }) }))
vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({ session: { fetch: mocks.sessionFetch, info: { webId: 'https://alice.example/profile/card#me' } } }),
}))
vi.mock('@/lib/data/current-pod-base', () => ({ resolveCurrentPodBaseUrl: () => 'https://pod.example/alice/' }))

vi.mock('../../data/matrix-room-invites', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/matrix-room-invites')>()
  return {
    ...actual,
    listRoomInvites: mocks.listRoomInvites,
    createRoomInvite: mocks.createRoomInvite,
    revokeRoomInvite: mocks.revokeRoomInvite,
  }
})

import { GroupInviteLinkSection, clearInviteTokenCacheForTests } from './GroupInviteLinkSection'

describe('GroupInviteLinkSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearInviteTokenCacheForTests()
    mocks.listRoomInvites.mockResolvedValue([])
    mocks.sessionFetch.mockReset()
    mocks.sessionFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ credential: { status: 'active' } }), { status: 201 })
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 })
    })
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    })
  })

  it('opens dialog, creates an auto_grant invite with QR code, copies URL, and revokes it', async () => {
    const createdInvite = {
      inviteId: 'inv-1',
      roomId: '!room:example',
      token: 'tok_created_1',
      joinMode: 'auto_grant' as const,
      allowSuperAgentJoin: true,
      expiresAt: '2027-01-04T00:00:00.000Z',
      maxUses: 20,
      usedCount: 0,
      status: 'active' as const,
      createdAt: '2026-12-28T00:00:00.000Z',
      storageBinding: 'https://pod.example/alice/',
      roomContainer: null,
      chatIri: null,
      threadIri: null,
    }
    mocks.createRoomInvite.mockResolvedValue(createdInvite)
    mocks.revokeRoomInvite.mockResolvedValue(undefined)

    render(
      <GroupInviteLinkSection
        roomId="!room:example"
        roomName="产品共创群"
        storageBinding="https://pod.example/alice/"
      />,
    )

    fireEvent.click(screen.getByText('邀请链接'))
    await waitFor(() => expect(mocks.listRoomInvites).toHaveBeenCalledTimes(1))

    // Options start collapsed with compact default summary
    expect(screen.getByText('默认：7天 · 20人 · 免审批 · 可携助手')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: '持链接直接进群（免审批）' })).not.toBeInTheDocument()

    // Expand options
    fireEvent.click(screen.getByRole('button', { name: '自定义设置' }))
    expect(screen.getByRole('switch', { name: '持链接直接进群（免审批）' })).toHaveAttribute('data-state', 'checked')

    // Change expiry to 24小时 and keep 20 次
    fireEvent.click(screen.getByRole('button', { name: '24小时' }))
    fireEvent.click(screen.getByRole('button', { name: '20 次' }))
    fireEvent.click(screen.getByRole('button', { name: '生成邀请链接' }))

    await waitFor(() => expect(mocks.createRoomInvite).toHaveBeenCalledWith(
      expect.objectContaining({
        roomId: '!room:example',
        input: expect.objectContaining({
          roomName: '产品共创群',
          joinMode: 'auto_grant',
          expiresInSeconds: 86400,
          maxUses: 20,
          allowSuperAgentJoin: true,
          storageBinding: 'https://pod.example/alice/',
        }),
      }),
    ))

    expect(await screen.findByTestId('selected-invite-card')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '「产品共创群」邀请二维码' })).toBeInTheDocument()

    // Copy link
    fireEvent.click(screen.getByRole('button', { name: '复制链接' }))
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      expect.stringContaining('/invite/tok_created_1?issuer=https%3A%2F%2Fid.undefineds.co'),
    ))

    // Revoke invite
    fireEvent.click(screen.getByRole('button', { name: '撤销邀请' }))
    await waitFor(() => expect(mocks.revokeRoomInvite).toHaveBeenCalledWith(
      expect.objectContaining({
        roomId: '!room:example',
        inviteId: 'inv-1',
      }),
    ))
    await waitFor(() => expect(screen.queryByTestId('invite-row-inv-1')).not.toBeInTheDocument())
  })

  it('allows toggling to owner_approval mode', async () => {
    mocks.createRoomInvite.mockResolvedValue({
      inviteId: 'inv-2',
      roomId: '!room:example',
      token: 'tok_approval',
      joinMode: 'owner_approval',
      allowSuperAgentJoin: false,
      expiresAt: null,
      maxUses: 1,
      usedCount: 0,
      status: 'active',
      createdAt: null,
      storageBinding: null,
      roomContainer: null,
      chatIri: null,
      threadIri: null,
    })

    render(<GroupInviteLinkSection roomId="!room:example" roomName="内部群" defaultOpen />)
    await waitFor(() => expect(mocks.listRoomInvites).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('button', { name: '自定义设置' }))
    fireEvent.click(screen.getByRole('switch', { name: '持链接直接进群（免审批）' }))
    fireEvent.click(screen.getByRole('switch', { name: '允许携带 AI 助手' }))
    fireEvent.click(screen.getByRole('button', { name: '1 次' }))
    fireEvent.click(screen.getByRole('button', { name: '生成邀请链接' }))

    await waitFor(() => expect(mocks.createRoomInvite).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          joinMode: 'owner_approval',
          allowSuperAgentJoin: false,
          maxUses: 1,
        }),
      }),
    ))
  })

  it('shows Web Share button when navigator.share is supported and shares the invite URL', async () => {
    const shareMock = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { share: shareMock })
    mocks.listRoomInvites.mockResolvedValue([{
      inviteId: 'inv-share',
      roomId: '!room:example',
      token: 'tok_share',
      joinMode: 'auto_grant',
      allowSuperAgentJoin: true,
      expiresAt: null,
      maxUses: 5,
      usedCount: 0,
      status: 'active',
      createdAt: null,
      storageBinding: null,
      roomContainer: null,
      chatIri: null,
      threadIri: null,
    }])

    try {
      render(<GroupInviteLinkSection roomId="!room:example" roomName="分享群" defaultOpen />)
      expect(await screen.findByLabelText('允许携带 AI 助手')).toBeInTheDocument()
      expect(screen.getByLabelText('永久有效')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: '分享' }))
      await waitFor(() => expect(shareMock).toHaveBeenCalledWith(expect.objectContaining({
        url: expect.stringContaining('/invite/tok_share?issuer='),
      })))
    } finally {
      delete (navigator as { share?: unknown }).share
    }
  })

  it('hides copy/qr/share on invites without cached token and merges cached tokens on refresh', async () => {
    mocks.listRoomInvites.mockResolvedValueOnce([{
      inviteId: 'inv-old',
      roomId: '!room:example',
      token: '',
      joinMode: 'auto_grant',
      allowSuperAgentJoin: true,
      expiresAt: null,
      maxUses: 20,
      usedCount: 2,
      status: 'active',
      createdAt: null,
      storageBinding: null,
      roomContainer: null,
      chatIri: null,
      threadIri: null,
    }])

    render(<GroupInviteLinkSection roomId="!room:example" roomName="旧链接群" defaultOpen />)
    const row = await screen.findByTestId('invite-row-inv-old')
    expect(row).toHaveTextContent('仅创建时可复制')
    expect(row).toHaveTextContent('2/20')
    expect(screen.queryByRole('button', { name: '查看二维码' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '复制该邀请链接' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '撤销邀请' })).toBeInTheDocument()

    // Create a fresh invite and verify its token survives a refresh even when GET omits token
    mocks.createRoomInvite.mockResolvedValueOnce({
      inviteId: 'inv-cached',
      roomId: '!room:example',
      token: 'tok_cached_1',
      joinMode: 'auto_grant',
      allowSuperAgentJoin: true,
      expiresAt: null,
      maxUses: 20,
      usedCount: 0,
      status: 'active',
      createdAt: null,
      storageBinding: null,
      roomContainer: null,
      chatIri: null,
      threadIri: null,
    })
    mocks.listRoomInvites.mockResolvedValueOnce([{
      inviteId: 'inv-cached',
      roomId: '!room:example',
      token: '',
      joinMode: 'auto_grant',
      allowSuperAgentJoin: true,
      expiresAt: null,
      maxUses: 20,
      usedCount: 1,
      status: 'active',
      createdAt: null,
      storageBinding: null,
      roomContainer: null,
      chatIri: null,
      threadIri: null,
    }])

    fireEvent.click(screen.getByRole('button', { name: '生成邀请链接' }))
    await waitFor(() => expect(screen.getByTestId('invite-row-inv-cached')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(screen.getByTestId('invite-row-inv-cached')).toHaveTextContent('1/20'))
    expect(screen.getByTestId('invite-row-inv-cached')).not.toHaveTextContent('仅创建时可复制')
    expect(screen.getByRole('button', { name: '复制该邀请链接' })).toBeInTheDocument()
  })

  it('opens the invite dialog when openRequest is bumped and consumes the request', async () => {
    const onOpenRequestConsumed = vi.fn()
    render(
      <GroupInviteLinkSection
        roomId="!room:example"
        roomName="单人建群"
        openRequest={1}
        onOpenRequestConsumed={onOpenRequestConsumed}
      />,
    )

    expect(await screen.findByRole('heading', { name: '群聊邀请链接' })).toBeInTheDocument()
    await waitFor(() => expect(mocks.listRoomInvites).toHaveBeenCalledTimes(1))
    expect(onOpenRequestConsumed).toHaveBeenCalledTimes(1)
  })

  it('registers an owner task-credential grant once for auto_grant when none is active, without logging apiKey', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    mocks.createRoomInvite.mockResolvedValue({
      inviteId: 'inv-grant-1',
      roomId: '!room:example',
      token: 'tok_grant_1',
      joinMode: 'auto_grant',
      allowSuperAgentJoin: true,
      expiresAt: null,
      maxUses: 20,
      usedCount: 0,
      status: 'active',
      createdAt: null,
      storageBinding: null,
      roomContainer: null,
      chatIri: null,
      threadIri: null,
    })

    try {
      render(<GroupInviteLinkSection roomId="!room:example" roomName="免审批群" defaultOpen />)
      await waitFor(() => expect(mocks.listRoomInvites).toHaveBeenCalled())
      expect(screen.getByText('免审批直入将授权当前服务器代为向新成员开通本群目录权限')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: '生成邀请链接' }))
      await waitFor(() => expect(mocks.createRoomInvite).toHaveBeenCalledTimes(1))

      const calls = mocks.sessionFetch.mock.calls as Array<[string, RequestInit?]>
      expect(calls).toHaveLength(2)
      expect(calls[0][0]).toBe('https://id.undefineds.co/api/ai/task-credentials')
      expect(calls[0][1]?.method).toBe('GET')
      expect(calls[1][0]).toBe('https://id.undefineds.co/api/ai/task-credentials')
      expect(calls[1][1]?.method).toBe('POST')
      expect(JSON.parse(String(calls[1][1]?.body))).toEqual({ apiKey: 'sk-test' })

      for (const spy of [warnSpy, infoSpy, logSpy]) {
        for (const args of spy.mock.calls) {
          expect(JSON.stringify(args)).not.toContain('sk-test')
        }
      }
    } finally {
      warnSpy.mockRestore()
      infoSpy.mockRestore()
      logSpy.mockRestore()
    }
  })

  it('skips POST /api/ai/task-credentials when an active grant exists or when joinMode is owner_approval', async () => {
    mocks.sessionFetch.mockResolvedValue(new Response(JSON.stringify({ data: [{ status: 'active' }] }), { status: 200 }))
    mocks.createRoomInvite.mockResolvedValue({
      inviteId: 'inv-grant-2',
      roomId: '!room:example',
      token: 'tok_grant_2',
      joinMode: 'auto_grant',
      allowSuperAgentJoin: true,
      expiresAt: null,
      maxUses: 20,
      usedCount: 0,
      status: 'active',
      createdAt: null,
      storageBinding: null,
      roomContainer: null,
      chatIri: null,
      threadIri: null,
    })

    const { rerender } = render(<GroupInviteLinkSection roomId="!room:example" roomName="已有授权群" defaultOpen />)
    await waitFor(() => expect(mocks.listRoomInvites).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: '生成邀请链接' }))
    await waitFor(() => expect(mocks.createRoomInvite).toHaveBeenCalledTimes(1))
    expect(mocks.sessionFetch).toHaveBeenCalledTimes(1)
    expect((mocks.sessionFetch.mock.calls[0] as [string, RequestInit?])[1]?.method).toBe('GET')

    // Toggle to owner_approval: neither GET nor POST task-credentials should be called.
    mocks.sessionFetch.mockClear()
    rerender(<GroupInviteLinkSection roomId="!room:example" roomName="已有授权群" defaultOpen />)
    fireEvent.click(screen.getByRole('button', { name: '自定义设置' }))
    fireEvent.click(screen.getByRole('switch', { name: '持链接直接进群（免审批）' }))
    expect(screen.queryByText('免审批直入将授权当前服务器代为向新成员开通本群目录权限')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '生成邀请链接' }))
    await waitFor(() => expect(mocks.createRoomInvite).toHaveBeenCalledTimes(2))
    expect(mocks.sessionFetch).not.toHaveBeenCalled()
  })
})
