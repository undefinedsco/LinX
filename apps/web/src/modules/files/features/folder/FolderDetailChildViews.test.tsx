import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  projectFolderChildCollectionChrome,
  type FolderChildCollectionRow,
} from '../../domain/folder/folder-detail-model'
import type { FilesEntry } from '../../domain/resource/resource-model'
import { FolderChildCollectionView } from './FolderDetailChildViews'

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

function row(child: FilesEntry): FolderChildCollectionRow {
  return {
    entry: child,
    iconKind: child.kind === 'container' ? 'folder' : 'file',
    typeLabel: child.kind === 'container' ? '目录' : '文件',
    modifiedLabel: '—',
    sizeLabel: '—',
  }
}

describe('FolderChildCollectionView', () => {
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

  it('uses responsive two-column mobile layout in list mode and hides modified/size columns below sm', () => {
    const docs = entry('docs', 'container')
    render(
      <FolderChildCollectionView
        viewMode="list"
        rows={[row(docs)]}
        selectedUris={new Set()}
        sort={{ key: 'name', direction: 'asc' }}
        actionMenu={{ items: [] }}
        collectionChrome={projectFolderChildCollectionChrome('list')}
        onSortKey={vi.fn()}
        onSelect={vi.fn()}
        onKeyboardSelect={vi.fn()}
        onContextMenuSelect={vi.fn()}
        onOpen={vi.fn()}
        onCopyUri={vi.fn()}
        onRename={vi.fn()}
        onCopy={vi.fn()}
        onMove={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    const header = screen.getByRole('button', { name: '按名称排序' }).parentElement
    expect(header).toHaveClass('grid-cols-[minmax(0,1fr)_auto]', 'sm:grid-cols-[minmax(0,1.4fr)_112px_112px_72px]')

    expect(screen.getByRole('button', { name: '按名称排序' })).not.toHaveClass('hidden')
    expect(screen.getByRole('button', { name: '按类型排序' })).not.toHaveClass('hidden')
    expect(screen.getByRole('button', { name: '按修改排序' })).toHaveClass('hidden', 'sm:block')
    expect(screen.getByRole('button', { name: '按大小排序' })).toHaveClass('hidden', 'sm:block')

    const rowButton = screen.getByRole('button', { name: /docs/ })
    expect(rowButton).toHaveClass('min-h-10', 'sm:h-7', 'grid-cols-[minmax(0,1fr)_auto]', 'sm:grid-cols-[minmax(0,1.4fr)_112px_112px_72px]')

    const cells = rowButton.querySelectorAll(':scope > span')
    expect(cells).toHaveLength(4)
    expect(cells[0]).not.toHaveClass('hidden')
    expect(cells[1]).not.toHaveClass('hidden')
    expect(cells[2]).toHaveClass('hidden', 'sm:block')
    expect(cells[3]).toHaveClass('hidden', 'sm:block')
  })

  it('opens folders and files on single tap and shows a 44x44 more button on compact/touch viewports', () => {
    mockCompactMatchMedia(true)
    const docs = entry('docs', 'container')
    const onOpen = vi.fn()
    render(
      <FolderChildCollectionView
        viewMode="list"
        rows={[row(docs)]}
        selectedUris={new Set()}
        sort={{ key: 'name', direction: 'asc' }}
        actionMenu={{ items: [{ kind: 'open', label: '打开' }] }}
        collectionChrome={projectFolderChildCollectionChrome('list')}
        onSortKey={vi.fn()}
        onSelect={vi.fn()}
        onKeyboardSelect={vi.fn()}
        onContextMenuSelect={vi.fn()}
        onOpen={onOpen}
        onCopyUri={vi.fn()}
        onRename={vi.fn()}
        onCopy={vi.fn()}
        onMove={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /^docs/ }))
    expect(onOpen).toHaveBeenCalledWith(docs, 'click', { singleTapOpen: true })

    const moreButton = screen.getByRole('button', { name: '更多 docs 操作' })
    expect(moreButton).toHaveClass('min-h-11', 'min-w-11')
    onOpen.mockClear()
    fireEvent.click(moreButton)
    expect(onOpen).not.toHaveBeenCalled()
  })
})
