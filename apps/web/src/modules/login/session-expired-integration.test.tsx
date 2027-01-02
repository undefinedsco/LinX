import { act, render, screen, waitFor } from '@testing-library/react'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLoginStore } from '@linx/stores/login'

const mockSessionEvents = new EventEmitter()
const mockSessionInfo = {
  isLoggedIn: true,
  sessionId: 'session-race',
  webId: 'https://cloud.example.com/alice/profile/card#me',
  expirationDate: Date.now() + 3600_000,
}
const oidcConnectMock = vi.fn().mockResolvedValue(undefined)
const oidcCancelMock = vi.fn()
const navigateMock = vi.fn()

vi.mock('@inrupt/solid-client-authn-browser', () => ({
  EVENTS: {
    LOGIN: 'login',
    LOGOUT: 'logout',
    SESSION_RESTORED: 'sessionRestore',
    SESSION_EXPIRED: 'sessionExpired',
    ERROR: 'error',
  },
  Session: class MockSession {
    info = mockSessionInfo
    events = mockSessionEvents
    fetch = vi.fn()
    handleIncomingRedirect = vi.fn().mockResolvedValue(undefined)
    login = vi.fn().mockResolvedValue(undefined)
    logout = vi.fn().mockImplementation(async () => {
      // Simulate real Inrupt async logout so isLoggedIn stays true during the
      // synchronous EVENTS.SESSION_EXPIRED emit tick.
      await Promise.resolve()
      mockSessionInfo.isLoggedIn = false
    })
  },
}))

vi.mock('@tanstack/react-router', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    useNavigate: () => navigateMock,
  }
})

vi.mock('./hooks/use-oidc-connect', () => ({
  useOidcConnect: () => ({
    connect: oidcConnectMock,
    cancel: oidcCancelMock,
  }),
}))

vi.mock('./hooks/use-session-restore', () => ({
  useSessionRestore: () => ({
    isRestoring: false,
    restoreComplete: true,
    restoreFailed: false,
    hasStoredSession: false,
  }),
}))

vi.mock('./hooks/use-embedded-authorization-state', () => ({
  useEmbeddedAuthorizationState: () => ({
    open: false,
    reason: 'dismissed' as const,
    ready: false,
    close: vi.fn(),
  }),
}))

vi.mock('./hooks/use-providers', () => ({
  useProviders: () => ({
    providers: [{ id: 'cloud', url: 'https://cloud.example.com', label: 'Cloud', source: 'cloud' }],
    addProvider: vi.fn(),
    removeProvider: vi.fn(),
    localOnboarding: null,
    startLocal: vi.fn(),
  }),
}))

import { SolidSessionProvider } from '@/providers/solid-session-provider'
import { useSessionTokenMaintenance } from './hooks/use-session-token-maintenance'
import { useLoginController } from './controller'
import { LoginModal } from './LoginModal'
import { setPendingLoginAttempt } from './login-utils'

function SessionTokenMaintenanceProbe() {
  useSessionTokenMaintenance()
  return null
}

function LoginModalProbe() {
  const controller = useLoginController()
  return (
    <LoginModal
      view={controller.view}
      state={controller.state}
      error={controller.error}
      storedAccount={controller.storedAccount}
      storageConflict={controller.storageConflict}
      hasRestorableSession={controller.hasRestorableSession}
      providers={controller.providers}
      localOnboarding={controller.localOnboarding}
      localProviderSource={controller.localProviderSource}
      onContinueStoredAccount={controller.continueStoredAccount}
      onBackFromLocal={controller.backFromLocal}
      onContinueLocalLogin={controller.continueLocalLogin}
      onSaveLocalTunnelToken={controller.saveLocalTunnelToken}
      onTestLocalConnectivity={controller.testLocalConnectivity}
      onSwitchAccount={controller.switchAccount}
      onConnect={controller.connect}
      onCancelConnecting={controller.cancelConnecting}
      onReopenAuthWindow={controller.reopenAuthWindow}
      onAddProvider={controller.addProvider}
      onClearError={controller.clearError}
      onDismissStorageConflict={controller.dismissStorageConflict}
      onOpenCurrentSpacePodSetup={controller.openCurrentSpacePodSetup}
      localLoginStatus={controller.localLoginStatus}
      authWindowStatus={controller.authWindowStatus}
      connectingProvider={controller.connectingProvider}
      preferredSpace={controller.preferredSpace}
      onSelectSpace={controller.selectSpace}
    />
  )
}

describe('session expiry listener order integration', () => {
  const account = {
    displayName: 'Alice',
    issuerUrl: 'https://cloud.example.com',
    issuerLabel: 'Cloud',
    storageProviderUrl: 'https://cloud.example.com',
    storageProviderLabel: 'Cloud',
    webId: 'https://cloud.example.com/alice/profile/card#me',
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockSessionEvents.removeAllListeners()
    mockSessionInfo.isLoggedIn = true
    mockSessionInfo.expirationDate = Date.now() + 3600_000
    window.localStorage.clear()
    window.sessionStorage.clear()
    window.history.replaceState({}, '', '/chat')
    useLoginStore.setState({
      state: 'authenticated',
      error: null,
      storedAccount: account,
      customProviders: [],
    })
  })

  afterEach(() => {
    mockSessionEvents.removeAllListeners()
  })

  it('opens the re-login modal without an uncoordinated oidc.connect when EVENTS.SESSION_EXPIRED fires', async () => {
    // Seed an uncached in-session DCR registration to ensure it is preserved.
    window.localStorage.setItem('solidClientAuthn:currentSession', 'session-race')
    window.localStorage.setItem('solidClientAuthenticationUser:session-race', JSON.stringify({
      issuer: 'https://cloud.example.com',
      webId: account.webId,
      isLoggedIn: 'true',
      clientId: 'dcr-client-123',
      clientType: 'dynamic',
    }))
    setPendingLoginAttempt({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'chat',
    })

    // Exact AppRuntime listener registration order:
    // 1. SolidSessionProvider (SessionEventBridge)
    // 2. SessionTokenMaintenance
    // 3. useLoginController (LoginOverlay -> LoginModal)
    render(
      <SolidSessionProvider restorePreviousSession={false}>
        <SessionTokenMaintenanceProbe />
        <LoginModalProbe />
      </SolidSessionProvider>,
    )

    await waitFor(() => {
      expect(mockSessionEvents.listenerCount('sessionExpired')).toBe(3)
    })

    act(() => {
      mockSessionEvents.emit('sessionExpired')
    })

    await waitFor(() => {
      expect(screen.getByText('登录已过期')).toBeTruthy()
      expect(screen.getByRole('button', { name: '重新登录' })).toBeTruthy()
    })

    // Single authoritative owner: SessionTokenMaintenance MUST NOT fire oidc.connect.
    expect(oidcConnectMock).not.toHaveBeenCalled()
    expect(useLoginStore.getState().storedAccount).toEqual(account)
    expect(window.localStorage.getItem('solidClientAuthn:currentSession')).toBeNull()
    expect(window.localStorage.getItem('solidClientAuthenticationUser:session-race')).toBeNull()
    // In-session DCR registration was snapshotted before deleting the session record.
    const cached = JSON.parse(window.localStorage.getItem('linx-solid-client-registration') ?? '{}')
    expect(cached['https://cloud.example.com']?.clientId).toBe('dcr-client-123')
  })
})
