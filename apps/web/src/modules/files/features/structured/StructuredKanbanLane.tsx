import { type HTMLAttributes, type KeyboardEvent, type ReactNode, useCallback, useState } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ChevronDown, ChevronRight, GripVertical, MoreHorizontal, Plus } from 'lucide-react'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import { cn } from '@/lib/utils'
import { structuredOptionTone } from '../../domain/structured/structured-option-color'
import type { StructuredKanbanDisplayColumn } from './structured-kanban-view-model'

export function StructuredKanbanLane({
  column,
  collapsed,
  isDropTarget,
  showEndDropPlaceholder = isDropTarget,
  children,
  laneSortableId,
  onToggleCollapsed,
  onKeyboardReorder,
  onQuickCreate,
  onRename,
  onRemove,
  ...dropProps
}: {
  column: StructuredKanbanDisplayColumn
  collapsed: boolean
  isDropTarget: boolean
  showEndDropPlaceholder?: boolean
  children?: ReactNode
  laneSortableId?: string
  onToggleCollapsed: (columnId: string) => void
  onKeyboardReorder?: (columnId: string, direction: 'left' | 'right') => void
  onQuickCreate?: (columnId: string, subject: string) => void | Promise<unknown>
  onRename?: (columnId: string, label: string) => void
  /** Only lanes added by hand (and still empty) can be removed. */
  onRemove?: (columnId: string) => void
} & HTMLAttributes<HTMLElement>) {
  const { setNodeRef: setDropNodeRef, isOver } = useDroppable({ id: column.id })
  const {
    attributes,
    listeners,
    setNodeRef: setSortableNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: laneSortableId ?? `lane:${column.id}` })
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState('')
  const [creatingError, setCreatingError] = useState<string | null>(null)
  const [creatingSaving, setCreatingSaving] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [renameDraft, setRenameDraft] = useState(column.label)
  const setNodeRef = useCallback((node: HTMLElement | null) => {
    setDropNodeRef(node)
    setSortableNodeRef(node)
  }, [setDropNodeRef, setSortableNodeRef])
  const style = {
    ...dropProps.style,
    transform: CSS.Transform.toString(transform),
    transition,
  }
  const commitDraft = async () => {
    const title = draft.trim()
    if (!title || !onQuickCreate || creatingSaving) return
    setCreatingError(null)
    setCreatingSaving(true)
    try {
      const created = await onQuickCreate(column.id, title)
      if (created === false) {
        setCreatingError('创建失败，请重试')
        return
      }
      setDraft('')
      setCreating(false)
    } catch {
      setCreatingError('创建失败，请重试')
    } finally {
      setCreatingSaving(false)
    }
  }
  const cancelDraft = () => {
    setDraft('')
    setCreatingError(null)
    setCreating(false)
  }
  const handleDraftKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void commitDraft()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      cancelDraft()
    }
  }
  const handleReorderKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      onKeyboardReorder?.(column.id, event.key === 'ArrowLeft' ? 'left' : 'right')
      return
    }
    listeners?.onKeyDown?.(event)
  }

  return (
    <section
      ref={setNodeRef}
      {...dropProps}
      style={style}
      aria-label={column.ariaLabel}
      className={cn(
        collapsed ? 'w-14' : 'w-72',
        'max-h-[calc(100vh-18rem)] shrink-0 overflow-hidden rounded-md border border-border/40 bg-muted/20 transition-colors',
        (isDropTarget || isOver) && 'border-primary/50 bg-primary/5',
        isDragging && 'opacity-70',
        dropProps.className,
      )}
      data-kanban-column={column.id}
      data-dnd-kit-droppable="true"
      data-lane-collapsed={collapsed ? 'true' : 'false'}
      data-lane-width={collapsed ? '56' : '288'}
      data-drop-target={isDropTarget || isOver ? 'true' : 'false'}
    >
      <div className="sticky top-0 z-10 flex min-h-10 items-center justify-between gap-2 border-b border-border/40 bg-background/95 px-2 py-1.5">
        <button
          type="button"
          aria-label={`调整 ${column.label} 的顺序`}
          title="拖动调整列的顺序"
          className="inline-flex h-6 w-6 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing"
          data-kanban-lane-handle="true"
          {...attributes}
          {...listeners}
          onKeyDown={handleReorderKeyDown}
        >
          <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={collapsed ? `展开 ${column.label}` : `折叠 ${column.label}`}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => onToggleCollapsed(column.id)}
        >
          {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
        {renaming ? (
          <input
            autoFocus
            aria-label={`重命名 ${column.label}`}
            className="h-7 min-w-0 flex-1 rounded border border-border bg-background px-1.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0"
            value={renameDraft}
            onChange={(event) => setRenameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                if (renameDraft.trim()) onRename?.(column.id, renameDraft.trim())
                setRenaming(false)
              }
              if (event.key === 'Escape') setRenaming(false)
            }}
            onBlur={() => {
              if (renameDraft.trim() && renameDraft.trim() !== column.label) onRename?.(column.id, renameDraft.trim())
              setRenaming(false)
            }}
          />
        ) : (
          <p className={cn('min-w-0 flex-1 truncate', collapsed && 'sr-only')}>
            <span
              data-kanban-lane-chip="true"
              className={cn('inline-block max-w-full truncate rounded px-1.5 py-0.5 align-middle text-xs font-medium', structuredOptionTone(column.label).chip)}
            >
              {column.label}
            </span>
          </p>
        )}
        <span className="shrink-0 text-[10px] text-muted-foreground">{column.cardCountLabel}</span>
        {!collapsed && !renaming && (onRename || onRemove) ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`${column.label} 的更多操作`}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {onRename ? (
                <DropdownMenuItem onSelect={() => { setRenameDraft(column.label); setRenaming(true) }}>改名字</DropdownMenuItem>
              ) : null}
              {onRemove && column.cards.length === 0 ? <DropdownMenuItem onSelect={() => onRemove(column.id)}>去掉这一列</DropdownMenuItem> : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {collapsed ? null : (
        <div className="max-h-[calc(100vh-20.5rem)] space-y-2 overflow-y-auto p-2">
          {children}
          {column.cards.length === 0 && !showEndDropPlaceholder && !isOver ? (
            <p data-kanban-empty-lane="true" className="rounded-md border border-dashed border-border/50 px-2 py-4 text-center text-[11px] text-muted-foreground">
              还没有卡片，把卡片拖到这里
            </p>
          ) : null}
          {showEndDropPlaceholder || (isOver && !isDropTarget) ? (
            <div
              aria-label={`将卡片放入 ${column.label}`}
              className="h-10 rounded-md border border-dashed border-primary/50 bg-primary/5"
              data-kanban-drop-placeholder="true"
            />
          ) : null}
          {creating ? (
            <div className="space-y-1">
              <input
                autoFocus
                aria-label={`${column.label} 里新卡片的标题`}
                aria-invalid={creatingError ? 'true' : undefined}
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0"
                value={draft}
                disabled={creatingSaving}
                onChange={(event) => {
                  setDraft(event.target.value)
                  setCreatingError(null)
                }}
                onKeyDown={handleDraftKeyDown}
                onBlur={() => {
                  if (!draft.trim() && !creatingSaving) cancelDraft()
                }}
              />
              {creatingError ? <p className="text-[10px] text-destructive">{creatingError}</p> : null}
            </div>
          ) : onQuickCreate ? (
            <button
              type="button"
              aria-label={`添加卡片到 ${column.label}`}
              className="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => setCreating(true)}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              卡片
            </button>
          ) : null}
        </div>
      )}
    </section>
  )
}
