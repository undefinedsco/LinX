import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const findByIri = vi.fn()
  return {
    findByIri,
    db: { findByIri },
  }
})

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({
    db: mocks.db,
    status: 'ready',
    error: null,
    scopeKey: 'test',
    retry: vi.fn(),
  }),
}))

import { useEntity } from './use-entity'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const mockResource = { name: 'agent' } as any
const IRI_A = 'https://pod.example/agents/antigravity#it'
const IRI_B = 'https://pod.example/agents/claude-code#it'

describe('useEntity stale response protection', () => {
  beforeEach(() => {
    mocks.findByIri.mockReset()
  })

  it('ignores stale responses and clears previous data immediately when iri changes', async () => {
    const deferredA = createDeferred<{ name: string }>()
    const deferredB = createDeferred<{ name: string }>()
    mocks.findByIri.mockImplementation((_resource, iri: string) => {
      if (iri === IRI_A) return deferredA.promise
      if (iri === IRI_B) return deferredB.promise
      return Promise.resolve(null)
    })

    const onUpdateA = vi.fn()
    const onUpdateB = vi.fn()

    const { result, rerender } = renderHook(
      ({ iri, onUpdate }) => useEntity(mockResource, iri, { onUpdate }),
      {
        initialProps: { iri: IRI_A, onUpdate: onUpdateA },
      },
    )

    expect(mocks.findByIri).toHaveBeenCalledWith(mockResource, IRI_A)
    expect(result.current.isLoading).toBe(true)

    // Switch rapidly to Contact B while Contact A is still in flight
    rerender({ iri: IRI_B, onUpdate: onUpdateB })

    expect(mocks.findByIri).toHaveBeenCalledWith(mockResource, IRI_B)
    expect(result.current.data).toBeNull()
    expect(result.current.isLoading).toBe(true)

    // Resolve stale Contact A first — must NOT leak into Contact B state or callback
    await act(async () => {
      deferredA.resolve({ name: 'Antigravity' })
      await deferredA.promise
    })

    expect(onUpdateA).not.toHaveBeenCalled()
    expect(onUpdateB).not.toHaveBeenCalled()
    expect(result.current.data).toBeNull()
    expect(result.current.isLoading).toBe(true)

    // Resolve active Contact B — only Contact B's data applies with its IRI
    await act(async () => {
      deferredB.resolve({ name: 'Claude Code' })
      await deferredB.promise
    })

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.data).toEqual({ name: 'Claude Code' })
    expect(onUpdateB).toHaveBeenCalledTimes(1)
    expect(onUpdateB).toHaveBeenCalledWith({ name: 'Claude Code' }, IRI_B)
  })

  it('clears already-loaded data immediately when switching to a new iri', async () => {
    const deferredB = createDeferred<{ name: string }>()
    mocks.findByIri.mockImplementation((_resource, iri: string) => {
      if (iri === IRI_A) return Promise.resolve({ name: 'Antigravity' })
      return deferredB.promise
    })

    const onUpdate = vi.fn()
    const { result, rerender } = renderHook(
      ({ iri }) => useEntity(mockResource, iri, { onUpdate }),
      { initialProps: { iri: IRI_A } },
    )

    await waitFor(() => expect(result.current.data).toEqual({ name: 'Antigravity' }))

    rerender({ iri: IRI_B })
    expect(result.current.data).toBeNull()
    expect(result.current.error).toBeNull()

    await act(async () => {
      deferredB.resolve({ name: 'Claude Code' })
      await deferredB.promise
    })

    await waitFor(() => expect(result.current.data).toEqual({ name: 'Claude Code' }))
  })

  it('ignores stale responses after unmount', async () => {
    const deferred = createDeferred<{ name: string }>()
    mocks.findByIri.mockReturnValue(deferred.promise)

    const onUpdate = vi.fn()
    const onError = vi.fn()
    const { unmount } = renderHook(() => useEntity(mockResource, IRI_A, { onUpdate, onError }))

    unmount()

    await act(async () => {
      deferred.resolve({ name: 'Antigravity' })
      await deferred.promise
    })

    expect(onUpdate).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })

  it('ignores stale errors after switching iri or unmounting', async () => {
    const deferredA = createDeferred<{ name: string }>()
    const deferredB = createDeferred<{ name: string }>()
    mocks.findByIri.mockImplementation((_resource, iri: string) => {
      if (iri === IRI_A) return deferredA.promise
      return deferredB.promise
    })

    const onError = vi.fn()
    const { result, rerender } = renderHook(
      ({ iri }) => useEntity(mockResource, iri, { onError }),
      { initialProps: { iri: IRI_A } },
    )

    rerender({ iri: IRI_B })

    await act(async () => {
      deferredA.reject(new Error('stale failure'))
      try {
        await deferredA.promise
      } catch {
        // expected rejection
      }
    })

    expect(onError).not.toHaveBeenCalled()
    expect(result.current.error).toBeNull()
    expect(result.current.isLoading).toBe(true)

    await act(async () => {
      deferredB.resolve({ name: 'Claude Code' })
      await deferredB.promise
    })

    await waitFor(() => expect(result.current.data).toEqual({ name: 'Claude Code' }))
  })

  it('ignores an older request when switching A -> B -> A rapidly', async () => {
    const firstA = createDeferred<{ name: string }>()
    const reqB = createDeferred<{ name: string }>()
    const secondA = createDeferred<{ name: string }>()
    let aCalls = 0
    mocks.findByIri.mockImplementation((_resource, iri: string) => {
      if (iri === IRI_A) {
        aCalls += 1
        return aCalls === 1 ? firstA.promise : secondA.promise
      }
      return reqB.promise
    })

    const onUpdate = vi.fn()
    const { result, rerender } = renderHook(
      ({ iri }) => useEntity(mockResource, iri, { onUpdate }),
      { initialProps: { iri: IRI_A } },
    )

    rerender({ iri: IRI_B })
    rerender({ iri: IRI_A })

    await act(async () => {
      firstA.resolve({ name: 'Stale Antigravity' })
      await firstA.promise
    })

    expect(onUpdate).not.toHaveBeenCalled()
    expect(result.current.data).toBeNull()

    await act(async () => {
      secondA.resolve({ name: 'Fresh Antigravity' })
      await secondA.promise
    })

    await waitFor(() => expect(result.current.data).toEqual({ name: 'Fresh Antigravity' }))
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith({ name: 'Fresh Antigravity' }, IRI_A)
  })
})
