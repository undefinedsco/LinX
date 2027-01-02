import { useEffect, useState } from 'react'
import { isPodWorkerRunning, PodWorkerTasksClient } from '@/modules/tasks/pod-worker-tasks'

/** Checks whether a remote dev host worker has recently announced itself for the Pod. */
export function useHasConnectedRemoteHost({
  enabled,
  podBaseUrl,
  authFetch,
}: {
  enabled: boolean
  podBaseUrl: string | null
  authFetch: typeof fetch
}): boolean {
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    if (!enabled || !podBaseUrl) {
      setConnected(false)
      return undefined
    }
    let cancelled = false
    const client = new PodWorkerTasksClient({ podUrl: podBaseUrl, authFetch })
    void client.listTargets([])
      .then((targets) => {
        if (!cancelled) setConnected(targets.some((target) => isPodWorkerRunning(target) === true))
      })
      .catch(() => {
        if (!cancelled) setConnected(false)
      })
    return () => { cancelled = true }
  }, [authFetch, enabled, podBaseUrl])

  return connected
}
