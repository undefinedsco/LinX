import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MatrixInviteApiError,
  buildInviteLinkUrl,
  buildInviteRegisterUrl,
  createRoomInvite,
  dismissInviteJoinBanner,
  fetchPublicInvitePreview,
  isInviteJoinBannerPending,
  listRoomInvites,
  markInviteJoinBannerPending,
  normalizeInviteToken,
  redeemRoomInvite,
  revokeRoomInvite,
  validateInviteIssuerOrigin,
} from './matrix-room-invites'
import { encodeQrMatrix } from '../features/invite/QrCodeSvg'
import type { MatrixInterfaceAccess, MatrixInterfaceCredential } from '@/lib/matrix/pod-interface-access'

function makeMockAccess(credential: MatrixInterfaceCredential | null): MatrixInterfaceAccess {
  return {
    get: () => credential,
    accountOrigin: () => credential?.accountOrigin ?? null,
    authorize: vi.fn(),
    importAuthorization: vi.fn(),
    release: vi.fn(),
  }
}

describe('matrix-room-invites helpers', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
  })

  it('validates only https and loopback http origins', () => {
    expect(validateInviteIssuerOrigin('https://id.undefineds.co')).toBe('https://id.undefineds.co')
    expect(validateInviteIssuerOrigin('https://id.undefineds.co/some/path?x=1')).toBe('https://id.undefineds.co')
    expect(validateInviteIssuerOrigin('http://localhost:3000/')).toBe('http://localhost:3000')
    expect(validateInviteIssuerOrigin('http://127.0.0.1:5737')).toBe('http://127.0.0.1:5737')

    expect(validateInviteIssuerOrigin('http://evil.example.com')).toBeNull()
    expect(validateInviteIssuerOrigin('javascript:alert(1)')).toBeNull()
    expect(validateInviteIssuerOrigin('https://user:pass@id.undefineds.co')).toBeNull()
    expect(validateInviteIssuerOrigin('https://id.undefineds.co\n')).toBe('https://id.undefineds.co')
    expect(validateInviteIssuerOrigin('https://id.undefineds.co/\u0000')).toBeNull()
    expect(validateInviteIssuerOrigin('')).toBeNull()
  })

  it('normalizes valid tokens and rejects path/control injection', () => {
    expect(normalizeInviteToken('inv_abc123-XYZ')).toBe('inv_abc123-XYZ')
    expect(normalizeInviteToken('  tok-1  ')).toBe('tok-1')
    expect(normalizeInviteToken('tok/evil')).toBeNull()
    expect(normalizeInviteToken('tok?x=1')).toBeNull()
    expect(normalizeInviteToken('tok#frag')).toBeNull()
    expect(normalizeInviteToken('')).toBeNull()
  })

  it('builds invite and register URLs safely', () => {
    const inviteUrl = buildInviteLinkUrl({
      token: 'tok_123',
      issuerOrigin: 'https://id.undefineds.co/extra',
      linxOrigin: 'https://linx.undefineds.co/',
    })
    expect(inviteUrl).toBe(
      'https://linx.undefineds.co/invite/tok_123?issuer=https%3A%2F%2Fid.undefineds.co',
    )

    const registerUrl = buildInviteRegisterUrl({
      issuerOrigin: 'https://id.undefineds.co',
      returnToUrl: inviteUrl,
    })
    expect(registerUrl).toBe(
      `https://id.undefineds.co/.account/login/password/register/?returnTo=${encodeURIComponent(inviteUrl)}`,
    )

    expect(() => buildInviteLinkUrl({
      token: 'tok_123',
      issuerOrigin: 'http://insecure.example.com',
    })).toThrow()
  })

  it('manages one-time join banner session flag', () => {
    expect(isInviteJoinBannerPending('chat-1')).toBe(false)
    markInviteJoinBannerPending('chat-1')
    expect(isInviteJoinBannerPending('chat-1')).toBe(true)
    expect(isInviteJoinBannerPending('chat-2')).toBe(false)
    dismissInviteJoinBanner('chat-2')
    expect(isInviteJoinBannerPending('chat-1')).toBe(true)
    dismissInviteJoinBanner('chat-1')
    expect(isInviteJoinBannerPending('chat-1')).toBe(false)
  })
})

describe('matrix-room-invites API client', () => {
  const credential: MatrixInterfaceCredential = {
    apiKey: 'sk-dGVzdDpzZWNyZXQ=',
    webId: 'https://alice.example/profile/card#me',
    accountOrigin: 'https://id.undefineds.co',
    origin: 'https://id.undefineds.co',
    podUrl: 'https://pod.example/alice/',
  }

  it('creates, lists, and revokes room invites using authenticated fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        inviteId: 'inv-1',
        roomId: '!room:example',
        token: 'tok_abc',
        joinMode: 'auto_grant',
        allowSuperAgentJoin: true,
        expiresAt: '2027-01-01T00:00:00.000Z',
        maxUses: 5,
        usedCount: 0,
        status: 'active',
        createdAt: '2026-12-28T00:00:00.000Z',
      }), { status: 201, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        invites: [{
          inviteId: 'inv-1',
          roomId: '!room:example',
          token: 'tok_abc',
          joinMode: 'auto_grant',
          allowSuperAgentJoin: true,
          expiresAt: '2027-01-01T00:00:00.000Z',
          maxUses: 5,
          usedCount: 1,
          status: 'active',
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))

    const access = makeMockAccess(credential)
    const created = await createRoomInvite({
      apiBaseUrl: 'https://id.undefineds.co',
      roomId: '!room:example',
      access,
      fetchImpl: fetchMock,
      input: {
        roomName: '产品共创群',
        joinMode: 'auto_grant',
        storageBinding: 'https://pod.example/alice/',
        allowSuperAgentJoin: true,
        expiresInSeconds: 604800,
        maxUses: 5,
      },
    })
    expect(created.inviteId).toBe('inv-1')
    expect(created.joinMode).toBe('auto_grant')
    expect(created.token).toBe('tok_abc')

    const createReq = fetchMock.mock.calls[0][0] as Request
    expect(createReq.url).toBe('https://id.undefineds.co/api/matrix/rooms/!room%3Aexample/invites')
    expect(createReq.method).toBe('POST')
    expect(createReq.headers.get('Authorization')).toBe('Bearer sk-dGVzdDpzZWNyZXQ=')
    expect(createReq.headers.get('X-Xpod-Pod-Url')).toBe('https://pod.example/alice/')
    expect(createReq.credentials).toBe('omit')
    expect(await createReq.json()).toMatchObject({
      roomName: '产品共创群',
      joinMode: 'auto_grant',
      storageBinding: 'https://pod.example/alice/',
      allowSuperAgentJoin: true,
      expiresInSeconds: 604800,
      maxUses: 5,
    })

    const listed = await listRoomInvites({
      apiBaseUrl: 'https://id.undefineds.co',
      roomId: '!room:example',
      access,
      fetchImpl: fetchMock,
    })
    expect(listed).toHaveLength(1)
    expect(listed[0].usedCount).toBe(1)

    await revokeRoomInvite({
      apiBaseUrl: 'https://id.undefineds.co',
      roomId: '!room:example',
      inviteId: 'inv-1',
      access,
      fetchImpl: fetchMock,
    })
    const revokeReq = fetchMock.mock.calls[2][0] as Request
    expect(revokeReq.url).toBe(
      'https://id.undefineds.co/api/matrix/rooms/!room%3Aexample/invites/inv-1',
    )
    expect(revokeReq.method).toBe('DELETE')
  })

  it('fetches public invite preview without credentials', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({
      token: 'tok_pub',
      roomId: '!room:example',
      roomName: '产品共创群',
      inviterName: '林舟',
      memberCount: 8,
      superAgentCount: 2,
      joinMode: 'auto_grant',
      allowSuperAgentJoin: true,
      status: 'active',
      maxUses: 10,
      usedCount: 3,
      expiresAt: '2027-01-10T00:00:00.000Z',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    const preview = await fetchPublicInvitePreview({
      issuerOrigin: 'https://id.undefineds.co',
      token: 'tok_pub',
      fetchImpl: fetchMock,
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://id.undefineds.co/api/matrix/invites/tok_pub',
      expect.objectContaining({
        method: 'GET',
        credentials: 'omit',
      }),
    )
    expect(preview.roomName).toBe('产品共创群')
    expect(preview.remainingUses).toBe(7)
    expect(preview.superAgentCount).toBe(2)
  })

  it('parses numeric epoch ms timestamps, usesCount, and inviterDisplayName from xpod', async () => {
    const expMs = Date.UTC(2027, 0, 15, 12, 0, 0)
    const createdMs = Date.UTC(2026, 11, 30, 8, 0, 0)
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        invites: [{
          inviteId: 'inv-num',
          roomId: '!room:example',
          joinMode: 'auto_grant',
          allowSuperAgentJoin: true,
          expiresAt: expMs,
          createdAt: createdMs,
          maxUses: 20,
          usesCount: 3,
          status: 'active',
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        token: 'tok_num',
        roomId: '!room:example',
        roomName: '数字时间戳群',
        inviterDisplayName: '王小二',
        expiresAt: expMs,
        maxUses: 20,
        usesCount: 3,
        status: 'active',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    const access = makeMockAccess(credential)
    const listed = await listRoomInvites({
      apiBaseUrl: 'https://id.undefineds.co',
      roomId: '!room:example',
      access,
      fetchImpl: fetchMock,
    })
    expect(listed[0]).toMatchObject({
      inviteId: 'inv-num',
      expiresAt: new Date(expMs).toISOString(),
      createdAt: new Date(createdMs).toISOString(),
      usedCount: 3,
      token: '',
    })

    const preview = await fetchPublicInvitePreview({
      issuerOrigin: 'https://id.undefineds.co',
      token: 'tok_num',
      fetchImpl: fetchMock,
    })
    expect(preview).toMatchObject({
      inviterName: '王小二',
      expiresAt: new Date(expMs).toISOString(),
      usedCount: 3,
      remainingUses: 17,
    })
  })

  it('never leaks matrix sk credential to a mismatched issuer origin on redeem and sends valid bringSuperAgent payload', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: 'pending_acl',
        roomId: '!room:other',
        message: '已提交入群申请，等待群主确认',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: 'joined',
        roomId: '!room:other',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    const access = makeMockAccess(credential)
    const result = await redeemRoomInvite({
      issuerOrigin: 'https://other-pod.example',
      token: 'tok_cross',
      input: {
        bringSuperAgent: {
          kind: 'superagent',
          agentUri: 'https://bob.example/agents/sec#this',
          displayName: 'LinX 助手',
        },
      },
      access,
      sessionFetch,
    })

    expect(result.status).toBe('pending_acl')
    const [, init] = sessionFetch.mock.calls[0]
    const headers = new Headers(init?.headers)
    expect(headers.get('Authorization')).toBeNull()
    expect(JSON.parse(String(init?.body))).toEqual({
      bringSuperAgent: {
        kind: 'superagent',
        agentUri: 'https://bob.example/agents/sec#this',
        displayName: 'LinX 助手',
      },
    })

    await redeemRoomInvite({
      issuerOrigin: 'https://other-pod.example',
      token: 'tok_cross',
      access,
      sessionFetch,
    })
    const [, secondInit] = sessionFetch.mock.calls[1]
    expect(JSON.parse(String(secondInit?.body))).toEqual({})
  })

  it('rejects insecure issuer origins and wraps API error responses', async () => {
    await expect(fetchPublicInvitePreview({
      issuerOrigin: 'http://evil.example',
      token: 'tok_1',
    })).rejects.toBeInstanceOf(MatrixInviteApiError)

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ message: '邀请已过期', code: 'invite_expired' }), {
        status: 410,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    await expect(fetchPublicInvitePreview({
      issuerOrigin: 'https://id.undefineds.co',
      token: 'tok_old',
      fetchImpl: fetchMock,
    })).rejects.toMatchObject({
      status: 410,
      code: 'invite_expired',
      message: '邀请已过期',
    })
  })
})

describe('encodeQrMatrix', () => {
  it('encodes short and typical invite URLs with valid finder, timing, and dark module', () => {
    const url = 'https://linx.undefineds.co/invite/tok_abc123456789?issuer=https%3A%2F%2Fid.undefineds.co'
    const matrix = encodeQrMatrix(url)
    const expectedSize = matrix.version * 4 + 17
    expect(matrix.size).toBe(expectedSize)
    expect(matrix.modules).toHaveLength(expectedSize * expectedSize)

    const at = (r: number, c: number) => matrix.modules[r * matrix.size + c]
    // Top-left finder center 3x3 is dark
    for (let r = 2; r <= 4; r += 1) {
      for (let c = 2; c <= 4; c += 1) {
        expect(at(r, c)).toBe(1)
      }
    }
    // Timing pattern alternating on row 6
    for (let c = 8; c < matrix.size - 8; c += 1) {
      expect(at(6, c)).toBe(c % 2 === 0 ? 1 : 0)
    }
    // Fixed dark module
    expect(at(matrix.size - 8, 8)).toBe(1)
  })
})
