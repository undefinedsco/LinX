import type { QueryKey } from '@tanstack/react-query'
import type { SolidDatabase } from '@undefineds.co/models'
import type { FilesEntryScope } from '../../domain/list/entry-scope'
import { normalizeContainerUri } from '../../domain/resource/resource-semantics'
import type { FilesListingPersistence } from '../cache/files-listing-persistence'
import type {
  FilesBlobResource,
  FilesDetail,
  FilesEntry,
  FilesRawTextResource,
  FilesRootData,
  FilesTreeNode,
} from '../pod-adapter'
import { shouldRetryPodRequest, withPodRequestBoundary } from '../pod-adapter/pod-request-boundary'

export type FilesSelectedLocation = {
  kind: 'all' | 'recent' | 'local-workspace' | 'container'
  containerUri?: string
  localPath?: string
}

export interface FilesChatMessageProjectionInput {
  id?: string
  createdAt?: string | Date | null
  updatedAt?: string | Date | null
  richContent?: string | null
}

export interface FilesEntryListInput {
  entryScope: FilesEntryScope
  selection: FilesSelectedLocation
  workspaceUri?: string | null
  threadId?: string | null
  chatPodRootUri?: string | null
  messages?: FilesChatMessageProjectionInput[]
}

export interface FilesResourceQueryOptions<TData> {
  queryKey: QueryKey
  queryFn: (context?: { signal?: AbortSignal }) => Promise<TData>
  enabled: boolean
  staleTime?: number
  initialData?: TData
  initialDataUpdatedAt?: number
  placeholderData?: TData
  retry?: (failureCount: number, error: unknown) => boolean
}

export const REMOTE_RESOURCE_STALE_TIME_MS = 180_000

interface ResourceQueryKeyCollection {
  roots(workspaceUri?: string | null): QueryKey
  containerEntries(containerUri?: string | null): QueryKey
  children(parentId?: string | null, containerUri?: string | null): QueryKey
  entries(input: {
    entryScope: FilesEntryScope
    selectedTreeNodeId: string
    workspaceUri?: string | null
    containerUri?: string | null
    localPath?: string | null
    chatPodRootUri?: string | null
    chatFileFingerprint?: string | null
  }): QueryKey
  detail(resourceUri?: string | null): QueryKey
  treeSearch(workspaceUri?: string | null): QueryKey
  rawText(resourceUri?: string | null): QueryKey
  blob(resourceUri?: string | null): QueryKey
}

interface ResourceQueryResourceCollection {
  resolveCurrentPodRootUri(dbOverride?: SolidDatabase | null): string | null
  buildRoots(workspaceUri?: string | null, dbOverride?: SolidDatabase | null): Promise<FilesRootData>
  listChildTreeNodes(
    containerUri: string,
    parentId: string,
    podRootUri?: string | null,
    dbOverride?: SolidDatabase | null,
  ): Promise<FilesTreeNode[]>
  listContainerEntries(
    containerUri: string,
    sourceLabel?: string,
    dbOverride?: SolidDatabase | null,
    options?: { enrichMetadata?: boolean },
  ): Promise<FilesEntry[]>
  listEntries(input: FilesEntryListInput, dbOverride?: SolidDatabase | null): Promise<FilesEntry[]>
  listAllEntries(
    workspaceUri?: string | null,
    options?: { recursive?: boolean },
    dbOverride?: SolidDatabase | null,
  ): Promise<FilesEntry[]>
  readDetail(resourceUri: string, dbOverride?: SolidDatabase | null): Promise<FilesDetail>
  readRawText(resourceUri: string, dbOverride?: SolidDatabase | null): Promise<FilesRawTextResource>
  readBlob(resourceUri: string, dbOverride?: SolidDatabase | null): Promise<FilesBlobResource>
}

export interface ResourceQueryCollectionDependencies {
  filesResourceCollection: ResourceQueryResourceCollection
  filesResourceQueryKeys: ResourceQueryKeyCollection
  listingPersistence?: FilesListingPersistence
}

export function createResourceQueryCollection(dependencies: ResourceQueryCollectionDependencies) {
  const {
    filesResourceCollection,
    filesResourceQueryKeys,
    listingPersistence,
  } = dependencies

  return {
    resolveCurrentPodRootUri(dbOverride?: SolidDatabase | null): string | null {
      return filesResourceCollection.resolveCurrentPodRootUri(dbOverride)
    },

    roots(input: {
      workspaceUri?: string | null
      db?: SolidDatabase | null
    }): FilesResourceQueryOptions<FilesRootData> {
      const podRootUri = input.db ? filesResourceCollection.resolveCurrentPodRootUri(input.db) : null
      const cached = podRootUri && listingPersistence
        ? listingPersistence.readRoots(podRootUri, input.workspaceUri)
        : null

      return {
        queryKey: filesResourceQueryKeys.roots(input.workspaceUri),
        queryFn: async (context) => withPodRequestBoundary(async () => {
          if (!input.db) throw new Error('Database not connected')
          const data = await filesResourceCollection.buildRoots(input.workspaceUri, input.db)
          if (listingPersistence && data?.podRootUri && Array.isArray(data.entries)) {
            listingPersistence.writeRoots(data.podRootUri, input.workspaceUri, data)
          }
          return data
        }, { signal: context?.signal }),
        enabled: !!input.db,
        staleTime: REMOTE_RESOURCE_STALE_TIME_MS,
        ...(cached
          ? {
              initialData: cached.data,
              // True SWR: render cached entries immediately at 0ms, but mark
              // localStorage-hydrated snapshots stale so a fresh QueryClient
              // (page reload / cold mount) always revalidates against the Pod.
              initialDataUpdatedAt: 0,
            }
          : {}),
        retry: shouldRetryPodRequest,
      }
    },

    children(input: {
      parentNode?: Pick<FilesTreeNode, 'id' | 'type' | 'uri'> | null
      podRootUri?: string | null
      db?: SolidDatabase | null
    }): FilesResourceQueryOptions<FilesTreeNode[]> {
      const containerUri = input.parentNode?.uri && input.parentNode.type !== 'local-workspace'
        ? input.parentNode.uri
        : null

      return {
        queryKey: filesResourceQueryKeys.children(input.parentNode?.id, containerUri),
        queryFn: async (context) => withPodRequestBoundary(async () => {
          if (!input.db || !containerUri || !input.parentNode) return []
          return filesResourceCollection.listChildTreeNodes(
            containerUri,
            input.parentNode.id,
            input.podRootUri ?? null,
            input.db,
          )
        }, { signal: context?.signal }),
        enabled: !!input.db && !!containerUri && !!input.parentNode,
        staleTime: REMOTE_RESOURCE_STALE_TIME_MS,
        retry: shouldRetryPodRequest,
      }
    },

    containerEntries(input: {
      containerUri?: string | null
      db?: SolidDatabase | null
    }): FilesResourceQueryOptions<FilesEntry[]> {
      const podRootUri = input.db ? filesResourceCollection.resolveCurrentPodRootUri(input.db) : null
      const normalizedContainerUri = input.containerUri ? normalizeContainerUri(input.containerUri) : null
      const cached = podRootUri && normalizedContainerUri && listingPersistence
        ? listingPersistence.readContainer(podRootUri, normalizedContainerUri)
        : null

      return {
        queryKey: filesResourceQueryKeys.containerEntries(input.containerUri),
        queryFn: async (context) => withPodRequestBoundary(async () => {
          if (!input.db || !input.containerUri) return []
          const entries = await filesResourceCollection.listContainerEntries(input.containerUri, undefined, input.db, { enrichMetadata: false })
          if (podRootUri && normalizedContainerUri && listingPersistence) {
            listingPersistence.writeContainer(podRootUri, normalizedContainerUri, entries)
          }
          return entries
        }, { signal: context?.signal }),
        enabled: !!input.db && !!input.containerUri,
        staleTime: REMOTE_RESOURCE_STALE_TIME_MS,
        ...(cached
          ? {
              initialData: cached.entries,
              initialDataUpdatedAt: 0,
            }
          : {}),
        retry: shouldRetryPodRequest,
      }
    },

    entries(input: {
      entryScope: FilesEntryScope
      selectedTreeNodeId: string
      selection: FilesSelectedLocation
      workspaceUri?: string | null
      threadId?: string | null
      chatPodRootUri?: string | null
      messages?: FilesChatMessageProjectionInput[]
      chatFileFingerprint?: string | null
      db?: SolidDatabase | null
    }): FilesResourceQueryOptions<FilesEntry[]> {
      return {
        queryKey: filesResourceQueryKeys.entries({
          entryScope: input.entryScope,
          selectedTreeNodeId: input.selectedTreeNodeId,
          workspaceUri: input.workspaceUri,
          containerUri: input.selection.containerUri,
          localPath: input.selection.localPath,
          chatPodRootUri: input.chatPodRootUri,
          chatFileFingerprint: input.chatFileFingerprint,
        }),
        queryFn: async (context) => withPodRequestBoundary(async () => {
          if (!input.db) return []
          return filesResourceCollection.listEntries({
            entryScope: input.entryScope,
            selection: input.selection,
            workspaceUri: input.workspaceUri,
            threadId: input.threadId,
            chatPodRootUri: input.chatPodRootUri,
            messages: input.messages ?? [],
          }, input.db)
        }, { signal: context?.signal }),
        enabled: !!input.db && (input.entryScope !== 'chat-files' || !!input.workspaceUri || !!input.chatPodRootUri),
        staleTime: REMOTE_RESOURCE_STALE_TIME_MS,
        retry: shouldRetryPodRequest,
      }
    },

    treeSearchEntries(input: {
      workspaceUri?: string | null
      enabled?: boolean
      db?: SolidDatabase | null
    }): FilesResourceQueryOptions<FilesEntry[]> {
      const enabled = input.enabled ?? true
      return {
        queryKey: filesResourceQueryKeys.treeSearch(input.workspaceUri),
        queryFn: async (context) => withPodRequestBoundary(async () => {
          if (!input.db) return []
          return filesResourceCollection.listAllEntries(input.workspaceUri, { recursive: true }, input.db)
        }, { signal: context?.signal }),
        enabled: !!input.db && enabled,
        staleTime: REMOTE_RESOURCE_STALE_TIME_MS,
        retry: shouldRetryPodRequest,
      }
    },

    detail(input: {
      fileUri?: string | null
      db?: SolidDatabase | null
    }): FilesResourceQueryOptions<FilesDetail> {
      return {
        queryKey: filesResourceQueryKeys.detail(input.fileUri),
        queryFn: async (context) => withPodRequestBoundary(async () => {
          if (!input.db || !input.fileUri) throw new Error('No file selected')
          return filesResourceCollection.readDetail(input.fileUri, input.db)
        }, { signal: context?.signal }),
        enabled: !!input.db && !!input.fileUri,
        staleTime: REMOTE_RESOURCE_STALE_TIME_MS,
        retry: shouldRetryPodRequest,
      }
    },

    rawText(input: {
      fileUri?: string | null
      enabled?: boolean
      db?: SolidDatabase | null
    }): FilesResourceQueryOptions<FilesRawTextResource> {
      const enabled = input.enabled ?? true
      return {
        queryKey: filesResourceQueryKeys.rawText(input.fileUri),
        queryFn: async (context) => withPodRequestBoundary(async () => {
          if (!input.db || !input.fileUri) throw new Error('No file selected')
          return filesResourceCollection.readRawText(input.fileUri, input.db)
        }, { signal: context?.signal }),
        enabled: !!input.db && !!input.fileUri && enabled,
        retry: shouldRetryPodRequest,
      }
    },

    blob(input: {
      fileUri?: string | null
      enabled?: boolean
      db?: SolidDatabase | null
    }): FilesResourceQueryOptions<FilesBlobResource> {
      const enabled = input.enabled ?? true
      return {
        queryKey: filesResourceQueryKeys.blob(input.fileUri),
        queryFn: async (context) => withPodRequestBoundary(async () => {
          if (!input.db || !input.fileUri) throw new Error('No file selected')
          return filesResourceCollection.readBlob(input.fileUri, input.db)
        }, { signal: context?.signal }),
        enabled: !!input.db && !!input.fileUri && enabled,
        retry: shouldRetryPodRequest,
      }
    },
  }
}
