import { useCallback, useEffect, useRef, useState } from 'react'
import { getBuiltAppVersion, getBuiltSourceSha } from '@/lib/app-release'

/** Default interval (5 minutes) for checking hosted `/version.json`. */
export const VERSION_POLL_INTERVAL_MS = 5 * 60 * 1000
const LAST_SEEN_VERSION_KEY = 'linx:last-seen-version'
const JUST_UPDATED_DISPLAY_MS = 5_000

export interface DeployedVersionInfo {
  version: string
  sourceSha?: string
}

interface CapacitorAppStateHandle {
  remove?: () => Promise<void> | void
}

interface CapacitorAppPluginLike {
  addListener?: (
    event: 'appStateChange',
    listener: (state: { isActive?: boolean }) => void,
  ) => Promise<CapacitorAppStateHandle> | CapacitorAppStateHandle
}

export function parseVersionInfo(payload: unknown): DeployedVersionInfo | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null
  }
  const record = payload as Record<string, unknown>
  const version = typeof record.version === 'string' ? record.version.trim() : ''
  if (!version) return null
  const sourceSha = typeof record.sourceSha === 'string' && record.sourceSha.trim()
    ? record.sourceSha.trim()
    : undefined
  return sourceSha ? { version, sourceSha } : { version }
}

export function formatShortVersion(version: string | null | undefined): string {
  const cleaned = String(version ?? '').trim().replace(/^(?:linx-)?v/i, '')
  if (!cleaned || cleaned === '0.0.0') return ''
  const [core] = cleaned.split('-', 2)
  return `v${core || cleaned}`
}

export function getRunningBuildVersionInfo(): DeployedVersionInfo | null {
  const version = getBuiltAppVersion()
  if (!version || version === '0.0.0') return null
  const sourceSha = getBuiltSourceSha()
  return sourceSha ? { version, sourceSha } : { version }
}

export function buildVersionKey(info: DeployedVersionInfo): string {
  return `${info.version}::${info.sourceSha ?? ''}`
}

export function hasNewDeployedVersion(
  baseline: DeployedVersionInfo | null,
  latest: DeployedVersionInfo | null,
): boolean {
  if (!baseline || !latest) return false
  if (baseline.version !== latest.version) return true
  if (baseline.sourceSha && latest.sourceSha) {
    return baseline.sourceSha !== latest.sourceSha
  }
  return false
}

export function isAuthCallbackPath(pathname?: string): boolean {
  const path = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '')
  return path.startsWith('/auth/callback')
}

export function shouldRunVersionPolling(options?: { isDev?: boolean }): boolean {
  if (typeof window === 'undefined') return false
  if (window.location.protocol === 'file:') return false
  if (Boolean((window as Window & { xpodDesktop?: unknown }).xpodDesktop)) return false
  const isDev = options?.isDev ?? Boolean(import.meta.env.DEV)
  if (isDev) return false
  return true
}

export async function fetchDeployedVersion(
  fetchImpl: typeof fetch = window.fetch.bind(window),
  baseUrl: string = import.meta.env.BASE_URL || '/',
): Promise<DeployedVersionInfo | null> {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  const url = `${normalizedBase}version.json?t=${Date.now()}`
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) return null
    const contentType = response.headers?.get?.('content-type') ?? ''
    if (contentType && !contentType.toLowerCase().includes('json')) {
      return null
    }
    const data: unknown = await response.json()
    return parseVersionInfo(data)
  } catch {
    return null
  }
}

export interface UseVersionUpdateCheckOptions {
  enabled?: boolean
  intervalMs?: number
  currentBuild?: DeployedVersionInfo | null
  fetchVersion?: () => Promise<DeployedVersionInfo | null>
  reloadPage?: () => void
}

export interface VersionUpdateCheckState {
  availableVersion: DeployedVersionInfo | null
  justUpdatedVersion: DeployedVersionInfo | null
  reloadNow: () => void
  dismiss: () => void
  dismissJustUpdated: () => void
}

function defaultReloadPage(): void {
  if (typeof window === 'undefined') return
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    void navigator.serviceWorker
      .getRegistration()
      .then((reg) => {
        if (reg?.waiting) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' })
        }
      })
      .catch(() => undefined)
      .finally(() => {
        window.location.reload()
      })
    return
  }
  window.location.reload()
}

/**
 * Periodically polls `/version.json` every 5 minutes while visible & online
 * (plus when returning from background after >= 5 minutes) so Android, iOS,
 * HarmonyOS, and PWA clients detect newly deployed Web releases cleanly
 * without force-reloading over active user input.
 */
export function useVersionUpdateCheck(
  options: UseVersionUpdateCheckOptions = {},
): VersionUpdateCheckState {
  const enabled = options.enabled ?? shouldRunVersionPolling()
  const intervalMs = options.intervalMs ?? VERSION_POLL_INTERVAL_MS
  const resolvedCurrentBuild = options.currentBuild !== undefined
    ? options.currentBuild
    : getRunningBuildVersionInfo()
  const fetchVersionRef = useRef(options.fetchVersion)
  fetchVersionRef.current = options.fetchVersion
  const reloadPageRef = useRef(options.reloadPage)
  reloadPageRef.current = options.reloadPage

  const baselineRef = useRef<DeployedVersionInfo | null>(resolvedCurrentBuild)
  const dismissedKeyRef = useRef<string | null>(null)
  const lastCheckedAtRef = useRef<number>(0)
  const inFlightRef = useRef<boolean>(false)
  const [availableVersion, setAvailableVersion] = useState<DeployedVersionInfo | null>(null)
  const [justUpdatedVersion, setJustUpdatedVersion] = useState<DeployedVersionInfo | null>(null)

  useEffect(() => {
    if (!enabled || !resolvedCurrentBuild || typeof window === 'undefined') return undefined
    const currentKey = buildVersionKey(resolvedCurrentBuild)
    let timerId: number | undefined
    try {
      const previousKey = window.localStorage.getItem(LAST_SEEN_VERSION_KEY)
      if (previousKey && previousKey !== currentKey) {
        setJustUpdatedVersion(resolvedCurrentBuild)
        timerId = window.setTimeout(() => {
          setJustUpdatedVersion(null)
        }, JUST_UPDATED_DISPLAY_MS)
      }
      window.localStorage.setItem(LAST_SEEN_VERSION_KEY, currentKey)
    } catch {
      // Ignore private browsing / storage quota errors.
    }
    return () => {
      if (timerId !== undefined) window.clearTimeout(timerId)
    }
  }, [enabled, resolvedCurrentBuild])

  const checkForUpdate = useCallback(async (force = false) => {
    if (!enabled || inFlightRef.current) return
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    if (isAuthCallbackPath()) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    if (!force && document.visibilityState === 'hidden') return

    const now = Date.now()
    if (!force && lastCheckedAtRef.current > 0 && now - lastCheckedAtRef.current < intervalMs) {
      return
    }

    inFlightRef.current = true
    lastCheckedAtRef.current = now
    try {
      const fetcher = fetchVersionRef.current ?? (() => fetchDeployedVersion())
      const latest = await fetcher()
      if (!latest) return

      if (!baselineRef.current) {
        baselineRef.current = latest
        return
      }

      if (hasNewDeployedVersion(baselineRef.current, latest)) {
        const key = buildVersionKey(latest)
        if (dismissedKeyRef.current !== key) {
          setAvailableVersion(latest)
        }
      }
    } finally {
      inFlightRef.current = false
    }
  }, [enabled, intervalMs])

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') {
      return undefined
    }

    // Establish initial baseline immediately on mount.
    void checkForUpdate(true)

    const timerId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void checkForUpdate(false)
      }
    }, intervalMs)

    const handleResumeCheck = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdate(false)
      }
    }

    document.addEventListener('visibilitychange', handleResumeCheck)
    window.addEventListener('online', handleResumeCheck)

    const appPlugin = (window as Window & {
      Capacitor?: { Plugins?: { App?: CapacitorAppPluginLike } }
    }).Capacitor?.Plugins?.App

    let appStateHandle: CapacitorAppStateHandle | null = null
    if (appPlugin?.addListener) {
      void Promise.resolve(
        appPlugin.addListener('appStateChange', ({ isActive }) => {
          if (isActive) {
            void checkForUpdate(false)
          }
        }),
      )
        .then((handle) => {
          appStateHandle = handle ?? null
        })
        .catch(() => undefined)
    }

    return () => {
      window.clearInterval(timerId)
      document.removeEventListener('visibilitychange', handleResumeCheck)
      window.removeEventListener('online', handleResumeCheck)
      void Promise.resolve(appStateHandle?.remove?.()).catch(() => undefined)
    }
  }, [checkForUpdate, enabled, intervalMs])

  const dismiss = useCallback(() => {
    setAvailableVersion((current) => {
      if (current) {
        dismissedKeyRef.current = buildVersionKey(current)
      }
      return null
    })
  }, [])

  const dismissJustUpdated = useCallback(() => {
    setJustUpdatedVersion(null)
  }, [])

  const reloadNow = useCallback(() => {
    const reloadFn = reloadPageRef.current ?? defaultReloadPage
    reloadFn()
  }, [])

  return { availableVersion, justUpdatedVersion, reloadNow, dismiss, dismissJustUpdated }
}
