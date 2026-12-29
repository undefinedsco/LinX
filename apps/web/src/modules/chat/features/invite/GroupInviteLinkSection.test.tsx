import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listRoomInvites: vi.fn(),
  createRoomInvite: vi.fn(),
  revokeRoomInvite: vi.fn(),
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
  useSession: () => ({ session: { fetch: vi.fn(), info: { webId: 'https://alice.example/profile/card#me' } } }),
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

import { GroupInviteLinkSection } from './GroupInviteLinkSection'

describe('GroupInviteLinkSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listRoomInvites.mockResolvedValue([])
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

    // Defaults to auto_grant ON
    expect(screen.getByRole('switch', { name: '持链接直接进群（免审批）' })).toHaveAttribute('data-state', 'checked')

    // Change max uses to 20 and expiry to 24小时
    fireEvent.click(screen.getByRole('button', { name: '24小时' }))
    fireEvent.click(screen.getByRole('button', { name: '20 次' }))
    fireEvent.click(screen.getByRole('button', { name: '生成邀请链接' }))

    await waitFor(() => expect(mocks.createRoomInvite).toHaveBeenCalledWith(
      expect.objectContaining({
        roomId: '!room:example',
        input: expect.objectContaining({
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
      expect(await screen.findByText('· 可携 AI 助手')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: '分享' }))
      await waitFor(() => expect(shareMock).toHaveBeenCalledWith(expect.objectContaining({
        url: expect.stringContaining('/invite/tok_share?issuer='),
      })))
    } finally {
      delete (navigator as { share?: unknown }).share
    }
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
})
