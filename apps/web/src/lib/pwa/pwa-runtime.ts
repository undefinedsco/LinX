import { useEffect, useState } from 'react'
import { isCapacitorNative } from './capacitor-bridge'

export type MobilePlatform = 'ios' | 'harmonyos' | 'android' | 'desktop'

export interface PwaEnvironment {
  platform: MobilePlatform
  isStandalone: boolean
  isNativeApp: boolean
  isMobile: boolean
  supportsServiceWorker: boolean
  supportsWebPush: boolean
  notificationPermission: NotificationPermission | 'unsupported'
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null
const installPromptListeners = new Set<() => void>()

function notifyInstallPromptListeners() {
  for (const listener of installPromptListeners) listener()
}

export function detectMobilePlatform(userAgent?: string): MobilePlatform {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  if (/OpenHarmony|HarmonyOS|ArkWeb/i.test(ua)) return 'harmonyos'
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  return 'desktop'
}

/**
 * Detects native app shells wrapping the web bundle: Capacitor apps, branded
 * mobile WebViews (`LinX-Mobile` / `LinXHarmony`) and HarmonyOS NEXT ArkWeb
 * thin shells that do not identify as a standalone browser.
 */
export function isNativeAppShell(): boolean {
  if (typeof window === 'undefined') return false
  if (isCapacitorNative()) return true
  const ua = window.navigator?.userAgent ?? ''
  if (/LinX-Mobile|LinXHarmony/i.test(ua)) return true
  if (detectMobilePlatform(ua) === 'harmonyos' && !/HuaweiBrowser|Chrome|Safari/i.test(ua)) {
    return true
  }
  return false
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false
  if (isNativeAppShell()) return true
  const nav = window.navigator as Navigator & { standalone?: boolean }
  if (nav.standalone === true) return true
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(display-mode: standalone)').matches
  }
  return false
}

export function readPwaEnvironment(): PwaEnvironment {
  const platform = detectMobilePlatform()
  const isNativeApp = isNativeAppShell()
  const standalone = isStandalonePwa()
  const supportsServiceWorker = typeof navigator !== 'undefined'
    && 'serviceWorker' in navigator
    && typeof window !== 'undefined'
    && window.location.protocol !== 'file:'
  const supportsNotification = typeof window !== 'undefined' && 'Notification' in window
  const supportsWebPush = supportsServiceWorker
    && supportsNotification
    && 'PushManager' in window
    && (platform !== 'ios' || standalone)

  return {
    platform,
    isStandalone: standalone,
    isNativeApp,
    isMobile: platform !== 'desktop',
    supportsServiceWorker,
    supportsWebPush,
    notificationPermission: supportsNotification ? Notification.permission : 'unsupported',
  }
}

export function shouldBypassServiceWorkerUrl(input: string, origin: string): boolean {
  const url = new URL(input, origin)
  if (url.origin !== origin) return true
  if (
    url.pathname.startsWith('/auth/callback')
    || url.pathname.startsWith('/.oidc')
    || url.pathname.startsWith('/.well-known')
    || url.pathname.startsWith('/api/')
    || url.pathname.startsWith('/v1/')
    || url.pathname === '/sw.js'
  ) {
    return true
  }
  if (url.searchParams.has('code') || url.searchParams.has('state') || url.searchParams.has('error')) {
    return true
  }
  return false
}

let swRegistrationStarted = false

export function registerLinxServiceWorker(): void {
  if (swRegistrationStarted || typeof window === 'undefined' || typeof navigator === 'undefined') return
  if (isCapacitorNative()) return
  if (window.location.protocol === 'file:' || !('serviceWorker' in navigator)) return
  // Skip inside desktop Electron shell
  if (Boolean((window as Window & { xpodDesktop?: unknown }).xpodDesktop)) return

  swRegistrationStarted = true

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    deferredInstallPrompt = event as BeforeInstallPromptEvent
    notifyInstallPromptListeners()
  })

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null
    notifyInstallPromptListeners()
  })

  const swUrl = `${import.meta.env.BASE_URL}sw.js`
  void navigator.serviceWorker.register(swUrl, {
    scope: import.meta.env.BASE_URL,
    updateViaCache: 'none',
  }).catch((error) => {
    console.warn('[PWA] Service Worker registration skipped:', error)
  })
}

export function canTriggerInstallPrompt(): boolean {
  return deferredInstallPrompt !== null
}

export async function triggerInstallPrompt(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredInstallPrompt) return 'unavailable'
  const promptEvent = deferredInstallPrompt
  deferredInstallPrompt = null
  notifyInstallPromptListeners()
  await promptEvent.prompt()
  const choice = await promptEvent.userChoice
  return choice.outcome
}

export async function requestWebPushPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  const result = await Notification.requestPermission()
  return result
}

export function usePwaEnvironment() {
  const [env, setEnv] = useState<PwaEnvironment>(() => readPwaEnvironment())
  const [canInstall, setCanInstall] = useState<boolean>(() => canTriggerInstallPrompt())

  useEffect(() => {
    const sync = () => {
      setEnv(readPwaEnvironment())
      setCanInstall(canTriggerInstallPrompt())
    }
    installPromptListeners.add(sync)
    window.addEventListener('focus', sync)
    return () => {
      installPromptListeners.delete(sync)
      window.removeEventListener('focus', sync)
    }
  }, [])

  return {
    env,
    canInstall,
    refresh: () => setEnv(readPwaEnvironment()),
    promptInstall: triggerInstallPrompt,
    requestNotifications: async () => {
      const next = await requestWebPushPermission()
      setEnv(readPwaEnvironment())
      return next
    },
  }
}
