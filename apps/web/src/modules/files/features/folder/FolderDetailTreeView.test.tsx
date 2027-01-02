import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FilesDetail, FilesEntry } from '../../domain/resource/resource-model'
import {
  projectFolderChildCollectionChrome,
  type FolderChildCollectionRow,
  type FolderChildCollectionChrome,
} from '../../domain/folder/folder-detail-model'
import { FolderDetailTreeView } from './FolderDetailTreeView'

function entry(name: string, kind: FilesEntry['kind'] = 'resource'): FilesEntry {
  const uri = `https://pod.example/files/${name}${kind === 'container' ? '/' : ''}`
  return {
    id: uri,
    uri,
    name,
    kind,
    semanticKind: kind === 'container' ? 'container' : 'file',
    parentUri: 'https://pod.example/files/',
    mimeType: kind === 'container' ? 'inode/container' : 'text/markdown',
    size: null,
    modifiedAt: null,
  }
}

function folderDetail(childEntries: FilesEntry[]): FilesDetail {
  return {
    ...entry('files', 'container'),
    headers: {},
    previewText: null,
    childEntries,
  }
}

function row(child: FilesEntry): FolderChildCollectionRow {
  return {
    entry: child,
    iconKind: child.kind === 'container' ? 'folder' : 'file',
    typeLabel: child.kind === 'container' ? '目录' : '文件',
    modifiedLabel: '—',
    sizeLabel: '—',
  }
}

function renderView({
  children,
  actionMenu = { items: [] },
  collectionChrome = { ariaLabel: 'Folder list view', sortHeaders: [] },
  onOpen = vi.fn(),
  onSelect = vi.fn(),
  onKeyboardSelect = vi.fn(),
}: {
  children: FilesEntry[]
  actionMenu?: { items: Array<{ kind: 'open' | 'copy-uri' | 'rename' | 'copy' | 'move' | 'delete'; label: string }> }
  collectionChrome?: FolderChildCollectionChrome
  onOpen?: ReturnType<typeof vi.fn>
  onSelect?: ReturnType<typeof vi.fn>
  onKeyboardSelect?: ReturnType<typeof vi.fn>
}) {
  const utils = render(
    <FolderDetailTreeView
      file={folderDetail(children)}
      rows={children.map(row)}
      selectedUris={new Set()}
      sort={{ key: 'name', direction: 'asc' }}
      actionMenu={actionMenu}
      collectionChrome={collectionChrome}
      onSortKey={vi.fn()}
      onSelect={onSelect}
      onKeyboardSelect={onKeyboardSelect}
      onContextMenuSelect={vi.fn()}
      onOpen={onOpen}
      onCopyUri={vi.fn()}
      onRename={vi.fn()}
      onCopy={vi.fn()}
      onMove={vi.fn()}
      onDelete={vi.fn()}
    />,
  )
  return { ...utils, onOpen, onSelect, onKeyboardSelect }
}

describe('FolderDetailTreeView', () => {
  const originalMatchMedia = window.matchMedia

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  function mockCompactMatchMedia(matches: boolean) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: matches && (query.includes('max-width: 699px') || query.includes('pointer: coarse')),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    })
  }

  it('renders folder rows without disclosure controls', () => {
    renderView({ children: [entry('docs', 'container')] })

    expect(screen.queryByRole('button', { name: /^展开 / })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^收起 / })).not.toBeInTheDocument()
  })

  it('selects a folder on click without opening it, and opens it via double click or Enter', () => {
    const docs = entry('docs', 'container')
    const { onOpen, onSelect } = renderView({ children: [docs] })

    const docsButton = screen.getByRole('button', { name: /docs/ })
    fireEvent.click(docsButton)
    expect(onSelect).toHaveBeenCalledWith(docs, expect.anything())
    expect(onOpen).not.toHaveBeenCalled()

    fireEvent.doubleClick(docsButton)
    expect(onOpen).toHaveBeenCalledWith(docs, 'double-click')

    fireEvent.keyDown(docsButton, { key: 'Enter' })
    expect(onOpen).toHaveBeenCalledWith(docs, 'enter')
  })

  it('opens files on click and on Enter', () => {
    const guide = entry('guide.md')
    const { onOpen } = renderView({ children: [guide] })

    const guideButton = screen.getByRole('button', { name: /guide/ })
    fireEvent.click(guideButton)
    expect(onOpen).toHaveBeenCalledWith(guide, 'click')

    fireEvent.keyDown(guideButton, { key: 'Enter' })
    expect(onOpen).toHaveBeenCalledWith(guide, 'enter')
  })

  it('uses responsive two-column mobile layout and hides modified/size columns below sm', () => {
    const docs = entry('docs', 'container')
    const { container } = renderView({
      children: [docs],
      collectionChrome: projectFolderChildCollectionChrome('list'),
    })

    const header = screen.getByRole('button', { name: '按名称排序' }).parentElement
    expect(header).toHaveClass('grid-cols-[minmax(0,1fr)_auto]', 'sm:grid-cols-[minmax(0,1.4fr)_112px_112px_72px]')

    expect(screen.getByRole('button', { name: '按名称排序' })).not.toHaveClass('hidden')
    expect(screen.getByRole('button', { name: '按类型排序' })).not.toHaveClass('hidden')
    expect(screen.getByRole('button', { name: '按修改排序' })).toHaveClass('hidden', 'sm:block')
    expect(screen.getByRole('button', { name: '按大小排序' })).toHaveClass('hidden', 'sm:block')

    const itemRow = container.querySelector('[data-folder-tree-item="true"]')
    expect(itemRow).toHaveClass('min-h-10', 'sm:h-7', 'grid-cols-[minmax(0,1fr)_auto]', 'sm:grid-cols-[minmax(0,1.4fr)_112px_112px_72px]')

    const cells = itemRow?.querySelectorAll(':scope > span') ?? []
    expect(cells).toHaveLength(3)
    expect(cells[0]).not.toHaveClass('hidden')
    expect(cells[1]).toHaveClass('hidden', 'sm:block')
    expect(cells[2]).toHaveClass('hidden', 'sm:block')
  })

  it('opens folders and files on single tap and shows a 44x44 more button on compact/touch viewports', () => {
    mockCompactMatchMedia(true)
    const docs = entry('docs', 'container')
    const guide = entry('guide.md')
    const { onOpen } = renderView({
      children: [docs, guide],
      actionMenu: {
        items: [
          { kind: 'open', label: '打开' },
          { kind: 'rename', label: '重命名' },
        ],
      },
      collectionChrome: projectFolderChildCollectionChrome('list'),
    })

    fireEvent.click(screen.getByRole('button', { name: /^docs$/ }))
    expect(onOpen).toHaveBeenCalledWith(docs, 'click', { singleTapOpen: true })

    fireEvent.click(screen.getByRole('button', { name: /^guide$/ }))
    expect(onOpen).toHaveBeenCalledWith(guide, 'click', { singleTapOpen: true })

    const docsMore = screen.getByRole('button', { name: '更多 docs 操作' })
    expect(docsMore).toHaveClass('min-h-11', 'min-w-11')
    onOpen.mockClear()
    fireEvent.click(docsMore)
    expect(onOpen).not.toHaveBeenCalled()
  })
})
