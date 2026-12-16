import { afterEach, describe, expect, it } from 'vitest'
import {
  capturePendingCallbackError,
  clearUnrestorableSolidAuthState,
  clearPendingCallbackError,
  clearPendingLoginAttempt,
  clearPendingPostLoginMicroAppId,
  clearStoredSolidSession,
  getStoredSolidSession,
  getPendingCallbackError,
  consumePendingLoginAttempt,
  consumePendingPostLoginMicroAppId,
  ensurePendingPostLoginMicroAppId,
  resolveAndConsumePostLoginTarget,
  setPendingPostLoginPath,
  getPendingLoginAttempt,
  getPendingLoginTransaction,
  hasStoredSolidSession,
  isInvalidClientError,
  isInvalidClientErrorCode,
  reconcileLoginClientSchema,
  resolvePostLoginMicroAppId,
  setPendingLoginAttempt,
  setPendingPostLoginMicroAppId,
} from './login-utils'
import { getRememberedAccount } from '@linx/stores/login'

describe('login-utils post-login target helpers', () => {
  afterEach(() => {
    clearPendingCallbackError()
    clearPendingLoginAttempt()
    clearPendingPostLoginMicroAppId()
    clearStoredSolidSession()
    window.localStorage.removeItem('linx-remembered-account')
    window.localStorage.removeItem('linx-login-client-schema')
    window.history.replaceState({}, '', '/')
  })

  it('resolves current micro app from pathname', () => {
    window.history.replaceState({}, '', '/files')
    expect(resolvePostLoginMicroAppId()).toBe('files')
  })

  it('drops obsolete browser identity state without touching application data', () => {
    window.localStorage.setItem('linx-remembered-account', JSON.stringify({ displayName: 'Old account' }))
    window.localStorage.setItem('linx-login', JSON.stringify({ state: { storedAccount: { displayName: 'Old account' } } }))
    window.localStorage.setItem('solidClientAuthn:currentSession', 'old-session')
    window.localStorage.setItem('solidClientAuthenticationUser:old-session', '{}')
    window.localStorage.setItem('linx-chat-draft', 'keep me')
    setPendingLoginAttempt({
      issuerUrl: 'https://old.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'chat',
    })

    expect(reconcileLoginClientSchema()).toBe(true)
    expect(window.localStorage.getItem('linx-remembered-account')).toBeNull()
    expect(window.localStorage.getItem('linx-login')).toBeNull()
    expect(window.localStorage.getItem('solidClientAuthn:currentSession')).toBeNull()
    expect(window.localStorage.getItem('solidClientAuthenticationUser:old-session')).toBeNull()
    expect(getPendingLoginAttempt()).toBeNull()
    expect(window.localStorage.getItem('linx-chat-draft')).toBe('keep me')
    expect(reconcileLoginClientSchema()).toBe(false)
  })

  it('falls back to chat for non-micro-app routes', () => {
    window.history.replaceState({}, '', '/auth/callback')
    expect(resolvePostLoginMicroAppId()).toBe('chat')

    window.history.replaceState({}, '', '/setup')
    expect(resolvePostLoginMicroAppId()).toBe('chat')
  })

  it('stores and consumes the pending post-login micro app', () => {
    ensurePendingPostLoginMicroAppId('contacts')
    expect(consumePendingPostLoginMicroAppId()).toBe('contacts')
    expect(consumePendingPostLoginMicroAppId()).toBe('chat')
  })

  it('does not overwrite an existing pending target', () => {
    ensurePendingPostLoginMicroAppId('favorites')
    ensurePendingPostLoginMicroAppId('files')

    expect(consumePendingPostLoginMicroAppId()).toBe('favorites')
  })

  it('can replace the pending target with the current route target', () => {
    ensurePendingPostLoginMicroAppId('chat')
    setPendingPostLoginMicroAppId('files')

    expect(consumePendingPostLoginMicroAppId()).toBe('files')
  })

  it('keeps the same post-login destination when AuthCallback and login controller both resolve on /auth/callback', () => {
    window.history.replaceState({}, '', '/auth/callback')
    setPendingPostLoginMicroAppId('contacts')

    expect(resolveAndConsumePostLoginTarget('session-callback-1')).toEqual({
      kind: 'microApp',
      microAppId: 'contacts',
    })
    expect(resolveAndConsumePostLoginTarget('session-callback-1')).toEqual({
      kind: 'microApp',
      microAppId: 'contacts',
    })
    expect(resolveAndConsumePostLoginTarget('session-callback-2')).toEqual({
      kind: 'microApp',
      microAppId: 'chat',
    })

    setPendingPostLoginPath('/device?code=XK92-M4P1')
    expect(resolveAndConsumePostLoginTarget('session-callback-3')).toEqual({
      kind: 'path',
      pathname: '/device',
      search: { code: 'XK92-M4P1' },
    })
    expect(resolveAndConsumePostLoginTarget('session-callback-3')).toEqual({
      kind: 'path',
      pathname: '/device',
      search: { code: 'XK92-M4P1' },
    })
  })

  it('stores and consumes the pending login attempt', () => {
    setPendingLoginAttempt({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'contacts',
      storageProviderUrl: 'https://node.example.com',
      storageProviderLabel: 'Local',
      authorizationQuery: {
        provisionCode: 'pc-123',
        ignored: '',
      },
      strictDiscovery: true,
    })

    expect(getPendingLoginAttempt()).toEqual({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'contacts',
      storageProviderUrl: 'https://node.example.com',
      storageProviderLabel: 'Local',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
      strictDiscovery: true,
    })
    expect(consumePendingLoginAttempt()).toEqual({
      issuerUrl: 'https://cloud.example.com',
      authorizationSurface: 'window',
      returnToMicroAppId: 'contacts',
      storageProviderUrl: 'https://node.example.com',
      storageProviderLabel: 'Local',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
      strictDiscovery: true,
    })
    expect(getPendingLoginAttempt()).toBeNull()
  })

  it('derives a Local transaction entry from legacy split issuer/storage attempts', () => {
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
      strictDiscovery: true,
    })

    expect(getPendingLoginTransaction()).toEqual(expect.objectContaining({
      route: 'local',
      oidcEntryUrl: 'https://id.undefineds.co',
      oidcIssuerUrl: 'https://id.undefineds.co',
      accountIssuerUrl: 'https://id.undefineds.co',
      storageProviderUrl: 'https://node-0000.undefineds.co',
      authorizationQuery: {
        provisionCode: 'pc-123',
      },
      strictDiscovery: true,
    }))
  })

  it('migrates legacy pending login attempts that used providerUrl/providerLabel', () => {
    window.sessionStorage.setItem('linx-pending-login-attempt', JSON.stringify({
      issuerUrl: 'https://id.undefineds.co',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
      providerUrl: 'https://node-0000.undefineds.co',
      providerLabel: 'Local',
      authorizationQuery: {
        provisionCode: 'pc-legacy',
      },
    }))

    expect(getPendingLoginAttempt()).toEqual({
      issuerUrl: 'https://id.undefineds.co',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
      storageProviderUrl: 'https://node-0000.undefineds.co',
      storageProviderLabel: 'Local',
      authorizationQuery: {
        provisionCode: 'pc-legacy',
      },
    })
  })

  it('captures callback errors before the auth library cleans the URL', () => {
    const captured = capturePendingCallbackError('http://localhost:5173/auth/callback?error=access_denied&error_description=Denied')

    expect(captured).toEqual({
      error: 'access_denied',
      description: 'Denied',
    })
    expect(getPendingCallbackError()).toEqual({
      error: 'access_denied',
      description: 'Denied',
    })
  })

  it('persists prompt mode in pending login attempts', () => {
    setPendingLoginAttempt({
      issuerUrl: 'https://id.undefineds.co',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
      storageProviderUrl: 'https://node-0000.undefineds.co',
      storageProviderLabel: 'Local',
      prompt: 'none',
    })

    expect(getPendingLoginAttempt()).toEqual({
      issuerUrl: 'https://id.undefineds.co',
      authorizationSurface: 'embedded',
      returnToMicroAppId: 'chat',
      storageProviderUrl: 'https://node-0000.undefineds.co',
      storageProviderLabel: 'Local',
      prompt: 'none',
    })
  })

  it('detects a stored Solid session from the current-session pointer', () => {
    window.localStorage.setItem('solidClientAuthn:currentSession', 'linx-session')
    window.localStorage.setItem(
      'solidClientAuthenticationUser:linx-session',
      JSON.stringify({
        issuer: 'http://localhost:5737',
        isLoggedIn: 'true',
        webId: 'http://localhost:5737/alice/profile/card#me',
      }),
    )

    expect(hasStoredSolidSession()).toBe(true)
  })

  it('ignores a dangling current-session pointer without session metadata', () => {
    window.localStorage.setItem('solidClientAuthn:currentSession', 'linx-session')

    expect(hasStoredSolidSession()).toBe(false)
    expect(getStoredSolidSession()).toBeNull()
  })

  it('ignores OAuth state records that only point at a session id', () => {
    window.localStorage.setItem('solidClientAuthn:currentSession', 'oauth-state')
    window.localStorage.setItem(
      'solidClientAuthenticationUser:oauth-state',
      JSON.stringify({ sessionId: 'linx-session' }),
    )

    expect(hasStoredSolidSession()).toBe(false)
    expect(getStoredSolidSession()).toBeNull()
  })

  it('ignores pending OAuth login metadata without a completed session', () => {
    window.localStorage.setItem('solidClientAuthn:currentSession', 'pending-session')
    window.localStorage.setItem(
      'solidClientAuthenticationUser:pending-session',
      JSON.stringify({
        issuer: 'https://id.example.com/',
        redirectUrl: 'http://127.0.0.1:43123/auth/callback',
        clientId: 'dynamic-client',
        codeVerifier: 'verifier',
      }),
    )

    expect(hasStoredSolidSession()).toBe(false)
    expect(getStoredSolidSession()).toBeNull()
  })

  it('reads the current stored Solid session metadata', () => {
    window.localStorage.setItem('solidClientAuthn:currentSession', 'linx-session')
    window.localStorage.setItem(
      'solidClientAuthenticationUser:linx-session',
      JSON.stringify({
        issuer: 'http://localhost:5737',
        redirectUrl: 'http://127.0.0.1:43123/auth/callback',
        clientId: 'http://127.0.0.1:43123/client',
        isLoggedIn: 'true',
        tokenType: 'Bearer',
      }),
    )

    expect(getStoredSolidSession()).toEqual({
      sessionId: 'linx-session',
      issuerUrl: 'http://localhost:5737',
      redirectUrl: 'http://127.0.0.1:43123/auth/callback',
      clientId: 'http://127.0.0.1:43123/client',
      tokenType: 'Bearer',
      webId: null,
    })
  })

  it('merges secure Inrupt session identity into the stored session metadata', () => {
    window.localStorage.setItem('solidClientAuthn:currentSession', 'linx-session')
    window.localStorage.setItem(
      'solidClientAuthenticationUser:linx-session',
      JSON.stringify({
        issuer: 'http://localhost:5737/',
        redirectUrl: 'http://localhost:5173/auth/callback',
        clientId: 'dynamic-client',
        keepAlive: 'true',
      }),
    )
    window.localStorage.setItem(
      'solidClientAuthn:secure:solidClientAuthenticationUser:linx-session',
      JSON.stringify({
        isLoggedIn: 'true',
        webId: 'http://localhost:5737/alice/profile/card#me',
      }),
    )

    expect(getStoredSolidSession()).toMatchObject({
      sessionId: 'linx-session',
      issuerUrl: 'http://localhost:5737/',
      webId: 'http://localhost:5737/alice/profile/card#me',
    })
  })

  it('clears unrestorable auth state before a fresh login attempt', () => {
    window.localStorage.setItem('solidClientAuthn:currentSession', 'pending-session')
    window.localStorage.setItem(
      'solidClientAuthenticationUser:pending-session',
      JSON.stringify({
        issuer: 'https://id.example.com/',
        redirectUrl: 'http://127.0.0.1:43123/auth/callback',
        clientId: 'dynamic-client',
        clientSecret: 'dynamic-secret',
        clientType: 'dynamic',
        expiresAt: '0',
      }),
    )
    window.localStorage.setItem('linx-login', '{"state":{"storedAccount":{}}}')

    expect(clearUnrestorableSolidAuthState()).toBe(true)
    // The pointer is intentionally KEPT: it is how the preserved registration
    // is located again, and with no restorable metadata left the SDK still
    // treats this as a logged-out session.
    expect(window.localStorage.getItem('solidClientAuthn:currentSession')).toBe('pending-session')
    expect(getStoredSolidSession()).toBeNull()
    // The session state is dropped so the SDK starts a fresh authorization, but the
    // registered client is KEPT: wiping it is what forced a second DCR and a
    // second consent on every ordinary connect.
    expect(window.localStorage.getItem('solidClientAuthenticationUser:pending-session'))
      .not.toBeNull()
    expect(JSON.parse(
      window.localStorage.getItem('solidClientAuthenticationUser:pending-session') ?? '{}',
    )).toMatchObject({
      clientId: 'dynamic-client',
      clientSecret: 'dynamic-secret',
      clientType: 'dynamic',
      expiresAt: '0',
    })
    expect(window.localStorage.getItem('linx-login')).toBe('{"state":{"storedAccount":{}}}')
  })

  it('reads the remembered account record from localStorage', () => {
    window.localStorage.setItem('linx-remembered-account', JSON.stringify({
      displayName: 'Ganlu',
      issuerUrl: 'https://cloud.example.com',
      issuerLabel: 'Cloud',
      storageProviderUrl: 'https://cloud.example.com',
      storageProviderLabel: 'Cloud',
      webId: 'https://alice.example/profile/card#me',
    }))

    expect(getRememberedAccount()).toEqual({
      displayName: 'Ganlu',
      issuerUrl: 'https://cloud.example.com',
      issuerLabel: 'Cloud',
      storageProviderUrl: 'https://cloud.example.com',
      storageProviderLabel: 'Cloud',
      webId: 'https://alice.example/profile/card#me',
    })
  })

  it('migrates legacy remembered accounts that used providerUrl/providerLabel', () => {
    window.localStorage.setItem('linx-remembered-account', JSON.stringify({
      displayName: 'Ganlu05',
      providerUrl: 'https://node-0000.undefineds.co',
      providerLabel: 'Local',
      webId: 'https://id.undefineds.co/ganlu05/profile/card#me',
    }))

    expect(getRememberedAccount()).toEqual({
      displayName: 'Ganlu05',
      issuerUrl: 'https://id.undefineds.co',
      issuerLabel: undefined,
      storageProviderUrl: 'https://node-0000.undefineds.co',
      storageProviderLabel: 'Local',
      webId: 'https://id.undefineds.co/ganlu05/profile/card#me',
    })
  })

  it('keeps restorable auth state when preparing a fresh login attempt', () => {
    window.localStorage.setItem('solidClientAuthn:currentSession', 'linx-session')
    window.localStorage.setItem(
      'solidClientAuthenticationUser:linx-session',
      JSON.stringify({
        issuer: 'https://id.example.com/',
        redirectUrl: 'http://127.0.0.1:43123/auth/callback',
        clientId: 'dynamic-client',
        webId: 'https://id.example.com/alice/profile/card#me',
      }),
    )

    expect(clearUnrestorableSolidAuthState()).toBe(false)
    expect(window.localStorage.getItem('solidClientAuthn:currentSession')).toBe('linx-session')
    expect(window.localStorage.getItem('solidClientAuthenticationUser:linx-session')).not.toBeNull()
  })

  describe('invalid-client detection', () => {
    it('detects unknown/invalid client errors from thrown errors', () => {
      expect(isInvalidClientError(new Error('Authenticating with unknown client'))).toBe(true)
      expect(isInvalidClientError(new Error('invalid_client: client not registered'))).toBe(true)
      expect(isInvalidClientError(new Error('unauthorized_client'))).toBe(true)
      expect(isInvalidClientError(new Error('network error, please retry'))).toBe(false)
      expect(isInvalidClientError('plain string about login')).toBe(false)
      expect(isInvalidClientError(null)).toBe(false)
    })

    it('detects invalid-client callback error codes', () => {
      expect(isInvalidClientErrorCode('unknown_client')).toBe(true)
      expect(isInvalidClientErrorCode('invalid_client')).toBe(true)
      expect(isInvalidClientErrorCode('access_denied')).toBe(false)
      expect(isInvalidClientErrorCode(null)).toBe(false)
    })
  })

  it('does not delete pending OIDC callback context while checking stored sessions', () => {
    window.localStorage.setItem(
      'solidClientAuthenticationUser:oauth-state',
      JSON.stringify({ sessionId: 'linx-session' }),
    )
    window.localStorage.setItem(
      'solidClientAuthenticationUser:linx-session',
      JSON.stringify({
        issuer: 'http://localhost:3000',
        redirectUrl: 'http://localhost:5173/auth/callback',
        clientId: 'http://localhost:5173/client',
        codeVerifier: 'verifier',
      }),
    )

    expect(hasStoredSolidSession()).toBe(false)
    expect(window.localStorage.getItem('solidClientAuthenticationUser:oauth-state')).toBe(
      JSON.stringify({ sessionId: 'linx-session' }),
    )
    expect(window.localStorage.getItem('solidClientAuthenticationUser:linx-session')).toBe(
      JSON.stringify({
        issuer: 'http://localhost:3000',
        redirectUrl: 'http://localhost:5173/auth/callback',
        clientId: 'http://localhost:5173/client',
        codeVerifier: 'verifier',
      }),
    )
  })
})
