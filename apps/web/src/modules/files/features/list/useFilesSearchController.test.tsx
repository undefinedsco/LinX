import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockUseSharedWithMe = vi.fn()

vi.mock('../../data/queries', () => ({
  useSharedWithMe: (...args: unknown[]) => mockUseSharedWithMe(...args),
}))

import { useFilesSearchController } from './useFilesSearchController'

describe('useFilesSearchController', () => {
  beforeEach(() => {
    mockUseSharedWithMe.mockReset()
    mockUseSharedWithMe.mockReturnValue({ items: [], isLoading: false })
  })

  it('gates useSharedWithMe behind active search AND includeShared', () => {
    const { result, rerender } = renderHook(
      ({ searchText }: { searchText: string }) => useFilesSearchController({
        rows: [],
        searchText,
        currentFolderUri: null,
      }),
      { initialProps: { searchText: '' } },
    )

    expect(mockUseSharedWithMe).toHaveBeenLastCalledWith({ enabled: false })

    rerender({ searchText: 'notes' })
    expect(mockUseSharedWithMe).toHaveBeenLastCalledWith({ enabled: false })

    act(() => {
      result.current.setIncludeShared(true)
    })
    expect(mockUseSharedWithMe).toHaveBeenLastCalledWith({ enabled: true })

    rerender({ searchText: '   ' })
    expect(mockUseSharedWithMe).toHaveBeenLastCalledWith({ enabled: false })
  })
})
