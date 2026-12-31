import { useMemo, type ReactNode, type Ref } from 'react'
import { ChevronLeft, MoreHorizontal } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import {
  LIST_PANE_HEADER_CLASS,
  LIST_PANE_HEADER_ICON_BUTTON_ACTIVE_CLASS,
  LIST_PANE_HEADER_ICON_BUTTON_CLASS,
  ListPaneSearchHeader,
} from './ListPaneSearchHeader'
import { useRegisterCompactMoreMenuExtras } from './compact-more-menu-extras'

export interface ListPaneShellProps {
  /** Outer pane testid / accessible label. */
  testId?: string
  ariaLabel?: string
  className?: string

  /** Unified search bar config. */
  headerTestId?: string
  headerAriaLabel?: string
  searchValue?: string
  onSearchChange?: (value: string) => void
  searchPlaceholder?: string
  searchInputAriaLabel?: string
  clearSearchLabel?: string
  searchShortcutHint?: string
  searchInputRef?: Ref<HTMLInputElement>

  /** A fixed menu (我, 设置) has nothing to search: its title takes the place of the search box. */
  title?: { text: string; level?: 1 | 2 }

  /** A secondary list opened from this pane: a way back and its title take the place of the search box. */
  back?: { title: string; label: string; onBack: () => void }

  /** Optional single primary right-side action (typically `+`). */
  primaryAction?: ReactNode

  /**
   * Pane-specific filter/sort/browse actions tucked inside `⋯` (更多).
   * - On desktop (`!compact`), rendered inside the trailing `⋯` button.
   * - On compact/mobile inside `PrimaryLayout`, merged into the top of the
   *   single existing `CompactMoreMenu` (no duplicate `⋯` buttons).
   * - On compact/mobile rendered standalone without provider, falls back to a
   *   trailing `⋯` button so tests and isolated previews remain interactive.
   */
  moreMenuContent?: ReactNode
  moreMenuActive?: boolean
  moreMenuLabel?: string
  moreMenuTitle?: string
  moreMenuContentClassName?: string

  /** Compact/mobile shell flag and right-side shell navigation (bell + ⋯). */
  compact?: boolean
  compactNavigation?: ReactNode

  /** Optional sub-header strip (breadcrumbs, inline create form, status banner). */
  subHeader?: ReactNode

  /** Main list body slot. */
  children: ReactNode

  /** Optional footer, overlays, and dialogs. */
  footer?: ReactNode
}

/**
 * Unified frame for every list pane across LinX (Chat, Files, FilesTree,
 * Projects, Contacts, Favorites).
 *
 * Top bar grammar everywhere:
 *   `[ 搜索框 (flush-left, h-8) ] [ + ] [ (🔔) ⋯ 更多 ]`
 * Views of one list (such as 待处理 / 已处理) go in `subHeader`, never beside the
 * search box. `src/components/layout/list-pane-layout.test.ts` keeps panes from
 * building a header of their own.
 */
export function ListPaneShell({
  testId,
  ariaLabel,
  className,
  headerTestId,
  headerAriaLabel,
  searchValue = '',
  onSearchChange = () => undefined,
  searchPlaceholder = '搜索',
  searchInputAriaLabel,
  clearSearchLabel = '清除搜索',
  searchShortcutHint,
  searchInputRef,
  title,
  back,
  primaryAction,
  moreMenuContent,
  moreMenuActive = false,
  moreMenuLabel = '更多',
  moreMenuTitle,
  moreMenuContentClassName = 'min-w-48',
  compact = false,
  compactNavigation,
  subHeader,
  children,
  footer,
}: ListPaneShellProps) {
  const extrasEntry = useMemo(
    () => (moreMenuContent ? { content: moreMenuContent, active: moreMenuActive } : null),
    [moreMenuActive, moreMenuContent],
  )
  const hasCompactMenuProvider = useRegisterCompactMoreMenuExtras(
    Boolean(compact && compactNavigation && moreMenuContent),
    extrasEntry,
  )

  const shouldRenderLocalMoreButton = Boolean(
    moreMenuContent && !(compact && compactNavigation && hasCompactMenuProvider),
  )

  const actions = (
    <>
      {primaryAction}
      {shouldRenderLocalMoreButton ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={moreMenuLabel}
              title={moreMenuTitle ?? moreMenuLabel}
              className={cn(
                LIST_PANE_HEADER_ICON_BUTTON_CLASS,
                moreMenuActive && LIST_PANE_HEADER_ICON_BUTTON_ACTIVE_CLASS,
              )}
            >
              <MoreHorizontal strokeWidth={1.75} className="h-4 w-4" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className={moreMenuContentClassName}>
            {moreMenuContent}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {compact ? compactNavigation : null}
    </>
  )

  const Heading = title?.level === 1 ? 'h1' : 'h2'

  return (
    <div
      data-testid={testId}
      aria-label={ariaLabel}
      className={cn('flex h-full w-full min-w-0 flex-1 flex-col bg-layout-list-item', className)}
    >
      {back ? (
        <div data-testid={headerTestId} className={LIST_PANE_HEADER_CLASS}>
          <button
            type="button"
            onClick={back.onBack}
            aria-label={back.label}
            className={LIST_PANE_HEADER_ICON_BUTTON_CLASS}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{back.title}</h2>
          {actions}
        </div>
      ) : title ? (
        <div data-testid={headerTestId} className={LIST_PANE_HEADER_CLASS}>
          <Heading className="min-w-0 flex-1 truncate px-1 text-sm font-semibold text-foreground sm:px-0">{title.text}</Heading>
          {actions}
        </div>
      ) : (
        <ListPaneSearchHeader
          testId={headerTestId}
          ariaLabel={headerAriaLabel}
          value={searchValue}
          onChange={onSearchChange}
          placeholder={searchPlaceholder}
          inputAriaLabel={searchInputAriaLabel}
          clearLabel={clearSearchLabel}
          shortcutHint={searchShortcutHint}
          inputRef={searchInputRef}
          actions={actions}
        />
      )}
      {subHeader}
      {children}
      {footer}
    </div>
  )
}
