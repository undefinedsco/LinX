import type { SolidDatabase } from '@undefineds.co/models'
import { queryClient } from '@/providers/query-provider'
import { createConfirmedEntryTransferOverlayStore } from '../cache/entry-transfer-overlays'
import {
  createFilesEntryCacheCollection,
} from '../cache/files-entry-cache'
import { filesListingPersistence } from '../cache/files-listing-persistence'
import {
  createFilesResourceCacheInvalidationCollection,
} from '../cache/files-query-invalidation'
import {
  createSourceIngestCacheCollections,
} from '../cache/source-ingest-cache'
import { fetchFilesInboxApprovals } from './inbox-approval-source'
import { createProposalCollections } from './proposal-collections'
import { createResourceCollection } from './resource-collection'
import { createResourceMutationCollection } from './resource-mutation-collection'
import {
  createResourceQueryCollection,
} from './resource-query-collection'
import { FILES_COLLECTION_QUERY_KEYS, filesResourceQueryKeys } from './query-keys'
import { createFilesDatabaseRuntime } from './runtime'
import { createSidecarQueryCollection } from './sidecar-query-collection'
import { createSourceIngestCollection } from './source-ingest-collection'
import { createFilesSubscriptionCollection } from './subscription-collection'
import {
  createVocabDiscoveryCollections,
} from './vocab-discovery-collection'
export {
  FILES_VOCAB_REGISTRY_CLASS_URI,
  type FilesVocabDiscoveryResult,
} from './vocab-discovery-collection'
export {
  FILES_COLLECTION_QUERY_KEYS,
  filesResourceQueryKeys,
} from './query-keys'
export type {
  FilesChatMessageProjectionInput,
  FilesEntryListInput,
  FilesResourceQueryOptions,
  FilesSelectedLocation,
} from './resource-query-collection'

export {
  type FilesEntryCacheSnapshot,
} from '../cache/files-entry-cache'

export {
  createFilesProposalWithCache,
  createScopedFilesProposalCacheCollection,
  filesProposalCacheCollection,
  type FilesProposalCacheSnapshot,
} from '../cache/proposal-query-cache'

export {
  type SourceIngestCreateCacheSnapshot,
  type SourceIngestRefreshCacheSnapshot,
} from '../cache/source-ingest-cache'

const filesDatabaseRuntime = createFilesDatabaseRuntime()

export const setFilesDatabaseGetter = filesDatabaseRuntime.setFilesDatabaseGetter
const getDb = filesDatabaseRuntime.getDb

const confirmedEntryTransferOverlays = createConfirmedEntryTransferOverlayStore()

const filesEntryCacheCollection = createFilesEntryCacheCollection(
  FILES_COLLECTION_QUERY_KEYS,
  confirmedEntryTransferOverlays,
)

export { filesEntryCacheCollection }

export const filesResourceCacheInvalidationCollection =
  createFilesResourceCacheInvalidationCollection(FILES_COLLECTION_QUERY_KEYS, queryClient)

const {
  structuredCellProposalCollection,
  structuredCellProposalCacheCollection,
  vocabTermProposalCollection,
  accessPolicyProposalCollection,
  sourceUpdateProposalCollection,
  filesProposalQueryCollection,
  aiChangeProposalCollection,
  aiDraftCollection,
  aiCellChangeCollection,
  aiColumnChangeCollection,
  shareCollection,
} = createProposalCollections({
  getDb,
  queryClient,
  queryKeys: FILES_COLLECTION_QUERY_KEYS,
  filesResourceCacheInvalidationCollection,
  fetchApprovals: fetchFilesInboxApprovals,
})

export {
  structuredCellProposalCollection,
  structuredCellProposalCacheCollection,
  vocabTermProposalCollection,
  accessPolicyProposalCollection,
  sourceUpdateProposalCollection,
  filesProposalQueryCollection,
  aiChangeProposalCollection,
  aiDraftCollection,
  aiCellChangeCollection,
  aiColumnChangeCollection,
  shareCollection,
}

const {
  sourceIngestManifestCacheCollection,
  sourceIngestCreateCacheCollection,
  sourceIngestRefreshCacheCollection,
} = createSourceIngestCacheCollections({
  rawTextQueryRoot: FILES_COLLECTION_QUERY_KEYS.rawText,
  filesEntryCacheCollection,
  sourceProposalQueryKey: (documentUri) => sourceUpdateProposalCollection.queryKey(documentUri),
})

const filesResourceCollection = createResourceCollection({
  getDb,
  confirmedEntryTransferOverlays,
  listingPersistence: filesListingPersistence,
})

export { filesResourceCollection }

const filesResourceQueryCollection = createResourceQueryCollection({
  filesResourceCollection,
  filesResourceQueryKeys,
  listingPersistence: filesListingPersistence,
})

export { filesResourceQueryCollection }
export { filesListingPersistence }

const filesSidecarQueryCollection = createSidecarQueryCollection({
  filesResourceQueryKeys,
})

export { filesSidecarQueryCollection }

const filesResourceMutationCollection = createResourceMutationCollection({
  rawTextQueryRoot: FILES_COLLECTION_QUERY_KEYS.rawText,
  filesResourceCollection,
  filesEntryCacheCollection,
})

export { filesResourceMutationCollection }

const {
  filesVocabDiscoveryCollection,
  filesVocabDiscoveryQueryCollection,
} = createVocabDiscoveryCollections({
  resolveCurrentPodRootUri: filesResourceCollection.resolveCurrentPodRootUri,
  vocabDiscoveryQueryKey: filesResourceQueryKeys.vocabDiscovery,
})

export {
  filesVocabDiscoveryCollection,
  filesVocabDiscoveryQueryCollection,
}

export const sourceIngestCollection = createSourceIngestCollection({
  getDb,
  resolveCurrentPodRootUri: filesResourceCollection.resolveCurrentPodRootUri,
  sourceUpdateProposalQueryKey: (documentUri) => sourceUpdateProposalCollection.queryKey(documentUri),
  filesResourceCacheInvalidationCollection,
  sourceIngestManifestCacheCollection,
  sourceIngestCreateCacheCollection,
  sourceIngestRefreshCacheCollection,
})

let lastInitializedPodRootUri: string | null = null

export function initializeFilesCollections(db: SolidDatabase | null) {
  confirmedEntryTransferOverlays.clear()
  setFilesDatabaseGetter(() => db)
  const nextPodRootUri = db ? filesResourceCollection.resolveCurrentPodRootUri(db) : null
  if (lastInitializedPodRootUri && nextPodRootUri !== lastInitializedPodRootUri) {
    filesListingPersistence.clear(lastInitializedPodRootUri)
  }
  lastInitializedPodRootUri = nextPodRootUri
}

export const filesOps = createFilesSubscriptionCollection({
  getDb,
  filesResourceCacheInvalidationCollection,
})
