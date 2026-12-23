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
    type Target = { thread: string; expires: number; due: number; delay: number }
    const pending = new Map<string, Target>()
    const inFlight = new Set<string>()
    const controller = new AbortController()
    let channel: { unsubscribe: () => void } | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let scheduled = false
    let updated = false

    function close() {
      controller.abort()
      clearTimeout(timer)
      channel?.unsubscribe()
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
      documents.delete(iri)
    }

    function check() {
      // A notification during a read requests one fresh look after it settles.
      for (const target of pending.values()) target.due = 0
      schedule()
    }

    function schedule() {
      if (scheduled || controller.signal.aborted) return
      scheduled = true
      queueMicrotask(pump)
    }

    function pump() {
      scheduled = false
      if (controller.signal.aborted) return
      if (updated) {
        updated = false
        changed?.()
        if (controller.signal.aborted) return
      }
      clearTimeout(timer)
      const now = Date.now()
      const paused = document.hidden || !navigator.onLine
      let wake = Infinity
      for (const [uri, target] of pending) {
        if (now >= target.expires) {
          pending.delete(uri)
          continue
        }
        wake = Math.min(wake, target.expires)
        if (paused || inFlight.has(uri)) continue
        if (target.due > now) {
          wake = Math.min(wake, target.due)
          continue
        }
        // One lookup can take the entire Pod query timeout. Keep a second
        // slot for later answers without fanning out across the whole day.
        if (inFlight.size >= 2) continue
        inFlight.add(uri)
        target.due = Infinity
        void probe(uri, target)
      }
      if (!pending.size) close()
      else timer = setTimeout(schedule, wake - now)
    }

    async function probe(uri: string, target: Target) {
      let found = false
      try {
        found = await read(target.thread, uri, controller.signal)
      } catch {
        if (!controller.signal.aborted) console.warn('[LinX] Could not read a pending relay reply')
      }
      if (controller.signal.aborted) return
      inFlight.delete(uri)
      if (pending.get(uri) === target) {
        pending.delete(uri)
        if (found) {
          if (Date.now() < target.expires) updated = true
        } else {
          if (target.due === Infinity) {
            target.due = Date.now() + (channel ? 60_000 : target.delay)
            target.delay = Math.min(60_000, target.delay * 2)
          }
          // A repeatedly notified miss goes behind other ready commands.
          pending.set(uri, target)
        }
      }
      schedule()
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
            check()
          }
        })
        .catch(() => { check() })
    }
    return {
      add(thread: string, uri: string, expires: number) {
        if (pending.has(uri)) return
        const opening = !channel && typeof db.subscribe === 'function'
        pending.set(uri, { thread, expires, due: opening ? Date.now() + 2_000 : 0, delay: 2_000 })
        schedule()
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
