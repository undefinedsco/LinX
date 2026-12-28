import { Check, RotateCcw, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import { useOverviewAutonomy } from '../data/overview-collections'

export interface OverviewAutonomyPanelProps {
  workspaceUri?: string | null
  className?: string
}

/**
 * Cross-project audit feed for AI auto-decisions paired with the user's active
 * authorization rules. Ready for Stage 2B to mount inside the inbox bell view.
 */
export function OverviewAutonomyPanel({ workspaceUri, className }: OverviewAutonomyPanelProps) {
  const { aiDecisions, grants, grantUseCounts, actions } = useOverviewAutonomy(workspaceUri)

  return (
    <ScrollArea className={cn('h-full', className)}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:p-6">
        <section aria-label="AI 已代决" className="space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-foreground">AI 已代决（{aiDecisions.length}）</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">按你允许的规则自动处理的事，没有打扰你；随时可以认可或改回问你。</p>
          </div>

          {aiDecisions.length === 0 ? (
            <div className="rounded-md border border-border/70 bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground">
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
                      {item.reviewed ? (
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

        <section aria-label="允许自动处理的规则" className="space-y-3">
          <div>
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
              允许自动处理的规则（{grants.length}）
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">在这些范围内 LinX 会帮你想好先做；不放心随时可以收回。</p>
          </div>

          {grants.length === 0 ? (
            <div className="rounded-md border border-border/70 bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground">
              还没有允许自动处理的规则
            </div>
          ) : (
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
          )}
        </section>
      </div>
    </ScrollArea>
  )
}
