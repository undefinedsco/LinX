import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ db: {} as object | null, subscribe: vi.fn(), invalidate: vi.fn() }))
vi.mock('@/providers/solid-database-provider', () => ({ useSolidDatabase: () => ({ db: mocks.db }) }))
vi.mock('@/providers/query-provider', () => ({ queryClient: { invalidateQueries: mocks.invalidate, getQueryCache: () => ({ findAll: () => [{ queryHash: 'approvals', queryKey: ['inbox', 'approvals'], state: { fetchStatus: 'idle' } }] }) } }))
vi.mock('./collections', () => ({
  isInboxDatabaseCurrent: (db: unknown) => db === mocks.db,
  approvalCollection: { subscribeToPod: mocks.subscribe },
  inputRequestCollection: { subscribeToPod: mocks.subscribe },
}))
vi.mock('./query-state', () => ({ inboxReadQueryFilter: {}, useInboxReadState: () => ({ isRefreshing: false }) }))
import { useInboxVisibility } from './use-inbox-visibility'

beforeEach(() => { vi.clearAllMocks(); mocks.db = {} })
it('releases late subscriptions on account change and unmount', async () => {
  const oldDb = mocks.db
  const resolutions: Array<(release: () => void) => void> = []
  mocks.subscribe.mockImplementation(() => new Promise(resolve => resolutions.push(resolve)))
  const view = renderHook(() => useInboxVisibility())
  await act(async () => {})
  mocks.db = {}
  view.rerender()
  await act(async () => {})
  expect(mocks.subscribe.mock.calls.map(call => call[0])).toEqual([oldDb, oldDb, mocks.db, mocks.db])
  const releases = resolutions.map(() => Object.assign(vi.fn(), { ready: Promise.resolve(true), retry: vi.fn(async () => true) }))
  await act(async () => { resolutions.forEach((resolve, i) => resolve(releases[i])) })
  expect(releases[0]).toHaveBeenCalledOnce()
  expect(releases[1]).toHaveBeenCalledOnce()
  expect(releases[2]).not.toHaveBeenCalled()
  view.unmount()
  expect(releases[2]).toHaveBeenCalledOnce()
  expect(releases[3]).toHaveBeenCalledOnce()
})
it('does not acquire or explicitly fetch while the database is absent', async () => {
  mocks.db = null
  const view = renderHook(() => useInboxVisibility())
  await act(async () => { view.result.current.onRefresh() })
  expect(mocks.subscribe).not.toHaveBeenCalled()
  expect(mocks.invalidate).not.toHaveBeenCalled()
  view.unmount()
})
it('keeps explicit refresh usable when subscriptions cannot connect', async () => {
  mocks.subscribe.mockRejectedValue(new Error('synthetic subscription unavailable'))
  const view = renderHook(() => useInboxVisibility())
  await act(async () => {})
  mocks.invalidate.mockClear()
  await act(async () => view.result.current.onRefresh())
  expect(mocks.invalidate).toHaveBeenCalledOnce()
  view.unmount()
})

it('does not acquire channels for an unmounted deferred effect', async () => {
  const view = renderHook(() => useInboxVisibility())
  view.unmount()
  await act(async () => {})
  expect(mocks.subscribe).not.toHaveBeenCalled()
})
