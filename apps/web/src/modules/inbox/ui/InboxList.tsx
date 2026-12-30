import type { KeyboardEvent, ReactNode } from 'react'
import { ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ScrollArea } from '@/components/ui/scroll-area'
import { withAssistantName } from '@/lib/assistant-name'
import { cn } from '@/lib/utils'
import type { InboxAutoWaitingView, InboxListItemView } from '../domain/inbox-item'
import type { InboxFilter } from '../domain/utils'
import { signInStatusLabel } from '../domain/agent-sign-in'
import { formatInboxStatusLabel } from '../domain/presentation'
import { DecisionStamp } from './AssistantDecision'

export interface InboxListProps {
  filter: InboxFilter
  setFilter: (filter: InboxFilter) => void
  selectedItemId: string | null
  selectItem: (id: string | null) => void
  items: InboxListItemView[]
  isLoading: boolean
  isError?: boolean
  liveUnavailable?: boolean
  isRefreshing?: boolean
  onRefresh?: () => void
  summary: { total: number; pending: number; audit: number; autoWaiting: number; autoApproved: number }
  autoWaiting: InboxAutoWaitingView[]
  onApproveWaiting: (id: string) => void
  onRejectWaiting: (id: string) => void
  onTakeOverWaiting: (id: string) => void
  /** The name the person gave the assistant. */
  assistantName?: string
  /** Kinds of requests the person took back from the assistant. */
  takenBackKinds?: Array<{ id: string; label: string }>
  onGiveBackKind?: (id: string) => void
  selectedIndex: number
  onItemKeyDown: (index: number, event: KeyboardEvent<HTMLButtonElement>) => void
  registerItemRef: (index: number, node: HTMLButtonElement | null) => void
  /** No network (W7b): requests can be read but not decided. */
  offline?: boolean
  /** Optional callback to reveal group chat invitation authorization from the overflow menu. */
  onEnableGroupInvites?: () => void
  /** Compact mobile utility trigger rendered at the right of the header. */
  compactNavigation?: ReactNode
  /** Optional banner slot rendered at the top of the inbox list (e.g. group chat invitations). */
  topSlot?: ReactNode
}

const EMPTY_COPY: Record<InboxFilter, { title: string; hint?: string }> = {
  pending: { title: '没有要决定的事', hint: '需要你决定、回答或登录时会出现在这里；过期的登录请求可在“已处理”查看' },
  done: { title: '还没有处理过的事', hint: '已处理的会保留 30 天' },
  audit: { title: '还没有活动记录' },
  review: { title: 'LinX 还没有替你批过什么', hint: '它按你的授权自动通过的事会出现在这里' },
  autonomy: { title: 'AI 已代决与放权规则', hint: '在右侧查看和收回已允许自动处理的规则' },
  all: { title: '收件箱是空的' },
}

/** The resource a request touches, named the way a person would recognise it. */
function shortResourceName(iri: string): string {
  const withoutFragment = iri.split('#')[0] ?? iri
  const segment = withoutFragment.split('/').filter(Boolean).pop() ?? withoutFragment
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

function describeStatus(item: InboxListItemView): { label: string; waiting: boolean } {
  const isActive = item.status === 'pending' || item.status === 'handling'
  if (item.category === 'auth_required' && item.kind === 'approval') {
    return { label: signInStatusLabel(item.status), waiting: item.status === 'pending' }
  }
  if (item.category === 'auth_required') {
    return item.status === 'resolved' ? { label: '已完成', waiting: false } : { label: '待登录', waiting: true }
  }
  if (item.kind === 'approval' && item.status === 'pending') return { label: '待批准', waiting: true }
  if (item.kind === 'input_request' && isActive) return { label: '待回答', waiting: true }
  return { label: formatInboxStatusLabel(item.status) ?? '', waiting: false }
}

function SegmentButton({ active, onClick, children }: {
  active: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'h-6 rounded-[5px] px-2 text-xs transition-colors max-md:min-h-11 max-md:min-w-11 max-md:px-2.5',
        active ? 'bg-card font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {children}
    </button>
  )
}

export function InboxList({
  filter,
  setFilter,
  selectedItemId,
  selectItem,
  items,
  isLoading,
  isError = false,
  liveUnavailable = false,
  isRefreshing = false,
  onRefresh,
  summary,
  autoWaiting,
  onApproveWaiting,
  onRejectWaiting,
  onTakeOverWaiting,
  assistantName = 'LinX',
  takenBackKinds = [],
  onGiveBackKind,
  selectedIndex,
  onItemKeyDown,
  registerItemRef,
  offline = false,
  onEnableGroupInvites,
  compactNavigation,
  topSlot,
}: InboxListProps) {
  const isReview = filter === 'review'
  const isAutonomy = filter === 'autonomy'
  const isActivityLog = filter === 'audit' || isReview || isAutonomy
  const backLabel = '返回收件箱'
  const empty = EMPTY_COPY[filter]
  const assistantWaiting = autoWaiting.filter((row) => row.assistantLine !== undefined)
  const grantWaiting = autoWaiting.filter((row) => row.assistantLine === undefined)

  return (
    <div className="flex h-full flex-col bg-layout-list-item">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-layout-list-header px-3 max-md:h-auto max-md:min-h-14 max-md:py-1">
        {isActivityLog ? (
          <>
            <button
              type="button"
              onClick={() => setFilter('pending')}
              aria-label={backLabel}
              className="-ml-1 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-layout-list-hover hover:text-foreground max-md:min-h-11 max-md:min-w-11"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
              {isAutonomy ? 'AI 已代决与放权规则' : isReview ? 'LinX 自动通过的' : '活动记录'}
            </h2>
            {compactNavigation}
            {onRefresh ? (
              <button type="button" aria-label="刷新收件箱" aria-busy={isRefreshing} onClick={onRefresh}
                className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-layout-list-hover max-md:min-h-11 max-md:min-w-11">
                {isRefreshing ? '刷新中…' : '刷新'}
              </button>
            ) : null}
          </>
        ) : (
          <>
            <h2 className="truncate text-sm font-semibold text-foreground">收件箱</h2>
            <div role="group" aria-label="收件箱视图" className="ml-auto flex shrink-0 items-center gap-0.5 rounded-md bg-muted p-0.5">
              <SegmentButton active={filter === 'pending'} onClick={() => setFilter('pending')}>
                待处理{summary.pending > 0 ? ` ${summary.pending > 99 ? '99+' : summary.pending}` : ''}
              </SegmentButton>
              <SegmentButton active={filter === 'done'} onClick={() => setFilter('done')}>已处理</SegmentButton>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="更多操作"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-layout-list-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 max-md:min-h-11 max-md:min-w-11"
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {onRefresh ? (
                  <DropdownMenuItem aria-label="刷新收件箱" aria-busy={isRefreshing} onSelect={onRefresh}>
                    {isRefreshing ? '刷新中…' : '刷新收件箱'}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onSelect={() => setFilter('audit')}>
                  活动记录
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setFilter('autonomy')}>
                  AI 已代决与放权规则
                </DropdownMenuItem>
                {onEnableGroupInvites ? (
                  <DropdownMenuItem onSelect={onEnableGroupInvites}>
                    开启群聊邀请
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
            {compactNavigation}
          </>
        )}
      </div>

      {isError ? <div role="alert" className="shrink-0 border-b border-border px-4 py-2 text-xs text-muted-foreground">
        {liveUnavailable ? '实时更新暂不可用，请刷新收件箱获取最新内容。' : '收件箱读取失败，显示的内容可能不是最新的。'}
        <button type="button" onClick={onRefresh} className="ml-2 text-primary max-md:min-h-11 max-md:min-w-11">重试</button>
      </div> : null}
      {offline ? (
        <p role="status" className="shrink-0 border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          没有网络，恢复后才能处理
        </p>
      ) : null}
      {!isActivityLog ? topSlot : null}
      <ScrollArea className="flex-1">
        {isAutonomy ? (
          <div className="px-4 py-6 text-xs text-muted-foreground">
            <p className="text-sm font-medium text-foreground">AI 已代决与放权规则</p>
            <p className="mt-1">这里汇总所有项目的自动代决记录与你当前允许自动处理的规则，可随时认可或收回。</p>
          </div>
        ) : (
        <div role="listbox" aria-label={isReview ? 'LinX 自动通过的' : isActivityLog ? '活动记录' : '收件箱'} aria-orientation="vertical" className="py-1">
          {isLoading && (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">正在读取…</p>
          )}

          {!isLoading && !isError && items.length === 0 && (
            <div className="px-4 py-10 text-center">
              <p className="text-sm text-foreground">{empty.title}</p>
              {empty.hint ? <p className="mt-1 text-xs text-muted-foreground">{empty.hint}</p> : null}
            </div>
          )}

          {isReview ? <p className="px-4 pb-1 pt-2 text-xs text-muted-foreground">对外发送、花钱、删除只有你单独授权过才会出现在这里。</p> : null}

          {filter === 'pending' && assistantWaiting.length > 0 ? (
            <section aria-label={withAssistantName('{名}正在定', assistantName)} className="mb-2">
              <h3 className="px-4 pb-1 pt-2 text-xs text-muted-foreground">{withAssistantName('{名}正在定', assistantName)} · {assistantWaiting.length}</h3>
              {assistantWaiting.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => selectItem(row.id)}
                  className={cn(
                    'flex w-full items-center gap-3 px-4 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50',
                    row.id === selectedItemId ? 'bg-layout-list-selected' : 'hover:bg-layout-list-hover',
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-foreground">{row.title}</span>
                    <span className="mt-0.5 block truncate text-xs tabular-nums text-muted-foreground">{row.assistantLine}</span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
              ))}
            </section>
          ) : null}

          {filter === 'done' && takenBackKinds.length > 0 ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 pb-2 pt-2 text-xs text-muted-foreground">
              <span>只问你的：</span>
              {takenBackKinds.map((kind) => (
                <span key={kind.id} className="flex items-center gap-1 rounded-md border border-border bg-card pl-2 text-foreground">
                  {kind.label}
                  <button
                    type="button"
                    aria-label={withAssistantName(`把“${kind.label}”交还给{名}`, assistantName)}
                    onClick={() => onGiveBackKind?.(kind.id)}
                    className="rounded-md px-2 py-1 text-primary hover:underline max-md:min-h-11 max-md:min-w-11"
                  >
                    交还
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          {items.map((item, index) => {
            const isSelected = item.id === selectedItemId
            const tabbable = isSelected || (selectedIndex < 0 && index === 0)
            const status = describeStatus(item)
            const detail = item.approvalTarget ? shortResourceName(item.approvalTarget) : item.description

            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                tabIndex={tabbable ? 0 : -1}
                ref={(node) => registerItemRef(index, node)}
                onKeyDown={(event) => onItemKeyDown(index, event)}
                onClick={() => selectItem(item.id)}
                className={cn(
                  'flex w-full items-center gap-3 px-4 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 focus-visible:ring-offset-0',
                  isSelected ? 'bg-layout-list-selected' : 'hover:bg-layout-list-hover',
                )}
              >
                <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  {status.waiting ? <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" /> : null}
                  <p className="min-w-0 flex-1 truncate text-sm text-foreground">{item.title}</p>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{item.formattedTime}</span>
                </div>
                <p
                  className="mt-0.5 truncate text-xs text-muted-foreground"
                  title={item.approvalTarget ?? undefined}
                >
                  {item.assistant && !item.expired ? item.description : (
                    <>
                      <span className={cn(status.waiting && 'text-primary')}>{item.autoApproved ? 'LinX 替你批准' : item.expired ? '已过期' : status.label}</span>
                      {status.label && detail ? ' · ' : ''}
                      {detail}
                    </>
                  )}
                </p>
                </div>
                {item.stamp ? <DecisionStamp verdict={item.stamp.verdict} assistantName={item.stamp.assistantName} /> : null}
              </button>
            )
          })}

          {filter === 'pending' && grantWaiting.length > 0 ? (
            <section aria-label="LinX 会自动通过" className="mt-2">
              <h3 className="px-4 pb-1 pt-2 text-xs text-muted-foreground">LinX 会自动通过 · {grantWaiting.length}</h3>
              <ul className="mx-3 overflow-hidden rounded-lg bg-card">
                {grantWaiting.map((row) => (
                  <li key={row.id} className="border-b border-border px-3 py-2 last:border-b-0">
                    <button
                      type="button"
                      onClick={() => selectItem(row.id)}
                      className={cn('block w-full rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-0', row.id === selectedItemId && 'font-medium')}
                    >
                      <span className="block truncate text-sm text-foreground">{row.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {row.remainingLabel} · {row.confidenceLabel}{row.detail ? ` · ${row.detail}` : ''}
                      </span>
                    </button>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      <button type="button" onClick={() => onApproveWaiting(row.id)} className="h-6 rounded-md border border-border px-2 text-xs text-foreground outline-none hover:bg-layout-list-hover focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0 max-md:min-h-11 max-md:min-w-11 max-md:px-3">现在批准</button>
                      <button type="button" onClick={() => onRejectWaiting(row.id)} className="h-6 rounded-md border border-border px-2 text-xs text-foreground outline-none hover:bg-layout-list-hover focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0 max-md:min-h-11 max-md:min-w-11 max-md:px-3">拒绝</button>
                      <button type="button" onClick={() => onTakeOverWaiting(row.id)} className="h-6 rounded-md border border-border px-2 text-xs text-foreground outline-none hover:bg-layout-list-hover focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0 max-md:min-h-11 max-md:min-w-11 max-md:px-3">我来判断</button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {!isActivityLog && summary.autoApproved > 0 ? (
            <button
              type="button"
              onClick={() => setFilter('review')}
              className="mx-3 mt-2 flex h-10 w-[calc(100%-1.5rem)] items-center justify-between rounded-lg bg-card px-3 text-sm text-foreground hover:bg-layout-list-hover"
            >
              LinX 自动通过的 · {summary.autoApproved}
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            </button>
          ) : null}
          {!isActivityLog ? (
            <button
              type="button"
              onClick={() => setFilter('autonomy')}
              className="mx-3 mt-2 flex h-10 w-[calc(100%-1.5rem)] items-center justify-between rounded-lg bg-card px-3 text-sm text-foreground hover:bg-layout-list-hover"
            >
              AI 已代决与放权规则
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            </button>
          ) : null}
        </div>
        )}
      </ScrollArea>
    </div>
  )
}
