import { useEffect } from 'react'

export const LINX_RESUME_SYNC_EVENT = 'linx:resume-sync'

/**
 * Keeps mobile PWA viewport height synced with `visualViewport` so virtual
 * keyboards on iOS Safari and HarmonyOS ArkWeb never clip the chat composer
 * or push headers off-screen, and dispatches a resume event when returning
 * from background or regaining connectivity.
 */
export function useMobileViewportSync(): void {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return

    const root = document.documentElement
    const visualViewport = window.visualViewport

    const applyViewportMetrics = () => {
      const vvHeight = visualViewport?.height ?? window.innerHeight
      const layoutHeight = window.innerHeight
      const keyboardDelta = Math.max(0, layoutHeight - vvHeight)
      const isKeyboardOpen = keyboardDelta > 120

      root.style.setProperty('--app-viewport-height', `${Math.round(vvHeight)}px`)
      root.style.setProperty('--app-keyboard-inset', `${isKeyboardOpen ? Math.round(keyboardDelta) : 0}px`)
      if (isKeyboardOpen) {
        root.dataset.keyboardOpen = 'true'
      } else {
        delete root.dataset.keyboardOpen
      }
    }

    applyViewportMetrics()
    window.addEventListener('resize', applyViewportMetrics)
    visualViewport?.addEventListener('resize', applyViewportMetrics)
    visualViewport?.addEventListener('scroll', applyViewportMetrics)

    const notifyResume = () => {
      if (document.visibilityState === 'visible') {
        applyViewportMetrics()
        window.dispatchEvent(new CustomEvent(LINX_RESUME_SYNC_EVENT))
      }
    }

    document.addEventListener('visibilitychange', notifyResume)
    window.addEventListener('online', notifyResume)

    return () => {
      window.removeEventListener('resize', applyViewportMetrics)
      visualViewport?.removeEventListener('resize', applyViewportMetrics)
      visualViewport?.removeEventListener('scroll', applyViewportMetrics)
      document.removeEventListener('visibilitychange', notifyResume)
      window.removeEventListener('online', notifyResume)
    }
  }, [])
}
