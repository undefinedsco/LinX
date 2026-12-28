import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContactRow } from '@undefineds.co/models'

const mocks = vi.hoisted(() => {
  const findByIri = vi.fn()
  return {
    findByIri,
    db: { findByIri },
    updateContact: vi.fn(),
    getLastSyncedText: vi.fn(() => '刚刚'),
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

vi.mock('../../data/collections', () => ({
  contactOps: {
    updateContact: (...args: unknown[]) => mocks.updateContact(...args),
    getLastSyncedText: () => mocks.getLastSyncedText(),
  },
}))

import { useContactProfileSyncController } from './useContactProfileSyncController'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const CONTACT_A: ContactRow = {
  id: 'contact-antigravity',
  name: 'Antigravity',
  avatarUrl: 'https://pod.example/avatars/antigravity.png',
  about: 'https://pod.example/agents/antigravity#it',
  contactType: 'agent',
} as ContactRow

const CONTACT_B: ContactRow = {
  id: 'contact-claude',
  name: 'Claude Code',
  avatarUrl: 'https://pod.example/avatars/claude.png',
  about: 'https://pod.example/agents/claude#it',
  contactType: 'agent',
} as ContactRow

describe('useContactProfileSyncController', () => {
  beforeEach(() => {
    mocks.findByIri.mockReset()
    mocks.updateContact.mockReset()
    mocks.updateContact.mockResolvedValue(undefined)
  })

  it('never overwrites Contact B when Contact A response resolves late', async () => {
    const deferredA = createDeferred<{ name: string; avatarUrl: string }>()
    const deferredB = createDeferred<{ name: string; avatarUrl: string }>()
    mocks.findByIri.mockImplementation((_resource, iri: string) => {
      if (iri === CONTACT_A.about) return deferredA.promise
      if (iri === CONTACT_B.about) return deferredB.promise
      return Promise.resolve(null)
    })

    const { result, rerender } = renderHook(
      ({ contact }) => useContactProfileSyncController(contact),
      { initialProps: { contact: CONTACT_A } },
    )

    // Switch rapidly from Antigravity to Claude Code while Antigravity is still pending
    rerender({ contact: CONTACT_B })
    expect(result.current.sourceData).toBeNull()

    // Antigravity resolves late
    await act(async () => {
      deferredA.resolve({
        name: 'Antigravity',
        avatarUrl: 'https://pod.example/avatars/antigravity.png',
      })
      await deferredA.promise
    })

    expect(mocks.updateContact).not.toHaveBeenCalled()
    expect(result.current.sourceData).toBeNull()

    // Claude Code resolves with its own updated name
    await act(async () => {
      deferredB.resolve({
        name: 'Claude Code v2',
        avatarUrl: 'https://pod.example/avatars/claude.png',
      })
      await deferredB.promise
    })

    await waitFor(() => expect(result.current.sourceData).toEqual({
      name: 'Claude Code v2',
      avatarUrl: 'https://pod.example/avatars/claude.png',
    }))
    expect(mocks.updateContact).toHaveBeenCalledTimes(1)
    expect(mocks.updateContact).toHaveBeenCalledWith(
      CONTACT_B.id,
      expect.objectContaining({
        name: 'Claude Code v2',
        avatarUrl: CONTACT_B.avatarUrl,
      }),
    )
  })

  it('skips updateContact when name and avatarUrl have not changed', async () => {
    mocks.findByIri.mockResolvedValue({
      name: CONTACT_B.name,
      avatarUrl: CONTACT_B.avatarUrl,
    })

    const { result } = renderHook(() => useContactProfileSyncController(CONTACT_B))

    await waitFor(() => expect(result.current.isSyncing).toBe(false))
    expect(result.current.sourceData).toEqual({
      name: CONTACT_B.name,
      avatarUrl: CONTACT_B.avatarUrl,
    })
    expect(mocks.updateContact).not.toHaveBeenCalled()
  })

  it('calls updateContact when avatar changes via avatar field', async () => {
    mocks.findByIri.mockResolvedValue({
      name: CONTACT_B.name,
      avatar: 'https://pod.example/avatars/claude-new.png',
    })

    renderHook(() => useContactProfileSyncController(CONTACT_B))

    await waitFor(() => expect(mocks.updateContact).toHaveBeenCalledTimes(1))
    expect(mocks.updateContact).toHaveBeenCalledWith(
      CONTACT_B.id,
      expect.objectContaining({
        name: CONTACT_B.name,
        avatarUrl: 'https://pod.example/avatars/claude-new.png',
      }),
    )
  })
})
