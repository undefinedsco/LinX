import { useEffect, useRef } from 'react'
import { useFilesStore } from './store'
import { structuredSubjectRouteFromBrowser } from './route-state'

export const LINX_FILES_NAV_STATE_KEY = '__linxFilesNav'

export interface FilesNavHistoryPayload {
  selectedFileId: string | null
  selectedTreeNodeId: string | null
  depth: number
}

interface FilesNavSnapshot extends FilesNavHistoryPayload {}

export function readFilesNavHistoryState(
  state: unknown = typeof window !== 'undefined' ? window.history.state : null,
): FilesNavHistoryPayload | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null
  const candidate = (state as Record<string, unknown>)[LINX_FILES_NAV_STATE_KEY]
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null
  const raw = candidate as Record<string, unknown>
  const selectedFileId = typeof raw.selectedFileId === 'string' && raw.selectedFileId.length > 0
    ? raw.selectedFileId
    : null
  const selectedTreeNodeId = typeof raw.selectedTreeNodeId === 'string' && raw.selectedTreeNodeId.length > 0
    ? raw.selectedTreeNodeId
    : null
  const depth = typeof raw.depth === 'number' && Number.isFinite(raw.depth) ? raw.depth : 0
  return { selectedFileId, selectedTreeNodeId, depth }
}

function cloneBaseHistoryState(state: unknown): Record<string, unknown> {
  if (state && typeof state === 'object' && !Array.isArray(state)) {
    return { ...(state as Record<string, unknown>) }
  }
  return {}
}

function buildBaseHistoryStateWithoutNav(): Record<string, unknown> {
  const next = cloneBaseHistoryState(window.history.state)
  delete next[LINX_FILES_NAV_STATE_KEY]
  return next
}

function buildNextHistoryState(payload: FilesNavHistoryPayload): Record<string, unknown> {
  return {
    ...cloneBaseHistoryState(window.history.state),
    [LINX_FILES_NAV_STATE_KEY]: payload,
  }
}

function resolveFilesNavDepth(state: {
  selectedFileId: string | null
  folderHistoryLength: number
}): number {
  return (state.selectedFileId ? 1 : 0) + state.folderHistoryLength
}

export function findBreadcrumbHistoryIndex(
  folderHistory: readonly { treeNodeId: string | null; selectedFileId: string | null }[],
  targetTreeNodeId: string,
): number {
  for (let index = folderHistory.length - 1; index >= 0; index -= 1) {
    if (folderHistory[index]?.treeNodeId === targetTreeNodeId) {
      return index
    }
  }
  return -1
}

/**
 * Navigates to a breadcrumb ancestor while keeping `window.history` and
 * `folderHistory` strictly synchronized in compact mode.
 *
 * When the target ancestor exists in `folderHistory`, rewinds browser history
 * via `window.history.go(delta)` so `useFilesHistorySync`'s `popstate` handler
 * remains the single source of truth — preventing subsequent `<` / swipe-back
 * from jumping forward into a stale child folder entry.
 */
export function navigateToFilesBreadcrumb({
  compact,
  target,
  folderHistory,
  navigateToBreadcrumb,
}: {
  compact: boolean
  target: { treeNodeId: string; containerUri: string | null }
  folderHistory: readonly { treeNodeId: string | null; selectedFileId: string | null }[]
  navigateToBreadcrumb: (input: { treeNodeId: string; containerUri: string | null }) => void
}): boolean {
  if (compact && typeof window !== 'undefined') {
    const currentNav = readFilesNavHistoryState(window.history.state)
    if (currentNav && currentNav.depth > 0) {
      const matchedIndex = findBreadcrumbHistoryIndex(folderHistory, target.treeNodeId)
      if (matchedIndex >= 0) {
        const targetDepth = matchedIndex + (folderHistory[matchedIndex]?.selectedFileId ? 1 : 0)
        const delta = targetDepth - currentNav.depth
        if (delta < 0) {
          window.history.go(delta)
          return true
        }
      }
    }
  }
  navigateToBreadcrumb(target)
  return false
}

/**
 * Shared handler for in-app compact back button in Files.
 * When the current history entry was pushed by `useFilesHistorySync`, delegates
 * to `window.history.back()` so browser history stays clean with no dangling
 * forward entries; otherwise clears selected file directly.
 */
export function navigateFilesBack({
  compact,
  selectFile,
  goBackFolder,
}: {
  compact: boolean
  selectFile: (id: string | null) => void
  goBackFolder?: () => void
}): boolean {
  if (
    compact
    && typeof window !== 'undefined'
    && readFilesNavHistoryState(window.history.state) !== null
  ) {
    window.history.back()
    return true
  }
  if (goBackFolder) {
    goBackFolder()
    return false
  }
  selectFile(null)
  return false
}

/**
 * Synchronizes compact/mobile Files navigation (file detail open and folder
 * drill-down) with `window.history.pushState` and `popstate` so native swipe-back
 * and browser/hardware back close file detail or step up a folder instead of
 * leaving the Files tab.
 *
 * Preserves existing `window.history.state` keys (e.g. TanStack Router state)
 * and keeps `window.location.href` untouched. No-op when `compact` is false.
 */
export function useFilesHistorySync({ compact }: { compact: boolean }): void {
  const selectedFileId = useFilesStore((state) => state.selectedFileId)
  const selectedTreeNodeId = useFilesStore((state) => state.selectedTreeNodeId)
  const folderHistoryLength = useFilesStore((state) => state.folderHistory.length)
  const selectFile = useFilesStore((state) => state.selectFile)
  const goBackFolder = useFilesStore((state) => state.goBackFolder)

  const latestRef = useRef({
    selectedFileId,
    selectedTreeNodeId,
    folderHistoryLength,
    selectFile,
    goBackFolder,
  })
  latestRef.current = {
    selectedFileId,
    selectedTreeNodeId,
    folderHistoryLength,
    selectFile,
    goBackFolder,
  }

  const initialTreeNodeIdRef = useRef<string | null>(selectedTreeNodeId)
  const lastSyncedRef = useRef<FilesNavSnapshot | null>(null)
  const pendingPopstateRef = useRef<{
    selectedFileId: string | null
    selectedTreeNodeId: string | null
  } | null>(null)

  useEffect(() => {
    if (!compact || typeof window === 'undefined') {
      lastSyncedRef.current = null
      pendingPopstateRef.current = null
      return undefined
    }

    initialTreeNodeIdRef.current = latestRef.current.selectedTreeNodeId

    const handlePopState = (event: PopStateEvent) => {
      if (structuredSubjectRouteFromBrowser()) return

      const target = readFilesNavHistoryState(event.state)
      const current = latestRef.current

      if (!target) {
        const baseTreeNodeId = initialTreeNodeIdRef.current
        if (current.selectedFileId !== null || current.folderHistoryLength > 0) {
          pendingPopstateRef.current = {
            selectedFileId: null,
            selectedTreeNodeId: current.folderHistoryLength > 0 ? baseTreeNodeId : current.selectedTreeNodeId,
          }
          if (current.folderHistoryLength > 0) {
            useFilesStore.setState({
              selectedTreeNodeId: baseTreeNodeId,
              selectedFileId: null,
              folderHistory: [],
              selectedFileIds: new Set<string>(),
              editableFileSheetOpenRequestUri: null,
            })
          } else {
            current.selectFile(null)
          }
        } else {
          pendingPopstateRef.current = null
          lastSyncedRef.current = {
            selectedFileId: null,
            selectedTreeNodeId: current.selectedTreeNodeId,
            depth: 0,
          }
        }
        return
      }

      if (
        current.selectedFileId === target.selectedFileId
        && current.selectedTreeNodeId === target.selectedTreeNodeId
      ) {
        pendingPopstateRef.current = null
        lastSyncedRef.current = target
        return
      }

      pendingPopstateRef.current = {
        selectedFileId: target.selectedFileId,
        selectedTreeNodeId: target.selectedTreeNodeId,
      }

      if (current.selectedTreeNodeId !== target.selectedTreeNodeId) {
        const storeState = useFilesStore.getState()
        const topEntry = storeState.folderHistory[storeState.folderHistory.length - 1]
        if (
          topEntry
          && topEntry.treeNodeId === target.selectedTreeNodeId
          && topEntry.selectedFileId === target.selectedFileId
        ) {
          current.goBackFolder()
        } else {
          useFilesStore.setState({
            selectedTreeNodeId: target.selectedTreeNodeId,
            selectedFileId: target.selectedFileId,
            folderHistory: storeState.folderHistory.slice(0, Math.max(0, target.depth - (target.selectedFileId ? 1 : 0))),
            selectedFileIds: new Set<string>(),
            editableFileSheetOpenRequestUri: null,
          })
        }
      } else {
        current.selectFile(target.selectedFileId)
      }
    }

    window.addEventListener('popstate', handlePopState)
    return () => {
      window.removeEventListener('popstate', handlePopState)
    }
  }, [compact])

  useEffect(() => {
    if (!compact || typeof window === 'undefined') {
      lastSyncedRef.current = null
      pendingPopstateRef.current = null
      return
    }

    const depth = resolveFilesNavDepth({ selectedFileId, folderHistoryLength })
    const current: FilesNavSnapshot = {
      selectedFileId,
      selectedTreeNodeId,
      depth,
    }

    const pendingPop = pendingPopstateRef.current
    if (pendingPop) {
      if (
        pendingPop.selectedFileId === current.selectedFileId
        && pendingPop.selectedTreeNodeId === current.selectedTreeNodeId
      ) {
        pendingPopstateRef.current = null
        lastSyncedRef.current = current
      }
      return
    }

    const prev = lastSyncedRef.current
    if (!prev) {
      lastSyncedRef.current = current
      return
    }

    const changed = (
      current.selectedFileId !== prev.selectedFileId
      || current.selectedTreeNodeId !== prev.selectedTreeNodeId
    )
    if (!changed) {
      lastSyncedRef.current = current
      return
    }

    const atRoot = current.selectedFileId === null && current.depth === 0
    if (!atRoot && current.depth >= prev.depth) {
      window.history.pushState(
        buildNextHistoryState(current),
        '',
        window.location.href,
      )
    } else if (current.depth < prev.depth) {
      // Unmatched depth shrink (e.g., jumping to a breadcrumb not in folderHistory):
      // replace the current entry so stale deeper state cannot be popped later.
      window.history.replaceState(
        atRoot ? buildBaseHistoryStateWithoutNav() : buildNextHistoryState(current),
        '',
        window.location.href,
      )
    }

    lastSyncedRef.current = current
  }, [compact, folderHistoryLength, selectedFileId, selectedTreeNodeId])
}
