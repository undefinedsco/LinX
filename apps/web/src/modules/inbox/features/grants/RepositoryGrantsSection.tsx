import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  useRepositoryGrants,
  useRepositoryGrantToggle,
  type RepositoryGrantItem,
  type RepositoryGrantsStatus,
  type RepositoryToggleInput,
} from '../../data/repository-grants'
import { REPOSITORY_STATUS_NOTE, type RepositoryGrantStatus, type RepositoryOperationKey } from '../../domain/repository-grants'

/** What stays asked whatever is switched on; these are program rules, not choices. */
const ALWAYS_ASKED = '联网、安装依赖、git 写操作、仓库副本以外的读写'

export interface RepositoryGrantsPanelProps {
  status: RepositoryGrantsStatus
  items: readonly RepositoryGrantItem[]
  /** `仓库:操作` → the position that switch keeps while its write is pending. */
  pending: Readonly<Record<string, boolean>>
  /** `仓库:操作` → why the last write failed ('' when there is no detail). */
  errors: Readonly<Record<string, string>>
  onToggle: (input: RepositoryToggleInput) => void
  onRetry: () => void
}

/** 电脑上的 AI 在登记过的仓库里，哪些事不用再问。 */
export function RepositoryGrantsSection() {
  const { status, items, retry, ownerWebId } = useRepositoryGrants()
  const { toggle, pending, errors } = useRepositoryGrantToggle(ownerWebId)
  return <RepositoryGrantsPanel status={status} items={items} pending={pending} errors={errors} onToggle={(input) => { void toggle(input) }} onRetry={retry} />
}

export function RepositoryGrantsPanel({ status, items, pending, errors, onToggle, onRetry }: RepositoryGrantsPanelProps) {
  return (
    <section aria-label="电脑上的仓库" className="flex flex-col gap-3">
      <div>
        <h3 className="text-xs text-muted-foreground">电脑上的仓库</h3>
        <p className="mt-1 text-sm text-muted-foreground">打开后，电脑上的 AI 在这个仓库的副本里做这件事不再逐次问你；随时可以关掉。</p>
      </div>

      {status === 'loading' ? (
        <p role="status" className="rounded-lg border border-border px-4 py-6 text-center text-sm text-muted-foreground">正在读取仓库和授权…</p>
      ) : status === 'error' ? (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <p>没能读取仓库或授权，所以这里不显示开关状态。这不代表没有授权。</p>
          <Button size="sm" variant="outline" className="min-h-9" onClick={onRetry}>重新读取</Button>
        </div>
      ) : items.length === 0 ? (
        <p className="rounded-lg border border-border px-4 py-6 text-center text-sm text-muted-foreground">
          还没有登记仓库。在电脑上进入项目目录，运行 <code className="rounded bg-muted px-1 py-0.5 text-xs">xpod worker repo add .</code> 登记后会出现在这里。
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {items.map((item) => (
            <RepositoryCard key={item.id} item={item} pending={pending} errors={errors} onToggle={onToggle} />
          ))}
        </div>
      )}

      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <p>始终会问：{ALWAYS_ASKED}。</p>
        <p>每台电脑还有自己设的上限，这里看不到；超出那台电脑的上限时，即使打开了也可能仍会询问。</p>
      </div>
    </section>
  )
}

function RepositoryCard({ item, pending, errors, onToggle }: Pick<RepositoryGrantsPanelProps, 'pending' | 'errors' | 'onToggle'> & { item: RepositoryGrantItem }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border" role="group" aria-label={item.title}>
      <div className="flex min-h-11 flex-wrap items-center gap-x-2 border-b border-border px-3 py-2">
        <span className="min-w-0 break-words text-sm font-medium text-foreground">{item.title}</span>
        {item.defaultBranch ? <span className="text-xs text-muted-foreground">默认分支 {item.defaultBranch}</span> : null}
      </div>
      {item.iri ? null : <p className="border-b border-border px-3 py-2 text-xs text-muted-foreground">没能确定这个仓库的位置，暂时不能授权。</p>}
      {item.operations.map(({ operation, state }, index) => (
        <OperationRow
          key={operation.key}
          item={item}
          operation={operation}
          status={state.status}
          pendingPosition={pending[`${item.id}:${operation.key}`]}
          error={errors[`${item.id}:${operation.key}`]}
          last={index === item.operations.length - 1}
          onToggle={onToggle}
        />
      ))}
    </div>
  )
}

function OperationRow({ item, operation, status, pendingPosition, error, last, onToggle }: {
  item: RepositoryGrantItem
  operation: RepositoryGrantItem['operations'][number]['operation']
  status: RepositoryGrantStatus
  pendingPosition: boolean | undefined
  error: string | undefined
  last: boolean
  onToggle: RepositoryGrantsPanelProps['onToggle']
}) {
  const isPending = pendingPosition !== undefined
  const checked = isPending ? pendingPosition : status === 'allowed'
  // A denied operation is the person's own choice; it is shown, not overridden here.
  const disabled = isPending || !item.iri || status === 'denied'
  const controlId = `repository-grant-${item.id}-${operation.key}`
  const note = status === 'allowed' || status === 'off' ? null : REPOSITORY_STATUS_NOTE[status]
  const failed = error !== undefined
  return (
    <div className={cn('px-3', !last && 'border-b border-border')}>
      <div className="flex min-h-11 items-center justify-between gap-3 py-1.5">
        <label htmlFor={controlId} className={cn('flex min-w-0 flex-1 flex-col py-0.5', disabled ? 'cursor-not-allowed' : 'cursor-pointer')}>
          <span className="text-sm text-foreground">{operation.label}</span>
          <span className={cn('text-xs', note ? 'text-warning' : 'text-muted-foreground')}>
            {isPending ? '正在保存…' : note ?? (checked ? `不再询问：${operation.effect}` : `每次询问：${operation.effect}`)}
          </span>
        </label>
        <Switch
          id={controlId}
          checked={checked}
          disabled={disabled}
          // The visible track is 24px high; the invisible padding makes the touch target 44px.
          className="relative after:absolute after:-inset-2.5 after:content-['']"
          aria-label={`${operation.label} ${item.title}`}
          onCheckedChange={(on) => onToggle({ item, operation: operation.key as RepositoryOperationKey, on })}
        />
      </div>
      {failed ? (
        <p role="alert" className="pb-2 text-xs text-destructive">
          没能保存，开关保持原样。{error ? `（${error}）` : ''}
        </p>
      ) : null}
    </div>
  )
}
