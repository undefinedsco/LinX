import { createElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  readSharedWithMe: vi.fn(),
  authFetch: vi.fn(),
  contacts: [
    {
      id: 'contact-1',
      name: 'Alice',
      about: 'https://alice.example/profile/card#me',
    },
  ],
}))

vi.mock('@tanstack/react-db', () => ({
  useLiveQuery: () => ({ data: mocks.contacts }),
}))

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({
    session: {
      info: {
        webId: 'https://me.example/profile/card#me',
      },
    },
  }),
}))

vi.mock('../../data/collections', () => ({
  contactCollection: {},
  contactOps: {
    getAuthFetch: () => mocks.authFetch,
  },
}))

vi.mock('../../data/shared-with-me', () => ({
  readSharedWithMe: (...args: unknown[]) => mocks.readSharedWithMe(...args),
}))

import { useSharedWithMe } from './useSharedWithMe'

describe('useSharedWithMe', () => {
  beforeEach(() => {
    mocks.readSharedWithMe.mockReset()
    mocks.readSharedWithMe.mockResolvedValue([
      {
        ownerWebId: 'https://alice.example/profile/card#me',
        ownerName: 'Alice',
        uri: 'https://alice.example/shared/doc.md',
        name: 'doc.md',
        kind: 'resource',
      },
    ])
  })

  it('does not fetch shared spaces when enabled is false', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      createElement(QueryClientProvider, { client: queryClient }, children)
    )

    const { result } = renderHook(() => useSharedWithMe({ enabled: false }), { wrapper })

    expect(result.current.items).toEqual([])
    expect(result.current.isLoading).toBe(false)
    expect(mocks.readSharedWithMe).not.toHaveBeenCalled()
  })

  it('fetches shared spaces by default when contacts exist', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      createElement(QueryClientProvider, { client: queryClient }, children)
    )

    const { result } = renderHook(() => useSharedWithMe(), { wrapper })

    await waitFor(() => expect(result.current.items).toHaveLength(1))
    expect(mocks.readSharedWithMe).toHaveBeenCalledTimes(1)
    expect(result.current.items[0]?.uri).toBe('https://alice.example/shared/doc.md')
  })
})
