import { createElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatRow } from '@undefineds.co/models'
import type { HostSessionCatalogEntry } from '../../data/host-session-api'

const mockSessionState = {
  webId: 'https://alice.example/profile/card#me',
  fetch: vi.fn(),
}

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({
    session: {
      info: { webId: mockSessionState.webId },
      fetch: (...args: unknown[]) => mockSessionState.fetch(...args),
    },
  }),
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({ db: null }),
}))

import {
  HOST_SESSIONS_CATALOG_CACHE_KEY,
  HOST_SESSIONS_HARNESS_CACHE_KEY,
  buildHostHarnessCatalogChats,
  buildHostHarnessCatalogThreads,
  clearHostSessionsCatalogCache,
  derivePodBaseUrlFromWebId,
  findHostHarnessCatalogThread,
  isCatalogOnlyHostHarnessChat,
  readHostSessionsCatalogCache,
  readHostSessionsHarnessSnapshot,
  useHostSessionsCatalog,
  writeHostSessionsCatalogCache,
  writeHostSessionsHarnessCache,
} from './host-harness-catalog'

function makeSession(overrides: Partial<HostSessionCatalogEntry> = {}): HostSessionCatalogEntry {
  return {
    sessionKey: 'codex:dev-1:s1',
    harnessId: 'codex',
    harnessName: 'Codex',
    nativeSessionId: 's1',
    title: 'Fix sync bug',
    deviceId: 'dev-1',
    status: 'completed',
    sessionStatus: 'completed',
    resumable: true,
    updatedAt: '2026-12-30T05:00:00.000Z',
    lastMessagePreview: 'Done fixing',
    deviceOnline: true,
    ...overrides,
  }
}

describe('host-harness-catalog', () => {
  beforeEach(() => {
    window.localStorage.clear()
    clearHostSessionsCatalogCache()
    mockSessionState.webId = 'https://alice.example/profile/card#me'
    mockSessionState.fetch.mockReset()
  })

  it('derives Pod base URL for standard WebIDs and returns null for non-standard WebIDs', () => {
    expect(derivePodBaseUrlFromWebId('https://id.undefineds.cn/alice/profile/card#me')).toBe('https://id.undefineds.cn/alice')
    expect(derivePodBaseUrlFromWebId('https://alice.example/profile/card#me')).toBe('https://alice.example')
    expect(derivePodBaseUrlFromWebId('https://alice.example/pod/profile#me')).toBe('https://alice.example/pod')
    expect(derivePodBaseUrlFromWebId('https://alice.example/users/alice#me')).toBeNull()
    expect(derivePodBaseUrlFromWebId('not-a-url')).toBeNull()
  })

  it('persists and expires catalog entries scoped by WebID', () => {
    const webId = 'https://alice.example/profile/card#me'
    const other = 'https://bob.example/profile/card#me'
    writeHostSessionsCatalogCache(webId, [makeSession()], 1_000)

    expect(readHostSessionsCatalogCache(webId, 2_000)).toHaveLength(1)
    expect(readHostSessionsCatalogCache(other, 2_000)).toBeNull()
    expect(readHostSessionsCatalogCache(webId, 1_000 + 8 * 24 * 60 * 60 * 1000)).toBeNull()
  })

  it('groups catalog entries dynamically by harnessId and skips existing Pod chats with matching harnessId', () => {
    const existingPodChats = [{
      id: 'hch_custom/index.ttl#this',
      title: 'Custom Harness',
      status: 'active',
      metadata: { protocols: { hostHarness: { source: 'host-harness', harnessId: 'custom-tool' } } },
    }] as unknown as ChatRow[]

    const synthesized = buildHostHarnessCatalogChats([
      makeSession({ sessionKey: 'c1', harnessId: 'codex', harnessName: 'Codex', updatedAt: '2026-12-30T04:00:00.000Z', deviceOnline: false }),
      makeSession({ sessionKey: 'c2', harnessId: 'codex', harnessName: 'Codex', updatedAt: '2026-12-30T06:00:00.000Z', lastMessagePreview: 'Latest preview', deviceOnline: true }),
      makeSession({ sessionKey: 'x1', harnessId: 'custom-tool', harnessName: 'Custom Tool' }),
      makeSession({ sessionKey: 'a1', harnessId: 'new-agent', harnessName: 'New Agent' }),
    ], existingPodChats)

    expect(synthesized).toHaveLength(2)
    const codex = synthesized.find((row) => row.id === 'host-harness:codex')!
    expect(codex.title).toBe('Codex')
    expect(codex.lastMessagePreview).toBe('Latest preview')
    expect(isCatalogOnlyHostHarnessChat(codex)).toBe(true)
    expect((codex.metadata as { sessionCount: number; deviceOnline: boolean }).sessionCount).toBe(2)
    expect((codex.metadata as { sessionCount: number; deviceOnline: boolean }).deviceOnline).toBe(true)

    const newAgent = synthesized.find((row) => row.id === 'host-harness:new-agent')!
    expect(newAgent.title).toBe('New Agent')
    expect(isCatalogOnlyHostHarnessChat(newAgent)).toBe(true)
    expect(isCatalogOnlyHostHarnessChat(existingPodChats[0])).toBe(false)
    // Never infer from ID string alone.
    expect(isCatalogOnlyHostHarnessChat({ id: 'host-harness:fake', metadata: {} })).toBe(false)
  })

  it('builds and resolves catalog threads cleanly without Pod rows', () => {
    const entries = [
      makeSession({ sessionKey: 'codex:dev-1:s1', harnessId: 'codex', title: 'S1' }),
      makeSession({ sessionKey: 'ag:dev-1:s2', harnessId: 'antigravity', harnessName: 'Antigravity', title: 'S2' }),
    ]
    const codexThreads = buildHostHarnessCatalogThreads(entries, 'codex', 'host-harness:codex')
    expect(codexThreads).toHaveLength(1)
    expect(codexThreads[0].id).toBe('codex:dev-1:s1')

    const found = findHostHarnessCatalogThread(
      entries,
      'host-harness:codex',
      'codex:dev-1:s1',
      { metadata: { harnessId: 'codex', catalogOnly: true } },
    )
    expect(found?.id).toBe('codex:dev-1:s1')
    expect(findHostHarnessCatalogThread(entries, 'host-harness:codex', 'ag:dev-1:s2', { metadata: { harnessId: 'codex' } })).toBeNull()
  })

  it('requests per-harness catalog with limit=200 and caches independently of the global snapshot', async () => {
    const webId = 'https://alice.example/profile/card#me'
    const now = Date.now()
    const globalEntry = makeSession({
      sessionKey: 'ag:dev-1:global-1',
      harnessId: 'antigravity',
      harnessName: 'Antigravity',
      nativeSessionId: 'global-1',
      title: 'Global Slice Entry',
    })
    const otherHarnessEntry = makeSession({
      sessionKey: 'codex:dev-1:c1',
      harnessId: 'codex',
      harnessName: 'Codex',
      nativeSessionId: 'c1',
      title: 'Codex Entry',
    })
    // Seed a very fresh global cache; per-harness query must STILL hit the network.
    writeHostSessionsCatalogCache(webId, [globalEntry, otherHarnessEntry], now)

    const fetchedEntries = [
      globalEntry,
      makeSession({
        sessionKey: 'ag:dev-1:deep-2',
        harnessId: 'antigravity',
        harnessName: 'Antigravity',
        nativeSessionId: 'deep-2',
        title: 'Deep Harness Entry',
      }),
    ]
    mockSessionState.fetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      expect(url).toContain('/api/host-sessions?')
      const parsed = new URL(url)
      expect(parsed.searchParams.get('harness')).toBe('antigravity')
      expect(parsed.searchParams.get('limit')).toBe('200')
      return new Response(JSON.stringify({ sessions: fetchedEntries }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      createElement(QueryClientProvider, { client: queryClient }, children)
    )

    const { result } = renderHook(
      () => useHostSessionsCatalog({ harness: 'Antigravity', enabled: true }),
      { wrapper },
    )

    // Initial render falls back to filtered global snapshot for display only.
    expect(result.current.entries.map((e) => e.sessionKey)).toEqual(['ag:dev-1:global-1'])

    await waitFor(() => {
      expect(result.current.entries.map((e) => e.sessionKey)).toEqual([
        'ag:dev-1:global-1',
        'ag:dev-1:deep-2',
      ])
    })

    expect(mockSessionState.fetch).toHaveBeenCalledTimes(1)
    // Per-harness cache is written independently without overwriting the global snapshot.
    expect(readHostSessionsHarnessSnapshot(webId, 'antigravity')?.entries.map((e) => e.sessionKey)).toEqual([
      'ag:dev-1:global-1',
      'ag:dev-1:deep-2',
    ])
    expect(readHostSessionsCatalogCache(webId)?.map((e) => e.sessionKey)).toEqual([
      'ag:dev-1:global-1',
      'codex:dev-1:c1',
    ])
  })

  it('clears both global and per-harness caches when clearHostSessionsCatalogCache is called', () => {
    const alice = 'https://alice.example/profile/card#me'
    const bob = 'https://bob.example/profile/card#me'
    const now = Date.now()

    writeHostSessionsCatalogCache(alice, [makeSession({ sessionKey: 'a-global' })], now)
    writeHostSessionsCatalogCache(bob, [makeSession({ sessionKey: 'b-global' })], now)
    writeHostSessionsHarnessCache(alice, 'antigravity', [makeSession({ sessionKey: 'a-ag', harnessId: 'antigravity' })], now)
    writeHostSessionsHarnessCache(alice, 'codex', [makeSession({ sessionKey: 'a-cx', harnessId: 'codex' })], now)
    writeHostSessionsHarnessCache(bob, 'antigravity', [makeSession({ sessionKey: 'b-ag', harnessId: 'antigravity' })], now)

    clearHostSessionsCatalogCache(alice)

    expect(readHostSessionsCatalogCache(alice)).toBeNull()
    expect(readHostSessionsHarnessSnapshot(alice, 'antigravity')).toBeNull()
    expect(readHostSessionsHarnessSnapshot(alice, 'codex')).toBeNull()
    expect(readHostSessionsCatalogCache(bob)?.map((e) => e.sessionKey)).toEqual(['b-global'])
    expect(readHostSessionsHarnessSnapshot(bob, 'antigravity')?.entries.map((e) => e.sessionKey)).toEqual(['b-ag'])

    clearHostSessionsCatalogCache()
    expect(window.localStorage.getItem(HOST_SESSIONS_CATALOG_CACHE_KEY)).toBeNull()
    expect(window.localStorage.getItem(HOST_SESSIONS_HARNESS_CACHE_KEY)).toBeNull()
  })
})
