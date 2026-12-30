import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  readWhiteboardCanvasResource: vi.fn(),
  writeWhiteboardCanvasResource: vi.fn(),
  listProjectWikiDocs: vi.fn(),
  readPodTextFile: vi.fn(),
  writePodMarkdownFile: vi.fn(),
  readProjectContext: vi.fn(),
  writeProjectContext: vi.fn(),
}))

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({ session: { fetch: vi.fn() } }),
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({ db: { podBaseUrl: 'https://pod.example/' } }),
}))

vi.mock('@/lib/data/current-pod-base', () => ({
  resolveCurrentPodBaseUrl: () => 'https://pod.example/',
}))

vi.mock('@/modules/files/data/whiteboard/whiteboard-canvas-resource', () => ({
  readWhiteboardCanvasResource: (...args: unknown[]) => mocks.readWhiteboardCanvasResource(...args),
  writeWhiteboardCanvasResource: (...args: unknown[]) => mocks.writeWhiteboardCanvasResource(...args),
}))

vi.mock('@/modules/files/features/structured/whiteboard/StandaloneWhiteboardFilePreview', () => ({
  StandaloneWhiteboardFilePreview: ({ uri }: { uri: string }) => (
    <div data-testid="mock-standalone-whiteboard">{uri}</div>
  ),
}))

vi.mock('../data/overview-collections', () => ({
  listProjectWikiDocs: (...args: unknown[]) => mocks.listProjectWikiDocs(...args),
  readPodTextFile: (...args: unknown[]) => mocks.readPodTextFile(...args),
  writePodMarkdownFile: (...args: unknown[]) => mocks.writePodMarkdownFile(...args),
}))

vi.mock('@/modules/chat/services/project-context', () => ({
  emptyProjectContext: (workspaceUri: string) => ({ workspaceUri, instructions: '', memoryEnabled: true, memories: [] }),
  readProjectContext: (...args: unknown[]) => mocks.readProjectContext(...args),
  writeProjectContext: (...args: unknown[]) => mocks.writeProjectContext(...args),
}))

import { legacyWhiteboardCanvasResourceUri } from '@/modules/files/domain/structured/structured-whiteboard-canvas'
import { ProjectWikiTab } from './ProjectWikiTab'

const POD = 'https://pod.example/'
const PROJECT_URI = `${POD}projects/linx-pod/`
const CANONICAL_CANVAS = `${PROJECT_URI}whiteboard.canvas`
const LEGACY_CANVAS = legacyWhiteboardCanvasResourceUri(POD, PROJECT_URI)

describe('ProjectWikiTab whiteboard integration', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listProjectWikiDocs.mockResolvedValue([])
    mocks.readPodTextFile.mockResolvedValue('')
    mocks.readProjectContext.mockResolvedValue({
      workspaceUri: PROJECT_URI,
      instructions: '',
      memoryEnabled: true,
      memories: [],
    })
    mocks.writeWhiteboardCanvasResource.mockResolvedValue({ etag: '"1"' })
  })

  it('quick-creates canonical whiteboard.canvas when neither canonical nor legacy exists', async () => {
    mocks.readWhiteboardCanvasResource.mockImplementation(async (_db: unknown, uri: string) => ({
      uri,
      state: 'missing',
      content: null,
      etag: null,
    }))

    render(<ProjectWikiTab workspaceUri={PROJECT_URI} />)

    fireEvent.click(await screen.findByRole('button', { name: '创建白板' }))

    await waitFor(() => expect(mocks.writeWhiteboardCanvasResource).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        uri: CANONICAL_CANVAS,
        expect: { kind: 'absent' },
      }),
    ))
    expect(await screen.findByTestId('mock-standalone-whiteboard')).toHaveTextContent(CANONICAL_CANVAS)
  })

  it('surfaces an existing canonical whiteboard.canvas and opens it inline or in Files', async () => {
    const onOpenInFiles = vi.fn()
    mocks.readWhiteboardCanvasResource.mockImplementation(async (_db: unknown, uri: string) => ({
      uri,
      state: 'exists',
      content: JSON.stringify({
        nodes: [{ id: 'n1', type: 'text', text: 'Hi', x: 0, y: 0, width: 100, height: 60 }],
        edges: [],
      }),
      etag: '"2"',
    }))

    render(<ProjectWikiTab workspaceUri={PROJECT_URI} onOpenInFiles={onOpenInFiles} />)

    expect(await screen.findByText('1 个节点 · 0 条连线')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '打开白板' }))
    expect(await screen.findByTestId('mock-standalone-whiteboard')).toHaveTextContent(CANONICAL_CANVAS)

    fireEvent.click(screen.getByRole('button', { name: '在文件中查看' }))
    expect(onOpenInFiles).toHaveBeenCalledWith(CANONICAL_CANVAS)
  })

  it('shows legacy fallback notice when only /.data/views/whiteboard/<slug>-<hash>.canvas exists', async () => {
    mocks.readWhiteboardCanvasResource.mockImplementation(async (_db: unknown, uri: string) => {
      if (uri === LEGACY_CANVAS) {
        return {
          uri,
          state: 'exists',
          content: JSON.stringify({
            nodes: [
              { id: 'n1', type: 'text', text: 'A', x: 0, y: 0, width: 100, height: 60 },
              { id: 'n2', type: 'text', text: 'B', x: 200, y: 0, width: 100, height: 60 },
            ],
            edges: [{ id: 'e1', fromNode: 'n1', toNode: 'n2' }],
          }),
          etag: '"legacy"',
        }
      }
      return { uri, state: 'missing', content: null, etag: null }
    })

    render(<ProjectWikiTab workspaceUri={PROJECT_URI} />)

    expect(await screen.findByText(/旧版白板待迁移（2 个节点 · 1 条连线）/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '打开白板' })).toBeInTheDocument()
  })
})
