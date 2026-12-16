import { useEffect } from 'react'

interface CapacitorPluginHandle {
  remove?: () => Promise<void> | void
}

interface CapacitorRuntimeGlobal {
  isNativePlatform?: () => boolean
  getPlatform?: () => string
  Plugins?: {
    App?: {
      addListener?: (
        event: 'appUrlOpen' | 'backButton',
        listener: (payload: { url?: string; canGoBack?: boolean }) => void,
      ) => Promise<CapacitorPluginHandle> | CapacitorPluginHandle
      getLaunchUrl?: () => Promise<{ url?: string } | null | undefined>
      exitApp?: () => Promise<void> | void
    }
    StatusBar?: {
      setStyle?: (options: { style: 'DARK' | 'LIGHT' }) => Promise<void> | void
      setBackgroundColor?: (options: { color: string }) => Promise<void> | void
    }
    Haptics?: {
      notification?: (options: { type: 'SUCCESS' | 'WARNING' | 'ERROR' }) => Promise<void> | void
      impact?: (options: { style: 'LIGHT' | 'MEDIUM' | 'HEAVY' }) => Promise<void> | void
    }
    SplashScreen?: {
      hide?: () => Promise<void> | void
    }
  }
}

const TRUSTED_DEEP_LINK_HOSTS = new Set([
  'linx.undefineds.cn',
  'linx.undefineds.co',
  'linx.sealosgzg.site',
])

function getCapacitorGlobal(): CapacitorRuntimeGlobal | null {
  if (typeof window === 'undefined') return null
  return (window as Window & { Capacitor?: CapacitorRuntimeGlobal }).Capacitor ?? null
}

export function isCapacitorNative(): boolean {
  return Boolean(getCapacitorGlobal()?.isNativePlatform?.())
}

/**
 * Converts a Capacitor deep link (`linx://device?code=XXXX-YYYY` or
 * `https://linx.undefineds.cn/device?code=XXXX-YYYY`) into a safe in-app
 * relative path, returning null for OIDC callbacks or untrusted hosts.
 */
export function resolveNativeDeepLinkPath(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return null
  }

  let pathname = ''
  if (parsed.protocol === 'linx:') {
    // Chromium/Blink & WebKit parse non-special schemes (`linx://device?code=...`)
    // with `hostname === ''` and `pathname === '//device'`, whereas Node's URL
    // parser puts `'device'` in `hostname` and `''` in `pathname`.
    const normalizedPath = parsed.pathname.replace(/^\/+/, '/')
    const hostPart = parsed.hostname ? `/${parsed.hostname}` : ''
    const pathPart = normalizedPath && normalizedPath !== '/' ? normalizedPath : ''
    pathname = `${hostPart}${pathPart}` || '/'
  } else if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
    const currentHost = typeof window !== 'undefined' ? window.location.hostname : ''
    const trusted = TRUSTED_DEEP_LINK_HOSTS.has(parsed.hostname) || (currentHost && parsed.hostname === currentHost)
    if (!trusted) return null
    pathname = parsed.pathname || '/'
  } else {
    return null
  }

  if (!pathname.startsWith('/') || pathname.startsWith('//') || pathname.startsWith('/auth/callback')) {
    return null
  }

  return `${pathname}${parsed.search}`
}

export function syncNativeStatusBar(isDark: boolean): void {
  const statusBar = getCapacitorGlobal()?.Plugins?.StatusBar
  if (!statusBar) return
  void Promise.resolve(statusBar.setStyle?.({ style: isDark ? 'DARK' : 'LIGHT' })).catch(() => undefined)
  void Promise.resolve(
    statusBar.setBackgroundColor?.({ color: isDark ? '#1D1B19' : '#F7F4ED' }),
  ).catch(() => undefined)
}

export function triggerNativeHaptic(kind: 'success' | 'light'): void {
  if (!isCapacitorNative()) return
  const haptics = getCapacitorGlobal()?.Plugins?.Haptics
  if (!haptics) return
  if (kind === 'success') {
    void Promise.resolve(haptics.notification?.({ type: 'SUCCESS' })).catch(() => undefined)
  } else {
    void Promise.resolve(haptics.impact?.({ style: 'LIGHT' })).catch(() => undefined)
  }
}

/**
 * Wires native Capacitor lifecycle hooks (`appUrlOpen` deep links, Android back
 * button, adaptive status bar theme, and splash hide) with zero npm dependency
 * overhead in the web bundle.
 */
export function useCapacitorRuntimeBridge(onDeepLinkPath?: (path: string) => void): void {
  useEffect(() => {
    if (!isCapacitorNative() || typeof window === 'undefined' || typeof document === 'undefined') {
      return undefined
    }

    const cap = getCapacitorGlobal()
    const plugins = cap?.Plugins
    const platform = cap?.getPlatform?.()
    if (platform) {
      document.documentElement.dataset.nativePlatform = platform
    }

    const applyTheme = () => {
      syncNativeStatusBar(document.documentElement.classList.contains('dark'))
    }
    applyTheme()
    void Promise.resolve(plugins?.SplashScreen?.hide?.()).catch(() => undefined)

    const themeObserver = new MutationObserver(applyTheme)
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })

    const dispatchDeepLink = (rawUrl?: string) => {
      const target = resolveNativeDeepLinkPath(rawUrl)
      if (!target) return
      if (onDeepLinkPath) {
        onDeepLinkPath(target)
      } else {
        window.location.assign(target)
      }
    }

    const handles: Array<Promise<CapacitorPluginHandle> | CapacitorPluginHandle> = []

    if (plugins?.App?.addListener) {
      handles.push(
        plugins.App.addListener('appUrlOpen', ({ url }) => {
          dispatchDeepLink(url)
        }),
      )

      handles.push(
        plugins.App.addListener('backButton', ({ canGoBack }) => {
          if (canGoBack && window.history.length > 1) {
            window.history.back()
          } else {
            void Promise.resolve(plugins.App?.exitApp?.()).catch(() => undefined)
          }
        }),
      )
    }

    if (plugins?.App?.getLaunchUrl) {
      void Promise.resolve(plugins.App.getLaunchUrl())
        .then((result) => {
          if (result?.url) dispatchDeepLink(result.url)
        })
        .catch(() => undefined)
    }

    return () => {
      themeObserver.disconnect()
      delete document.documentElement.dataset.nativePlatform
      for (const handle of handles) {
        void Promise.resolve(handle).then((resolved) => resolved?.remove?.()).catch(() => undefined)
      }
    }
  }, [onDeepLinkPath])
}
