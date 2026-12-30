import type { ThreadItem, ThreadMetadata } from '@/lib/vendor/xpod-chatkit'

export interface TimedCacheEntry<T> {
  value: T
  expiresAt: number
}

/**
 * Ephemeral ChatKit state shared by store and service instances in the current page.
 *
 * The Solid Pod remains the only durable source of truth. This cache is keyed
 * by the active database connection and WebID so switching threads does not
 * discard data that was just loaded, while logout/account changes cannot reuse
 * another account's state.
 */
export interface LocalChatKitRuntimeCache {
  recentlyCreatedIds: Set<string>
  initializedMessageDocuments: Set<string>
  counterpartMakerByChatId: Map<string, string>
  threadChatIdByThreadId: Map<string, string>
  threadMetadataByThreadId: Map<string, ThreadMetadata>
  threadRecordByThreadId: Map<string, Record<string, unknown>>
  provisionalThreadIds: Set<string>
  threadItemsByThreadId: Map<string, ThreadItem[]>
  completeThreadItemCaches: Set<string>
  /** In-flight or failed automatic Pod history reads; only success reopens eligibility. */
  blockedHostHistoryReads: Set<string>
  locallyMutatedThreadIds: Set<string>
  completeThreadItemLoadPromises: Map<string, Promise<void>>
  chatThreadItemsPrefetchPromises: Map<string, Promise<void>>
  messageRowIdByItemId: Map<string, string>
  threadItemsLoadedAt: Map<string, number>
  aiServiceAccessBlocked: boolean
  /** Short-TTL pre-flight caches to avoid re-querying Pod/gateway on every turn. */
  agentConfigByChatId: Map<string, TimedCacheEntry<unknown>>
  gatewayModels: TimedCacheEntry<unknown[]> | null
  withdrawnCardsContext: TimedCacheEntry<string | null> | null
  projectContextByWorkspace: Map<string, TimedCacheEntry<string>>
  /** Whether one of the owner's devices takes Tasks through this Pod. */
  podWorkerPresence: TimedCacheEntry<boolean> | null
  /** Per-origin session capability cache for hosted Xpod `/v1/chatkit` execution. */
  hostedChatKitCapabilityByOrigin: Map<string, 'supported' | 'unsupported'>
}

const cacheByDatabase = new WeakMap<object, Map<string, LocalChatKitRuntimeCache>>()

function createRuntimeCache(): LocalChatKitRuntimeCache {
  return {
    recentlyCreatedIds: new Set(),
    initializedMessageDocuments: new Set(),
    counterpartMakerByChatId: new Map(),
    threadChatIdByThreadId: new Map(),
    threadMetadataByThreadId: new Map(),
    threadRecordByThreadId: new Map(),
    provisionalThreadIds: new Set(),
    threadItemsByThreadId: new Map(),
    completeThreadItemCaches: new Set(),
    blockedHostHistoryReads: new Set(),
    locallyMutatedThreadIds: new Set(),
    completeThreadItemLoadPromises: new Map(),
    chatThreadItemsPrefetchPromises: new Map(),
    messageRowIdByItemId: new Map(),
    threadItemsLoadedAt: new Map(),
    aiServiceAccessBlocked: false,
    agentConfigByChatId: new Map(),
    gatewayModels: null,
    withdrawnCardsContext: null,
    projectContextByWorkspace: new Map(),
    podWorkerPresence: null,
    hostedChatKitCapabilityByOrigin: new Map(),
  }
}

export function getLocalChatKitRuntimeCache(
  db: object,
  webId: string,
): LocalChatKitRuntimeCache {
  let cacheByWebId = cacheByDatabase.get(db)
  if (!cacheByWebId) {
    cacheByWebId = new Map()
    cacheByDatabase.set(db, cacheByWebId)
  }

  let cache = cacheByWebId.get(webId)
  if (!cache) {
    cache = createRuntimeCache()
    cacheByWebId.set(webId, cache)
  }
  return cache
}
