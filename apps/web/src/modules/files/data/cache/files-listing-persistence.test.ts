import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FilesEntry, FilesRootData } from '../../domain/resource/resource-model'
import { createResourceQueryCollection } from '../collections/resource-query-collection'
import { filesResourceQueryKeys } from '../collections/query-keys'
import {
  createFilesListingPersistence,
  FILES_LISTING_CACHE_STORAGE_PREFIX,
} from './files-listing-persistence'

const POD_ROOT = 'https://pod.example/alice/'
const OTHER_POD_ROOT = 'https://pod.example/bob/'

function makeEntry(uri: string, parentUri = POD_ROOT): FilesEntry {
  const isContainer = uri.endsWith('/')
  return {
    id: uri,
    uri,
    name: uri.replace(/\/$/, '').split('/').pop() ?? 'item',
    kind: isContainer ? 'container' : 'resource',
    semanticKind: isContainer ? 'folder' : 'file',
    parentUri,
    mimeType: isContainer ? 'inode/container' : 'text/markdown',
    size: isContainer ? null : 42,
    modifiedAt: null,
  }
}

describe('files-listing-persistence', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('persists and reads root and container listings per pod root', () => {
    const persistence = createFilesListingPersistence()
    const rootData: FilesRootData = {
      podRootUri: POD_ROOT,
      nodes: [{ id: 'all', label: '全部可浏览资源', type: 'all', count: 1 }],
      entries: [makeEntry(`${POD_ROOT}notes/`)],
    }
    const containerEntries = [makeEntry(`${POD_ROOT}notes/a.md`, `${POD_ROOT}notes/`)]

    persistence.writeRoots(POD_ROOT, null, rootData, 1_000)
    persistence.writeContainer(POD_ROOT, `${POD_ROOT}notes/`, containerEntries, 2_000)

    expect(persistence.readRoots(POD_ROOT, null)).toEqual({
      updatedAt: 1_000,
      data: rootData,
    })
    expect(persistence.readContainer(POD_ROOT, `${POD_ROOT}notes/`)).toEqual({
      updatedAt: 2_000,
      entries: containerEntries,
    })
    expect(persistence.readContainer(OTHER_POD_ROOT, `${POD_ROOT}notes/`)).toBeNull()
  })

  it('evicts least-recently-used containers when exceeding container count or byte caps', () => {
    const persistence = createFilesListingPersistence({ maxContainers: 3, maxStorageBytes: 50_000 })

    persistence.writeContainer(POD_ROOT, `${POD_ROOT}c1/`, [makeEntry(`${POD_ROOT}c1/a.md`, `${POD_ROOT}c1/`)], 100)
    persistence.writeContainer(POD_ROOT, `${POD_ROOT}c2/`, [makeEntry(`${POD_ROOT}c2/a.md`, `${POD_ROOT}c2/`)], 200)
    persistence.writeContainer(POD_ROOT, `${POD_ROOT}c3/`, [makeEntry(`${POD_ROOT}c3/a.md`, `${POD_ROOT}c3/`)], 300)
    // Touch c1 so c2 becomes oldest LRU
    expect(persistence.readContainer(POD_ROOT, `${POD_ROOT}c1/`)).not.toBeNull()

    persistence.writeContainer(POD_ROOT, `${POD_ROOT}c4/`, [makeEntry(`${POD_ROOT}c4/a.md`, `${POD_ROOT}c4/`)], 400)

    expect(persistence.readContainer(POD_ROOT, `${POD_ROOT}c2/`)).toBeNull()
    expect(persistence.readContainer(POD_ROOT, `${POD_ROOT}c1/`)).not.toBeNull()
    expect(persistence.readContainer(POD_ROOT, `${POD_ROOT}c3/`)).not.toBeNull()
    expect(persistence.readContainer(POD_ROOT, `${POD_ROOT}c4/`)).not.toBeNull()

    const tightBudget = createFilesListingPersistence({ maxContainers: 50, maxStorageBytes: 600 })
    const bigEntry = makeEntry(`${POD_ROOT}big/${'x'.repeat(250)}.md`, `${POD_ROOT}big/`)
    tightBudget.writeContainer(POD_ROOT, `${POD_ROOT}small/`, [makeEntry(`${POD_ROOT}small/a.md`, `${POD_ROOT}small/`)], 500)
    tightBudget.writeContainer(POD_ROOT, `${POD_ROOT}big/`, [bigEntry], 600)
    const raw = localStorage.getItem(`${FILES_LISTING_CACHE_STORAGE_PREFIX}${POD_ROOT}`)
    expect((raw?.length ?? 0)).toBeLessThanOrEqual(600)
  })

  it('invalidates targeted containers and roots on writes, and clears per pod or globally', () => {
    const persistence = createFilesListingPersistence()
    persistence.writeRoots(POD_ROOT, null, { podRootUri: POD_ROOT, nodes: [], entries: [makeEntry(`${POD_ROOT}a.md`)] }, 100)
    persistence.writeContainer(POD_ROOT, `${POD_ROOT}notes/`, [makeEntry(`${POD_ROOT}notes/a.md`, `${POD_ROOT}notes/`)], 100)
    persistence.writeContainer(POD_ROOT, `${POD_ROOT}docs/`, [makeEntry(`${POD_ROOT}docs/b.md`, `${POD_ROOT}docs/`)], 100)
    persistence.writeContainer(OTHER_POD_ROOT, `${OTHER_POD_ROOT}notes/`, [makeEntry(`${OTHER_POD_ROOT}notes/c.md`, `${OTHER_POD_ROOT}notes/`)], 100)

    persistence.invalidate(POD_ROOT, [`${POD_ROOT}notes/`])
    expect(persistence.readRoots(POD_ROOT, null)).toBeNull()
    expect(persistence.readContainer(POD_ROOT, `${POD_ROOT}notes/`)).toBeNull()
    expect(persistence.readContainer(POD_ROOT, `${POD_ROOT}docs/`)).not.toBeNull()

    persistence.clear(POD_ROOT)
    expect(persistence.readContainer(POD_ROOT, `${POD_ROOT}docs/`)).toBeNull()
    expect(persistence.readContainer(OTHER_POD_ROOT, `${OTHER_POD_ROOT}notes/`)).not.toBeNull()

    persistence.clear()
    expect(persistence.readContainer(OTHER_POD_ROOT, `${OTHER_POD_ROOT}notes/`)).toBeNull()
  })

  it('handles corrupted storage entries safely without throwing', () => {
    localStorage.setItem(`${FILES_LISTING_CACHE_STORAGE_PREFIX}${POD_ROOT}`, '{not-json')
    const persistence = createFilesListingPersistence()
    expect(persistence.readRoots(POD_ROOT, null)).toBeNull()
    expect(persistence.readContainer(POD_ROOT, `${POD_ROOT}notes/`)).toBeNull()
  })

  it('seeds initialData and persists fresh results through createResourceQueryCollection', async () => {
    const persistence = createFilesListingPersistence()
    const freshRoot: FilesRootData = {
      podRootUri: POD_ROOT,
      nodes: [{ id: 'all', label: '全部可浏览资源', type: 'all', count: 1 }],
      entries: [makeEntry(`${POD_ROOT}notes/`)],
    }
    const freshNotes = [makeEntry(`${POD_ROOT}notes/guide.md`, `${POD_ROOT}notes/`)]

    const queryCollection = createResourceQueryCollection({
      listingPersistence: persistence,
      filesResourceQueryKeys,
      filesResourceCollection: {
        resolveCurrentPodRootUri: () => POD_ROOT,
        buildRoots: vi.fn(async () => freshRoot),
        listChildTreeNodes: vi.fn(async () => []),
        listContainerEntries: vi.fn(async () => freshNotes),
        listEntries: vi.fn(async () => []),
        listAllEntries: vi.fn(async () => []),
        readDetail: vi.fn(),
        readRawText: vi.fn(),
        readBlob: vi.fn(),
      },
    })

    const db = {} as never
    const firstRoots = queryCollection.roots({ workspaceUri: null, db })
    expect(firstRoots.initialData).toBeUndefined()
    await firstRoots.queryFn()

    const secondRoots = queryCollection.roots({ workspaceUri: null, db })
    expect(secondRoots.initialData).toEqual(freshRoot)
    expect(typeof secondRoots.initialDataUpdatedAt).toBe('number')

    const firstContainer = queryCollection.containerEntries({ containerUri: `${POD_ROOT}notes/`, db })
    expect(firstContainer.initialData).toBeUndefined()
    await firstContainer.queryFn()

    const secondContainer = queryCollection.containerEntries({ containerUri: `${POD_ROOT}notes/`, db })
    expect(secondContainer.initialData).toEqual(freshNotes)
    expect(typeof secondContainer.initialDataUpdatedAt).toBe('number')
  })
})
