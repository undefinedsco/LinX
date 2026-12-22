import { useCallback, useEffect, useRef, useState } from 'react'
import type { Session } from '@inrupt/solid-client-authn-browser'
import { probeChatConnectivity } from '../../domain/chat-connectivity'
import type { LocalChatKitFetch } from '../../services/chatkit-local/fetch-handler'
import type { ReconnectStatus } from './useLocalChatRuntime'

interface UseChatConnectivityOptions {
  podBaseUrl: string | null
  sessionFetch?: Session['fetch']
  localFetch: LocalChatKitFetch
  selectedThreadId: string
  setReconnectStatus: (status: ReconnectStatus) => void
  refreshSurface: () => Promise<void>
  refreshMessages?: () => Promise<unknown>
}

const PROBE_TIMEOUT_MS = 15_000
const CONFIRM_FAILURE_DELAY_MS = 2_000
const OFFLINE_RETRY_INTERVAL_MS = 8_000
const FAILURES_BEFORE_OFFLINE = 2

export function useChatConnectivity({
  podBaseUrl,
  sessionFetch,
  localFetch,
  selectedThreadId,
  setReconnectStatus,
  refreshSurface,
  refreshMessages,
}: UseChatConnectivityOptions) {
  const [isOnline, setIsOnline] = useState(true)
  const isOnlineRef = useRef(true)
  const consecutiveFailuresRef = useRef(0)

  const synchronize = useCallback(async (_force = false) => {
    setReconnectStatus('syncing')
    try {
      await Promise.all([
        refreshSurface(),
        ...(refreshMessages ? [ refreshMessages() ] : []),
        localFetch.refreshThreadItems(selectedThreadId),
      ])
      setReconnectStatus('idle')
    } catch (error) {
      console.error('[chat] Failed to refresh after reconnect:', error)
      setReconnectStatus('error')
    }
  }, [localFetch, refreshMessages, refreshSurface, selectedThreadId, setReconnectStatus])

  const synchronizeRef = useRef(synchronize)
  synchronizeRef.current = synchronize

  const probeOnce = useCallback(async () => {
    if (!podBaseUrl || !sessionFetch) return false
    const controller = new AbortController()
    const timeoutId = window.setTimeout(() => controller.abort('connectivity_probe_timeout'), PROBE_TIMEOUT_MS)
    try {
      return await probeChatConnectivity({ fetcher: sessionFetch, podBaseUrl, signal: controller.signal })
    } catch {
      return false
    } finally {
      window.clearTimeout(timeoutId)
    }
  }, [podBaseUrl, sessionFetch])

  useEffect(() => {
    let disposed = false
    let confirmTimer: number | null = null

    const clearConfirmTimer = () => {
      if (confirmTimer !== null) {
        window.clearTimeout(confirmTimer)
        confirmTimer = null
      }
    }

    const markOffline = () => {
      clearConfirmTimer()
      isOnlineRef.current = false
      setIsOnline(false)
      setReconnectStatus('idle')
    }

    const refreshReachability = async (shouldSynchronize: boolean, immediateOffline = false) => {
      clearConfirmTimer()
      const reachable = await probeOnce()
      if (disposed) return

      if (reachable) {
        consecutiveFailuresRef.current = 0
        const wasOffline = !isOnlineRef.current
        isOnlineRef.current = true
        setIsOnline(true)
        if (shouldSynchronize || wasOffline) await synchronizeRef.current(true)
        return
      }

      consecutiveFailuresRef.current += 1
      const browserReportsOffline = typeof navigator !== 'undefined' && navigator.onLine === false
      if (immediateOffline || browserReportsOffline || !isOnlineRef.current || consecutiveFailuresRef.current >= FAILURES_BEFORE_OFFLINE) {
        markOffline()
        return
      }

      // Single slow/transient probe timeout while the browser reports online:
      // confirm once before flashing a disruptive "网络已断开" banner.
      confirmTimer = window.setTimeout(() => {
        confirmTimer = null
        if (!disposed) void refreshReachability(false)
      }, CONFIRM_FAILURE_DELAY_MS)
    }

    const handleOffline = () => { void refreshReachability(false, true) }
    const handleOnline = () => { void refreshReachability(true) }
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !isOnlineRef.current) {
        void refreshReachability(true)
      }
    }

    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', handleOnline)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    void refreshReachability(false)
    const retryTimer = window.setInterval(() => {
      if (!isOnlineRef.current) void refreshReachability(true)
    }, OFFLINE_RETRY_INTERVAL_MS)
    return () => {
      disposed = true
      clearConfirmTimer()
      window.clearInterval(retryTimer)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('online', handleOnline)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [probeOnce, setReconnectStatus])

  return { isOnline, synchronize }
}
