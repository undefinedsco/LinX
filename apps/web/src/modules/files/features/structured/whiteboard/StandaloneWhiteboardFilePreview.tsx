import { useMemo } from 'react'

import type { StructuredTableProjection } from '../../../domain/structured/structured-table'
import { projectStructuredWhiteboardViewModel } from '../structured-whiteboard-view-model'
import { LinxWhiteboardCanvas } from './LinxWhiteboardCanvas'
import { useWhiteboardCanvasState } from './useWhiteboardCanvasState'

const EMPTY_LEGACY = { selectedSubjects: [] as string[] }
const EMPTY_CARDS = [] as const

const EMPTY_PROJECTION: StructuredTableProjection = {
  kind: 'empty',
  rows: [],
  columns: [],
  sourceUri: '',
  mimeType: 'application/json',
  tripleCount: 0,
  warnings: [],
} as unknown as StructuredTableProjection

export interface StandaloneWhiteboardFilePreviewProps {
  uri: string
}

/**
 * First-class JSON Canvas (`.canvas`) editor surface, reused for any user-visible
 * whiteboard file in `文件` and inline inside `项目 → 知识百科`.
 */
export function StandaloneWhiteboardFilePreview({ uri }: StandaloneWhiteboardFilePreviewProps) {
  const canvasState = useWhiteboardCanvasState({
    documentUri: uri,
    legacy: EMPTY_LEGACY,
  })
  const model = useMemo(
    () => projectStructuredWhiteboardViewModel({
      projection: EMPTY_PROJECTION,
      selectedSubjects: [],
      visualRelations: [],
    }),
    [],
  )

  return (
    <div data-testid="standalone-whiteboard-editor" className="h-full min-h-[480px] w-full">
      <LinxWhiteboardCanvas
        documentUri={uri}
        model={model}
        cards={EMPTY_CARDS}
        canvasState={canvasState}
      />
    </div>
  )
}
