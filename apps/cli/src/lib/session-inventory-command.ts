import { homedir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { scanSessionSources } from './session-inventory-sources.js'
import type { openInventoryStore } from './session-inventory-store.js'

type Mode = 'scan' | 'sync' | 'watch' | 'list'
interface Options {
  mode: Mode
  device?: string
  includeSubagents?: boolean
  interval: number
}
interface Runtime {
  scan: typeof scanSessionSources
  open: typeof openInventoryStore
  print: (value: unknown) => void
  wait: (ms: number) => Promise<void>
}
const runtime: Runtime = {
  scan: scanSessionSources,
  open: async () => (await import('./session-inventory-store.js')).openInventoryStore(),
  print: value => console.log(JSON.stringify(value)),
  wait: ms => sleep(ms),
}

export async function inventoryCommand({ mode, device, interval, includeSubagents }: Options, io = runtime): Promise<void> {
  if (mode === 'scan') {
    io.print(await io.scan(homedir()))
    return
  }
  if (device !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(device)) {
    throw new Error('Use a short device name containing letters, digits, hyphens or underscores.')
  }
  if (mode === 'list') {
    const rows = await (await io.open()).list()
    io.print(rows.filter(row => (!device || row.device === device) && (includeSubagents || !row.subagent)).sort((a, b) => b.updatedAt - a.updatedAt))
    return
  }
  if (!device) throw new Error('Provide a unique --device name for this machine.')
  if (mode === 'watch' && (!Number.isSafeInteger(interval) || interval < 30 || interval > 86400)) {
    throw new Error('Use an interval of 30 to 86400 seconds.')
  }
  let target: { owner: string, podUrl: string } | undefined
  for (;;) {
    try {
      const store = await io.open()
      target ??= { owner: store.owner, podUrl: store.podUrl }
      if (store.owner !== target.owner || store.podUrl !== target.podUrl) {
        throw new Error('Pod or identity changed. Restart the inventory explicitly.')
      }
      const { entries, warnings } = await io.scan(homedir())
      const result = await store.sync(entries.map(entry => ({ ...entry, device })))
      io.print({ device, scanned: entries.length, warnings, ...result })
    } catch (error) {
      if (mode !== 'watch' || !target || !temporary(error)) throw error
      io.print({ device, status: 'unavailable', retryInSeconds: interval })
    }
    if (mode !== 'watch') return
    await io.wait(interval * 1000)
  }
}

function temporary(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const { code, status } = error as Error & { code?: string, status?: number }
  if (status !== undefined) return status === 408 || status === 429 || (status >= 500 && status < 600)
  if (code === 'auth_failed') return false
  return ['transport', 'ETIMEDOUT', 'ECONNRESET', 'ENETUNREACH', 'EAI_AGAIN', 'ECONNREFUSED'].includes(code ?? '')
    || error.name === 'TimeoutError' || (error.cause instanceof Error && temporary(error.cause))
}
