import { useCallback } from 'react'
import { RouterProvider } from '@tanstack/react-router'
import { SolidSessionProvider } from './providers/solid-session-provider'
import { SolidDatabaseProvider } from './providers/solid-database-provider'
import { PodCollectionsBootstrap } from './providers/pod-collections-bootstrap'
import { TelemetryProvider } from './lib/telemetry/telemetry-provider'
import { useCapacitorRuntimeBridge } from './lib/pwa/capacitor-bridge'
import { useMobileViewportSync } from './lib/pwa/use-mobile-viewport'
import { NativeVoiceGatewayAutoConfig } from './modules/voice/app/use-native-voice-gateway-autoconfig'
import { useSessionTokenMaintenance } from './modules/login/hooks/use-session-token-maintenance'
import {
  cleanupExpiredLoginTransaction,
  reconcileLoginClientSchema,
  setPendingPostLoginPath,
} from './modules/login/login-utils'
import { router } from './router'

function SessionTokenMaintenance() {
  useSessionTokenMaintenance()
  useMobileViewportSync()
  const handleNativeDeepLink = useCallback((path: string) => {
    try {
      const parsed = new URL(path, 'https://linx.local')
      const searchObj = Object.fromEntries(parsed.searchParams.entries())
      void router.navigate({
        to: parsed.pathname as never,
        search: searchObj as never,
      })
    } catch {
      window.location.assign(path)
    }
  }, [])
  useCapacitorRuntimeBridge(handleNativeDeepLink)
  return null
}

export function AppRuntime() {
  const isDesktopRuntime = typeof window !== 'undefined' && Boolean(window.xpodDesktop?.auth)
  const isAuthCallback = typeof window !== 'undefined'
    && window.location.pathname.startsWith('/auth/callback')

  // Callback processing still needs the oidc.* state/PKCE/sessionId mapping.
  // Never run auth maintenance before AuthCallback has consumed it.
  if (!isAuthCallback) {
    reconcileLoginClientSchema()
    cleanupExpiredLoginTransaction()
    // Capture headless `/device?code=...` and `/invite/...` synchronously before
    // Inrupt's session restore can trigger a silent OIDC redirect to `/auth/callback`.
    if (typeof window !== 'undefined' && window.location.pathname === '/device') {
      const params = new URLSearchParams(window.location.search)
      const rawCode = (params.get('code') ?? params.get('user_code') ?? '').trim()
      if (rawCode) {
        const cleaned = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
        const formatted = cleaned.length > 4 ? `${cleaned.slice(0, 4)}-${cleaned.slice(4)}` : cleaned
        setPendingPostLoginPath(formatted ? `/device?code=${encodeURIComponent(formatted)}` : '/device')
      }
    } else if (typeof window !== 'undefined' && window.location.pathname.startsWith('/invite/')) {
      setPendingPostLoginPath(`${window.location.pathname}${window.location.search}`)
    }
  }

  const shouldRestoreInProvider =
    typeof window !== 'undefined'
    && window.location.protocol !== 'file:'
    // Inrupt restores a browser session through a hidden iframe. Desktop uses
    // loopback callbacks, and an identity provider may require interaction;
    // that iframe redirect is rejected by Chromium and leaves the app blank.
    && !isDesktopRuntime
    // AuthCallback owns the code exchange on callback routes; restoring a
    // previous session here would race it for the same OAuth payload.
    && !isAuthCallback

  return (
    <SolidSessionProvider
      restorePreviousSession={shouldRestoreInProvider}
      onError={(error) => console.warn('🔴 SessionProvider error (ignored):', error)}
    >
      <SolidDatabaseProvider>
        <SessionTokenMaintenance />
        <NativeVoiceGatewayAutoConfig />
        <PodCollectionsBootstrap>
          <TelemetryProvider>
            <RouterProvider router={router} />
          </TelemetryProvider>
        </PodCollectionsBootstrap>
      </SolidDatabaseProvider>
    </SolidSessionProvider>
  )
}

export default AppRuntime
