import { useCallback, useEffect, useRef } from 'react'
import { EVENTS } from '@inrupt/solid-client-authn-browser'
import { useSession } from '@/providers/solid-session-context'
import { useLoginStore } from '@linx/stores/login'

import {
  getPendingLoginAttempt,
  SESSION_RECOVERY_EVENT,
  SOLID_SESSION_EXPIRED_EVENT,
} from '../login-utils'
import { useEmbeddedAuthorizationState } from './use-embedded-authorization-state'
import { useOidcConnect } from './use-oidc-connect'

const PROBE_INTERVAL_MS = 60_000
const PROBE_EXPIRY_LEEWAY_MS = 30_000
const PROBE_RETRY_DELAY_MS = 5_000
const RECOVERY_GUARD_TIMEOUT_MS = 5 * 60_000

function isAuthCallbackRoute(): boolean {
  return typeof window !== 'undefined' && window.location.pathname.startsWith('/auth/callback')
}

function isDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.xpodDesktop)
}

/**
 * Keeps the Solid session token chain alive. The Inrupt SDK only refreshes
 * proactively on a timer and never retries a failed refresh, so sleep or
 * offline periods permanently kill the chain (every request then 401s).
 * This hook watches for a dead chain and re-authenticates interactively,
 * which the IdP account cookie usually completes without a password prompt.
 */
export function useSessionTokenMaintenance() {
  const { session, sessionRequestInProgress } = useSession()
  const oidc = useOidcConnect()
  const embeddedAuthorization = useEmbeddedAuthorizationState()
  const recoveryInProgressRef = useRef(false)
  const recoveryGuardTimerRef = useRef<number | null>(null)
  const sessionExpiredRef = useRef(false)

  const clearRecoveryGuard = useCallback(() => {
    recoveryInProgressRef.current = false
    if (recoveryGuardTimerRef.current !== null) {
      window.clearTimeout(recoveryGuardTimerRef.current)
      recoveryGuardTimerRef.current = null
    }
  }, [])

  const recover = useCallback(async (reason: string) => {
    if (recoveryInProgressRef.current) return
    if (sessionExpiredRef.current) return
    if (sessionRequestInProgress) return
    if (!session.info.isLoggedIn) return
    if (embeddedAuthorization.open) return
    if (isAuthCallbackRoute()) return

    const loginState = useLoginStore.getState()
    // Defer to useLoginController once it has left 'authenticated' so token
    // maintenance never races the "重新登录" modal with an uncoordinated redirect.
    if (loginState.state !== 'authenticated') return

    const attempt = getPendingLoginAttempt()
    const storedAccount = loginState.storedAccount
    const issuerUrl = attempt?.issuerUrl ?? storedAccount?.issuerUrl
    if (!issuerUrl) return

    recoveryInProgressRef.current = true
    console.warn('[token-maintenance] starting interactive re-authentication', { reason, issuerUrl })
    recoveryGuardTimerRef.current = window.setTimeout(() => {
      recoveryInProgressRef.current = false
      recoveryGuardTimerRef.current = null
    }, RECOVERY_GUARD_TIMEOUT_MS)

    try {
      await oidc.connect(issuerUrl, {
        authorizationSurface: attempt?.authorizationSurface ?? (isDesktopRuntime() ? 'embedded' : 'window'),
        returnToMicroAppId: attempt?.returnToMicroAppId,
        accountIssuerLabel: attempt?.accountIssuerLabel ?? storedAccount?.issuerLabel,
        storageProviderUrl: attempt?.storageProviderUrl ?? storedAccount?.storageProviderUrl,
        storageProviderLabel: attempt?.storageProviderLabel ?? storedAccount?.storageProviderLabel,
        authorizationQuery: attempt?.authorizationQuery,
        strictDiscovery: attempt?.strictDiscovery,
      })
    } catch (error) {
      console.warn('[token-maintenance] re-authentication setup failed', error)
      clearRecoveryGuard()
    }
  }, [clearRecoveryGuard, embeddedAuthorization.open, oidc, session.info.isLoggedIn, sessionRequestInProgress])

  useEffect(() => {
    const onRecoveryRequested = () => { void recover('session-recovery') }
    const onSessionExpired = () => {
      // useLoginController owns EVENTS.SESSION_EXPIRED and opens the "重新登录"
      // modal synchronously. Suppress background recovery immediately so a
      // queued probe/recovery event cannot race it with an unsolicited redirect.
      sessionExpiredRef.current = true
      clearRecoveryGuard()
    }
    const onSessionSettled = () => {
      sessionExpiredRef.current = false
      clearRecoveryGuard()
    }

    session.events.on(EVENTS.SESSION_EXPIRED, onSessionExpired)
    window.addEventListener(SOLID_SESSION_EXPIRED_EVENT, onSessionExpired)
    window.addEventListener(SESSION_RECOVERY_EVENT, onRecoveryRequested)
    session.events.on(EVENTS.LOGIN, onSessionSettled)
    session.events.on(EVENTS.SESSION_RESTORED, onSessionSettled)
    session.events.on(EVENTS.LOGOUT, onSessionSettled)

    return () => {
      session.events.off(EVENTS.SESSION_EXPIRED, onSessionExpired)
      window.removeEventListener(SOLID_SESSION_EXPIRED_EVENT, onSessionExpired)
      window.removeEventListener(SESSION_RECOVERY_EVENT, onRecoveryRequested)
      session.events.off(EVENTS.LOGIN, onSessionSettled)
      session.events.off(EVENTS.SESSION_RESTORED, onSessionSettled)
      session.events.off(EVENTS.LOGOUT, onSessionSettled)
    }
  }, [clearRecoveryGuard, recover, session.events])

  const probeTokenChain = useCallback(async () => {
    if (recoveryInProgressRef.current) return
    if (sessionExpiredRef.current) return
    if (sessionRequestInProgress) return
    if (!session.info.isLoggedIn || !session.info.webId) return
    if (useLoginStore.getState().state !== 'authenticated') return

    const expiration = session.info.expirationDate
    if (!expiration || expiration - Date.now() > PROBE_EXPIRY_LEEWAY_MS) return

    const tokenStillNearExpiry = () => {
      const currentExpiration = session.info.expirationDate
      return !currentExpiration || currentExpiration - Date.now() <= PROBE_EXPIRY_LEEWAY_MS
    }

    const probeOnce = async (): Promise<boolean> => {
      try {
        const response = await session.fetch(session.info.webId as string, { method: 'HEAD' })
        return response.status === 401
      } catch {
        return false
      }
    }

    const firstProbeUnauthorized = await probeOnce()
    if (!firstProbeUnauthorized && !tokenStillNearExpiry()) return
    // Give the SDK's own proactive refresh a chance to advance expiration.
    // The WebID profile may be public and return 200/304 even with an expired
    // token, so the HTTP status alone cannot prove that the token chain works.
    await new Promise((resolve) => window.setTimeout(resolve, PROBE_RETRY_DELAY_MS))
    if (recoveryInProgressRef.current || sessionExpiredRef.current) return
    const secondProbeUnauthorized = await probeOnce()
    if (secondProbeUnauthorized || tokenStillNearExpiry()) {
      void recover('probe-401')
    }
  }, [recover, session, sessionRequestInProgress])

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void probeTokenChain()
    }
    const onOnline = () => { void probeTokenChain() }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('online', onOnline)
    const intervalId = window.setInterval(() => { void probeTokenChain() }, PROBE_INTERVAL_MS)

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('online', onOnline)
      window.clearInterval(intervalId)
    }
  }, [probeTokenChain])
}
