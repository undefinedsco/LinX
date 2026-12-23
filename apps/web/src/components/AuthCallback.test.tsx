import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearPendingLoginAttempt,
  clearPendingPostLoginMicroAppId,
  ensurePendingPostLoginMicroAppId,
  setPendingLoginAttempt,
} from '@/modules/login/login-utils'

const connectMock = vi.fn()
const handleIncomingRedirectMock = vi.fn()
const consumePendingRedirectMock = vi.fn()
const onRedirectMock = vi.fn()
const onSuccessMock = vi.fn()
const onErrorMock = vi.fn()
const sessionErrorListeners = new Set<(error: unknown, description?: unknown) => void>()

const sessionState = {
  info: {
    isLoggedIn: false,
    sessionId: 'session-1',
  },
  sessionRequestInProgress: false,
}

function rendererCallbackUrl() {
  return `${window.location.origin}/auth/callback?code=abc&state=xyz`
}

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({
    session: {
      info: sessionState.info,
      handleIncomingRedirect: handleIncomingRedirectMock,
      events: {
        on: (eventName: string, listener: (error: unknown, description?: unknown) => void) => {
          if (eventName === 'error') sessionErrorListeners.add(listener)
        },
        removeListener: (eventName: string, listener: (error: unknown, description?: unknown) => void) => {
          if (eventName === 'error') sessionErrorListeners.delete(listener)
        },
      },
    },
    sessionRequestInProgress: sessionState.sessionRequestInProgress,
  }),
}))

vi.mock('@/modules/login/hooks/use-oidc-connect', () => ({
  useOidcConnect: () => ({
    connect: connectMock,
  }),
}))

import SolidAuthCallback from './AuthCallback'

describe('AuthCallback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionState.info.isLoggedIn = false
    sessionState.info.sessionId = 'session-1'
    sessionState.sessionRequestInProgress = false
    handleIncomingRedirectMock.mockResolvedValue({ isLoggedIn: false })
    consumePendingRedirectMock.mockResolvedValue(null)
    onRedirectMock.mockReturnValue(() => {})
    sessionErrorListeners.clear()
    clearPendingLoginAttempt()
    clearPendingPostLoginMicroAppId()
    window.localStorage.removeItem('solidClientAuthn:currentSession')
    window.localStorage.removeItem('solidClientAuthenticationUser:session-1')
    window.localStorage.removeItem('solidClientAuthn:secure:solidClientAuthenticationUser:session-1')
    window.sessionStorage.clear()
    window.history.replaceState({}, '', '/auth/callback')
    delete window.xpodDesktop
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('calls onSuccess when the session resolves', async () => {
    sessionState.info.isLoggedIn = true
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(onSuccessMock).toHaveBeenCalledTimes(1)
    })
  })

  it('calls onSuccess once login is established even if the provider is still finishing background work', async () => {
    sessionState.info.isLoggedIn = true
    sessionState.sessionRequestInProgress = true
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(onSuccessMock).toHaveBeenCalledTimes(1)
    })
  })

  it('waits for the current session key before calling onSuccess', async () => {
    sessionState.info.isLoggedIn = true

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    expect(onSuccessMock).not.toHaveBeenCalled()

    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')

    await waitFor(() => {
      expect(onSuccessMock).toHaveBeenCalledTimes(1)
    })
  })

  it('repairs the current session key from persisted Inrupt session metadata', async () => {
    sessionState.info.isLoggedIn = true
    window.localStorage.setItem(
      'solidClientAuthenticationUser:session-1',
      JSON.stringify({
        isLoggedIn: 'true',
        webId: 'https://id.undefineds.co/alice/profile/card#me',
      }),
    )

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(onSuccessMock).toHaveBeenCalledTimes(1)
    })
    expect(window.localStorage.getItem('solidClientAuthn:currentSession')).toBe('session-1')
  })

  it('recognizes Inrupt secure session storage immediately without polling timeout', async () => {
    vi.useFakeTimers()
    sessionState.info.isLoggedIn = true
    window.localStorage.setItem(
      'solidClientAuthenticationUser:session-1',
      JSON.stringify({
        issuer: 'https://id.undefineds.co',
        redirectUrl: 'https://linx.example/auth/callback',
        clientId: 'dynamic-client',
        keepAlive: 'true',
      }),
    )
    window.localStorage.setItem(
      'solidClientAuthn:secure:solidClientAuthenticationUser:session-1',
      JSON.stringify({
        isLoggedIn: 'true',
        webId: 'https://id.undefineds.co/alice/profile/card#me',
      }),
    )

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)
    await act(async () => {})

    // Detected on the very first check without waiting for any poll or 1.5s/10s timeout
    expect(onSuccessMock).toHaveBeenCalledTimes(1)
    expect(window.localStorage.getItem('solidClientAuthn:currentSession')).toBe('session-1')
  })

  it('restores a Desktop loopback redirect from the pending main-process callback', async () => {
    consumePendingRedirectMock.mockResolvedValueOnce('http://127.0.0.1:43123/auth/callback?code=abc&state=xyz')
    handleIncomingRedirectMock.mockImplementationOnce(async () => {
      window.localStorage.setItem(
        'solidClientAuthenticationUser:session-1',
        JSON.stringify({
          isLoggedIn: 'true',
          webId: 'https://id.undefineds.co/alice/profile/card#me',
        }),
      )
      return {
        isLoggedIn: true,
        sessionId: 'session-1',
        webId: 'https://id.undefineds.co/alice/profile/card#me',
      }
    })
    window.xpodDesktop = {
      auth: {
        consumePendingRedirect: consumePendingRedirectMock,
        onRedirect: onRedirectMock,
      },
    } as any

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(handleIncomingRedirectMock).toHaveBeenCalledWith({
        url: rendererCallbackUrl(),
        restorePreviousSession: false,
      })
    })
    await waitFor(() => {
      expect(onSuccessMock).toHaveBeenCalledTimes(1)
    })
    expect(window.localStorage.getItem('solidClientAuthn:currentSession')).toBe('session-1')
  })

  it('uses the preserved loopback callback URL after the renderer routes to /auth/callback', async () => {
    const loopbackRedirectUrl = 'http://127.0.0.1:43123/auth/callback?code=abc&state=xyz'
    window.history.replaceState({}, '', '/auth/callback?code=abc&state=xyz')
    window.sessionStorage.setItem('linx-desktop-auth-redirect-url', loopbackRedirectUrl)
    handleIncomingRedirectMock.mockImplementationOnce(async () => {
      window.history.replaceState({}, '', rendererCallbackUrl())
      window.localStorage.setItem(
        'solidClientAuthenticationUser:session-1',
        JSON.stringify({ isLoggedIn: 'true' }),
      )
      return { isLoggedIn: true, sessionId: 'session-1' }
    })
    window.xpodDesktop = {
      auth: {
        consumePendingRedirect: consumePendingRedirectMock,
        onRedirect: onRedirectMock,
      },
    } as any

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(handleIncomingRedirectMock).toHaveBeenCalledWith({
        url: rendererCallbackUrl(),
        restorePreviousSession: false,
      })
    })
    await waitFor(() => {
      expect(onSuccessMock).toHaveBeenCalledTimes(1)
    })
    expect(window.location.pathname).toBe('/auth/callback')
  })

  it('restores a preserved Desktop loopback callback while the provider reports background work', async () => {
    const loopbackRedirectUrl = 'http://127.0.0.1:43123/auth/callback?code=abc&state=xyz'
    sessionState.sessionRequestInProgress = true
    window.history.replaceState({}, '', '/auth/callback?code=abc&state=xyz')
    window.sessionStorage.setItem('linx-desktop-auth-redirect-url', loopbackRedirectUrl)
    handleIncomingRedirectMock.mockImplementationOnce(async () => {
      window.localStorage.setItem(
        'solidClientAuthenticationUser:session-1',
        JSON.stringify({ isLoggedIn: 'true' }),
      )
      return { isLoggedIn: true, sessionId: 'session-1' }
    })
    window.xpodDesktop = {
      auth: {
        consumePendingRedirect: consumePendingRedirectMock,
        onRedirect: onRedirectMock,
      },
    } as any

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(handleIncomingRedirectMock).toHaveBeenCalledWith({
        url: rendererCallbackUrl(),
        restorePreviousSession: false,
      })
    })
    await waitFor(() => {
      expect(onSuccessMock).toHaveBeenCalledTimes(1)
    })
    expect(window.sessionStorage.getItem('linx-desktop-auth-redirect-url')).toBeNull()
  })

  it('clears the stale session after an invalid Desktop callback client error', async () => {
    consumePendingRedirectMock.mockResolvedValueOnce('http://127.0.0.1:43123/auth/callback?code=abc&state=xyz')
    window.localStorage.setItem('solidClientAuthn:currentSession', 'stale-session')
    window.localStorage.setItem('solidClientAuthenticationUser:stale-session', JSON.stringify({
      clientId: 'stale-client',
    }))
    handleIncomingRedirectMock.mockImplementationOnce(async () => {
      for (const listener of sessionErrorListeners) {
        listener('redirect', new Error('Unknown client'))
      }
      return undefined
    })
    window.xpodDesktop = {
      auth: {
        consumePendingRedirect: consumePendingRedirectMock,
        onRedirect: onRedirectMock,
      },
    } as any

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(screen.getByText('登录凭据已失效，请重新登录。')).toBeTruthy()
    })
    expect(window.localStorage.getItem('solidClientAuthn:currentSession')).toBeNull()
  })


  it('retries transient Desktop callback restore fetch failures', async () => {
    consumePendingRedirectMock.mockResolvedValueOnce('http://127.0.0.1:43123/auth/callback?code=abc&state=xyz')
    handleIncomingRedirectMock
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockImplementationOnce(async () => {
        sessionState.info.isLoggedIn = true
        window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
        window.localStorage.setItem(
          'solidClientAuthenticationUser:session-1',
          JSON.stringify({
            isLoggedIn: 'true',
            webId: 'https://id.undefineds.co/alice/profile/card#me',
          }),
        )
        return {
          isLoggedIn: true,
          sessionId: 'session-1',
          webId: 'https://id.undefineds.co/alice/profile/card#me',
        }
      })
    window.xpodDesktop = {
      auth: {
        consumePendingRedirect: consumePendingRedirectMock,
        onRedirect: onRedirectMock,
      },
    } as any

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(handleIncomingRedirectMock).toHaveBeenCalledTimes(2)
      expect(onSuccessMock).toHaveBeenCalledTimes(1)
    })
  })

  it('does not stay on the callback spinner forever when no session is restored', async () => {
    vi.useFakeTimers()

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    expect(screen.getByText('正在验证身份')).toBeTruthy()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })

    expect(screen.getByText('登录未完成')).toBeTruthy()
    expect(screen.getByText('登录未完成，请重试。')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重新登录' })).toBeTruthy()
    expect(onSuccessMock).not.toHaveBeenCalled()
  })

  it('renders a retry action for the last Cloud attempt', async () => {
    setPendingLoginAttempt({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'files',
    })
    window.history.replaceState({}, '', '/auth/callback?error=access_denied&error_description=Denied')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    expect(screen.getByText('Denied')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试云端登录' }))

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledWith('https://cloud.example.com', expect.objectContaining({
        authorizationSurface: 'window',
        returnToMicroAppId: 'files',
        accountIssuerUrl: 'https://cloud.example.com',
        storageProviderUrl: 'https://cloud.example.com',
        authorizationQuery: undefined,
      }))
    })
  })

  it('preserves Local provisioning context when retrying a Local SP attempt', async () => {
    setPendingLoginAttempt({
      issuerUrl: 'https://id.undefineds.co',
      accountIssuerUrl: 'https://id.undefineds.co',
      accountIssuerLabel: 'Cloud',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
      storageProviderUrl: 'https://node-0000.undefineds.co',
      storageProviderLabel: 'Local',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
    })
    window.history.replaceState({}, '', '/auth/callback?error=access_denied')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    fireEvent.click(screen.getByRole('button', { name: '重试本机空间' }))

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledWith('https://id.undefineds.co', expect.objectContaining({
        authorizationSurface: 'embedded',
        returnToMicroAppId: 'chat',
        route: 'local',
        accountIssuerUrl: 'https://id.undefineds.co',
        accountIssuerLabel: 'Cloud',
        storageProviderUrl: 'https://node-0000.undefineds.co',
        storageProviderLabel: 'Local',
        authorizationQuery: {
          provisionCode: 'pc-123',
        },
      }))
    })
  })

  it('falls back to interactive Local auth after a silent Local attempt returns login_required', async () => {
    setPendingLoginAttempt({
      issuerUrl: 'https://id.undefineds.co',
      accountIssuerUrl: 'https://id.undefineds.co',
      accountIssuerLabel: 'Cloud',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
      storageProviderUrl: 'https://node-0000.undefineds.co',
      storageProviderLabel: 'Local',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
      prompt: 'none',
    })
    window.history.replaceState({}, '', '/auth/callback?error=login_required')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledWith('https://id.undefineds.co', expect.objectContaining({
        authorizationSurface: 'embedded',
        returnToMicroAppId: 'chat',
        route: 'local',
        accountIssuerUrl: 'https://id.undefineds.co',
        accountIssuerLabel: 'Cloud',
        storageProviderUrl: 'https://node-0000.undefineds.co',
        storageProviderLabel: 'Local',
        authorizationQuery: {
          provisionCode: 'pc-123',
        },
      }))
    })
    expect(screen.queryByText('认证服务器拒绝了请求')).toBeNull()
  })

  it('falls back to interactive auth when an SDK silent restore returns consent_required without a pending attempt', async () => {
    window.history.replaceState({}, '', '/auth/callback?error=consent_required&error_description=requested%20scopes%20not%20granted&iss=https%3A%2F%2Fnode-0000.undefineds.co%2F')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledWith('https://node-0000.undefineds.co/', { prompt: 'consent' })
    })
    expect(screen.queryByText(/requested scopes not granted/)).toBeNull()
  })

  it('shows an error instead of looping when the restored-issuer fallback already ran', async () => {
    window.sessionStorage.setItem('linx-auth-silent-restore-fallback', '1')
    window.history.replaceState({}, '', '/auth/callback?error=consent_required&error_description=requested%20scopes%20not%20granted&iss=https%3A%2F%2Fnode-0000.undefineds.co%2F')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(screen.getByText(/requested scopes not granted/)).toBeInTheDocument()
    })
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('falls back to interactive auth when a silent Desktop attempt returns interaction_required via loopback', async () => {
    setPendingLoginAttempt({
      issuerUrl: 'http://localhost:5737',
      accountIssuerUrl: 'http://localhost:5737',
      accountIssuerLabel: 'Standalone',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
      storageProviderUrl: 'http://localhost:5737',
      storageProviderLabel: 'Standalone',
      prompt: 'none',
    })
    consumePendingRedirectMock.mockResolvedValueOnce(
      'http://127.0.0.1:43123/auth/callback?error=interaction_required&error_description=An%20account%20cookie%20is%20required.',
    )
    window.xpodDesktop = {
      auth: {
        consumePendingRedirect: consumePendingRedirectMock,
        onRedirect: onRedirectMock,
      },
    } as any

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledWith('http://localhost:5737', expect.objectContaining({
        authorizationSurface: 'embedded',
        returnToMicroAppId: 'chat',
      }))
    })
    expect(screen.queryByText(/account cookie is required/)).toBeNull()
  })

  it('renders a retry action for the last Local attempt', async () => {
    setPendingLoginAttempt({
      issuerUrl: 'http://localhost:5737',
      authorizationSurface: 'window',
      returnToMicroAppId: 'chat',
    })
    window.history.replaceState({}, '', '/auth/callback?error=server_error')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    expect(screen.getByRole('button', { name: '重试本机空间' })).toBeTruthy()
  })

  it('labels the retry action by issuer rather than the embedded surface', async () => {
    setPendingLoginAttempt({
      issuerUrl: 'https://id.undefineds.co',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'files',
    })
    window.history.replaceState({}, '', '/auth/callback?error=server_error')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    expect(screen.getByRole('button', { name: '重试云端登录' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '重试本机空间' })).toBeNull()
  })

  it('falls back to return-only when there is no retry context', async () => {
    window.history.replaceState({}, '', '/auth/callback?error=server_error')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    expect(screen.queryByRole('button', { name: '重试云端登录' })).toBeNull()
    expect(screen.queryByRole('button', { name: '重试本机空间' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新登录' }))
    expect(onErrorMock).toHaveBeenCalledTimes(1)
  })

  it('clears pending login context when returning to login', async () => {
    setPendingLoginAttempt({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'files',
    })
    ensurePendingPostLoginMicroAppId('files')
    window.history.replaceState({}, '', '/auth/callback?error=server_error')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    fireEvent.click(screen.getByRole('button', { name: '重新登录' }))

    expect(window.sessionStorage.getItem('linx-pending-login-attempt')).toBeNull()
    expect(window.sessionStorage.getItem('linx-post-login-micro-app')).toBeNull()
  })

  it('keeps the original post-login target available while showing a callback error', async () => {
    setPendingLoginAttempt({
      issuerUrl: 'http://localhost:5737',
      authorizationSurface: 'window',
      returnToMicroAppId: 'files',
    })
    ensurePendingPostLoginMicroAppId('files')
    window.history.replaceState({}, '', '/auth/callback?error=access_denied')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    expect(screen.getByRole('button', { name: '重试本机空间' })).toBeTruthy()
    expect(window.sessionStorage.getItem('linx-post-login-micro-app')).toBe('files')
    expect(window.sessionStorage.getItem('linx-pending-login-attempt')).not.toBeNull()
  })

  it('shows a retry failure if reconnecting cannot be started', async () => {
    connectMock.mockRejectedValueOnce(new Error('retry failed'))
    setPendingLoginAttempt({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'chat',
    })
    window.history.replaceState({}, '', '/auth/callback?error=access_denied')

    render(<SolidAuthCallback onSuccess={onSuccessMock} onError={onErrorMock} />)

    fireEvent.click(screen.getByRole('button', { name: '重试云端登录' }))

    await waitFor(() => {
      expect(screen.getByText('登录没有重新打开。请返回登录方式页后再试。')).toBeTruthy()
    })
  })
})
