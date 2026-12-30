import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'

export interface CompactMoreMenuExtrasEntry {
  content: ReactNode
  active?: boolean
}

interface CompactMoreMenuExtrasContextValue {
  hasProvider: true
  extras: CompactMoreMenuExtrasEntry | null
  register: (id: symbol, entry: CompactMoreMenuExtrasEntry | null) => void
}

const CompactMoreMenuExtrasContext = createContext<CompactMoreMenuExtrasContextValue | null>(null)

/**
 * Allows the active `ListPaneShell` on compact/mobile viewports to merge its
 * pane-specific actions (sort, filter, browse-folder) into the single existing
 * `CompactMoreMenu` (⋯) so two ⋯ buttons never appear side-by-side.
 */
export function CompactMoreMenuExtrasProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Array<[symbol, CompactMoreMenuExtrasEntry]>>([])

  const register = useCallback((id: symbol, entry: CompactMoreMenuExtrasEntry | null) => {
    setEntries((current) => {
      const without = current.filter(([key]) => key !== id)
      return entry ? [...without, [id, entry]] : without
    })
  }, [])

  const extras = entries.length > 0 ? entries[entries.length - 1][1] : null

  const value = useMemo<CompactMoreMenuExtrasContextValue>(
    () => ({ hasProvider: true, extras, register }),
    [extras, register],
  )

  return (
    <CompactMoreMenuExtrasContext.Provider value={value}>
      {children}
    </CompactMoreMenuExtrasContext.Provider>
  )
}

export function useCompactMoreMenuExtras(): {
  hasProvider: boolean
  extras: CompactMoreMenuExtrasEntry | null
} {
  const ctx = useContext(CompactMoreMenuExtrasContext)
  return {
    hasProvider: Boolean(ctx?.hasProvider),
    extras: ctx?.extras ?? null,
  }
}

export function useRegisterCompactMoreMenuExtras(
  enabled: boolean,
  entry: CompactMoreMenuExtrasEntry | null,
): boolean {
  const ctx = useContext(CompactMoreMenuExtrasContext)
  const register = ctx?.register

  useEffect(() => {
    if (!register || !enabled || !entry) return undefined
    const id = Symbol('list-pane-more-extras')
    register(id, entry)
    return () => {
      register(id, null)
    }
  }, [enabled, entry, register])

  return Boolean(ctx?.hasProvider)
}
