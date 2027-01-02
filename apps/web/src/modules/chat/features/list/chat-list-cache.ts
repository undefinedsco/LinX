import { LINX_ASSISTANT_DEFAULT_AVATAR_URL, type ChatListEntry } from '../../domain/chat-list-model'
import { resolveHostHarnessIconUrl } from '../conversation/host-harness-conversation'

const STORAGE_KEY = 'linx:chat-list-cache:v1'
const MAX_ACCOUNTS = 4
const MAX_ENTRIES_PER_ACCOUNT = 50
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000

interface CachedAccountSnapshot {
  cachedAt: number
  entries: ChatListEntry[]
}

type ChatListCacheStore = Record<string, CachedAccountSnapshot>

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function isValidEntry(value: unknown): value is ChatListEntry {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<ChatListEntry>
  return (
    typeof candidate.id === 'string'
    && candidate.id.length > 0
    && typeof candidate.title === 'string'
    && (candidate.kind === 'assistant' || candidate.kind === 'person' || candidate.kind === 'group')
    && typeof candidate.avatarText === 'string'
    && typeof candidate.time === 'string'
    && typeof candidate.preview === 'string'
    && typeof candidate.previewAccent === 'boolean'
    && typeof candidate.unreadCount === 'number'
    && typeof candidate.muted === 'boolean'
    && typeof candidate.starred === 'boolean'
    && typeof candidate.isProtected === 'boolean'
    && typeof candidate.canDelete === 'boolean'
    && typeof candidate.canLeave === 'boolean'
    && typeof candidate.sortTime === 'number'
  )
}

function readStore(storage: Storage): ChatListCacheStore {
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as ChatListCacheStore
  } catch {
    return {}
  }
}

function writeStore(storage: Storage, store: ChatListCacheStore): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch {
    // Best-effort UI cache (ignore storage quota / privacy mode errors).
  }
}

const LEGACY_HARNESS_ICON_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['/icons/harness-codex.svg', 'codex'],
  ['icons/harness-codex.svg', 'codex'],
  ['/icons/harness-claude-code.svg', 'claude-code'],
  ['icons/harness-claude-code.svg', 'claude-code'],
  ['/icons/harness-antigravity.svg', 'antigravity'],
  ['icons/harness-antigravity.svg', 'antigravity'],
]

function isLegacyLinxLogoUrl(avatarUrl: string | null | undefined): boolean {
  if (!avatarUrl) return false
  const pathname = avatarUrl.split('?')[0].split('#')[0]
  return (
    pathname === 'linx-logo.png'
    || pathname.endsWith('/linx-logo.png')
    || pathname === 'linx-logo.svg'
    || pathname.endsWith('/linx-logo.svg')
  )
}

function resolveLegacyHarnessIconUrl(avatarUrl: string | null | undefined): string | null {
  if (!avatarUrl) return null
  const pathname = avatarUrl.split('?')[0].split('#')[0]
  for (const [suffix, harnessId] of LEGACY_HARNESS_ICON_KEYS) {
    if (pathname === suffix || pathname.endsWith(suffix)) {
      return resolveHostHarnessIconUrl({ metadata: { harnessId } })
    }
  }
  return null
}

function normalizeCachedAvatarUrl(entry: ChatListEntry): string | null | undefined {
  if (entry.isProtected && isLegacyLinxLogoUrl(entry.avatarUrl)) {
    return LINX_ASSISTANT_DEFAULT_AVATAR_URL
  }
  const upgradedLegacyHarness = resolveLegacyHarnessIconUrl(entry.avatarUrl)
  if (upgradedLegacyHarness) return upgradedLegacyHarness
  if (
    !entry.avatarUrl
    && !entry.isProtected
    && entry.kind === 'assistant'
    && entry.isMultiSessionWorker !== false
  ) {
    return resolveHostHarnessIconUrl({ title: entry.title })
  }
  return entry.avatarUrl
}

export function readChatListCache(
  webId: string | null | undefined,
  now: number = Date.now(),
): ChatListEntry[] | null {
  const normalizedWebId = webId?.trim()
  if (!normalizedWebId) return null
  const storage = getStorage()
  if (!storage) return null

  const store = readStore(storage)
  const snapshot = store[normalizedWebId]
  if (!snapshot || typeof snapshot !== 'object') return null
  if (typeof snapshot.cachedAt !== 'number' || now - snapshot.cachedAt > CACHE_TTL_MS) {
    return null
  }
  if (!Array.isArray(snapshot.entries)) return null

  const valid = snapshot.entries
    .filter(isValidEntry)
    .map((entry) => {
      const normalizedAvatarUrl = normalizeCachedAvatarUrl(entry)
      return {
        ...entry,
        ...(normalizedAvatarUrl !== undefined ? { avatarUrl: normalizedAvatarUrl } : {}),
        hideableAsWorker: Boolean(entry.hideableAsWorker),
        isMultiSessionWorker: typeof entry.isMultiSessionWorker === 'boolean'
          ? entry.isMultiSessionWorker
          : undefined,
      }
    })
  return valid.length > 0 ? valid : null
}

export function writeChatListCache(
  webId: string | null | undefined,
  entries: readonly ChatListEntry[],
  now: number = Date.now(),
): void {
  const normalizedWebId = webId?.trim()
  if (!normalizedWebId) return
  const storage = getStorage()
  if (!storage) return

  const store = readStore(storage)
  store[normalizedWebId] = {
    cachedAt: now,
    entries: entries.slice(0, MAX_ENTRIES_PER_ACCOUNT).map((entry) => ({
      id: entry.id,
      title: entry.title,
      kind: entry.kind,
      avatarUrl: entry.avatarUrl ?? null,
      avatarText: entry.avatarText,
      time: entry.time,
      preview: entry.preview,
      previewAccent: entry.previewAccent,
      unreadCount: entry.unreadCount,
      unreadBadge: entry.unreadBadge ?? null,
      muted: entry.muted,
      starred: entry.starred,
      isProtected: entry.isProtected,
      hideableAsWorker: Boolean(entry.hideableAsWorker),
      isMultiSessionWorker: Boolean(entry.isMultiSessionWorker),
      canDelete: entry.canDelete,
      canLeave: entry.canLeave,
      sortTime: entry.sortTime,
    })),
  }

  // Keep only the most recently updated WebIDs so storage stays bounded.
  const keysByRecency = Object.entries(store)
    .sort(([, a], [, b]) => (b?.cachedAt ?? 0) - (a?.cachedAt ?? 0))
    .slice(0, MAX_ACCOUNTS)
  const trimmed: ChatListCacheStore = {}
  for (const [key, value] of keysByRecency) {
    trimmed[key] = value
  }

  writeStore(storage, trimmed)
}

export function clearChatListCache(webId?: string | null): void {
  const storage = getStorage()
  if (!storage) return
  if (!webId) {
    try {
      storage.removeItem(STORAGE_KEY)
    } catch {
      // Ignore storage errors.
    }
    return
  }
  const normalizedWebId = webId.trim()
  if (!normalizedWebId) return
  const store = readStore(storage)
  if (!(normalizedWebId in store)) return
  delete store[normalizedWebId]
  writeStore(storage, store)
}
