import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { consumePendingPostLoginPath, clearPendingPostLoginPath } from '@/modules/login/login-utils'
import { DeviceApprovePage, formatDeviceVerificationCode, resolvePodUrl } from './DeviceApprovePage'

const mockNavigate = vi.fn()
const mockSessionFetch = vi.fn()
const mockGlobalFetch = vi.fn()
const mockSessionState = {
  isLoggedIn: true,
  webId: 'https://id.undefineds.co/alice/profile/card#me',
  sessionRequestInProgress: false,
}

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
}))

vi.mock('@/providers/solid-session-provider', () => ({
  useSession: () => ({
    session: {
      info: {
        isLoggedIn: mockSessionState.isLoggedIn,
        webId: mockSessionState.webId,
      },
      fetch: mockSessionFetch,
    },
    sessionRequestInProgress: mockSessionState.sessionRequestInProgress,
  }),
}))

vi.mock('@/lib/pwa/pwa-runtime', () => ({
  usePwaEnvironment: () => ({
    env: {
      platform: 'iphone',
      isStandalone: false,
      isNativeApp: false,
      isMobile: true,
      supportsServiceWorker: false,
      supportsWebPush: false,
      notificationPermission: 'default',
    },
  }),
}))

vi.mock('@/modules/layout/PwaGuideDialog', () => ({
  PwaGuideDialog: () => null,
}))

function jsonResponse(data: unknown, init: { status?: number } = {}): Response {
  const status = init.status ?? 200
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
  } as unknown as Response
}

function mockDeviceInfo(overrides: Record<string, unknown> = {}) {
  return jsonResponse({
    userCode: 'XK92-M4P1',
    deviceName: 'Mac-mini.local',
    deviceRole: 'workstation',
    hostname: 'Mac-mini.local',
    status: 'pending',
    expiresAt: '2026-12-31T00:00:00.000Z',
    ...overrides,
  })
}

function mockAccountMint(overrides: {
  accountResponse?: Response
  clientCredentialsUrl?: string
  credentialResponse?: Response
} = {}) {
  const apiOrigin = 'https://id.undefineds.co'
  const clientCredentialsUrl = overrides.clientCredentialsUrl ?? `${apiOrigin}/.account/client-credentials/`
  mockGlobalFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith(`${apiOrigin}/v1/auth/device/info`)) {
      return mockDeviceInfo()
    }
    if (url === `${apiOrigin}/.account/`) {
      return overrides.accountResponse ?? jsonResponse({
        controls: { account: { clientCredentials: clientCredentialsUrl } },
      })
    }
    if (url === clientCredentialsUrl && init?.method === 'POST') {
      return overrides.credentialResponse ?? jsonResponse({ id: 'cred-1', secret: 'secret-1' }, { status: 201 })
    }
    return new Response('not found', { status: 404 })
  })
  return { clientCredentialsUrl }
}

describe('DeviceApprovePage', () => {
  beforeEach(() => {
    mockNavigate.mockReset()
    mockSessionFetch.mockReset()
    mockGlobalFetch.mockReset()
    vi.stubGlobal('fetch', mockGlobalFetch)
    clearPendingPostLoginPath()
    mockSessionState.isLoggedIn = true
    mockSessionState.webId = 'https://id.undefineds.co/alice/profile/card#me'
    mockSessionState.sessionRequestInProgress = false
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('formats 8-char verification codes cleanly', () => {
    expect(formatDeviceVerificationCode('ab12cd34')).toBe('AB12-CD34')
    expect(formatDeviceVerificationCode('ab12-cd34-extra')).toBe('AB12-CD34')
    expect(formatDeviceVerificationCode('xy')).toBe('XY')
  })

  it('derives a Pod root URL from the WebID', () => {
    expect(resolvePodUrl('https://id.undefineds.co/alice/profile/card#me')).toBe('https://id.undefineds.co/alice/')
    expect(resolvePodUrl('https://alice.undefineds.cn/profile/card#me')).toBe('https://alice.undefineds.cn/')
    expect(resolvePodUrl(undefined)).toBe('')
  })

  it('persists /device?code=... as post-login return path when unauthenticated', () => {
    mockSessionState.isLoggedIn = false
    render(<DeviceApprovePage initialCode="ab12cd34" />)

    expect(screen.getByText('请先登录你的 LinX 账号')).toBeInTheDocument()
    expect(consumePendingPostLoginPath()).toBe('/device?code=AB12-CD34')
    expect(screen.getByText('设备扫码配对')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '批准新设备接入你的空间' })).toBeInTheDocument()
    expect(screen.queryByText('无头设备配对')).not.toBeInTheDocument()
    expect(screen.queryByText(/批准无头设备接入你的 Pod/)).not.toBeInTheDocument()
  })

  it('looks up device info, mints credentials, and approves via /v1/auth/device/approve', async () => {
    mockAccountMint()
    mockSessionFetch.mockResolvedValueOnce(jsonResponse({ deviceName: 'Mac-mini.local' }))

    render(<DeviceApprovePage initialCode="XK92M4P1" />)

    const input = screen.getByLabelText('1. 核对 8 位配对码') as HTMLInputElement
    expect(input.value).toBe('XK92-M4P1')

    // Device info lookup fills the real requesting device details.
    expect(await screen.findByTestId('device-info-card')).toHaveTextContent('Mac-mini.local')
    expect(mockGlobalFetch).toHaveBeenCalledWith(
      'https://id.undefineds.co/v1/auth/device/info?user_code=XK92-M4P1',
      expect.objectContaining({ method: 'GET' }),
    )

    fireEvent.click(screen.getByRole('button', { name: /移动控制端/ }))
    fireEvent.click(screen.getByRole('button', { name: '批准接入' }))

    await waitFor(() => {
      expect(screen.getByTestId('device-approved-receipt')).toBeInTheDocument()
    })

    // Credentials were minted from the account origin with cookies included.
    expect(mockGlobalFetch).toHaveBeenCalledWith(
      'https://id.undefineds.co/.account/',
      expect.objectContaining({
        credentials: 'include',
        headers: { Accept: 'application/json' },
      }),
    )
    expect(mockGlobalFetch).toHaveBeenCalledWith(
      'https://id.undefineds.co/.account/client-credentials/',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          name: 'xpod-device:Mac-mini.local',
          webId: 'https://id.undefineds.co/alice/profile/card#me',
        }),
      }),
    )

    expect(mockSessionFetch).toHaveBeenCalledWith(
      'https://id.undefineds.co/v1/auth/device/approve',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userCode: 'XK92-M4P1',
          webId: 'https://id.undefineds.co/alice/profile/card#me',
          podUrl: 'https://id.undefineds.co/alice/',
          clientId: 'cred-1',
          clientSecret: 'secret-1',
          role: 'controller',
          workspacePaths: ['~/develop'],
        }),
      }),
    )
    expect(screen.getByText('Mac-mini.local 已批准接入')).toBeInTheDocument()
    expect(screen.getByText(/设备将在几秒内自动上线/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '回到助手对话' })).toBeInTheDocument()
  })

  it('falls back to the account origin handoff when casting cookies is blocked', async () => {
    mockGlobalFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://id.undefineds.co/v1/auth/device/info')) {
        return mockDeviceInfo()
      }
      if (url === 'https://id.undefineds.co/.account/') {
        return new Response('unauthorized', { status: 401 })
      }
      return new Response('not found', { status: 404 })
    })

    render(<DeviceApprovePage initialCode="XK92M4P1" />)
    await screen.findByTestId('device-info-card')

    fireEvent.click(screen.getByRole('button', { name: '批准接入' }))

    const handoff = await screen.findByTestId('device-approval-handoff')
    expect(handoff).toBeInTheDocument()
    const link = screen.getByRole('link', { name: '前往账号页完成设备授权' })
    expect(link).toHaveAttribute(
      'href',
      'https://id.undefineds.co/v1/auth/device?user_code=XK92-M4P1',
    )
    expect(link).toHaveAttribute('target', '_blank')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(mockSessionFetch).not.toHaveBeenCalled()
  })

  it('falls back to the account origin handoff when clientCredentials control is missing', async () => {
    mockGlobalFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://id.undefineds.co/v1/auth/device/info')) {
        return mockDeviceInfo()
      }
      if (url === 'https://id.undefineds.co/.account/') {
        return jsonResponse({ controls: { account: {} } })
      }
      return new Response('not found', { status: 404 })
    })

    render(<DeviceApprovePage initialCode="XK92M4P1" />)
    await screen.findByTestId('device-info-card')

    fireEvent.click(screen.getByRole('button', { name: '批准接入' }))
    await screen.findByTestId('device-approval-handoff')
    expect(screen.getByRole('link', { name: '前往账号页完成设备授权' })).toHaveAttribute(
      'href',
      'https://id.undefineds.co/v1/auth/device?user_code=XK92-M4P1',
    )
  })

  it('rejects cross-origin advertised clientCredentials URL and hands off safely', async () => {
    mockGlobalFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://id.undefineds.co/v1/auth/device/info')) {
        return mockDeviceInfo()
      }
      if (url === 'https://id.undefineds.co/.account/') {
        return jsonResponse({
          controls: { account: { clientCredentials: 'https://evil.example/.account/client-credentials/' } },
        })
      }
      throw new Error(`Unexpected fetch to ${url}`)
    })

    render(<DeviceApprovePage initialCode="XK92M4P1" />)
    await screen.findByTestId('device-info-card')

    fireEvent.click(screen.getByRole('button', { name: '批准接入' }))
    await screen.findByTestId('device-approval-handoff')
    expect(mockGlobalFetch).not.toHaveBeenCalledWith(
      'https://evil.example/.account/client-credentials/',
      expect.anything(),
    )
    expect(mockSessionFetch).not.toHaveBeenCalled()
  })

  it('calls /v1/auth/device/deny on reject', async () => {
    mockAccountMint()
    mockSessionFetch.mockResolvedValueOnce(jsonResponse({ ok: true }))

    render(<DeviceApprovePage initialCode="XK92M4P1" />)
    await screen.findByTestId('device-info-card')

    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))

    await waitFor(() => {
      expect(screen.getByTestId('device-rejected-receipt')).toBeInTheDocument()
    })
    expect(mockSessionFetch).toHaveBeenCalledWith(
      'https://id.undefineds.co/v1/auth/device/deny',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userCode: 'XK92-M4P1' }),
      }),
    )
    // Deny does not mint credentials.
    expect(mockGlobalFetch).not.toHaveBeenCalledWith(
      'https://id.undefineds.co/.account/',
      expect.anything(),
    )
  })

  it('shows a friendly message when approve returns 404/501', async () => {
    mockAccountMint()
    mockSessionFetch.mockResolvedValueOnce(new Response('Not Found', { status: 404 }))

    render(<DeviceApprovePage initialCode="ABCD-EF12" />)
    fireEvent.click(screen.getByRole('button', { name: '批准接入' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('当前服务端暂未开启设备码配对，请确认空间服务已更新。')
    })
  })

  it('shows a friendly message when deny returns 501', async () => {
    mockAccountMint()
    mockSessionFetch.mockResolvedValueOnce(new Response('Not Implemented', { status: 501 }))

    render(<DeviceApprovePage initialCode="ABCD-EF12" />)
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('当前服务端暂未开启设备码配对，请确认空间服务已更新。')
    })
  })

  it('ignores a failed device info lookup and lets the user continue', async () => {
    mockAccountMint()
    mockGlobalFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://id.undefineds.co/v1/auth/device/info')) {
        return new Response('Not Found', { status: 404 })
      }
      return new Response('not found', { status: 404 })
    })
    mockSessionFetch.mockResolvedValueOnce(jsonResponse({ ok: true }))

    render(<DeviceApprovePage initialCode="ABCD-EF12" />)

    await waitFor(() => {
      expect(screen.getByText('暂未查询到该配对码对应的设备信息，你仍可继续核对并批准。')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: '批准接入' }))
    await screen.findByTestId('device-approval-handoff')
  })
})
