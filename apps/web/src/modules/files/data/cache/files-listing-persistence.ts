import type { FilesEntry, FilesRootData, FilesTreeNode } from '../../domain/resource/resource-model'
import { normalizeContainerUri } from '../../domain/resource/resource-semantics'

export const FILES_LISTING_CACHE_STORAGE_PREFIX = 'linx.files.listingCache.v1:'
const MAX_CACHED_CONTAINERS = 50
const MAX_CACHED_ROOTS = 6
const MAX_STORAGE_BYTES = 250 * 1024
const PRIMARY_ROOT_WORKSPACE_KEY = '__pod__'

interface PersistedRootEntry {
  updatedAt: number
  lastAccessedAt: number
  nodes: FilesTreeNode[]
  podRootUri: string
  entries: FilesEntry[]
}

interface PersistedContainerEntry {
  updatedAt: number
  lastAccessedAt: number
  entries: FilesEntry[]
}

interface PersistedListingPayloadV1 {
  version: 1
  roots: Record<string, PersistedRootEntry>
  containers: Record<string, PersistedContainerEntry>
}

export interface CachedFilesRootListing {
  updatedAt: number
  data: FilesRootData
}

export interface CachedFilesContainerListing {
  updatedAt: number
  entries: FilesEntry[]
}

export interface FilesListingPersistence {
  readRoots(podRootUri: string, workspaceUri?: string | null): CachedFilesRootListing | null
  writeRoots(podRootUri: string, workspaceUri: string | null | undefined, data: FilesRootData, now?: number): void
  readContainer(podRootUri: string, containerUri: string): CachedFilesContainerListing | null
  writeContainer(podRootUri: string, containerUri: string, entries: FilesEntry[], now?: number): void
  invalidate(podRootUri: string, containerUris?: ReadonlyArray<string | null | undefined>): void
  clear(podRootUri?: string | null): void
}

function getStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function storageKeyForPod(podRootUri: string): string {
  return `${FILES_LISTING_CACHE_STORAGE_PREFIX}${normalizeContainerUri(podRootUri)}`
}

function workspaceKeyFor(workspaceUri?: string | null): string {
  if (!workspaceUri) return PRIMARY_ROOT_WORKSPACE_KEY
  const trimmed = workspaceUri.trim()
  if (!trimmed) return PRIMARY_ROOT_WORKSPACE_KEY
  return /^https?:\/\//i.test(trimmed) ? normalizeContainerUri(trimmed) : trimmed
}

function createEmptyPayload(): PersistedListingPayloadV1 {
  return {
    version: 1,
    roots: {},
    containers: {},
  }
}

function isValidEntryArray(value: unknown): value is FilesEntry[] {
  return Array.isArray(value)
}

function parsePayload(raw: string): PersistedListingPayloadV1 | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedListingPayloadV1> | null
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
      return null
    }

    const roots: Record<string, PersistedRootEntry> = {}
    if (parsed.roots && typeof parsed.roots === 'object') {
      for (const [key, candidate] of Object.entries(parsed.roots)) {
        if (
          candidate
          && typeof candidate === 'object'
          && typeof candidate.updatedAt === 'number'
          && typeof candidate.podRootUri === 'string'
          && Array.isArray(candidate.nodes)
          && isValidEntryArray(candidate.entries)
        ) {
          roots[key] = {
            updatedAt: candidate.updatedAt,
            lastAccessedAt: typeof candidate.lastAccessedAt === 'number' ? candidate.lastAccessedAt : candidate.updatedAt,
            nodes: candidate.nodes,
            podRootUri: candidate.podRootUri,
            entries: candidate.entries,
          }
        }
      }
    }

    const containers: Record<string, PersistedContainerEntry> = {}
    if (parsed.containers && typeof parsed.containers === 'object') {
      for (const [key, candidate] of Object.entries(parsed.containers)) {
        if (
          candidate
          && typeof candidate === 'object'
          && typeof candidate.updatedAt === 'number'
          && isValidEntryArray(candidate.entries)
        ) {
          containers[key] = {
            updatedAt: candidate.updatedAt,
            lastAccessedAt: typeof candidate.lastAccessedAt === 'number' ? candidate.lastAccessedAt : candidate.updatedAt,
            entries: candidate.entries,
          }
        }
      }
    }

    return {
      version: 1,
      roots,
      containers,
    }
  } catch {
    return null
  }
}

function evictExcessEntries(payload: PersistedListingPayloadV1): void {
  const containerKeys = Object.keys(payload.containers)
  if (containerKeys.length > MAX_CACHED_CONTAINERS) {
    containerKeys.sort(
      (left, right) => payload.containers[left].lastAccessedAt - payload.containers[right].lastAccessedAt,
    )
    const removeCount = containerKeys.length - MAX_CACHED_CONTAINERS
    for (let index = 0; index < removeCount; index += 1) {
      delete payload.containers[containerKeys[index]]
    }
  }

  const rootKeys = Object.keys(payload.roots)
  if (rootKeys.length > MAX_CACHED_ROOTS) {
    rootKeys.sort(
      (left, right) => payload.roots[left].lastAccessedAt - payload.roots[right].lastAccessedAt,
    )
    const removeCount = rootKeys.length - MAX_CACHED_ROOTS
    for (let index = 0; index < removeCount; index += 1) {
      delete payload.roots[rootKeys[index]]
    }
  }
}

function serializeWithinBudget(payload: PersistedListingPayloadV1): string | null {
  evictExcessEntries(payload)

  let serialized = JSON.stringify(payload)
  while (serialized.length > MAX_STORAGE_BYTES) {
    const containerKeys = Object.keys(payload.containers)
    if (containerKeys.length > 0) {
      containerKeys.sort(
        (left, right) => payload.containers[left].lastAccessedAt - payload.containers[right].lastAccessedAt,
      )
      delete payload.containers[containerKeys[0]]
      serialized = JSON.stringify(payload)
      continue
    }

    const rootKeys = Object.keys(payload.roots)
    if (rootKeys.length > 1) {
      rootKeys.sort(
        (left, right) => payload.roots[left].lastAccessedAt - payload.roots[right].lastAccessedAt,
      )
      delete payload.roots[rootKeys[0]]
      serialized = JSON.stringify(payload)
      continue
    }

    return null
  }

  return serialized
}

export function createFilesListingPersistence(options: {
  maxContainers?: number
  maxStorageBytes?: number
} = {}): FilesListingPersistence {
  const maxContainers = options.maxContainers ?? MAX_CACHED_CONTAINERS
  const maxStorageBytes = options.maxStorageBytes ?? MAX_STORAGE_BYTES
  const parsedByKey = new Map<string, { raw: string; payload: PersistedListingPayloadV1 }>()

  const readPayload = (podRootUri: string): PersistedListingPayloadV1 | null => {
    const storage = getStorage()
    if (!storage) return null
    const key = storageKeyForPod(podRootUri)
    try {
      const raw = storage.getItem(key)
      if (!raw) {
        parsedByKey.delete(key)
        return null
      }
      const cached = parsedByKey.get(key)
      if (cached && cached.raw === raw) {
        return cached.payload
      }
      const payload = parsePayload(raw)
      if (!payload) {
        parsedByKey.delete(key)
        return null
      }
      parsedByKey.set(key, { raw, payload })
      return payload
    } catch {
      return null
    }
  }

  const writePayload = (podRootUri: string, payload: PersistedListingPayloadV1): void => {
    const storage = getStorage()
    if (!storage) return
    const key = storageKeyForPod(podRootUri)

    const containerKeys = Object.keys(payload.containers)
    if (containerKeys.length > maxContainers) {
      containerKeys.sort(
        (left, right) => payload.containers[left].lastAccessedAt - payload.containers[right].lastAccessedAt,
      )
      for (let index = 0; index < containerKeys.length - maxContainers; index += 1) {
        delete payload.containers[containerKeys[index]]
      }
    }

    let serialized = serializeWithinBudget(payload)
    if (serialized && serialized.length > maxStorageBytes) {
      while (serialized.length > maxStorageBytes) {
        const remainingContainers = Object.keys(payload.containers)
        if (remainingContainers.length > 0) {
          remainingContainers.sort(
            (left, right) => payload.containers[left].lastAccessedAt - payload.containers[right].lastAccessedAt,
          )
          delete payload.containers[remainingContainers[0]]
          serialized = JSON.stringify(payload)
          continue
        }
        const remainingRoots = Object.keys(payload.roots)
        if (remainingRoots.length > 1) {
          remainingRoots.sort(
            (left, right) => payload.roots[left].lastAccessedAt - payload.roots[right].lastAccessedAt,
          )
          delete payload.roots[remainingRoots[0]]
          serialized = JSON.stringify(payload)
          continue
        }
        serialized = null
        break
      }
    }

    try {
      if (!serialized) {
        storage.removeItem(key)
        parsedByKey.delete(key)
        return
      }
      storage.setItem(key, serialized)
      parsedByKey.set(key, { raw: serialized, payload })
    } catch {
      // Storage quota or restricted mode: never fail live reads/writes.
    }
  }

  return {
    readRoots(podRootUri, workspaceUri) {
      const payload = readPayload(podRootUri)
      if (!payload) return null
      const entry = payload.roots[workspaceKeyFor(workspaceUri)]
      if (!entry) return null
      entry.lastAccessedAt = Date.now()
      return {
        updatedAt: entry.updatedAt,
        data: {
          nodes: entry.nodes,
          podRootUri: entry.podRootUri,
          entries: entry.entries,
        },
      }
    },

    writeRoots(podRootUri, workspaceUri, data, now = Date.now()) {
      const payload = readPayload(podRootUri) ?? createEmptyPayload()
      payload.roots[workspaceKeyFor(workspaceUri)] = {
        updatedAt: now,
        lastAccessedAt: now,
        nodes: data.nodes,
        podRootUri: data.podRootUri,
        entries: data.entries ?? [],
      }
      writePayload(podRootUri, payload)
    },

    readContainer(podRootUri, containerUri) {
      const payload = readPayload(podRootUri)
      if (!payload) return null
      const normalized = normalizeContainerUri(containerUri)
      const entry = payload.containers[normalized]
      if (!entry) return null
      entry.lastAccessedAt = Date.now()
      return {
        updatedAt: entry.updatedAt,
        entries: entry.entries,
      }
    },

    writeContainer(podRootUri, containerUri, entries, now = Date.now()) {
      const payload = readPayload(podRootUri) ?? createEmptyPayload()
      const normalized = normalizeContainerUri(containerUri)
      payload.containers[normalized] = {
        updatedAt: now,
        lastAccessedAt: now,
        entries,
      }
      writePayload(podRootUri, payload)
    },

    invalidate(podRootUri, containerUris) {
      const normalizedTargets = (containerUris ?? [])
        .filter((uri): uri is string => typeof uri === 'string' && uri.trim().length > 0)
        .map((uri) => normalizeContainerUri(uri))

      if (normalizedTargets.length === 0) {
        this.clear(podRootUri)
        return
      }

      const payload = readPayload(podRootUri)
      if (!payload) return

      for (const target of normalizedTargets) {
        delete payload.containers[target]
      }
      // Root listings aggregate Pod root and optional topic workspace counts/entries.
      payload.roots = {}
      writePayload(podRootUri, payload)
    },

    clear(podRootUri) {
      const storage = getStorage()
      if (!storage) {
        parsedByKey.clear()
        return
      }
      try {
        if (podRootUri) {
          const key = storageKeyForPod(podRootUri)
          storage.removeItem(key)
          parsedByKey.delete(key)
          return
        }
        const keysToRemove: string[] = []
        for (let index = 0; index < storage.length; index += 1) {
          const key = storage.key(index)
          if (key && key.startsWith(FILES_LISTING_CACHE_STORAGE_PREFIX)) {
            keysToRemove.push(key)
          }
        }
        for (const key of keysToRemove) {
          storage.removeItem(key)
          parsedByKey.delete(key)
        }
      } catch {
        // Ignore storage errors during cleanup.
      }
    },
  }
}

export const filesListingPersistence = createFilesListingPersistence()
