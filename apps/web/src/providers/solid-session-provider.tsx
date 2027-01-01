import {
  Session,
  EVENTS,
} from '@inrupt/solid-client-authn-browser'
import type { ReactNode } from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { capturePendingCallbackError, notifySolidSessionExpired } from '@/modules/login/login-utils'
import { clearNativeVoiceGatewayAuth } from '@/lib/pwa/native-voice-bridge'
import { isSolidAuthorizationExpired } from '@/lib/user-facing-errors'
import { getPersistentBrowserStorage, PersistentSessionStorage } from './persistent-session-storage'
import { SessionContext, useSession } from './solid-session-context'
import { waitForSessionRestore } from './session-restore-timeout'

interface SolidSessionProviderProps {
  children: ReactNode
  sessionId?: string
  restorePreviousSession?: boolean
  onError?: (error: Error) => void
  onSessionRestore?: (url: string) => void
}

/**
 * Resolves the URL passed to Inrupt's `handleIncomingRedirect`.
 * Only `/device?code=XXXX-YYYY` (without an OIDC `state` param) carries a
 * non-OIDC `code` query param that must not be consumed or stripped.
 * All OIDC callbacks — including silent session restores returning
 * `?code=...&state=...` to `/chat` or `/` — receive the full href.
 */
export function resolveIncomingRedirectHandling(loc: {
  origin: string
  pathname: string
  search: string
  href: string
}): { isDevicePairingUrl: boolean; redirectHandleUrl: string } {
  const isDevicePairingUrl = loc.pathname === '/device'
    && !new URLSearchParams(loc.search).has('state')
  return {
    isDevicePairingUrl,
    redirectHandleUrl: isDevicePairingUrl ? `${loc.origin}${loc.pathname}` : loc.href,
  }
}

export function SolidSessionProvider({
  children,
  sessionId,
  restorePreviousSession = true,
  onError,
  onSessionRestore,
}: SolidSessionProviderProps) {
  capturePendingCallbackError()

  const browserStorage = useMemo(() => getPersistentBrowserStorage(), [])
  const session = useMemo(() => new Session({
    secureStorage: new PersistentSessionStorage(browserStorage, 'secure'),
    insecureStorage: new PersistentSessionStorage(browserStorage, 'insecure'),
  }, sessionId), [browserStorage, sessionId])
  const restoreSession = restorePreviousSession || typeof onSessionRestore !== 'undefined'
  const [sessionRequestInProgress, setSessionRequestInProgress] = useState(
    !session.info.isLoggedIn,
  )
  const [profile, setProfile] = useState<undefined>(undefined)

  useEffect(() => {
    let active = true
    const handleSessionRestore = (url: string) => onSessionRestore?.(url)
    session.events.on(EVENTS.SESSION_RESTORED, handleSessionRestore)

    const { isDevicePairingUrl, redirectHandleUrl } = typeof window === 'undefined'
      ? { isDevicePairingUrl: false, redirectHandleUrl: '' }
      : resolveIncomingRedirectHandling(window.location)
    const preservedPathname = typeof window !== 'undefined' ? window.location.pathname : ''
    const preservedHref = typeof window !== 'undefined' ? window.location.href : ''

    void waitForSessionRestore(
      session.handleIncomingRedirect({
        url: redirectHandleUrl,
        restorePreviousSession: restoreSession,
      }),
    )
      .catch((error) => {
        onError?.(error instanceof Error ? error : new Error(String(error)))
      })
      .finally(() => {
        if (
          isDevicePairingUrl
          && typeof window !== 'undefined'
          && window.location.pathname === preservedPathname
          && window.location.href !== preservedHref
        ) {
          window.history.replaceState(window.history.state, '', preservedHref)
        }
        if (active) {
          setSessionRequestInProgress(false)
        }
      })

    return () => {
      active = false
      session.events.off(EVENTS.SESSION_RESTORED, handleSessionRestore)
    }
  }, [onError, onSessionRestore, restoreSession, session])

  const login = useCallback(async (options: Parameters<Session['login']>[0]) => {
    setSessionRequestInProgress(true)
    try {
      await session.login(options)
    } catch (error) {
      const normalizedError = error instanceof Error ? error : new Error(String(error))
      onError?.(normalizedError)
      // Callers own the login state machine and need the rejection to decide
      // whether to retry a silent request interactively. Swallowing it leaves
      // the UI waiting for a redirect that will never happen.
      throw normalizedError
    } finally {
      setSessionRequestInProgress(false)
    }
  }, [onError, session])

  const logout = useCallback(async (options?: Parameters<Session['logout']>[0]) => {
    clearNativeVoiceGatewayAuth()
    try {
      await session.logout(options)
      setProfile(undefined)
    } catch (error) {
      onError?.(error instanceof Error ? error : new Error(String(error)))
    }
  }, [onError, session])

  const contextValue = useMemo(() => ({
    session,
    login,
    logout,
    sessionRequestInProgress,
    setSessionRequestInProgress,
    fetch: session.fetch,
    profile,
  }), [login, logout, profile, session, sessionRequestInProgress])

  return (
    <SessionContext.Provider value={contextValue}>
      <SessionEventBridge onError={onError}>
        {children}
      </SessionEventBridge>
    </SessionContext.Provider>
  )
}

export function isTerminalAuthExpiryError(code: unknown, error?: unknown): boolean {
  const codeText = typeof code === 'string' ? code.trim().toLowerCase() : ''
  if (codeText === 'invalid_grant' || codeText === 'token_expired') {
    return true
  }
  if (error instanceof Error || typeof error === 'string') {
    return isSolidAuthorizationExpired(error)
  }
  return false
}

function SessionEventBridge({
  children,
  onError,
}: {
  children: ReactNode
  onError?: (error: Error) => void
}) {
  const context = useSession()
  const { session, setSessionRequestInProgress } = context
  const [version, setVersion] = useState(0)
  const bumpVersion = useCallback(() => setVersion((current) => current + 1), [])

  useEffect(() => {
    const handleLogin = () => {
      setSessionRequestInProgress?.(false)
      bumpVersion()
    }
    const handleLogout = () => {
      clearNativeVoiceGatewayAuth()
      setSessionRequestInProgress?.(false)
      bumpVersion()
    }
    const handleSessionExpired = () => {
      clearNativeVoiceGatewayAuth()
      setSessionRequestInProgress?.(false)
      bumpVersion()
      notifySolidSessionExpired({
        reason: 'session-expired',
        webId: session.info.webId ?? null,
      })
    }
    const handleError = (code: unknown, error?: unknown) => {
      setSessionRequestInProgress?.(false)
      bumpVersion()
      console.warn('[solid-session] auth error', code, error)
      if (isTerminalAuthExpiryError(code, error)) {
        clearNativeVoiceGatewayAuth()
        notifySolidSessionExpired({
          reason: 'auth-error',
          code: typeof code === 'string' ? code : undefined,
          webId: session.info.webId ?? null,
        })
      }
      if (error instanceof Error) {
        onError?.(error)
        return
      }
      if (typeof error === 'string') {
        onError?.(new Error(error))
        return
      }
      if (typeof code === 'string') {
        onError?.(new Error(code))
      }
    }

    session.events.on(EVENTS.LOGIN, handleLogin)
    session.events.on(EVENTS.LOGOUT, handleLogout)
    session.events.on(EVENTS.SESSION_RESTORED, handleLogin)
    session.events.on(EVENTS.SESSION_EXPIRED, handleSessionExpired)
    session.events.on(EVENTS.ERROR, handleError)

    return () => {
      session.events.off(EVENTS.LOGIN, handleLogin)
      session.events.off(EVENTS.LOGOUT, handleLogout)
      session.events.off(EVENTS.SESSION_RESTORED, handleLogin)
      session.events.off(EVENTS.SESSION_EXPIRED, handleSessionExpired)
      session.events.off(EVENTS.ERROR, handleError)
    }
  }, [bumpVersion, onError, session, setSessionRequestInProgress])

  const value = useMemo(() => {
    void version
    return { ...context }
  }, [context, version])

  return (
    <SessionContext.Provider value={value}>
      {children}
    </SessionContext.Provider>
  )
}

export { useSession }
