import { messageResource, type SolidDatabase } from '@undefineds.co/models'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { relayWindowSeconds } from './relay-commands'

// CSS emits updates for the changed resource. A chat container subscription
// cannot establish which message inside a nested day document was answered.
export function createRelayReceipts(
  db: SolidDatabase,
  read: (thread: string, uri: string, signal: AbortSignal) => Promise<boolean>,
) {
  const documents = new Map<string, ReturnType<typeof watch>>()
  let changed: (() => void) | undefined

  function watch(iri: string) {
    const pending = new Map<string, { thread: string; expires: number }>()
    const controller = new AbortController()
    let channel: { unsubscribe: () => void } | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let busy = false
    let dirty = false
    let delay = 2_000

    function close() {
      controller.abort()
      clearTimeout(timer)
      channel?.unsubscribe()
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
      documents.delete(iri)
    }

    async function check() {
      if (controller.signal.aborted) return
      if (busy) { dirty = true; return }
      clearTimeout(timer)
      busy = true
      let updated = false
      try {
        for (const [uri, { thread, expires }] of pending) {
          if (controller.signal.aborted) break
          if (Date.now() >= expires) {
            pending.delete(uri)
            continue
          }
          if (document.hidden || !navigator.onLine) continue
          try {
            if (await read(thread, uri, controller.signal)) {
              pending.delete(uri)
              updated = true
            }
          } catch {
            if (!controller.signal.aborted) console.warn('[LinX] Could not read a pending relay reply')
          }
        }
        if (updated && !controller.signal.aborted) changed?.()
      } finally {
        busy = false
        if (!controller.signal.aborted) {
          if (!pending.size) close()
          else {
            // Cover non-streaming HTTP Pods and changes lost while a phone
            // sleeps. Only unresolved replyTo targets are checked, never a
            // collection refetch. A healthy channel needs no rapid polling.
            const paused = document.hidden || !navigator.onLine
            const wait = paused ? Infinity : dirty ? 0 : channel ? 60_000 : delay
            const nextExpiry = Math.min(...Array.from(pending.values(), item => item.expires))
            timer = setTimeout(check, Math.min(wait, nextExpiry - Date.now()))
            dirty = false
            delay = Math.min(60_000, delay * 2)
          }
        }
      }
    }

    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    if (typeof db.subscribe === 'function') {
      void db.subscribe(messageResource, { iri, onNotification: check })
        .then((subscription) => {
          if (controller.signal.aborted) subscription.unsubscribe()
          else {
            channel = subscription
            // Read once after the channel opens to cover the subscribe race.
            void check()
          }
        })
        .catch(() => { void check() })
    }
    return {
      add(thread: string, uri: string, expires: number) {
        if (pending.has(uri)) return
        pending.set(uri, { thread, expires })
        delay = 2_000
        if (channel || typeof db.subscribe !== 'function') void check()
        else if (!timer) timer = setTimeout(check, delay)
      },
      close,
    }
  }

  function dispose() {
    changed = undefined
    for (const entry of documents.values()) entry.close()
  }

  return {
    subscribe(listener: () => void) {
      changed = listener
      return dispose
    },
    expectReply(thread: string, uri: string, created = Date.now() / 1000) {
      const expires = (created + relayWindowSeconds) * 1000
      if (!changed || !Number.isFinite(expires) || expires <= Date.now()) return
      const base = resolveCurrentPodBaseUrl(db)
      const root = base + '/.data/chat/__secretary__/'
      if (!base || !uri.startsWith(root) || !/^\d{4}\/\d{2}\/\d{2}\/messages\.ttl#[\w-]+$/u.test(uri.slice(root.length))) return
      const iri = uri.split('#')[0]
      const entry = documents.get(iri) ?? watch(iri)
      documents.set(iri, entry)
      entry.add(thread, uri, expires)
    },
    dispose,
  }
}
