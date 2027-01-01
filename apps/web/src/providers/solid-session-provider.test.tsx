import { act, render, waitFor } from '@testing-library/react'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOLID_SESSION_EXPIRED_EVENT } from '@/modules/login/login-utils'

const mockSessionEvents = new EventEmitter()
const mockSessionInfo = {
  isLoggedIn: true,
  sessionId: 'session-test',
  webId: 'https://id.example.com/alice/profile/card#me',
}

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
    logout = vi.fn().mockResolvedValue(undefined)
  },
}))

import {
  isTerminalAuthExpiryError,
  resolveIncomingRedirectHandling,
  SolidSessionProvider,
} from './solid-session-provider'

describe('resolveIncomingRedirectHandling', () => {
  it('passes full href for OIDC silent session restores returning to /chat', () => {
    const href = 'https://linx.sealosgzg.site/chat?code=oidc123&state=state456'
    expect(resolveIncomingRedirectHandling({
      origin: 'https://linx.sealosgzg.site',
      pathname: '/chat',
      search: '?code=oidc123&state=state456',
      href,
    })).toEqual({
      isDevicePairingUrl: false,
      redirectHandleUrl: href,
    })
  })

  it('passes full href for /auth/callback OIDC redirects', () => {
    const href = 'https://linx.undefineds.cn/auth/callback?code=abc&state=xyz'
    expect(resolveIncomingRedirectHandling({
      origin: 'https://linx.undefineds.cn',
      pathname: '/auth/callback',
      search: '?code=abc&state=xyz',
      href,
    })).toEqual({
      isDevicePairingUrl: false,
      redirectHandleUrl: href,
    })
  })

  it('strips ?code= only for non-OIDC /device pairing URLs without state', () => {
    expect(resolveIncomingRedirectHandling({
      origin: 'https://linx.undefineds.cn',
      pathname: '/device',
      search: '?code=XK92-M4P1',
      href: 'https://linx.undefineds.cn/device?code=XK92-M4P1',
    })).toEqual({
      isDevicePairingUrl: true,
      redirectHandleUrl: 'https://linx.undefineds.cn/device',
    })
  })

  it('passes full href if /device itself receives an OIDC silent restore with state', () => {
    const href = 'https://linx.undefineds.cn/device?code=oidc123&state=state456'
    expect(resolveIncomingRedirectHandling({
      origin: 'https://linx.undefineds.cn',
      pathname: '/device',
      search: '?code=oidc123&state=state456',
      href,
    })).toEqual({
      isDevicePairingUrl: false,
      redirectHandleUrl: href,
    })
  })
})

describe('SolidSessionProvider session expiry events', () => {
  afterEach(() => {
    mockSessionEvents.removeAllListeners()
    delete (window as unknown as Record<string, unknown>).LinxVoice
  })

  it('classifies terminal auth expiry errors without false positives on transient errors', () => {
    expect(isTerminalAuthExpiryError('invalid_grant', 'Refresh token expired')).toBe(true)
    expect(isTerminalAuthExpiryError('token_expired')).toBe(true)
    expect(isTerminalAuthExpiryError('redirect', new Error('DPoP-bound access token expired'))).toBe(true)

    expect(isTerminalAuthExpiryError('temporarily_unavailable', 'Try again')).toBe(false)
    expect(isTerminalAuthExpiryError('server_error', 'HTTP 500')).toBe(false)
    expect(isTerminalAuthExpiryError('redirect', new TypeError('Failed to fetch'))).toBe(false)
    expect(isTerminalAuthExpiryError('login_required', 'Login required')).toBe(false)
    expect(isTerminalAuthExpiryError('access_denied', 'Cancelled')).toBe(false)
    expect(isTerminalAuthExpiryError('redirect', new Error('API Error 401: invalid_api_key'))).toBe(false)
  })

  it('subscribes to EVENTS.SESSION_EXPIRED and dispatches SOLID_SESSION_EXPIRED_EVENT', async () => {
    const onExpired = vi.fn()
    window.addEventListener(SOLID_SESSION_EXPIRED_EVENT, onExpired)

    try {
      render(
        <SolidSessionProvider restorePreviousSession={false}>
          <div>child</div>
        </SolidSessionProvider>,
      )

      await waitFor(() => {
        expect(mockSessionEvents.listenerCount('sessionExpired')).toBeGreaterThan(0)
      })

      act(() => {
        mockSessionEvents.emit('sessionExpired')
      })

      expect(onExpired).toHaveBeenCalledTimes(1)
      expect((onExpired.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
        reason: 'session-expired',
        webId: mockSessionInfo.webId,
      })
    } finally {
      window.removeEventListener(SOLID_SESSION_EXPIRED_EVENT, onExpired)
    }
  })

  it('dispatches SOLID_SESSION_EXPIRED_EVENT on invalid_grant EVENTS.ERROR but ignores transient errors', async () => {
    const onExpired = vi.fn()
    window.addEventListener(SOLID_SESSION_EXPIRED_EVENT, onExpired)

    try {
      render(
        <SolidSessionProvider restorePreviousSession={false}>
          <div>child</div>
        </SolidSessionProvider>,
      )

      await waitFor(() => {
        expect(mockSessionEvents.listenerCount('error')).toBeGreaterThan(0)
      })

      act(() => {
        mockSessionEvents.emit('error', 'server_error', 'HTTP 500')
        mockSessionEvents.emit('error', 'redirect', new TypeError('Failed to fetch'))
        mockSessionEvents.emit('error', 'access_denied', 'cancelled')
      })
      expect(onExpired).not.toHaveBeenCalled()

      act(() => {
        mockSessionEvents.emit('error', 'invalid_grant', 'Refresh token revoked')
      })
      expect(onExpired).toHaveBeenCalledTimes(1)
      expect((onExpired.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
        reason: 'auth-error',
        code: 'invalid_grant',
        webId: mockSessionInfo.webId,
      })
    } finally {
      window.removeEventListener(SOLID_SESSION_EXPIRED_EVENT, onExpired)
    }
  })

  it('clears native voice gateway auth on EVENTS.LOGOUT and EVENTS.SESSION_EXPIRED', async () => {
    const clearGatewayAuth = vi.fn(() => JSON.stringify({ mode: 'idle', hasAuthToken: false }))
    const noop = () => JSON.stringify({ mode: 'idle' })
    ;(window as unknown as Record<string, unknown>).LinxVoice = {
      getStatus: noop,
      setMode: noop,
      startDefault: noop,
      stop: noop,
      beginPushToTalk: noop,
      endPushToTalk: noop,
      configureGateway: noop,
      clearGatewayAuth,
      speak: noop,
      stopSpeaking: noop,
    }

    render(
      <SolidSessionProvider restorePreviousSession={false}>
        <div>child</div>
      </SolidSessionProvider>,
    )

    await waitFor(() => {
      expect(mockSessionEvents.listenerCount('logout')).toBeGreaterThan(0)
    })

    act(() => {
      mockSessionEvents.emit('logout')
      mockSessionEvents.emit('sessionExpired')
    })

    expect(clearGatewayAuth).toHaveBeenCalledTimes(2)
  })
})
