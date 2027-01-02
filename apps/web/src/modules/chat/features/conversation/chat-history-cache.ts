import { extractChatIdFromChatRef, extractThreadIdFromThreadRef } from '@undefineds.co/models'
import type { LoadedConversation } from './ag-ui/agent'
import type { AgUiHistoryMessage } from './ag-ui/history'

const STORAGE_KEY = 'linx:chat-history-cache:v1'
const MAX_CHATS = 10
const MAX_MESSAGES_PER_CHAT = 30
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000

interface CachedConversationSnapshot {
  cachedAt: number
  threadUri: string | null
  messages: AgUiHistoryMessage[]
  itemIdByUri: Record<string, string>
  makerByUri: Record<string, string>
  failedByUri: Record<string, string>
  cancelledUris?: string[]
  feedbackByUri: Record<string, 'positive' | 'negative'>
  createdAtByUri: Record<string, number>
}

type ChatHistoryCacheStore = Record<string, CachedConversationSnapshot>

export interface CachedConversationResult {
  threadUri: string | null
  loaded: LoadedConversation
}

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function cacheKey(
  webId: string | null | undefined,
  chatId: string | null | undefined,
  threadId?: string | null,
): string | null {
  const normalizedWebId = webId?.trim()
  const normalizedChatId = chatId?.trim()
  if (!normalizedWebId || !normalizedChatId) return null
  const canonicalChatId = extractChatIdFromChatRef(normalizedChatId) ?? normalizedChatId
  const normalizedThreadId = threadId?.trim()
  if (!normalizedThreadId) return `${normalizedWebId}\n${canonicalChatId}`
  const canonicalThreadId = extractThreadIdFromThreadRef(normalizedThreadId) ?? normalizedThreadId
  return `${normalizedWebId}\n${canonicalChatId}\n${canonicalThreadId}`
}

function readStore(storage: Storage): ChatHistoryCacheStore {
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as ChatHistoryCacheStore
  } catch {
    return {}
  }
}

function writeStore(storage: Storage, store: ChatHistoryCacheStore): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch {
    // Best-effort UI cache (ignore storage quota / privacy mode errors).
  }
}

function sanitizeMessageForCache(message: AgUiHistoryMessage): AgUiHistoryMessage | null {
  if (!message || typeof message !== 'object' || typeof message.id !== 'string' || typeof message.role !== 'string') {
    return null
  }
  // Avoid bloating localStorage with inline base64 binary payloads.
  const raw = message as unknown as { content?: unknown }
  if (Array.isArray(raw.content)) {
    const safeParts = raw.content.filter((part) => {
      if (!part || typeof part !== 'object') return false
      const source = (part as { source?: { type?: unknown } }).source
      return source?.type !== 'data'
    })
    return { ...message, content: safeParts } as unknown as AgUiHistoryMessage
  }
  return message
}

function mapToRecord<V>(map: Map<string, V>, allowedIds: Set<string>): Record<string, V> {
  const record: Record<string, V> = {}
  for (const [key, value] of map.entries()) {
    if (allowedIds.has(key)) record[key] = value
  }
  return record
}

function recordToMap<V>(record: unknown): Map<string, V> {
  const map = new Map<string, V>()
  if (!record || typeof record !== 'object' || Array.isArray(record)) return map
  for (const [key, value] of Object.entries(record as Record<string, V>)) {
    map.set(key, value)
  }
  return map
}

export function hasChatHistoryCache(
  webId: string | null | undefined,
  chatId: string | null | undefined,
  now: number = Date.now(),
  threadId?: string | null,
): boolean {
  return readChatHistoryCache(webId, chatId, now, threadId) !== null
}

export function readChatHistoryCache(
  webId: string | null | undefined,
  chatId: string | null | undefined,
  now: number = Date.now(),
  threadId?: string | null,
): CachedConversationResult | null {
  const key = cacheKey(webId, chatId, threadId)
  if (!key) return null
  const storage = getStorage()
  if (!storage) return null

  const store = readStore(storage)
  const snapshot = store[key]
  if (!snapshot || typeof snapshot !== 'object') return null
  if (typeof snapshot.cachedAt !== 'number' || now - snapshot.cachedAt > CACHE_TTL_MS) {
    return null
  }
  if (!Array.isArray(snapshot.messages) || snapshot.messages.length === 0) return null

  const validMessages = snapshot.messages.filter((msg) => (
    Boolean(msg && typeof msg === 'object' && typeof msg.id === 'string' && typeof msg.role === 'string')
  ))
  if (validMessages.length === 0) return null

  return {
    threadUri: typeof snapshot.threadUri === 'string' ? snapshot.threadUri : null,
    loaded: {
      messages: validMessages,
      itemIdByUri: recordToMap<string>(snapshot.itemIdByUri),
      makerByUri: recordToMap<string>(snapshot.makerByUri),
      failedByUri: recordToMap<string>(snapshot.failedByUri),
      cancelledUris: new Set(Array.isArray(snapshot.cancelledUris) ? snapshot.cancelledUris.filter((id): id is string => typeof id === 'string') : []),
      feedbackByUri: recordToMap<'positive' | 'negative'>(snapshot.feedbackByUri),
      alternates: [],
      createdAtByUri: recordToMap<number>(snapshot.createdAtByUri),
    },
  }
}

export function writeChatHistoryCache(
  webId: string | null | undefined,
  chatId: string | null | undefined,
  loaded: LoadedConversation,
  threadUri: string | null,
  now: number = Date.now(),
  threadId?: string | null,
): void {
  const key = cacheKey(webId, chatId, threadId)
  if (!key) return
  const storage = getStorage()
  if (!storage) return

  const store = readStore(storage)
  const safeMessages = loaded.messages
    .slice(-MAX_MESSAGES_PER_CHAT)
    .map(sanitizeMessageForCache)
    .filter((msg): msg is AgUiHistoryMessage => msg !== null)

  if (safeMessages.length === 0) {
    if (key in store) {
      delete store[key]
      writeStore(storage, store)
    }
    return
  }

  const allowedIds = new Set(safeMessages.map((msg) => msg.id))
  store[key] = {
    cachedAt: now,
    threadUri,
    messages: safeMessages,
    itemIdByUri: mapToRecord(loaded.itemIdByUri, allowedIds),
    makerByUri: mapToRecord(loaded.makerByUri, allowedIds),
    failedByUri: mapToRecord(loaded.failedByUri, allowedIds),
    ...(loaded.cancelledUris && loaded.cancelledUris.size > 0
      ? { cancelledUris: [...loaded.cancelledUris].filter((id) => allowedIds.has(id)) }
      : {}),
    feedbackByUri: mapToRecord(loaded.feedbackByUri, allowedIds),
    createdAtByUri: mapToRecord(loaded.createdAtByUri, allowedIds),
  }

  const keysByRecency = Object.entries(store)
    .sort(([, a], [, b]) => (b?.cachedAt ?? 0) - (a?.cachedAt ?? 0))
    .slice(0, MAX_CHATS)
  const trimmed: ChatHistoryCacheStore = {}
  for (const [entryKey, entryValue] of keysByRecency) {
    trimmed[entryKey] = entryValue
  }
  writeStore(storage, trimmed)
}
