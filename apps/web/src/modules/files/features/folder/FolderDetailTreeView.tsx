import { Fragment, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { FileText, Folder, MoreHorizontal, Plus } from 'lucide-react'

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

import {
  projectFolderChildKeyboardNavigationPlan,
  projectFolderChildCollectionRow,
  type FolderChildActionKind,
  type FolderChildActionMenuChrome,
  type FolderChildCollectionChrome,
  type FolderChildCollectionRow,
  type FolderSortState,
} from '../../domain/folder/folder-detail-model'
import type { FolderChildOpenTrigger } from '../../domain/folder/folder-child-open'
import { useFilesAgentNames } from '../../data/queries/agent-name-queries'
import { projectEntryDisplayName } from '../../domain/list/explorer-virtual-entries'
import type { FilesDetail, FilesEntry } from '../../domain/resource/resource-model'
import { AiDraftDot } from '../../ui/AiDraftDot'
import { useIsCompactOrTouch } from '../../ui/useIsCompactOrTouch'

type ResourceAction = (parentFile: FilesDetail, siblingEntries: FilesEntry[], child: FilesEntry) => void

type TreeSharedProps = {
  /** Files carrying an unconfirmed LinX draft (R6 K10). */
  unconfirmedUris?: ReadonlySet<string>
  selectedUris: ReadonlySet<string>
  sort: FolderSortState
  actionMenu: FolderChildActionMenuChrome
  onSelect: (child: FilesEntry, event: ReactMouseEvent<HTMLButtonElement>) => void
  onKeyboardSelect: (child: FilesEntry) => void
  onContextMenuSelect: (child: FilesEntry) => void
  onOpen: (child: FilesEntry, trigger: FolderChildOpenTrigger, options?: { singleTapOpen?: boolean }) => void
  onCopyUri: (child: FilesEntry) => void
  onRename: ResourceAction
  onCopy: ResourceAction
  onMove: ResourceAction
  onDelete: ResourceAction
}

function TreeRow({
  child,
  parentFile,
  siblingEntries,
  isCompactOrTouch,
  ...shared
}: TreeSharedProps & {
  child: FilesEntry
  parentFile: FilesDetail
  siblingEntries: FilesEntry[]
  isCompactOrTouch: boolean
}) {
  const agentNames = useFilesAgentNames()
  const displayName = projectEntryDisplayName(child, agentNames)
  const isContainer = child.kind === 'container'
  const row = projectFolderChildCollectionRow(child)
  const showTouchActionButton = isCompactOrTouch && shared.actionMenu.items.length > 0

  const handleAction = (action: FolderChildActionKind) => {
    if (action === 'open') {
      window.setTimeout(() => shared.onOpen(child, 'explicit-open'), 0)
      return
    }
    if (action === 'copy-uri') return shared.onCopyUri(child)
    if (action === 'rename') return shared.onRename(parentFile, siblingEntries, child)
    if (action === 'copy') return shared.onCopy(parentFile, siblingEntries, child)
    if (action === 'move') return shared.onMove(parentFile, siblingEntries, child)
    shared.onDelete(parentFile, siblingEntries, child)
  }

  const handleOpen = (event: ReactMouseEvent<HTMLButtonElement>) => {
    shared.onSelect(child, event)
    const isMultiSelectGesture = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
    if (isMultiSelectGesture) return
    if (isCompactOrTouch) {
      shared.onOpen(child, 'click', { singleTapOpen: true })
      return
    }
    if (!isContainer) {
      shared.onOpen(child, 'click')
    }
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const navigationPlan = projectFolderChildKeyboardNavigationPlan({
      currentChildUri: child.uri,
      key: event.key,
      sortedChildren: siblingEntries,
    })
    if (navigationPlan.handled) {
      event.preventDefault()
      if (!navigationPlan.nextChild) return
      shared.onKeyboardSelect(navigationPlan.nextChild)
      const rowButtons = Array.from(
        event.currentTarget
          .closest('[data-folder-tree="true"]')
          ?.querySelectorAll<HTMLButtonElement>('[data-folder-tree-row="true"]') ?? [],
      )
      rowButtons.find((button) => button.dataset.folderUri === navigationPlan.nextChild?.uri)?.focus()
      return
    }
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    shared.onKeyboardSelect(child)
    if (event.key === ' ') return
    shared.onOpen(child, 'enter')
  }

  return (
    <div
      data-folder-tree-item="true"
      aria-selected={shared.selectedUris.has(child.uri)}
      className={cn(
        'grid min-h-10 items-center gap-3 border-b border-border/20 px-3 text-xs last:border-0 hover:bg-layout-list-hover sm:h-7 sm:min-h-0',
        showTouchActionButton
          ? 'grid-cols-[minmax(0,1fr)_auto_44px] sm:grid-cols-[minmax(0,1.4fr)_112px_112px_72px_44px]'
          : 'grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1.4fr)_112px_112px_72px]',
        shared.selectedUris.has(child.uri) && 'bg-primary/10',
      )}
    >
      <div className="flex min-w-0 items-center self-stretch">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <button
              type="button"
              data-folder-tree-row="true"
              data-folder-uri={child.uri}
              className="flex min-h-10 min-w-0 flex-1 items-center gap-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 focus-visible:ring-offset-0 sm:min-h-0"
              onClick={handleOpen}
              onDoubleClick={() => shared.onOpen(child, 'double-click')}
              onContextMenu={() => shared.onContextMenuSelect(child)}
              onKeyDown={handleKeyDown}
            >
              {isContainer
                ? <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                : <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
              <span className="truncate text-foreground/85" title={child.name}>{displayName}</span>
              {shared.unconfirmedUris?.has(child.uri) ? <AiDraftDot showText /> : null}
            </button>
          </ContextMenuTrigger>
          <ContextMenuContent className="w-40">
            {shared.actionMenu.items.map((item) => (
              <Fragment key={item.kind}>
                {item.separatorBefore ? <ContextMenuSeparator /> : null}
                <ContextMenuItem
                  className={item.destructive ? 'text-destructive focus:text-destructive' : undefined}
                  onSelect={() => handleAction(item.kind)}
                >
                  {item.label}
                </ContextMenuItem>
              </Fragment>
            ))}
          </ContextMenuContent>
        </ContextMenu>
      </div>
      <span className="truncate text-right text-muted-foreground sm:text-left">{row.typeLabel}</span>
      <span className="hidden truncate text-muted-foreground sm:block">{row.modifiedLabel}</span>
      <span className="hidden text-right text-muted-foreground sm:block">{row.sizeLabel}</span>
      {showTouchActionButton ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`更多 ${displayName} 操作`}
              title="更多操作"
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted/80 hover:text-foreground"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-40">
            {shared.actionMenu.items.map((item) => (
              <Fragment key={item.kind}>
                {item.separatorBefore ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  className={item.destructive ? 'text-destructive focus:text-destructive' : undefined}
                  onSelect={() => handleAction(item.kind)}
                >
                  {item.label}
                </DropdownMenuItem>
              </Fragment>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  )
}

export function FolderDetailTreeView({
  file,
  rows,
  collectionChrome,
  onSortKey,
  onAdd,
  ...shared
}: TreeSharedProps & {
  file: FilesDetail
  rows: FolderChildCollectionRow[]
  collectionChrome: FolderChildCollectionChrome
  onSortKey: (key: FolderSortState['key']) => void
  onAdd?: () => void
}) {
  const siblingEntries = rows.map((row) => row.entry)
  const isCompactOrTouch = useIsCompactOrTouch()
  const showTouchActionColumn = isCompactOrTouch && shared.actionMenu.items.length > 0
  return (
    <div data-folder-tree="true" aria-label={collectionChrome.ariaLabel} className="overflow-hidden border-y border-border/30">
      <div
        className={cn(
          'grid gap-3 border-b border-border/25 bg-muted/15 px-3 py-1.5 text-[10px] font-medium uppercase text-muted-foreground',
          showTouchActionColumn
            ? 'grid-cols-[minmax(0,1fr)_auto_44px] sm:grid-cols-[minmax(0,1.4fr)_112px_112px_72px_44px]'
            : 'grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1.4fr)_112px_112px_72px]',
        )}
      >
        {collectionChrome.sortHeaders.map((header) => (
          <button
            key={header.key}
            type="button"
            className={cn(
              'truncate text-left hover:text-foreground',
              header.align === 'right' && 'text-right',
              header.key === 'type' && 'text-right sm:text-left',
              (header.key === 'modified' || header.key === 'size') && 'hidden sm:block',
            )}
            aria-label={header.ariaLabel}
            onClick={() => onSortKey(header.key)}
          >
            {header.label}
            {shared.sort.key === header.key ? (shared.sort.direction === 'asc' ? ' ↑' : ' ↓') : null}
          </button>
        ))}
        {showTouchActionColumn ? <span aria-hidden="true" /> : null}
      </div>
      {rows.map((row) => (
        <TreeRow
          key={row.entry.uri}
          child={row.entry}
          parentFile={file}
          siblingEntries={siblingEntries}
          isCompactOrTouch={isCompactOrTouch}
          {...shared}
        />
      ))}
      {onAdd ? (
        <button
          type="button"
          aria-label="添加"
          className="flex min-h-10 w-full items-center justify-center gap-1 text-xs text-muted-foreground hover:bg-layout-list-hover hover:text-foreground sm:h-7 sm:min-h-0"
          onClick={onAdd}
        >
          <Plus className="h-3 w-3" aria-hidden="true" />
          添加
        </button>
      ) : null}
    </div>
  )
}
