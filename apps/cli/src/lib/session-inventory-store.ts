import type { SessionInventoryItem } from '@undefineds.co/models'
import type { PodDataSession } from './pod-data-session.js'

export type InventoryItem = SessionInventoryItem

type InventorySession = Pick<PodDataSession, 'webId' | 'podUrl' | 'solidSession'>
export interface InventoryStoreRuntime {
  session(): Promise<InventorySession | null>
  open(session: InventorySession): Promise<{
    list(): Promise<InventoryItem[]>
    sync(items: InventoryItem[]): Promise<{ written: number; unchanged: number }>
  }>
}

const defaultRuntime: InventoryStoreRuntime = {
  async session() {
    const { getDefaultPodDataSession } = await import('./pod-data-session.js')
    return getDefaultPodDataSession()
  },
  async open(session) {
    const { drizzle, solidResources, sessionResource, listSessionInventory, syncSessionInventory } = await import('@undefineds.co/models')
    const db = drizzle(session.solidSession, {
      logger: false, disableInteropDiscovery: true, podUrl: session.podUrl, schema: solidResources, resourcePreparation: 'strict',
    })
    await db.init([sessionResource])
    return {
      list: () => listSessionInventory(db, session.webId),
      sync: items => syncSessionInventory(db, session.webId, items),
    }
  },
}

/** Bound to the login that opened the store, including the selected Pod. */
export async function openInventoryStore(runtime: InventoryStoreRuntime = defaultRuntime) {
  const initial = await runtime.session()
  if (!initial) throw new Error('Sign in with linx login before syncing session inventory')
  const owner = initial.webId
  const podUrl = initial.podUrl
  const store = await runtime.open(initial)
  async function requireSameAccount() {
    const current = await runtime.session()
    if (!current || current.webId !== owner || current.podUrl !== podUrl) {
      throw new Error('Session inventory account changed. Reopen the store before continuing.')
    }
  }
  return {
    owner,
    podUrl,
    async list(): Promise<InventoryItem[]> {
      await requireSameAccount()
      return store.list()
    },
    async sync(items: InventoryItem[]): Promise<{ written: number; unchanged: number }> {
      await requireSameAccount()
      return store.sync(items)
    },
  }
}
