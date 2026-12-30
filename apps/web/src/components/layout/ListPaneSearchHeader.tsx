import type { ReactNode, Ref } from 'react'
import { Search, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export const LIST_PANE_HEADER_CLASS =
  'flex h-12 shrink-0 items-center gap-1.5 border-b border-border bg-layout-list-header px-2 sm:gap-2 sm:px-3'

export const LIST_PANE_HEADER_ICON_BUTTON_CLASS =
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-sm bg-muted/50 text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground max-md:h-11 max-md:w-11'

export const LIST_PANE_HEADER_ICON_BUTTON_ACTIVE_CLASS =
  'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary'

export interface ListPaneSearchHeaderProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  inputAriaLabel?: string
  clearLabel?: string
  shortcutHint?: string
  inputRef?: Ref<HTMLInputElement>
  testId?: string
  /** Optional accessible label for the header toolbar container. */
  ariaLabel?: string
  /** Right-side action buttons (and optional compact navigation slot). */
  actions?: ReactNode
  className?: string
}

/**
 * Shared Level-1 / Level-2 list-pane search header used across Chat, Files,
 * Projects, Contacts, and Favorites. Always keeps the search input flush left
 * with identical height (`h-8`), padding, and border so switching tabs never
 * shifts the search bar.
 */
export function ListPaneSearchHeader({
  value,
  onChange,
  placeholder = '搜索',
  inputAriaLabel,
  clearLabel = '清除搜索',
  shortcutHint,
  inputRef,
  testId,
  ariaLabel,
  actions,
  className,
}: ListPaneSearchHeaderProps) {
  return (
    <div
      data-testid={testId}
      aria-label={ariaLabel}
      className={cn(LIST_PANE_HEADER_CLASS, className)}
    >
      <div className="relative min-w-0 flex-1">
        <Search
          strokeWidth={1.5}
          className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          ref={inputRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onChange('')
          }}
          placeholder={placeholder}
          aria-label={inputAriaLabel ?? placeholder}
          className={cn(
            'h-8 rounded-sm border-0 bg-muted/50 pl-8 pr-8 text-xs transition-colors hover:bg-muted/80 focus:bg-background focus-visible:ring-1',
            shortcutHint && 'sm:pr-14',
          )}
        />
        {value ? (
          <button
            type="button"
            aria-label={clearLabel}
            title={clearLabel}
            onClick={() => onChange('')}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 hover:bg-muted-foreground/20 max-md:right-0 max-md:flex max-md:h-8 max-md:w-8 max-md:items-center max-md:justify-center max-md:hover:bg-transparent"
          >
            <X strokeWidth={1.5} className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
          </button>
        ) : shortcutHint ? (
          <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded bg-background/70 px-1 text-[10px] text-muted-foreground sm:inline-block">
            {shortcutHint}
          </kbd>
        ) : null}
      </div>
      {actions}
    </div>
  )
}
