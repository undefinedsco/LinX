import { Check, RotateCcw, ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import { useOverviewAutonomy } from '../data/overview-collections'

export interface OverviewAutonomyPanelProps {
  workspaceUri?: string | null
  className?: string
  /** When embedded inside an outer ScrollArea (e.g. Project sub-tab), skip inner ScrollArea. */
  embedded?: boolean
}

function approvalTitle(toolName: string | null | undefined, action: string | null | undefined): string {
  return toolName || action || '需要你确认'
}

/**
 * What waits for the person in a project and what the assistant decided by itself.
 */
export function OverviewAutonomyPanel({
  workspaceUri,
  className,
  embedded = false,
}: OverviewAutonomyPanelProps) {
  const { pendingDecisions, aiDecisions, grants, grantUseCounts, isError, actions } = useOverviewAutonomy(workspaceUri)
  const body = (
    <div
      data-testid="overview-autonomy-panel"
      className={cn(
        'mx-auto flex w-full max-w-3xl flex-col gap-6',
        embedded ? 'p-4' : 'p-4 sm:p-6',
      )}
    >
      {isError ? (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          读取审批规则或记录失败，请稍后重试。
        </p>
      ) : null}

      {/* Given before LinX judged by itself. Nothing is added here any more; each can still be taken back. */}
      {grants.length > 0 ? (
        <section aria-label="以前交给 LinX 的" className="space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-foreground">以前交给 LinX 的（{grants.length}）</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">现在不用再添加，LinX 会自己判断。不想交给它的可以收回。</p>
          </div>
          <div className="divide-y divide-border/60 rounded-md border border-border/70 bg-background">
            {grants.map((grant) => (
              <div key={grant.id} data-testid="autonomy-grant-row" className="flex items-center justify-between gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">
                    {grant.title || grant.summary || grant.action}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                    范围：{grant.target} · 已用 {grantUseCounts.get(grant.id ?? '') ?? 0} 次
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 shrink-0 px-2.5 text-xs [@media(pointer:coarse)]:min-h-10"
                  disabled={actions.revokeGrant.isPending}
                  onClick={() => actions.revokeGrant.mutate(grant)}
                >
                  收回
                </Button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Pending decisions for this project */}
      <section aria-label="待你拍板" className="space-y-3">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <ShieldAlert className="h-4 w-4 text-destructive" aria-hidden="true" />
            待你拍板（{pendingDecisions.length}）
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">LinX 拿不准，或你说过要问你的事。</p>
        </div>

        {pendingDecisions.length === 0 ? (
          <div className="rounded-md border border-border/70 bg-muted/20 px-4 py-5 text-center text-xs text-muted-foreground">
            暂时没有待你拍板的事
          </div>
        ) : (
          <div className="space-y-2">
            {pendingDecisions.map((approval) => (
              <div
                key={approval.id}
                data-testid="autonomy-pending-row"
                className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-3"
              >
                <div className="text-sm font-medium text-foreground">
                  {approvalTitle(approval.toolName, approval.action)}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 px-2.5 text-xs [@media(pointer:coarse)]:min-h-10"
                    disabled={actions.resolveApproval.isPending}
                    onClick={() => actions.resolveApproval.mutate({
                      approval,
                      decision: 'approved',
                    })}
                  >
                    同意
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-xs [@media(pointer:coarse)]:min-h-10"
                    disabled={actions.resolveApproval.isPending}
                    onClick={() => actions.resolveApproval.mutate({
                      approval,
                      decision: 'rejected',
                    })}
                  >
                    不同意
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* What the assistant decided */}
      <section aria-label="AI 已代决" className="space-y-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground">AI 已代决（{aiDecisions.length}）</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">LinX 自己定的事，没有打扰你；随时可以认可或改回问你。</p>
        </div>

        {aiDecisions.length === 0 ? (
          <div className="rounded-md border border-border/70 bg-muted/20 px-4 py-5 text-center text-xs text-muted-foreground">
            暂无 AI 已代决记录
          </div>
        ) : (
          <div className="divide-y divide-border/60 rounded-md border border-border/70 bg-background">
            {aiDecisions.map((item) => (
              <div key={item.id} data-testid="autonomy-ai-decision-row" className="space-y-2 p-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-foreground">{item.title}</span>
                    <span className="rounded-sm bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      风险 {item.risk}
                    </span>
                    {item.reviewed && item.state ? (
                      <span className="rounded-sm bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                        已认可
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{item.reason}</p>
                  {item.grant ? (
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      依据规则：{item.grant.title || item.grant.action}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!item.reviewed ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 px-2 text-xs [@media(pointer:coarse)]:min-h-10"
                      disabled={actions.markReviewed.isPending}
                      onClick={() => actions.markReviewed.mutate(item.approval)}
                    >
                      <Check className="h-3 w-3" aria-hidden="true" />
                      认可
                    </Button>
                  ) : null}
                  {item.grant ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive [@media(pointer:coarse)]:min-h-10"
                      disabled={actions.revokeGrant.isPending}
                      onClick={() => actions.revokeGrant.mutate(item.grant!)}
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      以后这类问我
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )

  if (embedded) {
    return <div className={className}>{body}</div>
  }

  return <ScrollArea className={cn('h-full', className)}>{body}</ScrollArea>
}
