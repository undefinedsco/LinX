import { ALL_FILES_NODE_ID, RECENT_FILES_NODE_ID } from '../resource/resource-model'
import { createContainerNodeId } from '../resource/tree-model'

export interface FolderHistoryEntry {
  treeNodeId: string | null
  selectedFileId: string | null
  scrollKey: string | null
}

export interface FolderPathLocation {
  kind: 'all' | 'recent' | 'local-workspace' | 'container'
  containerUri?: string
  localPath?: string
}

export interface FolderBreadcrumbItem {
  id: string
  treeNodeId: string
  label: string
  containerUri: string | null
  isCurrent: boolean
}

const MAX_FOLDER_HISTORY = 50

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

export function pushFolderHistory(
  history: readonly FolderHistoryEntry[],
  entry: FolderHistoryEntry,
): FolderHistoryEntry[] {
  const latest = history[history.length - 1]
  if (
    latest?.treeNodeId === entry.treeNodeId
    && latest.selectedFileId === entry.selectedFileId
    && latest.scrollKey === entry.scrollKey
  ) {
    return [...history]
  }
  return [...history, entry].slice(-MAX_FOLDER_HISTORY)
}

export function popFolderHistory(history: readonly FolderHistoryEntry[]): {
  history: FolderHistoryEntry[]
  target: FolderHistoryEntry | null
} {
  if (history.length === 0) return { history: [], target: null }
  return {
    history: history.slice(0, -1),
    target: history[history.length - 1] ?? null,
  }
}

export function projectCurrentFolderPath(location: FolderPathLocation): string {
  if (location.kind === 'all') return '全部文件'
  if (location.kind === 'recent') return '最近使用'
  if (location.kind === 'local-workspace') return location.localPath || '本地工作区'
  if (!location.containerUri) return '文件'

  try {
    const url = new URL(location.containerUri)
    const path = safeDecodeSegment(url.pathname).replace(/\/$/u, '')
    return path || '/'
  } catch {
    return safeDecodeSegment(location.containerUri).replace(/\/$/u, '') || '/'
  }
}

export function buildFolderBreadcrumbs(
  location: FolderPathLocation,
  podRootUri?: string | null,
): FolderBreadcrumbItem[] {
  if (location.kind === 'all') {
    return [{
      id: ALL_FILES_NODE_ID,
      treeNodeId: ALL_FILES_NODE_ID,
      label: '全部文件',
      containerUri: null,
      isCurrent: true,
    }]
  }

  if (location.kind === 'recent') {
    return [
      {
        id: ALL_FILES_NODE_ID,
        treeNodeId: ALL_FILES_NODE_ID,
        label: '全部文件',
        containerUri: null,
        isCurrent: false,
      },
      {
        id: RECENT_FILES_NODE_ID,
        treeNodeId: RECENT_FILES_NODE_ID,
        label: '最近使用',
        containerUri: null,
        isCurrent: true,
      },
    ]
  }

  if (location.kind === 'local-workspace') {
    return [
      {
        id: ALL_FILES_NODE_ID,
        treeNodeId: ALL_FILES_NODE_ID,
        label: '全部文件',
        containerUri: null,
        isCurrent: false,
      },
      {
        id: 'local-workspace',
        treeNodeId: location.localPath || 'local-workspace',
        label: location.localPath || '本地工作区',
        containerUri: null,
        isCurrent: true,
      },
    ]
  }

  const rootItem: FolderBreadcrumbItem = {
    id: ALL_FILES_NODE_ID,
    treeNodeId: ALL_FILES_NODE_ID,
    label: '全部文件',
    containerUri: null,
    isCurrent: true,
  }

  if (!location.containerUri) return [rootItem]

  try {
    const targetUrl = new URL(location.containerUri)
    let basePath = '/'
    if (podRootUri) {
      try {
        const podUrl = new URL(podRootUri)
        const normalizedPodPath = podUrl.pathname.endsWith('/') ? podUrl.pathname : `${podUrl.pathname}/`
        if (podUrl.origin === targetUrl.origin && targetUrl.pathname.startsWith(normalizedPodPath)) {
          basePath = normalizedPodPath
        }
      } catch {
        // Ignore invalid podRootUri and fall back to origin root.
      }
    }

    const relativePath = targetUrl.pathname.slice(basePath.length).replace(/^\/+|\/+$/gu, '')
    const segments = relativePath ? relativePath.split('/').filter(Boolean) : []
    if (segments.length === 0) return [rootItem]

    const crumbs: FolderBreadcrumbItem[] = [{ ...rootItem, isCurrent: false }]
    let currentPath = basePath.endsWith('/') ? basePath : `${basePath}/`

    segments.forEach((rawSegment, index) => {
      currentPath = `${currentPath}${rawSegment}/`
      const containerUri = `${targetUrl.origin}${currentPath}`
      const treeNodeId = createContainerNodeId(containerUri)
      crumbs.push({
        id: containerUri,
        treeNodeId,
        label: safeDecodeSegment(rawSegment),
        containerUri,
        isCurrent: index === segments.length - 1,
      })
    })

    return crumbs
  } catch {
    const normalized = location.containerUri.endsWith('/') ? location.containerUri : `${location.containerUri}/`
    const label = safeDecodeSegment(normalized.replace(/\/+$/u, '').split('/').filter(Boolean).pop() ?? '文件')
    return [
      { ...rootItem, isCurrent: false },
      {
        id: normalized,
        treeNodeId: createContainerNodeId(normalized),
        label,
        containerUri: normalized,
        isCurrent: true,
      },
    ]
  }
}
