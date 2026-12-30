import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkerAction } from '@undefineds.co/models'
import { queryClient } from '@/providers/query-provider'

const OWNER = 'https://alice.example/profile/card#me'
const REPO_IRI = 'https://alice.example/.data/repositories/repo-aaa.ttl'

const mocks = vi.hoisted(() => ({
  repositories: [] as Array<Record<string, unknown>>,
  grants: [] as Array<Record<string, unknown>>,
  grantState: new Map<string, Record<string, unknown>>(),
  createRepositoryGrant: vi.fn(),
  revokeGrant: vi.fn(),
  grantWindow: { hasNextPage: false, loadNextPage: vi.fn() },
  repositoryWindow: { hasNextPage: false, loadNextPage: vi.fn() },
}))

vi.mock('@tanstack/react-db', () => ({ useLiveQuery: () => ({ data: mocks.repositories }) }))
vi.mock('@/providers/solid-session-context', () => ({ useSession: () => ({ session: { info: { webId: OWNER } } }) }))
vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({
    db: { resolveRowIri: (_resource: unknown, row: { id: string }) => `https://alice.example/.data/repositories/${row.id}.ttl` },
  }),
}))
vi.mock('./auto-judge', () => ({ useGrantRows: () => ({ data: mocks.grants, all: mocks.grants, isLoading: false }) }))
vi.mock('./collections', () => ({
  grantCollection: { get state() { return mocks.grantState }, get window() { return mocks.grantWindow } },
  repositoryCollection: { get window() { return mocks.repositoryWindow } },
  inboxOps: {
    createRepositoryGrant: (...args: unknown[]) => mocks.createRepositoryGrant(...args),
    revokeGrant: (...args: unknown[]) => mocks.revokeGrant(...args),
  },
}))

import { useRepositoryGrants, useRepositoryGrantToggle, type RepositoryGrantItem } from './repository-grants'

const allowRow = (id: string, extra: Record<string, unknown> = {}) => ({
  id, target: REPO_IRI, action: WorkerAction.READ, effect: 'allow', decisionBy: OWNER, decisionRole: 'human', riskCeiling: 'low', revokedAt: null, ...extra,
})
const setGrants = (rows: Array<Record<string, unknown>>) => {
  mocks.grants = rows
  mocks.grantState = new Map(rows.map((row) => [String(row.id), row]))
}
const answer = (name: string) => { queryClient.setQueryData(['inbox', name], []) }

beforeEach(() => {
  mocks.repositories = [{ id: 'repo-aaa', title: 'xpod', defaultBranch: 'main' }]
  setGrants([])
  mocks.grantWindow.hasNextPage = false
  mocks.repositoryWindow.hasNextPage = false
  mocks.createRepositoryGrant.mockReset().mockResolvedValue({})
  mocks.revokeGrant.mockReset().mockResolvedValue(undefined)
  answer('grants')
  answer('repositories')
})
afterEach(() => { cleanup(); queryClient.clear() })

describe('useRepositoryGrants', () => {
  it('lists repositories with the Pod answer for each operation', async () => {
    setGrants([allowRow('g1')])
    const view = renderHook(() => useRepositoryGrants())
    await waitFor(() => expect(view.result.current.status).toBe('ready'))
    const [item] = view.result.current.items
    expect(item).toMatchObject({ id: 'repo-aaa', title: 'xpod', iri: REPO_IRI, defaultBranch: 'main' })
    expect(item.operations.map(({ operation, state }) => [operation.key, state.status])).toEqual([['read', 'allowed'], ['edit', 'off'], ['test', 'off']])
  })

  it('is an empty list only when the read succeeded', async () => {
    mocks.repositories = []
    const view = renderHook(() => useRepositoryGrants())
    await waitFor(() => expect(view.result.current.status).toBe('ready'))
    expect(view.result.current.items).toEqual([])
  })

  it.each(['grants', 'repositories'])('reports a failed %s read as an error, never as no grants', async (name) => {
    queryClient.clear()
    answer(name === 'grants' ? 'repositories' : 'grants')
    await queryClient.fetchQuery({ queryKey: ['inbox', name], retry: false, queryFn: () => Promise.reject(new Error('read failed')) }).catch(() => {})
    const view = renderHook(() => useRepositoryGrants())
    await waitFor(() => expect(view.result.current.status).toBe('error'))
    expect(view.result.current.items).toEqual([])
  })

  it('waits while a read has not answered', () => {
    queryClient.clear()
    const view = renderHook(() => useRepositoryGrants())
    expect(view.result.current.status).toBe('loading')
  })

  it('reads on to the next pages so an older deny is not missed', async () => {
    mocks.grantWindow.hasNextPage = true
    mocks.grantWindow.loadNextPage.mockImplementation(async () => {
      mocks.grantWindow.hasNextPage = false
      return []
    })
    const view = renderHook(() => useRepositoryGrants())
    await waitFor(() => expect(view.result.current.status).toBe('ready'))
    expect(mocks.grantWindow.loadNextPage).toHaveBeenCalledTimes(1)
  })

  it('is an error when more grants exist than can be read', async () => {
    mocks.grantWindow.hasNextPage = true
    mocks.grantWindow.loadNextPage.mockResolvedValue([])
    const view = renderHook(() => useRepositoryGrants())
    await waitFor(() => expect(view.result.current.status).toBe('error'))
  })

  it('shows a denied operation as denied, not allowed', async () => {
    setGrants([allowRow('g1'), allowRow('g2', { effect: 'deny' })])
    const view = renderHook(() => useRepositoryGrants())
    await waitFor(() => expect(view.result.current.status).toBe('ready'))
    expect(view.result.current.items[0].operations[0].state.status).toBe('denied')
  })

  it('shows an assistant-only grant as agent-only', async () => {
    setGrants([allowRow('g1', { context: JSON.stringify({ agent: 'https://alice.example/agents/a#me' }) })])
    const view = renderHook(() => useRepositoryGrants())
    await waitFor(() => expect(view.result.current.status).toBe('ready'))
    expect(view.result.current.items[0].operations[0].state.status).toBe('agent-only')
  })
})

describe('useRepositoryGrantToggle', () => {
  const item = (): RepositoryGrantItem => ({
    id: 'repo-aaa', title: 'xpod', defaultBranch: 'main', iri: REPO_IRI, operations: [],
  })

  it('turning on writes one grant for the repository', async () => {
    const view = renderHook(() => useRepositoryGrantToggle(OWNER))
    await act(async () => { await view.result.current.toggle({ item: item(), operation: 'edit', on: true }) })
    expect(mocks.createRepositoryGrant).toHaveBeenCalledTimes(1)
    expect(mocks.createRepositoryGrant).toHaveBeenCalledWith({ repositoryIri: REPO_IRI, repositoryTitle: 'xpod', operation: 'edit', userWebId: OWNER })
    expect(view.result.current.errors).toEqual({})
    expect(view.result.current.pending).toEqual({})
  })

  it('turning on twice does not add a second grant', async () => {
    setGrants([allowRow('g1')])
    const view = renderHook(() => useRepositoryGrantToggle(OWNER))
    await act(async () => { await view.result.current.toggle({ item: item(), operation: 'read', on: true }) })
    expect(mocks.createRepositoryGrant).not.toHaveBeenCalled()
  })

  it('ignores a second press while the first write is running', async () => {
    let finish: () => void = () => {}
    mocks.createRepositoryGrant.mockReturnValue(new Promise<void>((resolve) => { finish = resolve }))
    const view = renderHook(() => useRepositoryGrantToggle(OWNER))
    let first: Promise<void> = Promise.resolve()
    act(() => { first = view.result.current.toggle({ item: item(), operation: 'test', on: true }) })
    await act(async () => { await view.result.current.toggle({ item: item(), operation: 'test', on: true }) })
    // While pending the switch keeps the position it had (off).
    expect(view.result.current.pending).toEqual({ 'repo-aaa:test': false })
    await act(async () => { finish(); await first })
    expect(mocks.createRepositoryGrant).toHaveBeenCalledTimes(1)
    expect(view.result.current.pending).toEqual({})
  })

  it('turning off revokes every accepted grant and deletes nothing', async () => {
    setGrants([allowRow('g1'), allowRow('g2'), allowRow('g3', { context: '{"agent":"x"}' }), allowRow('g4', { action: WorkerAction.EDIT })])
    const view = renderHook(() => useRepositoryGrantToggle(OWNER))
    await act(async () => { await view.result.current.toggle({ item: item(), operation: 'read', on: false }) })
    expect(mocks.revokeGrant.mock.calls.map(([input]) => input.grant.id)).toEqual(['g1', 'g2'])
    expect(mocks.createRepositoryGrant).not.toHaveBeenCalled()
  })

  it('a failed write is reported and clears the pending position', async () => {
    mocks.createRepositoryGrant.mockRejectedValue(new Error('HTTP 403'))
    const view = renderHook(() => useRepositoryGrantToggle(OWNER))
    await act(async () => { await view.result.current.toggle({ item: item(), operation: 'read', on: true }) })
    expect(view.result.current.errors).toEqual({ 'repo-aaa:read': 'HTTP 403' })
    expect(view.result.current.pending).toEqual({})
  })

  it('a failed revoke is reported too, and the next try clears the message', async () => {
    setGrants([allowRow('g1')])
    mocks.revokeGrant.mockRejectedValueOnce(new Error('offline'))
    const view = renderHook(() => useRepositoryGrantToggle(OWNER))
    await act(async () => { await view.result.current.toggle({ item: item(), operation: 'read', on: false }) })
    expect(view.result.current.errors['repo-aaa:read']).toBe('offline')
    await act(async () => { await view.result.current.toggle({ item: item(), operation: 'read', on: false }) })
    expect(view.result.current.errors).toEqual({})
  })

  it('never writes over a deny', async () => {
    setGrants([allowRow('g2', { effect: 'deny' })])
    const view = renderHook(() => useRepositoryGrantToggle(OWNER))
    await act(async () => { await view.result.current.toggle({ item: item(), operation: 'read', on: true }) })
    expect(mocks.createRepositoryGrant).not.toHaveBeenCalled()
    expect(view.result.current.errors['repo-aaa:read']).toBeTruthy()
  })

  it('does nothing without a login or a resolved repository', async () => {
    const signedOut = renderHook(() => useRepositoryGrantToggle(null))
    await act(async () => { await signedOut.result.current.toggle({ item: item(), operation: 'read', on: true }) })
    const view = renderHook(() => useRepositoryGrantToggle(OWNER))
    await act(async () => { await view.result.current.toggle({ item: { ...item(), iri: null }, operation: 'read', on: true }) })
    expect(mocks.createRepositoryGrant).not.toHaveBeenCalled()
  })
})
