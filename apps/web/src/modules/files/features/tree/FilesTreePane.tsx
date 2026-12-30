import { FileText, FolderOpen } from 'lucide-react'
import { ListPaneShell } from '@/components/layout/ListPaneShell'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import type { MicroAppPaneProps } from '@/modules/layout/micro-app-registry'
import type { FilesEntry } from '../../domain/resource/resource-model'
import { displayContainerLocation, displayResourceName } from '../../domain/resource/resource-semantics'
import { useFilesTreePaneController } from './useFilesTreePaneController'
import { FilesAddMenu } from '../add/FilesAddMenu'
import { FilesExplorerRow } from '../../ui/FilesExplorerRow'
import { FilesBodySearchSection } from '../search/FilesBodySearchSection'
import { useFilesBodySearch } from '../search/useFilesBodySearch'

function TreeSearchResultRow({
  entry,
  isSelected,
  podRootUri,
  onOpen,
}: {
  entry: FilesEntry
  isSelected: boolean
  podRootUri: string | null
  onOpen: () => void
}) {
  const Icon = entry.kind === 'container' ? FolderOpen : FileText
  return (
    <div
      role="treeitem"
      aria-selected={isSelected}
      tabIndex={isSelected ? 0 : -1}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        onOpen()
      }}
      className={cn(
        'group relative flex h-7 min-w-0 cursor-pointer select-none items-center gap-1.5 overflow-hidden px-3 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
        isSelected
          ? 'bg-layout-list-selected text-foreground'
          : 'text-foreground/80 hover:bg-layout-list-hover',
      )}
    >
      <span className="w-4.5" />
      <Icon strokeWidth={1.5} className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{displayResourceName(entry.name)}</span>
      {entry.parentUri ? (
        <span className="min-w-0 max-w-[45%] shrink truncate text-[11px] text-muted-foreground" title={displayContainerLocation(entry.parentUri, podRootUri)}>
          {displayContainerLocation(entry.parentUri, podRootUri)}
        </span>
      ) : null}
    </div>
  )
}

function TreeRootSkeleton({ label }: { label: string }) {
  const widths = ['58%', '44%', '66%']
  return (
    <div role="status" aria-label={label} className="animate-pulse py-0.5 motion-reduce:animate-none">
      {widths.map((width, index) => (
        <div key={index} className="flex h-7 items-center gap-1.5 px-3">
          <span className="h-3.5 w-3.5 shrink-0 rounded-sm bg-muted-foreground/15" />
          <span className="h-4 w-4 shrink-0 rounded-sm bg-muted-foreground/15" />
          <span className="h-2.5 rounded-full bg-muted-foreground/15" style={{ width }} />
        </div>
      ))}
    </div>
  )
}

export function FilesTreePane({ forceExpanded = false }: MicroAppPaneProps & { forceExpanded?: boolean }) {
  const tree = useFilesTreePaneController()
  const { explorer } = tree
  const firstEntryUri = explorer.rows.find((row) => row.kind === 'entry')?.id
  // K3: matches inside file text, listed under the name matches.
  const bodySearch = useFilesBodySearch(tree.searchActive ? tree.searchText : '')
  const noBodyHits = bodySearch.hits.length === 0

  return (
    forceExpanded ? (
      <div className="flex h-full flex-col bg-layout-list-item">
        <ScrollArea className="flex-1">
          {tree.searchActive ? (
            <div className="py-1" role="tree" aria-label={tree.chrome.treeLabel}>
              {tree.searchLoading ? (
                <div className="px-4 py-3 text-sm text-muted-foreground">{tree.chrome.rootLoadingLabel}</div>
              ) : tree.searchResults.length === 0 && noBodyHits && !bodySearch.isIndexing ? (
                <div className="px-4 py-3 text-sm text-muted-foreground">
                  {tree.chrome.emptySearchLabel(tree.searchText.trim())}
                </div>
              ) : tree.searchResults.map((entry) => (
                <TreeSearchResultRow
                  key={entry.uri}
                  entry={entry}
                  isSelected={false}
                  podRootUri={tree.podRootUri}
                  onOpen={() => tree.openSearchResult(entry)}
                />
              ))}
              <FilesBodySearchSection query={tree.searchText} search={bodySearch} />
            </div>
          ) : (
            <div className="w-full max-w-full overflow-hidden py-1" role="tree" aria-label={tree.chrome.treeLabel}>
              {tree.rootLoading ? (
                <TreeRootSkeleton label={tree.chrome.rootLoadingLabel} />
              ) : tree.rootError ? (
                <div className="px-4 py-3 text-sm text-destructive">{tree.chrome.rootErrorLabel}</div>
              ) : explorer.rows.map((row) => {
                if (row.kind === 'group') {
                  return (
                    <div key={row.id} role="presentation" className="px-3 pb-1 pt-3 text-[11px] font-medium text-muted-foreground">
                      {row.label}
                    </div>
                  )
                }
                if (row.kind !== 'entry') {
                  return (
                    <div
                      key={row.id}
                      role="treeitem"
                      aria-level={row.depth + 1}
                      className="flex h-7 items-center truncate px-2 text-xs text-muted-foreground"
                      style={{ paddingLeft: `${28 + row.depth * 14}px` }}
                    >
                      <span className="min-w-0 flex-1 truncate">{row.label}</span>
                    </div>
                  )
                }
                const entry = row.entry
                const selected = tree.isEntrySelected(entry)
                return (
                  <FilesExplorerRow
                    key={row.id}
                    uri={entry.uri}
                    name={row.label}
                    iconKind={row.iconKind}
                    depth={row.depth}
                    expandable={row.expandable}
                    expanded={row.expanded}
                    selected={selected}
                    focusable={selected || (!explorer.rows.some((candidate) => candidate.kind === 'entry' && tree.isEntrySelected(candidate.entry)) && firstEntryUri === row.id)}
                    favorite={tree.isEntryFavorite(entry)}
                    metadataWarning={row.metadataWarning}
                    onToggle={() => explorer.toggleFolder(entry.uri)}
                    onSelect={() => tree.activateEntry(entry)}
                    onOpen={() => tree.activateEntry(entry)}
                    onToggleFavorite={() => tree.toggleEntryFavorite(entry)}
                    onKeyCommand={(key) => explorer.handleRowKeyDown(entry.uri, key)}
                    renderContextMenu={() => null}
                  />
                )
              })}
            </div>
          )}
        </ScrollArea>
      </div>
    ) : (
    <ListPaneShell
      searchValue={tree.searchText}
      onSearchChange={tree.onSearchTextChange}
      searchPlaceholder={tree.chrome.searchPlaceholder}
      searchInputAriaLabel={tree.chrome.searchPlaceholder}
      clearSearchLabel={tree.chrome.clearSearchLabel}
      primaryAction={(
        <FilesAddMenu
          containerUri={tree.addContainerUri}
          entries={tree.addEntries}
          open={tree.addMenuOpen}
          onOpenChange={tree.onAddMenuOpenChange}
        />
      )}
    >
      <ScrollArea className="flex-1">
        {tree.searchActive ? (
          <div className="py-1" role="tree" aria-label={tree.chrome.treeLabel}>
            {tree.searchLoading ? (
              <div className="px-4 py-3 text-sm text-muted-foreground">{tree.chrome.rootLoadingLabel}</div>
            ) : tree.searchResults.length === 0 && noBodyHits && !bodySearch.isIndexing ? (
              <div className="px-4 py-3 text-sm text-muted-foreground">
                {tree.chrome.emptySearchLabel(tree.searchText.trim())}
              </div>
            ) : tree.searchResults.map((entry) => (
              <TreeSearchResultRow
                key={entry.uri}
                entry={entry}
                isSelected={false}
                podRootUri={tree.podRootUri}
                onOpen={() => tree.openSearchResult(entry)}
              />
            ))}
            <FilesBodySearchSection query={tree.searchText} search={bodySearch} />
          </div>
        ) : (
          <div className="w-full max-w-full overflow-hidden py-1" role="tree" aria-label={tree.chrome.treeLabel}>
            {tree.rootLoading ? (
              <TreeRootSkeleton label={tree.chrome.rootLoadingLabel} />
            ) : tree.rootError ? (
              <div className="px-4 py-3 text-sm text-destructive">{tree.chrome.rootErrorLabel}</div>
            ) : explorer.rows.map((row) => {
              if (row.kind === 'group') {
                return (
                  <div
                    key={row.id}
                    role="presentation"
                    className="px-3 pb-1 pt-3 text-[11px] font-medium text-muted-foreground"
                  >
                    {row.label}
                  </div>
                )
              }
              if (row.kind !== 'entry') {
                return (
                  <div
                    key={row.id}
                    role="treeitem"
                    aria-level={row.depth + 1}
                    className="flex h-7 items-center truncate px-2 text-xs text-muted-foreground"
                    style={{ paddingLeft: `${28 + row.depth * 14}px` }}
                  >
                    <span className="min-w-0 flex-1 truncate">{row.label}</span>
                  </div>
                )
              }
              const entry = row.entry
              const selected = tree.isEntrySelected(entry)
              return (
                <FilesExplorerRow
                  key={row.id}
                  uri={entry.uri}
                  name={row.label}
                  iconKind={row.iconKind}
                  depth={row.depth}
                  expandable={row.expandable}
                  expanded={row.expanded}
                  selected={selected}
                  focusable={selected || (!explorer.rows.some((candidate) => candidate.kind === 'entry' && tree.isEntrySelected(candidate.entry)) && firstEntryUri === row.id)}
                  favorite={tree.isEntryFavorite(entry)}
                  metadataWarning={row.metadataWarning}
                  onToggle={() => explorer.toggleFolder(entry.uri)}
                  onSelect={() => tree.activateEntry(entry)}
                  onOpen={() => tree.activateEntry(entry)}
                  onToggleFavorite={() => tree.toggleEntryFavorite(entry)}
                  onKeyCommand={(key) => explorer.handleRowKeyDown(entry.uri, key)}
                  renderContextMenu={() => null}
                />
              )
            })}
          </div>
        )}
      </ScrollArea>
    </ListPaneShell>
    )
  )
}

export default FilesTreePane
