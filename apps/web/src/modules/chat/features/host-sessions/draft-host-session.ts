/**
 * Client-only ephemeral draft state and pure picker derivation helpers for
 * starting a brand-new host-harness session (zero Pod RDF writes).
 */
import { create } from 'zustand'
import type { ThreadRow } from '@undefineds.co/models'
import type { HostSessionCatalogEntry } from '../../data/host-session-api'

export const DRAFT_HOST_SESSION_PREFIX = 'draft-host-session:'

export interface DraftHostSession {
  draftId: string
  chatId: string
  harnessId: string
  harnessName: string
  deviceId: string
  hostName: string
  cwd: string
  webrtcSupported?: boolean
  directBaseUrl?: string
  createdAt: string
}

export interface PromotedHostSession {
  sessionKey: string
  chatId: string
  harnessId: string
  harnessName: string
  nativeSessionId: string
  deviceId: string
  hostName: string
  cwd: string
  title: string
  webrtcSupported?: boolean
  directBaseUrl?: string
  updatedAt: string
}

export interface HostDeviceOption {
  deviceId: string
  hostName: string
  online: boolean
  webrtcSupported: boolean
  directBaseUrl?: string
  lastSeenMs: number
}

export interface HostRepositoryOption {
  path: string
  name: string
  updatedAt?: string
  source: 'recent' | 'pod'
}

export function isDraftHostSessionId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith(DRAFT_HOST_SESSION_PREFIX)
}

export function extractRepositoryBasename(path: string): string {
  const normalized = path.trim().replace(/[\\/]+$/u, '')
  if (!normalized) return path
  const segments = normalized.split(/[\\/]+/u).filter(Boolean)
  return segments[segments.length - 1] ?? normalized
}

export function isValidAbsoluteWorkspacePath(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  return trimmed.startsWith('/') || /^[a-zA-Z]:[\\/]/u.test(trimmed)
}

function parseTimeMs(value: string | undefined): number {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function buildHostSessionDevices(
  entries: readonly HostSessionCatalogEntry[],
): HostDeviceOption[] {
  const byId = new Map<string, HostDeviceOption>()
  for (const entry of entries) {
    const deviceId = entry.deviceId?.trim()
    if (!deviceId) continue
    const lastSeenMs = parseTimeMs(entry.updatedAt)
    const hostName = entry.hostName?.trim() || entry.hostId?.trim() || deviceId
    const existing = byId.get(deviceId)
    if (!existing) {
      byId.set(deviceId, {
        deviceId,
        hostName,
        online: entry.deviceOnline === true,
        webrtcSupported: entry.webrtcSupported === true,
        ...(entry.directBaseUrl?.trim() ? { directBaseUrl: entry.directBaseUrl.trim() } : {}),
        lastSeenMs,
      })
      continue
    }
    if (entry.deviceOnline === true) existing.online = true
    if (entry.webrtcSupported === true) existing.webrtcSupported = true
    if (lastSeenMs >= existing.lastSeenMs) {
      existing.lastSeenMs = lastSeenMs
      if (entry.hostName?.trim()) existing.hostName = entry.hostName.trim()
      if (entry.directBaseUrl?.trim()) existing.directBaseUrl = entry.directBaseUrl.trim()
    }
  }
  return [...byId.values()].sort((left, right) => {
    if (left.online !== right.online) return left.online ? -1 : 1
    return right.lastSeenMs - left.lastSeenMs
  })
}

export function buildHostSessionRepositories(
  entries: readonly HostSessionCatalogEntry[],
  deviceId: string | null | undefined,
  podWorkspaces: readonly string[] = [],
): HostRepositoryOption[] {
  const normalizedDevice = deviceId?.trim() || ''
  const seen = new Map<string, { option: HostRepositoryOption; timeMs: number }>()

  for (const entry of entries) {
    if (normalizedDevice && entry.deviceId?.trim() !== normalizedDevice) continue
    const cwd = entry.cwd?.trim()
    if (!cwd) continue
    const timeMs = parseTimeMs(entry.updatedAt)
    const existing = seen.get(cwd)
    if (!existing || timeMs > existing.timeMs) {
      seen.set(cwd, {
        timeMs,
        option: {
          path: cwd,
          name: extractRepositoryBasename(cwd),
          ...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}),
          source: 'recent',
        },
      })
    }
  }

  for (const rawWorkspace of podWorkspaces) {
    const path = rawWorkspace?.trim()
    if (!path || seen.has(path)) continue
    seen.set(path, {
      timeMs: 0,
      option: {
        path,
        name: extractRepositoryBasename(path),
        source: 'pod',
      },
    })
  }

  return [...seen.values()]
    .sort((left, right) => right.timeMs - left.timeMs)
    .map((item) => item.option)
}

export function draftHostSessionToThreadRow(draft: DraftHostSession): ThreadRow {
  const createdAt = new Date(draft.createdAt)
  const repoName = extractRepositoryBasename(draft.cwd)
  return {
    id: draft.draftId,
    chatId: draft.chatId,
    title: repoName ? `新会话 · ${repoName}` : `新会话 · ${draft.harnessName}`,
    status: 'draft',
    starred: false,
    createdAt,
    updatedAt: createdAt,
    metadata: {
      protocols: {
        hostHarness: {
          source: 'host-harness',
          surfaceRole: 'worker',
          hideableAsWorker: true,
          draft: true,
          sessionKey: draft.draftId,
          harnessId: draft.harnessId,
          harnessName: draft.harnessName,
          deviceId: draft.deviceId,
          hostName: draft.hostName,
          cwd: draft.cwd,
          ...(draft.webrtcSupported !== undefined ? { webrtcSupported: draft.webrtcSupported } : {}),
          ...(draft.directBaseUrl ? { directBaseUrl: draft.directBaseUrl } : {}),
          resumable: true,
          canFork: false,
          canTakeover: false,
          updatedAt: draft.createdAt,
        },
      },
    },
  } as unknown as ThreadRow
}

export function promotedHostSessionToThreadRow(promoted: PromotedHostSession): ThreadRow {
  const updatedAt = new Date(promoted.updatedAt)
  return {
    id: promoted.sessionKey,
    chatId: promoted.chatId,
    title: promoted.title,
    status: 'active',
    starred: false,
    createdAt: updatedAt,
    updatedAt,
    metadata: {
      protocols: {
        hostHarness: {
          source: 'host-harness',
          surfaceRole: 'worker',
          hideableAsWorker: true,
          sessionKey: promoted.sessionKey,
          harnessId: promoted.harnessId,
          harnessName: promoted.harnessName,
          nativeSessionId: promoted.nativeSessionId,
          deviceId: promoted.deviceId,
          hostName: promoted.hostName,
          deviceOnline: true,
          cwd: promoted.cwd,
          ...(promoted.webrtcSupported !== undefined ? { webrtcSupported: promoted.webrtcSupported } : {}),
          ...(promoted.directBaseUrl ? { directBaseUrl: promoted.directBaseUrl } : {}),
          resumable: true,
          canFork: true,
          canTakeover: true,
          updatedAt: promoted.updatedAt,
        },
      },
    },
  } as unknown as ThreadRow
}

interface DraftHostSessionStore {
  drafts: Record<string, DraftHostSession>
  promoted: Record<string, PromotedHostSession>
  createDraft: (input: Omit<DraftHostSession, 'draftId' | 'chatId' | 'createdAt'> & { chatId?: string }) => DraftHostSession
  promoteDraft: (draftId: string, promoted: PromotedHostSession) => void
  removeDraft: (draftId: string) => void
  clearAll: () => void
}

function generateDraftId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${DRAFT_HOST_SESSION_PREFIX}${crypto.randomUUID()}`
  }
  return `${DRAFT_HOST_SESSION_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export const useDraftHostSessionStore = create<DraftHostSessionStore>((set) => ({
  drafts: {},
  promoted: {},
  createDraft: (input) => {
    const normalizedHarnessId = input.harnessId.trim().toLowerCase()
    const draft: DraftHostSession = {
      draftId: generateDraftId(),
      chatId: input.chatId?.trim() || `host-harness:${normalizedHarnessId}`,
      harnessId: normalizedHarnessId,
      harnessName: input.harnessName.trim() || normalizedHarnessId,
      deviceId: input.deviceId.trim(),
      hostName: input.hostName.trim() || input.deviceId.trim(),
      cwd: input.cwd.trim(),
      ...(input.webrtcSupported !== undefined ? { webrtcSupported: input.webrtcSupported } : {}),
      ...(input.directBaseUrl?.trim() ? { directBaseUrl: input.directBaseUrl.trim() } : {}),
      createdAt: new Date().toISOString(),
    }
    set((state) => ({
      drafts: { ...state.drafts, [draft.draftId]: draft },
    }))
    return draft
  },
  promoteDraft: (draftId, promoted) => set((state) => {
    const nextDrafts = { ...state.drafts }
    delete nextDrafts[draftId]
    return {
      drafts: nextDrafts,
      promoted: { ...state.promoted, [promoted.sessionKey]: promoted },
    }
  }),
  removeDraft: (draftId) => set((state) => {
    if (!(draftId in state.drafts)) return state
    const nextDrafts = { ...state.drafts }
    delete nextDrafts[draftId]
    return { drafts: nextDrafts }
  }),
  clearAll: () => set({ drafts: {}, promoted: {} }),
}))
