import { describe, expect, it } from 'vitest'

import {
  buildWhiteboardCardIndex,
  projectWhiteboardLibraryFiles,
  projectWhiteboardPlacements,
  isWhiteboardSpaceTableEntry,
  projectWhiteboardSpaceRows,
  projectWhiteboardUsedOnLabel,
  whiteboardBoardName,
} from './whiteboard-space-index'
import {
  isWhiteboardCanvasUri,
  legacyWhiteboardCanvasResourceUri,
  whiteboardCanvasFallbackUri,
  whiteboardCanvasResourceUri,
} from './structured-whiteboard-canvas'
import { classifyFilesEntry, getFilesEntryOpenMode } from '../resource/resource-semantics'
import { planFolderChildCreateWhiteboardResource } from '../folder/folder-operation-model'

const POD = 'https://pod.example/'

describe('whiteboard library files', () => {
  const entry = (path: string, semanticKind: string, mimeType: string) => ({
    uri: `${POD}${path}`,
    id: path,
    name: decodeURIComponent(path.split('/').pop() ?? path),
    kind: 'resource' as const,
    semanticKind,
    mimeType,
  }) as never

  it('lists only the person\'s own documents, tables and cards, without extensions', () => {
    const files = projectWhiteboardLibraryFiles([
      entry('notes/%E4%BC%9A%E8%AE%AE%E7%BA%AA%E8%A6%81.md', 'file', 'text/markdown'),
      entry('.data/%E4%BB%BB%E5%8A%A1.ttl', 'structured-data', 'text/turtle'),
      entry('README', 'file', 'text/markdown'),
      entry('.vocab/terms.ttl', 'vocab-terms', 'text/turtle'),
      entry('.data/proposals/term--0kzs7y0.ttl', 'structured-data', 'text/turtle'),
      entry('agents/secretary/notes.md', 'file', 'text/markdown'),
      entry('notes/a.md.meta', 'meta-sidecar', 'text/turtle'),
    ], POD)
    expect(files).toEqual([
      { uri: `${POD}notes/%E4%BC%9A%E8%AE%AE%E7%BA%AA%E8%A6%81.md`, title: '会议纪要', subtitle: '我的空间 / notes' },
      { uri: `${POD}.data/%E4%BB%BB%E5%8A%A1.ttl`, title: '任务', subtitle: '我的空间 / 数据' },
    ])
  })
})

describe('whiteboard space index', () => {
  it('lists rows of other tables, not this one', () => {
    const rows = projectWhiteboardSpaceRows([
      { uri: `${POD}活动/志愿者.ttl`, cards: [{ subject: '#a', title: '周禾', className: null, summary: '', tags: [] }] },
      { uri: `${POD}活动/排班.ttl`, cards: [{ subject: '#b', title: '周六', className: null, summary: '', tags: [] }] },
    ], { excludeDocumentUri: `${POD}活动/排班.ttl` })
    expect(rows).toEqual([{ uri: `${new URL(`${POD}活动/志愿者.ttl`).href}#a`, title: '周禾', subtitle: '志愿者', summary: '', className: null }])
  })

  it('finds which other boards a card is on', () => {
    const board = (viewOf: string, file: string, subpath?: string) => JSON.stringify({
      nodes: [{ id: 'n1', type: 'file', x: 0, y: 0, width: 10, height: 10, file, ...(subpath ? { subpath } : {}) }],
      edges: [],
      linx: { version: 1, viewOf },
    })
    const index = buildWhiteboardCardIndex([
      { uri: 'b1', content: board(`${POD}读书会.ttl`, '读书会.ttl', '#a') },
      { uri: 'b2', content: board(`${POD}排班.ttl`, '读书会.ttl', '#a') },
      { uri: 'b3', content: 'not json' },
    ], { currentBoardUri: 'b2', podRootUri: POD })
    expect(index.get(`${POD}读书会.ttl#a`)).toEqual(['读书会'])
    expect(projectWhiteboardUsedOnLabel(index.get(`${POD}读书会.ttl#a`))).toBe('已在“读书会”白板上')
    expect(projectWhiteboardUsedOnLabel(['a', 'b', 'c'])).toContain('等 3 块')
    expect(projectWhiteboardUsedOnLabel(undefined)).toBeNull()
  })

  it('names boards after what they view and skips system records as tables', () => {
    expect(whiteboardBoardName(`${POD}%E6%B4%BB%E5%8A%A8/%E6%8E%92%E7%8F%AD.ttl`, 'x')).toBe('排班')
    expect(isWhiteboardSpaceTableEntry({ kind: 'resource', semanticKind: 'structured-data', mimeType: 'text/turtle', uri: `${POD}a.ttl` } as never)).toBe(true)
    expect(isWhiteboardSpaceTableEntry({ kind: 'resource', semanticKind: 'structured-data', mimeType: 'text/turtle', uri: `${POD}.data/proposals/x.ttl` } as never)).toBe(false)
    expect(isWhiteboardSpaceTableEntry({ kind: 'container', semanticKind: 'folder', mimeType: null, uri: `${POD}a/` } as never)).toBe(false)
  })
})

describe('whiteboard placements of one card', () => {
  const board = (viewOf: string, nodes: unknown[]) => JSON.stringify({ nodes, edges: [], linx: { version: 1, viewOf } })
  const card = (id: string, file: string, subpath?: string) => ({ id, type: 'file', x: 0, y: 0, width: 10, height: 10, file, ...(subpath ? { subpath } : {}) })

  it('lists every board that holds the card once, with the board it is a view of', () => {
    const placements = projectWhiteboardPlacements([
      { uri: 'b1', content: board(`${POD}读书会.ttl`, [card('n1', '笔记.md'), card('n2', '笔记.md')]) },
      { uri: 'b2', content: board(`${POD}排班.ttl`, [card('n1', '读书会.ttl', '#a')]) },
      { uri: 'b3', content: board(`${POD}空.ttl`, [{ id: 'g', type: 'group', x: 0, y: 0, width: 10, height: 10 }]) },
      { uri: 'b4', content: 'not json' },
    ], { cardUri: `${POD}笔记.md`, podRootUri: POD })
    expect(placements).toEqual([{ boardUri: 'b1', viewOf: `${POD}读书会.ttl`, name: '读书会' }])
  })

  it('matches a row card whichever way its address is spelled', () => {
    const content = board(`${POD}排班.ttl`, [card('n1', '读书会.ttl', '#周六')])
    const encoded = `${POD}${encodeURI('读书会.ttl')}#${encodeURIComponent('周六')}`
    expect(projectWhiteboardPlacements([{ uri: 'b2', content }], { cardUri: encoded, podRootUri: POD })).toHaveLength(1)
    expect(projectWhiteboardPlacements([{ uri: 'b2', content }], { cardUri: `${POD}读书会.ttl#其它`, podRootUri: POD })).toHaveLength(0)
  })
})

describe('first-class .canvas whiteboard paths and recognition', () => {
  it('resolves project whiteboards to /projects/<slug>/whiteboard.canvas with legacy fallback', () => {
    const projectUri = `${POD}projects/linx-pod/`
    const canonical = whiteboardCanvasResourceUri(POD, projectUri)
    const legacy = legacyWhiteboardCanvasResourceUri(POD, projectUri)

    expect(canonical).toBe(`${POD}projects/linx-pod/whiteboard.canvas`)
    expect(whiteboardCanvasResourceUri(POD, canonical)).toBe(canonical)
    expect(whiteboardCanvasFallbackUri(POD, projectUri)).toBe(legacy)
    expect(whiteboardCanvasFallbackUri(POD, canonical)).toBe(legacy)
    expect(legacy).toContain('/.data/views/whiteboard/')

    // Standalone .canvas anywhere else maps to itself with no project fallback.
    const standalone = `${POD}notes/architecture.canvas`
    expect(whiteboardCanvasResourceUri(POD, standalone)).toBe(standalone)
    expect(whiteboardCanvasFallbackUri(POD, standalone)).toBeNull()
    expect(isWhiteboardCanvasUri(standalone)).toBe(true)
    expect(isWhiteboardCanvasUri(`${standalone}?v=1#n1`)).toBe(true)
    expect(isWhiteboardCanvasUri(`${POD}notes/readme.md`)).toBe(false)

    // Non-project RDF tables still use the legacy location.
    expect(whiteboardCanvasResourceUri(POD, `${POD}data/tasks.ttl`)).toContain('/.data/views/whiteboard/')
  })

  it('classifies *.canvas files as whiteboard-canvas and plans creation in any folder', () => {
    const uri = `${POD}notes/system.canvas`
    expect(classifyFilesEntry(uri, false, POD, 'application/json')).toBe('whiteboard-canvas')
    expect(getFilesEntryOpenMode({ kind: 'resource', semanticKind: 'whiteboard-canvas', mimeType: 'application/json' })).toBe('whiteboard-canvas')

    const plan = planFolderChildCreateWhiteboardResource({
      value: '架构草图',
      containerUri: `${POD}projects/linx-pod/`,
      children: [],
    })
    expect(plan).not.toBeNull()
    expect(plan?.resource).toEqual({
      uri: `${POD}projects/linx-pod/${encodeURIComponent('架构草图.canvas')}`,
      mimeType: 'application/json',
    })
    expect(JSON.parse(plan!.content)).toMatchObject({
      nodes: [],
      edges: [],
      linx: { version: 1, viewOf: `${POD}projects/linx-pod/` },
    })
  })
})
