import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLoginStore } from '@linx/stores/login'
import { notifySolidSessionExpired, SIGN_OUT_EVENT } from './login-utils'

const navigateMock = vi.fn()
const logoutMock = vi.fn()
const connectMock = vi.fn()
const cancelMock = vi.fn()
const startLocalMock = vi.fn()
const handleIncomingRedirectMock = vi.fn()
const sessionEvents = new EventEmitter()

const sessionState = {
  info: {
    isLoggedIn: false,
    webId: undefined as string | undefined,
  },
  events: sessionEvents,
  fetch: vi.fn(),
  handleIncomingRedirect: handleIncomingRedirectMock,
  sessionRequestInProgress: false,
}

const restoreState = {
  isRestoring: false,
  restoreComplete: false,
  restoreFailed: false,
  hasStoredSession: false,
}

const embeddedAuthorizationState = {
  open: false,
  reason: 'dismissed' as 'opened' | 'completed' | 'dismissed',
  ready: false,
  close: vi.fn(),
}

const providersState = {
  providers: [] as any[],
  addProvider: vi.fn(),
  removeProvider: vi.fn(),
  localOnboarding: null as any,
  startLocal: startLocalMock,
}

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({
    session: sessionState,
    logout: logoutMock,
    sessionRequestInProgress: sessionState.sessionRequestInProgress,
  }),
}))

vi.mock('@tanstack/react-router', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    useNavigate: () => navigateMock,
  }
})

vi.mock('./hooks/use-session-restore', () => ({
  useSessionRestore: () => restoreState,
}))

vi.mock('./hooks/use-oidc-connect', () => ({
  useOidcConnect: () => ({
    connect: connectMock,
    cancel: cancelMock,
  }),
}))

vi.mock('./hooks/use-embedded-authorization-state', () => ({
  useEmbeddedAuthorizationState: () => embeddedAuthorizationState,
}))

vi.mock('./hooks/use-providers', () => ({
  useProviders: () => providersState,
}))

import { useLoginController } from './controller'

describe('useLoginController', () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    delete window.xpodDesktop
    sessionEvents.removeAllListeners()
    logoutMock.mockImplementation(async () => {
      sessionState.info.isLoggedIn = false
      sessionState.info.webId = undefined
    })
    handleIncomingRedirectMock.mockReset()
    handleIncomingRedirectMock.mockResolvedValue({ isLoggedIn: false })
    startLocalMock.mockReset()
    startLocalMock.mockResolvedValue({
      state: 'ready',
      spaceKind: 'standalone',
      localUrl: 'http://localhost:5737/',
      baseUrl: 'http://localhost:5737/',
      publicUrl: null,
      tunnel: null,
      connectivity: null,
      capabilities: null,
      cloudIdentityUrl: null,
      provisionCode: null,
      provisionUrl: null,
      nodeId: null,
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: true,
    })
    sessionState.info.isLoggedIn = false
    sessionState.info.webId = undefined
    sessionState.fetch.mockReset()
    sessionState.sessionRequestInProgress = false
    restoreState.isRestoring = false
    restoreState.restoreComplete = false
    restoreState.restoreFailed = false
    restoreState.hasStoredSession = false
    embeddedAuthorizationState.open = false
    embeddedAuthorizationState.reason = 'dismissed'
    embeddedAuthorizationState.ready = false
    embeddedAuthorizationState.close.mockReset()
    providersState.providers = []
    providersState.localOnboarding = null
    window.sessionStorage.clear()
    window.localStorage.removeItem('linx-remembered-account')
    window.history.replaceState({}, '', '/')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://id.example.com/alice/profile/card#me',
        'solid:storage': { '@id': 'https://id.example.com/alice/' },
      }),
    }))
    sessionState.fetch.mockImplementation((...args: Parameters<typeof fetch>) => fetch(...args))
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: null,
      customProviders: [],
    })
  })

  it('stores the current micro app before entering Local onboarding', async () => {
    providersState.providers = [
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'missing',
          canStart: true,
          canCreate: true,
        },
      },
    ]
    window.history.replaceState({}, '', '/files')

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('local')
    })

    expect(window.sessionStorage.getItem('linx-post-login-micro-app')).toBe('files')
    expect(result.current.view).toBe('local')
    expect(result.current.localLoginStatus.active).toBe(false)
    expect(startLocalMock).toHaveBeenCalledTimes(1)
    expect(navigateMock).not.toHaveBeenCalled()
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('shows Local startup status only while the service is actually starting', async () => {
    providersState.providers = [
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'stopped',
          canStart: true,
          canCreate: true,
        },
      },
    ]
    const startingSnapshot = {
      state: 'starting',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737/',
      baseUrl: 'http://localhost:5737/',
      publicUrl: 'https://node-0000.undefineds.co/',
      tunnel: null,
      connectivity: null,
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: null,
      provisionUrl: null,
      nodeId: null,
      message: '启动本机空间服务',
      errorCode: null,
      canRetry: false,
      canOpenSettings: false,
    }
    startLocalMock.mockImplementationOnce(async () => {
      providersState.localOnboarding = startingSnapshot
      return startingSnapshot
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('local')
    })

    expect(result.current.view).toBe('local')
    expect(result.current.localLoginStatus.active).toBe(true)
    expect(result.current.localLoginStatus.message).toBe('启动本机空间服务')
  })

  it('leaves the Local startup view when a provider returns no startup snapshot', async () => {
    providersState.providers = [
      {
        id: 'standalone',
        url: 'http://localhost:5737',
        label: 'Standalone',
        source: 'standalone',
        runtime: {
          kind: 'local-pod',
          status: 'stopped',
          canStart: true,
          canCreate: false,
        },
      },
    ]
    startLocalMock.mockResolvedValueOnce(null)

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('standalone')
    })

    expect(result.current.view).toBe('default')
    expect(result.current.localLoginStatus.active).toBe(false)
    expect(result.current.error).toBe('未检测到可连接的本机空间。请先启动 xpod 后重试。')
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('hydrates the account card from remembered account storage when the login store is empty', async () => {
    window.localStorage.setItem('linx-remembered-account', JSON.stringify({
      displayName: 'Ganlu',
      issuerUrl: 'https://cloud.example.com',
      issuerLabel: 'Cloud',
      storageProviderUrl: 'https://cloud.example.com',
      storageProviderLabel: 'Cloud',
      webId: 'https://alice.example/profile/card#me',
    }))

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(useLoginStore.getState().storedAccount).toEqual({
        displayName: 'Ganlu',
        issuerUrl: 'https://cloud.example.com',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://cloud.example.com',
        storageProviderLabel: 'Cloud',
        webId: 'https://alice.example/profile/card#me',
      })
    })
  })

  it('automatically restores a remembered Desktop account once on startup', async () => {
    window.xpodDesktop = { auth: {} } as any
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    window.localStorage.setItem('linx-remembered-account', JSON.stringify({
      displayName: 'Ganlu',
      issuerUrl: 'https://cloud.example.com',
      issuerLabel: 'Cloud',
      storageProviderUrl: 'https://cloud.example.com',
      storageProviderLabel: 'Cloud',
      webId: 'https://alice.example/profile/card#me',
    }))
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'https://cloud.example.com',
      redirectUrl: 'http://127.0.0.1:43123/auth/callback',
      isLoggedIn: 'true',
      webId: 'https://alice.example/profile/card#me',
    }))
    connectMock.mockResolvedValue(undefined)

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledWith('cloud', expect.objectContaining({
        authorizationSurface: 'embedded',
        route: 'cloud',
        issuerLabel: 'Cloud',
        prompt: 'none',
      }))
    })
    expect(connectMock).toHaveBeenCalledTimes(1)
  })

  it('automatically restores a Desktop account already hydrated by the persisted login store', async () => {
    window.xpodDesktop = { auth: {} } as any
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    const storedAccount = {
      displayName: 'Ganlu',
      issuerUrl: 'https://cloud.example.com',
      issuerLabel: 'Cloud',
      storageProviderUrl: 'https://cloud.example.com',
      storageProviderLabel: 'Cloud',
      webId: 'https://alice.example/profile/card#me',
    }
    useLoginStore.setState({ storedAccount })
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'https://cloud.example.com',
      redirectUrl: 'http://127.0.0.1:43123/auth/callback',
      isLoggedIn: 'true',
      webId: storedAccount.webId,
    }))
    connectMock.mockResolvedValue(undefined)

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledWith('cloud', expect.objectContaining({
        authorizationSurface: 'embedded',
        route: 'cloud',
        prompt: 'none',
      }))
    })
  })

  it('tries a silent Desktop restore for a remembered Cloud account without a persisted token record', async () => {
    window.xpodDesktop = { auth: {} } as any
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    useLoginStore.setState({
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://cloud.example.com',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://cloud.example.com',
        storageProviderLabel: 'Cloud',
        webId: 'https://alice.example/profile/card#me',
      },
    })
    connectMock.mockResolvedValue(undefined)

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledWith('cloud', expect.objectContaining({
        authorizationSurface: 'embedded',
        route: 'cloud',
        prompt: 'none',
      }))
    })
  })

  it('falls back to a normal top-level restore for a remembered Web account', async () => {
    restoreState.restoreFailed = true
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    useLoginStore.setState({
      state: 'restoring',
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://cloud.example.com',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://cloud.example.com',
        storageProviderLabel: 'Cloud',
        webId: 'https://alice.example/profile/card#me',
      },
    })
    window.history.replaceState({}, '', '/files')
    connectMock.mockResolvedValue(undefined)

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledWith('cloud', expect.objectContaining({
        authorizationSurface: 'window',
        route: 'cloud',
      }))
      expect(connectMock.mock.calls[0]?.[1]).not.toHaveProperty('prompt')
    })
    expect(connectMock).toHaveBeenCalledTimes(1)
  })

  it('only marks a remembered account restorable when the stored Solid session matches its WebID', () => {
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'https://id.undefineds.co',
      isLoggedIn: 'true',
      webId: 'https://id.undefineds.co/other/profile/card#me',
    }))
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu05',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://node-0000.undefineds.co/',
        storageProviderLabel: 'Local',
        webId: 'https://id.undefineds.co/ganlu05/profile/card#me',
      },
      customProviders: [],
    })

    const { result, rerender } = renderHook(() => useLoginController())

    expect(result.current.hasRestorableSession).toBe(false)

    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'https://id.undefineds.co',
      isLoggedIn: 'true',
      webId: 'https://id.undefineds.co/ganlu05/profile/card#me',
    }))
    rerender()

    expect(result.current.hasRestorableSession).toBe(true)
  })

  it('retries once with a fresh client registration when the provider reports invalid_client', async () => {
    connectMock
      .mockRejectedValueOnce(new Error('invalid_client: unknown client'))
      .mockResolvedValueOnce(undefined)
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    window.localStorage.setItem('solidClientAuthn:currentSession', 'stale-session')
    window.localStorage.setItem('solidClientAuthenticationUser:stale-session', JSON.stringify({
      clientId: 'rejected-client',
      clientSecret: 'rejected-secret',
      clientType: 'dynamic',
      expiresAt: '0',
      issuer: 'https://cloud.example.com',
    }))
    // A different provider's registration must not be collateral damage.
    window.localStorage.setItem('solidClientAuthenticationUser:other-provider', JSON.stringify({
      clientId: 'other-client',
      clientSecret: 'other-secret',
      clientType: 'dynamic',
      expiresAt: '0',
      issuer: 'https://other.example.com',
    }))

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('https://cloud.example.com')
    })

    expect(connectMock).toHaveBeenCalledTimes(2)
    // Bounded reset: only the rejected provider's registration is forgotten, so
    // the retry registers exactly once and no other provider re-consents.
    const stale = JSON.parse(
      window.localStorage.getItem('solidClientAuthenticationUser:stale-session') ?? '{}',
    )
    expect(stale).not.toHaveProperty('clientId')
    expect(stale).not.toHaveProperty('clientSecret')
    expect(
      JSON.parse(window.localStorage.getItem('solidClientAuthenticationUser:other-provider') ?? '{}'),
    ).toMatchObject({ clientId: 'other-client' })
    expect(useLoginStore.getState().state).toBe('connecting')
    expect(useLoginStore.getState().error).toBeNull()
  })

  it('keeps another provider session when one provider keeps rejecting its client', async () => {
    connectMock.mockRejectedValue(new Error('invalid_client: unknown client'))
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    window.localStorage.setItem('solidClientAuthn:currentSession', 'rejected-session')
    window.localStorage.setItem('solidClientAuthenticationUser:rejected-session', JSON.stringify({
      clientId: 'rejected-client',
      clientSecret: 'rejected-secret',
      clientType: 'dynamic',
      expiresAt: '0',
      issuer: 'https://cloud.example.com',
      isLoggedIn: 'true',
    }))
    // A different, currently signed-in provider on the same origin.
    window.localStorage.setItem('solidClientAuthenticationUser:other-session', JSON.stringify({
      clientId: 'other-client',
      clientSecret: 'other-secret',
      clientType: 'dynamic',
      expiresAt: '0',
      issuer: 'https://other.example.com',
      isLoggedIn: 'true',
      webId: 'https://other.example.com/bob#me',
    }))

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('https://cloud.example.com')
    })

    // The rejected account is cleaned up...
    expect(window.localStorage.getItem('solidClientAuthenticationUser:rejected-session')).toBeNull()
    // ...but the other provider's SESSION and registration must survive: the
    // old clearStoredSolidSession() here force-logged-out every provider.
    expect(
      JSON.parse(window.localStorage.getItem('solidClientAuthenticationUser:other-session') ?? '{}'),
    ).toMatchObject({ clientId: 'other-client', isLoggedIn: 'true' })
  })

  it('removes orphaned Solid auth metadata before starting a fresh Cloud login', async () => {
    connectMock.mockResolvedValueOnce(undefined)
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    window.localStorage.setItem(
      'solidClientAuthn:secure:solidClientAuthenticationUser:orphaned-session',
      JSON.stringify({ isLoggedIn: 'true', webId: 'https://cloud.example.com/alice#me' }),
    )

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('https://cloud.example.com')
    })

    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(window.localStorage.getItem(
      'solidClientAuthn:secure:solidClientAuthenticationUser:orphaned-session',
    )).toBeNull()
  })

  it('surfaces the error when invalid_client persists after the automatic retry', async () => {
    connectMock
      .mockRejectedValueOnce(new Error('invalid_client: unknown client'))
      .mockRejectedValueOnce(new Error('invalid_client: unknown client'))
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('https://cloud.example.com')
    })

    expect(connectMock).toHaveBeenCalledTimes(2)
    expect(useLoginStore.getState().state).toBe('idle')
    expect(useLoginStore.getState().error).toBeTruthy()
  })

  it('retries a failed silent Cloud login interactively when consent is required', async () => {
    connectMock
      .mockRejectedValueOnce(new Error('consent_required: requested scopes not granted'))
      .mockResolvedValueOnce(undefined)
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('https://cloud.example.com', { prompt: 'none' })
    })

    expect(connectMock).toHaveBeenCalledTimes(2)
    expect(connectMock).toHaveBeenNthCalledWith(1, 'https://cloud.example.com', expect.objectContaining({
      prompt: 'none',
    }))
    expect(connectMock).toHaveBeenNthCalledWith(2, 'https://cloud.example.com', expect.objectContaining({
      prompt: 'consent',
    }))
    // The retry must keep every other option of the silent attempt so it lands
    // on the same provider/account binding, and it must not purge state: a
    // silent failure is not a rejected client, and dropping the registration
    // here is what used to force a second DCR and a second consent.
    const silentOptions = connectMock.mock.calls[0][1] as Record<string, unknown>
    const consentOptions = connectMock.mock.calls[1][1] as Record<string, unknown>
    expect(consentOptions.storageProviderUrl).toBe(silentOptions.storageProviderUrl)
    expect(consentOptions.route).toBe(silentOptions.route)
    expect(connectMock).toHaveBeenCalledTimes(2)
    expect(useLoginStore.getState().state).toBe('connecting')
    expect(useLoginStore.getState().error).toBeNull()
  })

  it('enters connecting state for Cloud providers and reports connection errors', async () => {
    connectMock.mockRejectedValueOnce(new Error('OIDC unavailable'))
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('https://cloud.example.com')
    })

    expect(connectMock).toHaveBeenCalledWith('https://cloud.example.com', expect.objectContaining({
      authorizationSurface: 'window',
      storageProviderUrl: 'https://cloud.example.com',
    }))
    expect(useLoginStore.getState().state).toBe('idle')
    expect(useLoginStore.getState().error).toBe('登录页面暂时打不开。请检查网络，或回到“选择空间”重试。')
    expect(result.current.connectingProvider).toBeNull()
  })

  it('keeps Desktop Cloud connect active after the authorization surface opens', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    connectMock.mockResolvedValueOnce(undefined)
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('https://cloud.example.com')
    })

    expect(connectMock).toHaveBeenCalledWith('https://cloud.example.com', expect.objectContaining({
      authorizationSurface: 'embedded',
      storageProviderUrl: 'https://cloud.example.com',
    }))
    expect(useLoginStore.getState().state).toBe('connecting')
    expect(useLoginStore.getState().error).toBeNull()
    expect(result.current.connectingProvider).toEqual({
      issuerLabel: 'Cloud',
      issuerUrl: 'https://cloud.example.com',
      storageProviderLabel: 'Cloud',
      storageProviderUrl: 'https://cloud.example.com',
    })
    expect(startLocalMock).not.toHaveBeenCalled()
  })

  it('can cancel an active Desktop authorization and return to provider selection', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    connectMock.mockResolvedValueOnce(undefined)
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('https://cloud.example.com')
    })

    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'chat',
    }))
    window.sessionStorage.setItem('linx-post-login-micro-app', 'chat')
    window.sessionStorage.setItem('linx-pending-callback-error', JSON.stringify({
      error: 'access_denied',
      description: null,
    }))

    act(() => {
      result.current.cancelConnecting()
    })

    expect(useLoginStore.getState().state).toBe('idle')
    expect(result.current.view).toBe('default')
    expect(result.current.connectingProvider).toBeNull()
    expect(embeddedAuthorizationState.close).toHaveBeenCalledTimes(1)
    expect(window.sessionStorage.getItem('linx-pending-login-attempt')).toBeNull()
    expect(window.sessionStorage.getItem('linx-post-login-micro-app')).toBeNull()
    expect(window.sessionStorage.getItem('linx-pending-callback-error')).toBeNull()
  })

  it('clears a remembered account when cancelling Local auth so provider selection can be used again', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    providersState.providers = [
      {
        id: 'local',
        url: 'https://node-abc123.undefineds.co/',
        label: 'Local',
        source: 'local',
        oidcProvider: {
          kind: 'cloud',
          url: 'https://id.undefineds.co',
          label: 'Cloud',
        },
        storageProvider: {
          kind: 'local',
          url: 'https://node-abc123.undefineds.co/',
          label: 'Local',
        },
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'https://node-abc123.undefineds.co/',
      publicUrl: 'https://node-abc123.undefineds.co/',
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc123',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: false,
    }
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://node-abc123.undefineds.co/',
        storageProviderLabel: 'Local',
        webId: 'https://id.undefineds.co/ganlu/profile/card#me',
      },
      customProviders: [],
    })
    connectMock.mockResolvedValue(undefined)

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('local')
    })
    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(useLoginStore.getState().state).toBe('connecting')

    act(() => {
      result.current.cancelConnecting()
    })

    expect(useLoginStore.getState().state).toBe('idle')
    expect(useLoginStore.getState().storedAccount).toBeNull()
    expect(window.localStorage.getItem('linx-remembered-account')).toBeNull()
    expect(result.current.view).toBe('default')
    expect(result.current.connectingProvider).toBeNull()

    await act(async () => {
      await result.current.connect('local')
    })

    expect(result.current.view).toBe('local')
    expect(startLocalMock).toHaveBeenCalledTimes(2)
  })

  it('returns Desktop Cloud connect to idle when the embedded authorization is dismissed', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    connectMock.mockResolvedValueOnce(undefined)
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]

    const { result, rerender } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('https://cloud.example.com')
    })

    expect(useLoginStore.getState().state).toBe('connecting')

    embeddedAuthorizationState.open = true
    embeddedAuthorizationState.reason = 'opened'
    embeddedAuthorizationState.ready = true
    rerender()

    expect(useLoginStore.getState().state).toBe('connecting')

    embeddedAuthorizationState.open = false
    embeddedAuthorizationState.reason = 'dismissed'
    embeddedAuthorizationState.ready = false
    rerender()

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('idle')
    })
    expect(useLoginStore.getState().error).toBeNull()
    expect(result.current.view).toBe('default')
    expect(result.current.connectingProvider).toBeNull()
    expect(cancelMock).toHaveBeenCalledTimes(1)
    expect(startLocalMock).not.toHaveBeenCalled()
    expect(window.sessionStorage.getItem('linx-post-login-micro-app')).toBeNull()
    expect(window.sessionStorage.getItem('linx-pending-login-attempt')).toBeNull()
  })

  it('moves Desktop Cloud connect to restoring when embedded authorization completes', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    connectMock.mockResolvedValueOnce(undefined)
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]

    const { result, rerender } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('https://cloud.example.com')
    })

    embeddedAuthorizationState.open = true
    embeddedAuthorizationState.reason = 'opened'
    embeddedAuthorizationState.ready = true
    rerender()

    embeddedAuthorizationState.open = false
    embeddedAuthorizationState.reason = 'completed'
    embeddedAuthorizationState.ready = false
    rerender()

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('restoring')
    })
    expect(useLoginStore.getState().error).toBeNull()
    expect(startLocalMock).not.toHaveBeenCalled()
  })

  it('continues a remembered Local space through the Local onboarding flow', async () => {
    providersState.providers = [
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'stopped',
          canStart: true,
          canCreate: false,
        },
      },
    ]
    window.history.replaceState({}, '', '/contacts')
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://cloud.example.com',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'http://localhost:5737',
        storageProviderLabel: 'Local',
        webId: 'https://cloud.example.com/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      result.current.continueStoredAccount()
    })

    expect(window.sessionStorage.getItem('linx-post-login-micro-app')).toBe('contacts')
    expect(result.current.view).toBe('local')
    expect(result.current.localLoginStatus.active).toBe(false)
    expect(startLocalMock).toHaveBeenCalledTimes(1)
    expect(navigateMock).not.toHaveBeenCalled()
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('does not reuse an active Cloud session when the user selects Local from provider selection', async () => {
    providersState.providers = [
      {
        id: 'local',
        url: 'https://node-abc123.undefineds.co/',
        label: 'Local',
        source: 'local',
        oidcProvider: {
          kind: 'cloud',
          url: 'https://id.undefineds.co',
          label: 'Cloud',
        },
        storageProvider: {
          kind: 'local',
          url: 'https://node-abc123.undefineds.co/',
          label: 'Local',
        },
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/ganbb/profile/card#me'
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganbb',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://id.undefineds.co',
        storageProviderLabel: 'Cloud',
        webId: 'https://id.undefineds.co/ganbb/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('local')
    })

    expect(startLocalMock).toHaveBeenCalledTimes(1)
    expect(result.current.view).toBe('local')
    expect(result.current.localLoginStatus.active).toBe(false)
    expect(navigateMock).not.toHaveBeenCalled()
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('blocks a remembered Local space when the active session is still bound to Cloud storage', async () => {
    providersState.providers = [
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/ganlu05/profile/card#me'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://id.undefineds.co/ganlu05/profile/card#me',
        'solid:storage': { '@id': 'https://id.undefineds.co/ganbb/' },
      }),
    }))
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu05',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://node-abc123.undefineds.co/',
        storageProviderLabel: 'Local',
        webId: 'https://id.undefineds.co/ganlu05/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      result.current.continueStoredAccount()
    })

    await waitFor(() => {
      expect(result.current.storageConflict).toEqual({
        expectedStorageUrl: 'https://node-abc123.undefineds.co/ganlu05/',
        actualStorageUrl: 'https://id.undefineds.co/ganbb/',
        storageProviderUrl: 'https://node-abc123.undefineds.co/',
        managementUrl: 'https://node-abc123.undefineds.co/.account/account/',
        setupUrl: 'https://node-abc123.undefineds.co/.account/account/',
        setupKind: 'account-management',
      })
    })

    expect(startLocalMock).toHaveBeenCalledTimes(1)
    expect(logoutMock).toHaveBeenCalledTimes(1)
    expect(navigateMock).not.toHaveBeenCalled()
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('starts Local, tries stored session restore, then opens auth when restore does not complete outside Desktop', async () => {
    providersState.providers = [
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'stopped',
          canStart: true,
          canCreate: false,
        },
      },
    ]
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'http://localhost:5737',
      redirectUrl: 'http://localhost:3000/auth/callback',
      isLoggedIn: 'true',
      webId: 'http://localhost:5737/profile/card#me',
    }))
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'http://localhost:5737',
        issuerLabel: 'Standalone',
        storageProviderUrl: 'http://localhost:5737',
        storageProviderLabel: 'Standalone',
        webId: 'http://localhost:5737/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      result.current.continueStoredAccount()
    })

    expect(startLocalMock).toHaveBeenCalledTimes(1)
    expect(handleIncomingRedirectMock).toHaveBeenCalledWith({
      url: window.location.href,
      restorePreviousSession: true,
    })
    expect(connectMock).toHaveBeenCalledWith('http://localhost:5737/', expect.objectContaining({
      route: 'standalone',
      accountIssuerUrl: 'http://localhost:5737/',
      storageProviderUrl: 'http://localhost:5737/',
      storageProviderLabel: 'Standalone',
      strictDiscovery: true,
    }))
    expect(connectMock.mock.calls[0]?.[1]).not.toHaveProperty('prompt')
  })

  it('starts remembered Local in Desktop and tries silent auth when stored auth matches the account', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    providersState.providers = [
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'stopped',
          canStart: true,
          canCreate: false,
        },
      },
    ]
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'http://localhost:5737',
      redirectUrl: 'http://127.0.0.1:43123/auth/callback',
      isLoggedIn: 'true',
      webId: 'http://localhost:5737/profile/card#me',
    }))
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'http://localhost:5737',
        issuerLabel: 'Standalone',
        storageProviderUrl: 'http://localhost:5737',
        storageProviderLabel: 'Standalone',
        webId: 'http://localhost:5737/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      result.current.continueStoredAccount()
    })

    await waitFor(() => {
      expect(result.current.localLoginStatus.active).toBe(false)
    })
    expect(startLocalMock).toHaveBeenCalledTimes(1)
    expect(handleIncomingRedirectMock).not.toHaveBeenCalled()
    expect(connectMock).toHaveBeenCalledWith('http://localhost:5737/', expect.objectContaining({
      route: 'standalone',
      prompt: 'none',
      accountIssuerUrl: 'http://localhost:5737/',
      storageProviderUrl: 'http://localhost:5737/',
      storageProviderLabel: 'Standalone',
      strictDiscovery: true,
    }))
    expect(window.localStorage.getItem('solidClientAuthn:currentSession')).toBe('session-1')
  })

  it('restores a remembered Desktop Cloud session before opening silent authorization', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'https://id.undefineds.co',
      redirectUrl: 'http://127.0.0.1:43123/auth/callback',
      refreshToken: 'refresh-token',
      webId: 'https://id.undefineds.co/ganlu/profile/card#me',
    }))
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://pod.example.com/',
        storageProviderLabel: 'Cloud',
        webId: 'https://id.undefineds.co/ganlu/profile/card#me',
      },
      customProviders: [],
    })
    handleIncomingRedirectMock.mockResolvedValueOnce({ isLoggedIn: true })

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(handleIncomingRedirectMock).toHaveBeenCalledWith({
        url: window.location.href,
        restorePreviousSession: true,
      })
    })

    expect(connectMock).not.toHaveBeenCalled()
  })

  it('does not use silent Local auth when the stored Solid session belongs to another Cloud account', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'https://id.undefineds.co',
      redirectUrl: 'http://127.0.0.1:43123/auth/callback',
      isLoggedIn: 'true',
      webId: 'https://id.undefineds.co/ganbb/profile/card#me',
    }))
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'https://pod.example.com/',
      publicUrl: 'https://pod.example.com/',
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: true,
    }
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu05',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://pod.example.com/',
        storageProviderLabel: 'Local',
        webId: 'https://id.undefineds.co/ganlu05/profile/card#me',
      },
      customProviders: [],
    })
    connectMock.mockResolvedValue(undefined)

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(connectMock).toHaveBeenCalledWith('https://id.undefineds.co', expect.objectContaining({
      authorizationSurface: 'embedded',
      accountIssuerUrl: 'https://id.undefineds.co',
      accountIssuerLabel: 'Cloud',
      storageProviderUrl: 'https://pod.example.com/',
      storageProviderLabel: 'Local',
      issuerLabel: 'Cloud',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
    }))
    expect(connectMock.mock.calls[0]?.[1]).not.toHaveProperty('prompt')
  })

  it('retries the ready Local connect once when the pod forgot the client registration', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'https://pod.example.com/',
      publicUrl: 'https://pod.example.com/',
      tunnel: null,
      connectivity: null,
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: true,
    }
    connectMock
      .mockRejectedValueOnce(new Error('invalid_client: unknown client'))
      .mockResolvedValueOnce(undefined)

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(connectMock).toHaveBeenCalledTimes(2)
    expect(useLoginStore.getState().state).toBe('connecting')
    expect(useLoginStore.getState().error).toBeNull()
  })

  it('blocks Local login when the Local storage address is not ready', async () => {
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'http://localhost:5737/',
      publicUrl: null,
      tunnel: null,
      connectivity: null,
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: true,
    }

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(connectMock).not.toHaveBeenCalled()
    expect(result.current.error).toContain('本机空间还没有完成准备')
    expect(useLoginStore.getState().state).toBe('idle')
  })

  it('uses the canonical Local SP URL for Local login without testing public connectivity', async () => {
    const connectivity = {
      status: 'local-only',
      checkedAt: Date.now(),
      local: {
        kind: 'local',
        url: 'http://localhost:5737/',
        reachable: true,
        sameNode: true,
        latencyMs: 2,
        baseUrl: 'https://node-0000.undefineds.co/',
        message: '本机入口可达。',
      },
      public: {
        kind: 'public',
        url: 'https://node-0000.undefineds.co/',
        reachable: false,
        sameNode: false,
        latencyMs: null,
        baseUrl: null,
        message: '公网入口不可达。',
      },
      message: '本机入口可用，公网入口暂不可达。可以继续本机使用，外网访问需要配置隧道。',
    }
    const testConnectivityMock = vi.fn()
    window.xpodDesktop = {
      auth: {},
      localOnboarding: {
        testConnectivity: testConnectivityMock,
      },
    } as any
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'https://node-0000.undefineds.co/',
      publicUrl: 'https://node-0000.undefineds.co/',
      tunnel: null,
      connectivity,
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: true,
    }

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(testConnectivityMock).not.toHaveBeenCalled()
    expect(connectMock).toHaveBeenCalledWith('https://id.undefineds.co', expect.objectContaining({
      authorizationSurface: 'embedded',
      route: 'local',
      accountIssuerUrl: 'https://id.undefineds.co',
      accountIssuerLabel: 'Cloud',
      storageProviderUrl: 'https://node-0000.undefineds.co/',
      storageProviderLabel: 'Local',
      issuerLabel: 'Cloud',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
      nodeId: 'abc',
    }))
    expect(result.current.error).toBeNull()
    expect(useLoginStore.getState().state).toBe('connecting')
  })

  it('does not use the local access URL as the Local login issuer', async () => {
    const testConnectivityMock = vi.fn()
    window.xpodDesktop = {
      auth: {},
      localOnboarding: {
        testConnectivity: testConnectivityMock,
      },
    } as any
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: null,
      baseUrl: 'https://node-0000.undefineds.co/',
      publicUrl: 'https://node-0000.undefineds.co/',
      tunnel: null,
      connectivity: null,
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: true,
    }

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(testConnectivityMock).not.toHaveBeenCalled()
    expect(connectMock).toHaveBeenCalledWith('https://id.undefineds.co', expect.objectContaining({
      authorizationSurface: 'embedded',
      route: 'local',
      accountIssuerUrl: 'https://id.undefineds.co',
      storageProviderUrl: 'https://node-0000.undefineds.co/',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
    }))
    expect(result.current.error).toBeNull()
    expect(useLoginStore.getState().state).toBe('connecting')
  })

  it('does not treat a LAN Local access route as the Local storage address', async () => {
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'http://192.168.1.23:5737/',
      publicUrl: null,
      tunnel: null,
      connectivity: null,
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: true,
    }
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://id.undefineds.co',
      storageProviderUrl: 'http://192.168.1.23:5737/',
      storageProviderLabel: 'Local',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
    }))
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/alice/profile/card#me'

    const { result } = renderHook(() => useLoginController())

    await waitFor(() => {
      expect(result.current.error).toContain('本机空间还没有完成准备')
    })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(useLoginStore.getState().state).toBe('idle')
    expect(useLoginStore.getState().storedAccount).toBeNull()
    expect(logoutMock).toHaveBeenCalledTimes(1)
  })

  it('enters interactive Local login for a remembered Desktop Local session when no session is active', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    providersState.providers = [
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'stopped',
          canStart: true,
          canCreate: false,
        },
      },
    ]
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'http://localhost:5737',
      redirectUrl: 'http://127.0.0.1:43123/auth/callback',
      isLoggedIn: 'true',
      webId: 'http://localhost:5737/profile/card#me',
    }))
    handleIncomingRedirectMock.mockResolvedValueOnce({ isLoggedIn: false })
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'http://localhost:5737',
        issuerLabel: 'Standalone',
        storageProviderUrl: 'http://localhost:5737',
        storageProviderLabel: 'Standalone',
        webId: 'http://localhost:5737/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      result.current.continueStoredAccount()
    })

    await waitFor(() => {
      expect(result.current.localLoginStatus.active).toBe(false)
    })
    expect(startLocalMock).toHaveBeenCalledTimes(1)
    expect(handleIncomingRedirectMock).not.toHaveBeenCalled()
  })

  it('revalidates a remembered Desktop Standalone session before entering LinX when the Inrupt session is already active', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    providersState.providers = [
      {
        id: 'standalone',
        url: 'http://localhost:5737',
        label: 'Standalone',
        source: 'standalone',
        oidcProvider: {
          kind: 'local',
          url: 'http://localhost:5737',
          label: 'Standalone',
        },
        storageProvider: {
          kind: 'local',
          url: 'http://localhost:5737',
          label: 'Standalone',
        },
        runtime: {
          kind: 'local-pod',
          status: 'stopped',
          canStart: true,
          canCreate: false,
        },
      },
    ]
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'http://localhost:5737/profile/card#me'
    window.history.replaceState({}, '', '/files')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'http://localhost:5737/profile/card#me',
        'solid:storage': { '@id': 'http://localhost:5737/profile/' },
      }),
    }))
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'http://localhost:5737',
        issuerLabel: 'Standalone',
        storageProviderUrl: 'http://localhost:5737',
        storageProviderLabel: 'Standalone',
        webId: 'http://localhost:5737/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      result.current.continueStoredAccount()
    })

    expect(startLocalMock).toHaveBeenCalledTimes(1)
    expect(handleIncomingRedirectMock).not.toHaveBeenCalled()
    expect(connectMock).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('authenticated')
    })
    expect(useLoginStore.getState().state).toBe('authenticated')
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('blocks a remembered active Standalone session when its profile storage points at another SP', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    providersState.providers = [
      {
        id: 'standalone',
        url: 'http://localhost:5737',
        label: 'Standalone',
        source: 'standalone',
        oidcProvider: {
          kind: 'local',
          url: 'http://localhost:5737',
          label: 'Standalone',
        },
        storageProvider: {
          kind: 'local',
          url: 'http://localhost:5737',
          label: 'Standalone',
        },
        runtime: {
          kind: 'local-pod',
          status: 'stopped',
          canStart: true,
          canCreate: false,
        },
      },
    ]
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'http://localhost:5737/profile/card#me'
    window.history.replaceState({}, '', '/files')
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'http://localhost:5737/profile/card#me',
        'solid:storage': { '@id': 'http://old-local.example/profile/' },
      }),
    })
    vi.stubGlobal('fetch', fetchMock)
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'http://localhost:5737',
        issuerLabel: 'Standalone',
        storageProviderUrl: 'http://localhost:5737',
        storageProviderLabel: 'Standalone',
        webId: 'http://localhost:5737/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      result.current.continueStoredAccount()
    })

    await waitFor(() => {
      expect(result.current.storageConflict).toEqual({
        expectedStorageUrl: 'http://localhost:5737/profile/',
        actualStorageUrl: 'http://old-local.example/profile/',
        storageProviderUrl: 'http://localhost:5737',
        managementUrl: 'http://localhost:5737/.account/account/',
        setupUrl: 'http://localhost:5737/.account/account/',
        setupKind: 'account-management',
      })
    })

    expect(fetchMock).toHaveBeenCalledWith('http://localhost:5737/profile/card#me', expect.anything())
    expect(logoutMock).toHaveBeenCalledTimes(1)
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('keeps Solid auth storage before continuing a remembered Local account', async () => {
    providersState.providers = [
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'http://localhost:5737',
      redirectUrl: 'http://localhost:3000/auth/callback',
      clientId: 'stale-client',
    }))
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'LinX 用户',
        issuerUrl: '',
        webId: 'http://localhost:5737/test3/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      result.current.continueStoredAccount()
    })

    expect(window.localStorage.getItem('solidClientAuthn:currentSession')).toBe('session-1')
    expect(startLocalMock).toHaveBeenCalledTimes(1)
  })

  it('treats a remembered localhost webId without issuer metadata as Standalone and starts Standalone login', async () => {
    providersState.providers = [
      {
        id: 'standalone',
        url: 'http://localhost:5737',
        label: 'Standalone',
        source: 'standalone',
        oidcProvider: {
          kind: 'local',
          url: 'http://localhost:5737',
          label: 'Standalone',
        },
        storageProvider: {
          kind: 'local',
          url: 'http://localhost:5737',
          label: 'Standalone',
        },
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'LinX 用户',
        issuerUrl: '',
        webId: 'http://localhost:5737/test3/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      result.current.continueStoredAccount()
    })

    expect(startLocalMock).toHaveBeenCalledTimes(1)
    expect(connectMock).toHaveBeenCalledWith('http://localhost:5737/', expect.objectContaining({
      route: 'standalone',
      accountIssuerUrl: 'http://localhost:5737/',
      storageProviderUrl: 'http://localhost:5737/',
      storageProviderLabel: 'Standalone',
      strictDiscovery: true,
    }))
    expect(connectMock.mock.calls[0]?.[1]).not.toHaveProperty('prompt')
  })

  it('uses the Local SP entry with provision code when continuing a Local login', async () => {
    providersState.providers = [
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'https://pod.example.com/',
      publicUrl: 'https://pod.example.com/',
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: true,
    }
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://pod.example.com/',
        storageProviderLabel: 'Local',
        webId: 'https://id.undefineds.co/ganlu/profile/card#me',
      },
      customProviders: [],
    })
    connectMock.mockResolvedValue(undefined)

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(startLocalMock).not.toHaveBeenCalled()
    expect(connectMock).toHaveBeenCalledWith('https://id.undefineds.co', expect.objectContaining({
      authorizationSurface: 'window',
      accountIssuerUrl: 'https://id.undefineds.co',
      accountIssuerLabel: 'Cloud',
      storageProviderUrl: 'https://pod.example.com/',
      storageProviderLabel: 'Local',
      issuerLabel: 'Cloud',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
    }))
    expect(result.current.connectingProvider).toEqual({
      issuerLabel: 'Cloud',
      issuerUrl: 'https://id.undefineds.co',
      storageProviderLabel: 'Local',
      storageProviderUrl: 'https://pod.example.com/',
    })
    expect(connectMock).not.toHaveBeenCalledWith('http://localhost:5737', expect.anything())
  })

  it('can restart Local login after the embedded authorization sheet is dismissed', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    providersState.providers = [
      {
        id: 'local',
        url: 'https://node-abc123.undefineds.co/',
        label: 'Local',
        source: 'local',
        oidcProvider: {
          kind: 'cloud',
          url: 'https://id.undefineds.co',
          label: 'Cloud',
        },
        storageProvider: {
          kind: 'local',
          url: 'https://node-abc123.undefineds.co/',
          label: 'Local',
        },
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'https://node-abc123.undefineds.co/',
      publicUrl: 'https://node-abc123.undefineds.co/',
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc123',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: false,
    }
    connectMock.mockResolvedValue(undefined)

    const { result, rerender } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('local')
    })
    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(useLoginStore.getState().state).toBe('connecting')

    embeddedAuthorizationState.open = true
    embeddedAuthorizationState.reason = 'opened'
    embeddedAuthorizationState.ready = true
    rerender()

    embeddedAuthorizationState.open = false
    embeddedAuthorizationState.reason = 'dismissed'
    embeddedAuthorizationState.ready = false
    rerender()

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('idle')
    })
    expect(result.current.view).toBe('default')
    expect(result.current.connectingProvider).toBeNull()
    expect(useLoginStore.getState().error).toBeNull()
    expect(cancelMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      await result.current.connect('local')
    })
    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(connectMock).toHaveBeenCalledTimes(2)
    expect(connectMock.mock.calls[1]).toEqual([
      'https://id.undefineds.co',
      expect.objectContaining({
        authorizationSurface: 'embedded',
        accountIssuerUrl: 'https://id.undefineds.co',
        accountIssuerLabel: 'Cloud',
        storageProviderUrl: 'https://node-abc123.undefineds.co/',
        storageProviderLabel: 'Local',
        issuerLabel: 'Cloud',
        authorizationQuery: {
          provisionCode: 'pc-123',
        },
      }),
    ])
  })

  it('returns to provider selection when a Local embedded auth sheet is dismissed after OIDC setup falls back to idle', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    providersState.providers = [
      {
        id: 'local',
        url: 'https://node-abc123.undefineds.co/',
        label: 'Local',
        source: 'local',
        oidcProvider: {
          kind: 'cloud',
          url: 'https://id.undefineds.co',
          label: 'Cloud',
        },
        storageProvider: {
          kind: 'local',
          url: 'https://node-abc123.undefineds.co/',
          label: 'Local',
        },
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'https://node-abc123.undefineds.co/',
      publicUrl: 'https://node-abc123.undefineds.co/',
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc123',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: false,
    }
    connectMock.mockResolvedValue(undefined)

    const { result, rerender } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.connect('local')
    })
    await act(async () => {
      await result.current.continueLocalLogin()
    })

    embeddedAuthorizationState.open = true
    embeddedAuthorizationState.reason = 'opened'
    embeddedAuthorizationState.ready = true
    rerender()

    act(() => {
      useLoginStore.setState({ state: 'idle' })
    })

    expect(result.current.view).toBe('local')

    embeddedAuthorizationState.open = false
    embeddedAuthorizationState.reason = 'dismissed'
    embeddedAuthorizationState.ready = false
    rerender()

    await waitFor(() => {
      expect(result.current.view).toBe('default')
    })
    expect(useLoginStore.getState().state).toBe('idle')
    expect(result.current.connectingProvider).toBeNull()
    expect(useLoginStore.getState().error).toBeNull()
    expect(cancelMock).toHaveBeenCalledTimes(1)
    expect(window.sessionStorage.getItem('linx-post-login-micro-app')).toBeNull()
    expect(window.sessionStorage.getItem('linx-pending-login-attempt')).toBeNull()
  })

  it('opens interactive auth for a remembered Desktop Local account without a restorable Solid session', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'https://pod.example.com/',
      publicUrl: 'https://pod.example.com/',
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: true,
    }
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://pod.example.com/',
        storageProviderLabel: 'Local',
        webId: 'https://id.undefineds.co/ganlu/profile/card#me',
      },
      customProviders: [],
    })
    connectMock.mockResolvedValue(undefined)

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(connectMock).toHaveBeenCalledWith('https://id.undefineds.co', expect.objectContaining({
      authorizationSurface: 'embedded',
      accountIssuerUrl: 'https://id.undefineds.co',
      accountIssuerLabel: 'Cloud',
      storageProviderUrl: 'https://pod.example.com/',
      storageProviderLabel: 'Local',
      issuerLabel: 'Cloud',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
    }))
    expect(connectMock.mock.calls[0]?.[1]).not.toHaveProperty('prompt')
  })

  it('tries silent desktop auth for Local only when a restorable Solid session exists', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'https://id.undefineds.co',
      redirectUrl: 'http://127.0.0.1:43123/auth/callback',
      isLoggedIn: 'true',
      webId: 'https://id.undefineds.co/ganlu/profile/card#me',
    }))
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'https://pod.example.com/',
      publicUrl: 'https://pod.example.com/',
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: true,
    }
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://pod.example.com/',
        storageProviderLabel: 'Local',
        webId: 'https://id.undefineds.co/ganlu/profile/card#me',
      },
      customProviders: [],
    })
    connectMock.mockResolvedValue(undefined)

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(connectMock).toHaveBeenCalledWith('https://id.undefineds.co', expect.objectContaining({
      authorizationSurface: 'embedded',
      accountIssuerUrl: 'https://id.undefineds.co',
      accountIssuerLabel: 'Cloud',
      storageProviderUrl: 'https://pod.example.com/',
      storageProviderLabel: 'Local',
      issuerLabel: 'Cloud',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
      prompt: 'none',
    }))
  })

  it('falls back to interactive auth when a desktop silent Local attempt returns login_required', async () => {
    window.xpodDesktop = {
      auth: {},
    } as any
    restoreState.restoreFailed = true
    window.sessionStorage.setItem('linx-post-login-micro-app', 'chat')
    window.sessionStorage.setItem('linx-pending-callback-error', JSON.stringify({
      error: 'login_required',
      description: null,
    }))
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://node-0000.undefineds.co/',
      accountIssuerUrl: 'https://id.undefineds.co',
      accountIssuerLabel: 'Cloud',
      storageProviderUrl: 'https://node-0000.undefineds.co/',
      storageProviderLabel: 'Local',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
      prompt: 'none',
    }))

    renderHook(() => useLoginController())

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
    expect(connectMock.mock.calls[0]?.[1]).not.toHaveProperty('strictDiscovery')
    expect(useLoginStore.getState().error).toBeNull()
  })

  it('does not treat Standalone as Local when continuing a Local login', async () => {
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'standalone',
      localUrl: 'http://localhost:5737',
      baseUrl: 'http://localhost:5737/',
      publicUrl: null,
      tunnel: null,
      connectivity: null,
      capabilities: null,
      cloudIdentityUrl: null,
      provisionCode: null,
      provisionUrl: null,
      nodeId: null,
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: true,
    }
    connectMock.mockResolvedValue(undefined)

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.continueLocalLogin()
    })

    expect(startLocalMock).toHaveBeenCalledWith('local')
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('returns to the pending micro app after callback login succeeds', async () => {
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    window.sessionStorage.setItem('linx-post-login-micro-app', 'favorites')
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'favorites',
    }))
    window.history.replaceState({}, '', '/auth/callback?code=abc&state=xyz')
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://alice.example/profile/card#me'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://alice.example/profile/card#me',
        'solid:storage': { '@id': 'https://cloud.example.com/profile/' },
      }),
    }))

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith({
        to: '/$microAppId',
        params: { microAppId: 'favorites' },
        replace: true,
      })
    })

    expect(useLoginStore.getState().state).toBe('authenticated')
    expect(useLoginStore.getState().storedAccount?.webId).toBe('https://alice.example/profile/card#me')
    expect(useLoginStore.getState().storedAccount?.issuerUrl).toBe('https://cloud.example.com')
    expect(useLoginStore.getState().storedAccount?.issuerLabel).toBe('Cloud')
    expect(useLoginStore.getState().storedAccount?.storageProviderUrl).toBe('https://cloud.example.com')
    expect(useLoginStore.getState().storedAccount?.storageProviderLabel).toBe('Cloud')
    expect(window.sessionStorage.getItem('linx-post-login-micro-app')).toBeNull()
    expect(window.sessionStorage.getItem('linx-pending-login-attempt')).toBeNull()
  })

  it('uses the authenticated session fetch for callback profile storage checks', async () => {
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://id.undefineds.co',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    const anonymousFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: new Headers(),
      text: async () => 'unauthorized',
    })
    vi.stubGlobal('fetch', anonymousFetch)
    sessionState.fetch.mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://id.undefineds.co/ganbb/profile/card#me',
        'solid:storage': { '@id': 'https://id.undefineds.co/ganbb/' },
      }),
    })
    window.sessionStorage.setItem('linx-post-login-micro-app', 'chat')
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://id.undefineds.co',
      authorizationSurface: 'window',
      returnToMicroAppId: 'chat',
    }))
    window.history.replaceState({}, '', '/auth/callback?code=abc&state=xyz')
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/ganbb/profile/card#me'

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('authenticated')
    })

    expect(sessionState.fetch).toHaveBeenCalledWith(
      'https://id.undefineds.co/ganbb/profile/card#me',
      expect.anything(),
    )
    expect(anonymousFetch).not.toHaveBeenCalled()
    expect(useLoginStore.getState().error).toBeNull()
    expect(useLoginStore.getState().storedAccount?.webId).toBe('https://id.undefineds.co/ganbb/profile/card#me')
  })

  it('waits for SolidSessionProvider to finish before checking callback profile storage', async () => {
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://id.undefineds.co',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    const anonymousFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: new Headers(),
      text: async () => 'unauthorized',
    })
    vi.stubGlobal('fetch', anonymousFetch)
    sessionState.fetch.mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://id.undefineds.co/ganbb/profile/card#me',
        'solid:storage': { '@id': 'https://id.undefineds.co/ganbb/' },
      }),
    })
    window.sessionStorage.setItem('linx-post-login-micro-app', 'chat')
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://id.undefineds.co',
      authorizationSurface: 'window',
      returnToMicroAppId: 'chat',
    }))
    window.history.replaceState({}, '', '/auth/callback?code=abc&state=xyz')
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/ganbb/profile/card#me'
    sessionState.sessionRequestInProgress = true

    const { rerender } = renderHook(() => useLoginController())

    expect(sessionState.fetch).not.toHaveBeenCalled()
    expect(useLoginStore.getState().state).toBe('idle')

    sessionState.sessionRequestInProgress = false
    rerender()

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('authenticated')
    })

    expect(sessionState.fetch).toHaveBeenCalledWith(
      'https://id.undefineds.co/ganbb/profile/card#me',
      expect.anything(),
    )
    expect(anonymousFetch).not.toHaveBeenCalled()
  })

  it('prefers the current pending provider over the remembered account when login completes', async () => {
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    window.sessionStorage.setItem('linx-post-login-micro-app', 'chat')
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'chat',
    }))
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'http://localhost:5737',
        issuerLabel: 'Standalone',
        webId: 'http://localhost:5737/profile/card#me',
      },
      customProviders: [],
    })
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://alice.example/profile/card#me'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://alice.example/profile/card#me',
        'solid:storage': { '@id': 'https://cloud.example.com/profile/' },
      }),
    }))

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('authenticated')
    })

    expect(useLoginStore.getState().storedAccount?.issuerUrl).toBe('https://cloud.example.com')
    expect(useLoginStore.getState().storedAccount?.issuerLabel).toBe('Cloud')
    expect(useLoginStore.getState().storedAccount?.storageProviderUrl).toBe('https://cloud.example.com')
    expect(useLoginStore.getState().storedAccount?.storageProviderLabel).toBe('Cloud')
  })

  it('keeps Local as the remembered space while using Cloud as the canonical issuer', async () => {
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    window.sessionStorage.setItem('linx-post-login-micro-app', 'chat')
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://cloud.example.com',
      storageProviderUrl: 'https://node-0000.undefineds.co/',
      storageProviderLabel: 'Local',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
    }))
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://alice.example/profile/card#me'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://alice.example/profile/card#me',
        'solid:storage': { '@id': 'https://node-0000.undefineds.co/profile/' },
      }),
    }))

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('authenticated')
    })

    expect(useLoginStore.getState().storedAccount?.issuerUrl).toBe('https://cloud.example.com')
    expect(useLoginStore.getState().storedAccount?.issuerLabel).toBe('Cloud')
    expect(useLoginStore.getState().storedAccount?.storageProviderUrl).toBe('https://node-0000.undefineds.co')
    expect(useLoginStore.getState().storedAccount?.storageProviderLabel).toBe('Local')
  })

  it('uses the Cloud WebID profile as storage authority when authenticated profile fetch fails', async () => {
    providersState.providers = [
      {
        id: 'local',
        url: 'https://node-0000.undefineds.co/',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    window.sessionStorage.setItem('linx-post-login-micro-app', 'chat')
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://id.undefineds.co',
      accountIssuerUrl: 'https://id.undefineds.co',
      accountIssuerLabel: 'Cloud',
      storageProviderUrl: 'https://node-0000.undefineds.co/',
      storageProviderLabel: 'Local',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
    }))
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/alice/profile/card#me'
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://id.undefineds.co/alice/profile/card#me',
        'solid:storage': { '@id': 'https://node-0000.undefineds.co/alice/' },
      }),
    })
    vi.stubGlobal('fetch', fetchMock)
    sessionState.fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('authenticated')
    })

    expect(sessionState.fetch).toHaveBeenCalledWith(
      'https://id.undefineds.co/alice/profile/card#me',
      expect.anything(),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      'https://id.undefineds.co/alice/profile/card#me',
      expect.anything(),
    )
    expect(useLoginStore.getState().storedAccount?.issuerUrl).toBe('https://id.undefineds.co')
    expect(useLoginStore.getState().storedAccount?.issuerLabel).toBe('Cloud')
    expect(useLoginStore.getState().storedAccount?.storageProviderUrl).toBe('https://node-0000.undefineds.co')
    expect(useLoginStore.getState().storedAccount?.storageProviderLabel).toBe('Local')
  })

  it('completes Standalone login when profile storage points at the local SP', async () => {
    providersState.providers = [
      {
        id: 'standalone',
        url: 'http://localhost:5737',
        label: 'Standalone',
        source: 'standalone',
        oidcProvider: {
          kind: 'local',
          url: 'http://localhost:5737',
          label: 'Standalone',
        },
        storageProvider: {
          kind: 'local',
          url: 'http://localhost:5737',
          label: 'Standalone',
        },
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'standalone',
      localUrl: 'http://localhost:5737',
      baseUrl: 'http://localhost:5737/',
      publicUrl: null,
      tunnel: null,
      connectivity: null,
      capabilities: null,
      cloudIdentityUrl: null,
      provisionCode: null,
      provisionUrl: null,
      nodeId: null,
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: false,
    }
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'http://localhost:5737',
      storageProviderUrl: 'http://localhost:5737',
      storageProviderLabel: 'Standalone',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
    }))
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'http://localhost:5737/alice/profile/card#me',
        'solid:storage': { '@id': 'http://localhost:5737/alice/' },
      }),
    })
    vi.stubGlobal('fetch', fetchMock)
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'http://localhost:5737/alice/profile/card#me'

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('authenticated')
    })

    expect(fetchMock).toHaveBeenCalledWith('http://localhost:5737/alice/profile/card#me', expect.anything())
    expect(useLoginStore.getState().storedAccount?.storageProviderUrl).toBe('http://localhost:5737')
    expect(useLoginStore.getState().storedAccount?.storageProviderLabel).toBe('Standalone')
  })

  it('blocks split Local login when the profile storage points at another SP', async () => {
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://id.undefineds.co',
        label: 'Cloud',
        source: 'cloud',
      },
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'standalone',
      localUrl: 'http://localhost:5737',
      baseUrl: 'http://localhost:5737/',
      publicUrl: 'https://node-abc123.undefineds.co/',
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc123',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: false,
    }
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://id.undefineds.co',
      storageProviderUrl: 'http://localhost:5737',
      storageProviderLabel: 'Local',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
    }))
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/alice/profile/card#me'
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://id.undefineds.co/alice/profile/card#me',
        'solid:storage': { '@id': 'https://node-old999.undefineds.co/alice/' },
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderHook(() => useLoginController())

    await waitFor(() => {
      expect(result.current.storageConflict).toEqual({
        expectedStorageUrl: 'https://node-abc123.undefineds.co/alice/',
        actualStorageUrl: 'https://node-old999.undefineds.co/alice/',
        storageProviderUrl: 'https://node-abc123.undefineds.co/',
        managementUrl: 'https://node-abc123.undefineds.co/.account/account/',
        setupUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
        setupKind: 'create-pod',
      })
    })

    expect(fetchMock).toHaveBeenCalledWith('https://id.undefineds.co/alice/profile/card#me', expect.anything())
    expect(useLoginStore.getState().state).toBe('idle')
    expect(useLoginStore.getState().storedAccount?.storageProviderUrl).toBe('https://node-abc123.undefineds.co/')
    expect(useLoginStore.getState().storedAccount?.storageProviderLabel).toBe('Local')
    expect(logoutMock).toHaveBeenCalledTimes(1)
  })

  it('blocks split Local login when the profile still points at Cloud storage', async () => {
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://id.undefineds.co',
        label: 'Cloud',
        source: 'cloud',
      },
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'http://localhost:5737/',
      publicUrl: 'https://node-abc123.undefineds.co/',
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc123',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: false,
    }
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://id.undefineds.co',
      storageProviderUrl: 'https://node-abc123.undefineds.co/',
      storageProviderLabel: 'Local',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
    }))
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/alice/profile/card#me'
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://id.undefineds.co/alice/profile/card#me',
        'solid:storage': { '@id': 'https://id.undefineds.co/alice/' },
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderHook(() => useLoginController())

    await waitFor(() => {
      expect(result.current.storageConflict).toEqual({
        expectedStorageUrl: 'https://node-abc123.undefineds.co/alice/',
        actualStorageUrl: 'https://id.undefineds.co/alice/',
        storageProviderUrl: 'https://node-abc123.undefineds.co/',
        managementUrl: 'https://node-abc123.undefineds.co/.account/account/',
        setupUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
        setupKind: 'create-pod',
      })
    })

    expect(fetchMock).toHaveBeenCalledWith('https://id.undefineds.co/alice/profile/card#me', expect.anything())
    expect(useLoginStore.getState().state).toBe('idle')
    expect(logoutMock).toHaveBeenCalledTimes(1)
    expect(useLoginStore.getState().storedAccount?.storageProviderLabel).toBe('Local')
    expect(useLoginStore.getState().storedAccount?.storageProviderUrl).toBe('https://node-abc123.undefineds.co/')
  })

  it('opens the Cloud provision URL for Local first-Pod setup', async () => {
    const openEmbeddedAuthorization = vi.fn().mockResolvedValue(undefined)
    window.xpodDesktop = {
      auth: {
        openEmbeddedAuthorization,
      },
    } as any
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://id.undefineds.co',
        label: 'Cloud',
        source: 'cloud',
      },
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'http://localhost:5737/',
      publicUrl: 'https://node-abc123.undefineds.co/',
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: 'https://id.undefineds.co/.account/?provisionCode=pc-123',
      nodeId: 'abc123',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: false,
    }
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://id.undefineds.co',
      storageProviderUrl: 'https://node-abc123.undefineds.co/',
      storageProviderLabel: 'Local',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
    }))
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/alice/profile/card#me'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://id.undefineds.co/alice/profile/card#me',
        'solid:storage': { '@id': 'https://id.undefineds.co/alice/' },
      }),
    }))

    const { result } = renderHook(() => useLoginController())

    await waitFor(() => {
      expect(result.current.storageConflict?.setupKind).toBe('create-pod')
    })

    act(() => {
      result.current.openCurrentSpacePodSetup()
    })

    expect(openEmbeddedAuthorization).toHaveBeenCalledWith(
      'https://id.undefineds.co/.account/?provisionCode=pc-123',
      { providerLabel: 'Local' },
    )
  })

  it('falls back to account management when provisionUrl is missing', async () => {
    const openEmbeddedAuthorization = vi.fn().mockResolvedValue(undefined)
    window.xpodDesktop = {
      auth: {
        openEmbeddedAuthorization,
      },
    } as any
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://id.undefineds.co',
        label: 'Cloud',
        source: 'cloud',
      },
      {
        id: 'local',
        url: 'http://localhost:5737',
        label: 'Local',
        source: 'local',
        runtime: {
          kind: 'local-pod',
          status: 'running',
          canStart: false,
          canCreate: false,
        },
      },
    ]
    providersState.localOnboarding = {
      state: 'ready',
      spaceKind: 'local',
      localUrl: 'http://localhost:5737',
      baseUrl: 'http://localhost:5737/',
      publicUrl: 'https://node-abc123.undefineds.co/',
      capabilities: null,
      cloudIdentityUrl: 'https://id.undefineds.co',
      provisionCode: 'pc-123',
      provisionUrl: null,
      nodeId: 'abc123',
      message: null,
      errorCode: null,
      canRetry: true,
      canOpenSettings: false,
    }
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://id.undefineds.co',
      storageProviderUrl: 'https://node-abc123.undefineds.co/',
      storageProviderLabel: 'Local',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
    }))
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/alice/profile/card#me'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/ld+json' }),
      text: async () => JSON.stringify({
        '@id': 'https://id.undefineds.co/alice/profile/card#me',
        'solid:storage': { '@id': 'https://id.undefineds.co/alice/' },
      }),
    }))

    const { result } = renderHook(() => useLoginController())

    await waitFor(() => {
      expect(result.current.storageConflict?.setupKind).toBe('account-management')
    })

    act(() => {
      result.current.openCurrentSpacePodSetup()
    })

    expect(openEmbeddedAuthorization).toHaveBeenCalledWith(
      'https://node-abc123.undefineds.co/.account/account/',
      { providerLabel: undefined },
    )
  })

  it('completes a custom provider login only when storage stays inside that provider', async () => {
    providersState.providers = [
      {
        id: 'custom-solid',
        url: 'https://solid.example.net',
        label: 'Example Solid',
        source: 'custom',
      },
    ]
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://solid.example.net',
      authorizationSurface: 'window',
      returnToMicroAppId: 'chat',
    }))
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://solid.example.net/bob/profile/card#me'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'text/turtle' }),
      text: async () => `
        @prefix solid: <http://www.w3.org/ns/solid/terms#>.
        <https://solid.example.net/bob/profile/card#me>
          solid:storage <https://solid.example.net/users/bob/> .
      `,
    }))

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('authenticated')
    })

    expect(logoutMock).not.toHaveBeenCalled()
    expect(useLoginStore.getState().storedAccount?.issuerUrl).toBe('https://solid.example.net')
    expect(useLoginStore.getState().storedAccount?.storageProviderUrl).toBe('https://solid.example.net')
    expect(useLoginStore.getState().storedAccount?.storageProviderLabel).toBe('Example Solid')
  })

  it('dismissing a storage conflict returns to provider choice flow', async () => {
    useLoginStore.setState({
      state: 'idle',
      error: '空间不匹配',
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://node-abc123.undefineds.co/',
        storageProviderLabel: 'Local',
        webId: 'https://id.undefineds.co/ganlu/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    act(() => {
      result.current.dismissStorageConflict()
    })

    expect(result.current.storageConflict).toBeNull()
    expect(useLoginStore.getState().storedAccount).toBeNull()
    expect(useLoginStore.getState().state).toBe('idle')
    expect(useLoginStore.getState().error).toBeNull()
  })

  it('returns to chat with an error when callback restore fails without an explicit provider error', async () => {
    restoreState.restoreFailed = true
    window.sessionStorage.setItem('linx-post-login-micro-app', 'contacts')
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'contacts',
    }))
    window.history.replaceState({}, '', '/auth/callback?code=abc&state=xyz')

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith({
        to: '/$microAppId',
        params: { microAppId: 'chat' },
        replace: true,
      })
    })

    expect(useLoginStore.getState().state).toBe('idle')
    expect(useLoginStore.getState().error).toBe('登录未完成，请重试。')
    expect(window.sessionStorage.getItem('linx-post-login-micro-app')).toBeNull()
    expect(window.sessionStorage.getItem('linx-pending-login-attempt')).toBeNull()
  })

  it('returns connecting flows to idle without error when restore fails on a non-callback path', async () => {
    restoreState.restoreFailed = true
    window.sessionStorage.setItem('linx-post-login-micro-app', 'files')
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'files',
    }))
    window.history.replaceState({}, '', '/chat')
    useLoginStore.setState({
      state: 'connecting',
      error: null,
      storedAccount: null,
      customProviders: [],
    })

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('idle')
    })

    // Non-callback path: no error shown, user can retry manually
    expect(useLoginStore.getState().error).toBeNull()
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('does not auto-redirect away from callback when the provider returned an explicit error', async () => {
    restoreState.restoreFailed = true
    window.history.replaceState({}, '', '/auth/callback?error=access_denied')

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(useLoginStore.getState().state).toBe('idle')
    })

    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('clears the remembered account when switching accounts', async () => {
    useLoginStore.setState({
      state: 'idle',
      error: '连接失败',
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://cloud.example.com',
        webId: 'https://cloud.example.com/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      await result.current.switchAccount()
    })

    expect(useLoginStore.getState().state).toBe('idle')
    expect(useLoginStore.getState().error).toBeNull()
    expect(useLoginStore.getState().storedAccount).toBeNull()
  })

  it('returns from the Local sub-view without changing routes', () => {
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://node-abc123.undefineds.co/',
        storageProviderLabel: 'Local',
        webId: 'https://id.undefineds.co/ganlu/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    act(() => {
      result.current.backFromLocal()
    })

    expect(result.current.view).toBe('default')
    expect(useLoginStore.getState().storedAccount).toBeNull()
    expect(window.localStorage.getItem('linx-remembered-account')).toBeNull()
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('continues Local login by starting Local when the Local ready view has no snapshot yet', async () => {
    const { result } = renderHook(() => useLoginController())

    await act(async () => {
      result.current.continueLocalLogin()
    })

    expect(startLocalMock).toHaveBeenCalledTimes(1)
    expect(result.current.view).toBe('local')
    expect(result.current.localLoginStatus.active).toBe(false)
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('dismisses restoring immediately for a returning same-account restore while conflict check runs in background', async () => {
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://id.undefineds.co',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    window.history.replaceState({}, '', '/chat')
    useLoginStore.setState({
      state: 'restoring',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://id.undefineds.co/',
        storageProviderLabel: 'Cloud',
        webId: 'https://id.undefineds.co/ganlu/profile/card#me',
      },
      customProviders: [],
    })

    let resolveProfileFetch!: (value: Response) => void
    const slowFetch = vi.fn(() => new Promise<Response>((resolve) => {
      resolveProfileFetch = resolve
    }))
    vi.stubGlobal('fetch', slowFetch)
    sessionState.fetch.mockImplementation((...args: Parameters<typeof fetch>) => slowFetch(...args))
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/ganlu/profile/card#me'

    const { result } = renderHook(() => useLoginController())

    // Restoring state is dismissed immediately even though the profile fetch has NOT resolved yet.
    expect(result.current.state).toBe('authenticated')
    expect(useLoginStore.getState().state).toBe('authenticated')
    expect(slowFetch).toHaveBeenCalledTimes(1)

    // If the background check later discovers an actual storage mismatch, it opens StorageConflictView.
    await act(async () => {
      resolveProfileFetch({
        ok: true,
        headers: new Headers({ 'content-type': 'application/ld+json' }),
        text: async () => JSON.stringify({
          '@id': 'https://id.undefineds.co/ganlu/profile/card#me',
          'solid:storage': { '@id': 'https://other-pod.example/ganlu/' },
        }),
      } as Response)
    })

    await waitFor(() => {
      expect(result.current.storageConflict).toEqual({
        expectedStorageUrl: 'https://id.undefineds.co/ganlu/',
        actualStorageUrl: 'https://other-pod.example/ganlu/',
        storageProviderUrl: 'https://id.undefineds.co/',
        managementUrl: 'https://id.undefineds.co/.account/account/',
        setupUrl: 'https://id.undefineds.co/.account/account/',
        setupKind: 'account-management',
      })
    })
    expect(logoutMock).toHaveBeenCalledTimes(1)
    expect(useLoginStore.getState().state).toBe('idle')
  })

  it('keeps returning same-account restore authenticated when background conflict check fails', async () => {
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://id.undefineds.co',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    window.history.replaceState({}, '', '/chat')
    useLoginStore.setState({
      state: 'restoring',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://id.undefineds.co',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://id.undefineds.co',
        storageProviderLabel: 'Cloud',
        webId: 'https://id.undefineds.co/ganlu/profile/card#me',
      },
      customProviders: [],
    })
    const failingFetch = vi.fn().mockRejectedValue(new Error('Profile fetch timed out after 5000 ms'))
    vi.stubGlobal('fetch', failingFetch)
    sessionState.fetch.mockImplementation((...args: Parameters<typeof fetch>) => failingFetch(...args))
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = 'https://id.undefineds.co/ganlu/profile/card#me'

    const { result } = renderHook(() => useLoginController())

    await waitFor(() => {
      expect(failingFetch).toHaveBeenCalled()
    })
    expect(result.current.state).toBe('authenticated')
    expect(result.current.storageConflict).toBeNull()
    expect(logoutMock).not.toHaveBeenCalled()
  })

  it('skips dead loopback restorePreviousSession on Desktop when stored session has no refresh token', async () => {
    window.xpodDesktop = { auth: {} } as any
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-1')
    window.localStorage.setItem('solidClientAuthenticationUser:session-1', JSON.stringify({
      issuer: 'https://cloud.example.com',
      redirectUrl: 'http://127.0.0.1:43123/auth/callback',
      isLoggedIn: 'true',
      webId: 'https://alice.example/profile/card#me',
    }))
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: {
        displayName: 'Ganlu',
        issuerUrl: 'https://cloud.example.com',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://cloud.example.com',
        storageProviderLabel: 'Cloud',
        webId: 'https://alice.example/profile/card#me',
      },
      customProviders: [],
    })
    connectMock.mockResolvedValue(undefined)

    renderHook(() => useLoginController())

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledWith('cloud', expect.objectContaining({
        authorizationSurface: 'embedded',
        route: 'cloud',
        prompt: 'none',
      }))
    })
    expect(handleIncomingRedirectMock).not.toHaveBeenCalled()
  })

  it('transitions authenticated -> idle on SOLID_SESSION_EXPIRED_EVENT while preserving storedAccount and client registration', async () => {
    const account = {
      displayName: 'Ganlu',
      issuerUrl: 'https://cloud.example.com',
      issuerLabel: 'Cloud',
      storageProviderUrl: 'https://cloud.example.com',
      storageProviderLabel: 'Cloud',
      webId: 'https://cloud.example.com/ganlu/profile/card#me',
    }
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-exp')
    window.localStorage.setItem('solidClientAuthenticationUser:session-exp', JSON.stringify({
      issuer: 'https://cloud.example.com',
      webId: account.webId,
      isLoggedIn: 'true',
      clientId: 'https://linx.undefineds.cn/clientid.jsonld',
    }))
    window.localStorage.setItem('linx-solid-client-registration', JSON.stringify({
      'https://cloud.example.com': {
        clientId: 'https://linx.undefineds.cn/clientid.jsonld',
        clientType: 'solid-oidc',
        issuer: 'https://cloud.example.com',
      },
    }))
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = account.webId
    useLoginStore.setState({
      state: 'authenticated',
      error: null,
      storedAccount: account,
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    act(() => {
      notifySolidSessionExpired({ reason: 'session-expired', webId: account.webId })
      // Re-entrant duplicate event should be ignored safely.
      sessionEvents.emit('sessionExpired')
    })

    await waitFor(() => {
      expect(result.current.state).toBe('idle')
    })
    expect(result.current.error).toBe('登录状态已失效。请重新登录。')
    expect(result.current.storedAccount).toEqual(account)
    expect(window.localStorage.getItem('solidClientAuthn:currentSession')).toBeNull()
    expect(window.localStorage.getItem('solidClientAuthenticationUser:session-exp')).toBeNull()
    expect(window.localStorage.getItem('linx-solid-client-registration')).not.toBeNull()
    expect(logoutMock).toHaveBeenCalledTimes(1)
    expect(logoutMock).toHaveBeenCalledWith({ logoutType: 'app' })
  })

  it('transitions authenticated -> idle when session.info.isLoggedIn drops unexpectedly', async () => {
    const account = {
      displayName: 'Ganlu',
      issuerUrl: 'https://cloud.example.com',
      issuerLabel: 'Cloud',
      storageProviderUrl: 'https://cloud.example.com',
      storageProviderLabel: 'Cloud',
      webId: 'https://cloud.example.com/ganlu/profile/card#me',
    }
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = account.webId
    useLoginStore.setState({
      state: 'authenticated',
      error: null,
      storedAccount: account,
      customProviders: [],
    })

    const { result, rerender } = renderHook(() => useLoginController())
    expect(result.current.state).toBe('authenticated')

    sessionState.info.isLoggedIn = false
    rerender()

    await waitFor(() => {
      expect(result.current.state).toBe('idle')
    })
    expect(result.current.error).toBe('登录状态已失效。请重新登录。')
    expect(result.current.storedAccount).toEqual(account)
  })

  it('does not trigger session-expired state during connecting, restoring, or explicit signOut', async () => {
    const account = {
      displayName: 'Ganlu',
      issuerUrl: 'https://cloud.example.com',
      issuerLabel: 'Cloud',
      storageProviderUrl: 'https://cloud.example.com',
      storageProviderLabel: 'Cloud',
      webId: 'https://cloud.example.com/ganlu/profile/card#me',
    }

    // Restoring state:
    restoreState.hasStoredSession = true
    sessionState.info.isLoggedIn = false
    useLoginStore.setState({
      state: 'restoring',
      error: null,
      storedAccount: account,
      customProviders: [],
    })
    const restoringHook = renderHook(() => useLoginController())
    expect(restoringHook.result.current.state).toBe('restoring')
    act(() => {
      notifySolidSessionExpired({ reason: 'session-expired', webId: account.webId })
      sessionEvents.emit('sessionExpired')
    })
    expect(restoringHook.result.current.state).toBe('restoring')
    expect(restoringHook.result.current.error).toBeNull()
    restoringHook.unmount()

    // Connecting state:
    restoreState.hasStoredSession = false
    providersState.providers = [
      { id: 'cloud', url: 'https://cloud.example.com', label: 'Cloud', source: 'cloud' },
    ]
    connectMock.mockReturnValue(new Promise(() => undefined))
    useLoginStore.setState({
      state: 'idle',
      error: null,
      storedAccount: account,
      customProviders: [],
    })
    const connectingHook = renderHook(() => useLoginController())
    act(() => {
      void connectingHook.result.current.connect('cloud')
    })
    expect(connectingHook.result.current.state).toBe('connecting')
    act(() => {
      notifySolidSessionExpired({ reason: 'session-expired', webId: account.webId })
      sessionEvents.emit('sessionExpired')
    })
    expect(connectingHook.result.current.state).toBe('connecting')
    expect(connectingHook.result.current.error).toBeNull()
    connectingHook.unmount()

    // Explicit signOut:
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = account.webId
    useLoginStore.setState({
      state: 'authenticated',
      error: null,
      storedAccount: account,
      customProviders: [],
    })
    const { result } = renderHook(() => useLoginController())
    await act(async () => {
      window.dispatchEvent(new CustomEvent(SIGN_OUT_EVENT))
      notifySolidSessionExpired({ reason: 'session-expired', webId: account.webId })
      await Promise.resolve()
    })
    expect(result.current.state).toBe('idle')
    expect(result.current.error).toBeNull()
  })

  it('launches a clean interactive login when clicking re-login after expiry (web and desktop)', async () => {
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    const account = {
      displayName: 'Ganlu',
      issuerUrl: 'https://cloud.example.com',
      issuerLabel: 'Cloud',
      storageProviderUrl: 'https://cloud.example.com',
      storageProviderLabel: 'Cloud',
      webId: 'https://cloud.example.com/ganlu/profile/card#me',
    }

    // Even if a stale storedSolidSession reappeared or session.info.isLoggedIn stayed true,
    // continueStoredAccount after expiry must launch interactive login without prompt:'none'.
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-dead')
    window.localStorage.setItem('solidClientAuthenticationUser:session-dead', JSON.stringify({
      issuer: 'https://cloud.example.com',
      webId: account.webId,
      isLoggedIn: 'true',
    }))
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = account.webId
    useLoginStore.setState({
      state: 'authenticated',
      error: null,
      storedAccount: account,
      customProviders: [],
    })
    connectMock.mockResolvedValue(undefined)

    const { result } = renderHook(() => useLoginController())

    act(() => {
      notifySolidSessionExpired({ reason: 'database-auth-expired', webId: account.webId })
    })
    await waitFor(() => {
      expect(result.current.state).toBe('idle')
      expect(result.current.error).toBe('登录状态已失效。请重新登录。')
    })

    // Simulate a stale stored session still sitting around right before click.
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-dead')
    window.localStorage.setItem('solidClientAuthenticationUser:session-dead', JSON.stringify({
      issuer: 'https://cloud.example.com',
      webId: account.webId,
      isLoggedIn: 'true',
    }))
    sessionState.info.isLoggedIn = true

    await act(async () => {
      await result.current.continueStoredAccount()
    })

    expect(handleIncomingRedirectMock).not.toHaveBeenCalled()
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock.mock.calls[0][0]).toBe('cloud')
    expect(connectMock.mock.calls[0][1]?.prompt).toBeUndefined()
  })

  it('skips silent prompt:none on Desktop when clicking re-login after expiry', async () => {
    window.xpodDesktop = { auth: {} } as any
    providersState.providers = [
      {
        id: 'cloud',
        url: 'https://cloud.example.com',
        label: 'Cloud',
        source: 'cloud',
      },
    ]
    const account = {
      displayName: 'Ganlu',
      issuerUrl: 'https://cloud.example.com',
      issuerLabel: 'Cloud',
      storageProviderUrl: 'https://cloud.example.com',
      storageProviderLabel: 'Cloud',
      webId: 'https://cloud.example.com/ganlu/profile/card#me',
    }
    sessionState.info.isLoggedIn = true
    sessionState.info.webId = account.webId
    useLoginStore.setState({
      state: 'authenticated',
      error: null,
      storedAccount: account,
      customProviders: [],
    })
    connectMock.mockResolvedValue(undefined)

    const { result } = renderHook(() => useLoginController())

    act(() => {
      notifySolidSessionExpired({ reason: 'session-expired', webId: account.webId })
    })
    await waitFor(() => {
      expect(result.current.state).toBe('idle')
    })

    await act(async () => {
      await result.current.continueStoredAccount()
    })

    expect(handleIncomingRedirectMock).not.toHaveBeenCalled()
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock).toHaveBeenCalledWith('cloud', expect.objectContaining({
      authorizationSurface: 'embedded',
      route: 'cloud',
    }))
    expect(connectMock.mock.calls[0][1]?.prompt).toBeUndefined()
  })

  it('preserves pendingPostLoginPath across requestSwitchAccount when preservePostLoginPath is set, and clears it otherwise', async () => {
    const { requestSwitchAccount, setPendingPostLoginPath, getPendingPostLoginPath } = await import('./login-utils')
    useLoginStore.setState({
      state: 'authenticated',
      error: null,
      storedAccount: {
        displayName: 'Alice',
        issuerUrl: 'https://cloud.example.com',
        issuerLabel: 'Cloud',
        storageProviderUrl: 'https://cloud.example.com',
        storageProviderLabel: 'Cloud',
        webId: 'https://cloud.example.com/alice/profile/card#me',
      },
      customProviders: [],
    })

    const { result } = renderHook(() => useLoginController())

    setPendingPostLoginPath('/chat?view=invites')
    act(() => {
      requestSwitchAccount({ preservePostLoginPath: true, returnPath: '/chat?view=invites' })
    })
    await waitFor(() => {
      expect(result.current.state).toBe('idle')
    })
    expect(getPendingPostLoginPath()).toBe('/chat?view=invites')

    act(() => {
      requestSwitchAccount()
    })
    await waitFor(() => {
      expect(getPendingPostLoginPath()).toBeNull()
    })
  })
})
