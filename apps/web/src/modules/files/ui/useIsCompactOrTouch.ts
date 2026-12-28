import { useMediaQuery } from '@/lib/use-media-query'

export const COMPACT_VIEWPORT_QUERY = '(max-width: 699px)'
export const COARSE_POINTER_QUERY = '(pointer: coarse)'

export function useIsCompactOrTouch(): boolean {
  const isCompact = useMediaQuery(COMPACT_VIEWPORT_QUERY)
  const isCoarsePointer = useMediaQuery(COARSE_POINTER_QUERY)
  return isCompact || isCoarsePointer
}
