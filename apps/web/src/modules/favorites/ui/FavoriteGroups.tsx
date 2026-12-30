import { ListPaneSearchHeader } from '@/components/layout/ListPaneSearchHeader'
import { cn } from '@/lib/utils'
import { FAVORITE_GROUPS, type FavoriteGroupFilter } from '../domain/groups'

export interface FavoriteGroupsProps {
  searchText: string
  onSearchChange: (value: string) => void
  group: FavoriteGroupFilter
  counts: Record<FavoriteGroupFilter, number>
  onGroupChange: (group: FavoriteGroupFilter) => void
}

/** K7 left column: 全部收藏 and the five types with counts, plus search. */
export function FavoriteGroups({ searchText, onSearchChange, group, counts, onGroupChange }: FavoriteGroupsProps) {
  const entries: Array<{ id: FavoriteGroupFilter; label: string }> = [{ id: 'all', label: '全部收藏' }, ...FAVORITE_GROUPS]
  return (
    <div className="flex h-full flex-col bg-layout-list-item">
      <ListPaneSearchHeader
        value={searchText}
        onChange={onSearchChange}
        placeholder="搜索收藏"
        clearLabel="清除搜索"
      />
      <div role="tablist" aria-orientation="vertical" aria-label="收藏分类" className="flex flex-col gap-0.5 p-2">
        {entries.map((entry) => {
          const active = group === entry.id
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={`${entry.label} ${counts[entry.id] ?? 0}`}
              onClick={() => onGroupChange(entry.id)}
              className={cn(
                'flex h-9 items-center justify-between rounded-md px-3 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 focus-visible:ring-offset-0',
                active ? 'bg-layout-list-selected font-medium text-foreground' : 'text-muted-foreground hover:bg-layout-list-hover',
              )}
            >
              <span>{entry.label}</span>
              <span className="tabular-nums text-xs opacity-70">{counts[entry.id] ?? 0}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
