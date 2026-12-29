import { useState } from 'react'
import { Check, Loader2, Plus, RotateCcw, ShieldAlert, ShieldCheck, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import { useOverviewAutonomy, type CreateAutoApprovalGrantInput } from '../data/overview-collections'

export interface OverviewAutonomyPanelProps {
  workspaceUri?: string | null
  className?: string
  /** When embedded inside an outer ScrollArea (e.g. Project sub-tab), skip inner ScrollArea. */
  embedded?: boolean
}

const LOW_RISK_PRESETS: Array<{
  id: string
  label: string
  summary: string
  action: string
}> = [
  {
    id: 'organize-folder',
    label: '整理项目文件夹',
    summary: '低风险归档与分类文档，不删除原内容',
    action: 'organize',
  },
  {
    id: 'update-notes',
    label: '更新说明与笔记',
    summary: '追加或整理 Markdown 说明文档与 wiki 草稿',
    action: 'write',
  },
  {
    id: 'read-summarize',
    label: '读取并汇总资料',
    summary: '读取项目内文件并生成阶段小结',
    action: 'read',
  },
]

function approvalTitle(toolName: string | null | undefined, action: string | null | undefined): string {
  return toolName || action || '需要你确认'
}

/**
 * Project-scoped or cross-project autonomy console ("自动审批 · 哪些可以自己批"):
 * 1. Active auto-approval grants with revoke + real Pod grant creation presets/form.
 * 2. Pending decisions waiting for the user.
 * 3. Audit log of AI auto-decisions with review & revoke controls.
 */
export function OverviewAutonomyPanel({
  workspaceUri,
  className,
  embedded = false,
}: OverviewAutonomyPanelProps) {
  const { pendingDecisions, aiDecisions, grants, grantUseCounts, isLoading, isError, actions } = useOverviewAutonomy(workspaceUri)
  const [showCustomForm, setShowCustomForm] = useState(false)
  const [ruleTitle, setRuleTitle] = useState('')
  const [ruleAction, setRuleAction] = useState('write')
  const [ruleTarget, setRuleTarget] = useState(workspaceUri ?? '')
  const [ruleRisk, setRuleRisk] = useState<'low' | 'medium'>('low')
  const [ruleError, setRuleError] = useState<string | null>(null)
  const [grantOnApprove, setGrantOnApprove] = useState<Record<string, boolean>>({})

  const handleCreateGrant = async (input: CreateAutoApprovalGrantInput) => {
    setRuleError(null)
    if (!actions.createGrant) {
      setRuleError('当前环境暂时不能保存自动审批规则')
      return
    }
    try {
      await actions.createGrant.mutateAsync(input)
      setRuleTitle('')
      setRuleAction('write')
      setRuleTarget(workspaceUri ?? '')
      setRuleRisk('low')
      setShowCustomForm(false)
    } catch (error) {
      setRuleError(error instanceof Error ? error.message : '没能保存这条自动审批规则')
    }
  }

  const defaultTarget = workspaceUri?.trim() || ''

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

      {/* 1. Which actions may auto-approve */}
      <section aria-label="哪些可以自己批" className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
              哪些可以自己批（{grants.length}）
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              勾选或新增低风险规则后，LinX 会在这些范围内先处理；不放心随时可以收回。
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2 text-xs [@media(pointer:coarse)]:min-h-10"
            onClick={() => {
              setRuleTarget(workspaceUri ?? '')
              setRuleError(null)
              setShowCustomForm((open) => !open)
            }}
          >
            {showCustomForm ? <X className="h-3 w-3" aria-hidden="true" /> : <Plus className="h-3 w-3" aria-hidden="true" />}
            {showCustomForm ? '收起' : '新增规则'}
          </Button>
        </div>

        {/* Low-risk quick presets (write real Pod grant records) */}
        {defaultTarget && actions.createGrant ? (
          <div className="flex flex-wrap gap-1.5" aria-label="常用低风险预设">
            {LOW_RISK_PRESETS.map((preset) => {
              const alreadyEnabled = grants.some((grant) => (
                grant.action === preset.action && grant.target === defaultTarget.split('#', 1)[0]
              ))
              return (
                <Button
                  key={preset.id}
                  type="button"
                  size="sm"
                  variant={alreadyEnabled ? 'secondary' : 'outline'}
                  disabled={alreadyEnabled || actions.createGrant!.isPending}
                  title={preset.summary}
                  className="h-7 gap-1 px-2.5 text-xs [@media(pointer:coarse)]:min-h-10"
                  onClick={() => void handleCreateGrant({
                    target: defaultTarget,
                    action: preset.action,
                    title: preset.label,
                    summary: preset.summary,
                    riskCeiling: 'low',
                  })}
                >
                  {alreadyEnabled ? (
                    <Check className="h-3 w-3 text-primary" aria-hidden="true" />
                  ) : (
                    <Plus className="h-3 w-3" aria-hidden="true" />
                  )}
                  {preset.label}
                </Button>
              )
            })}
          </div>
        ) : null}

        {showCustomForm ? (
          <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                value={ruleTitle}
                onChange={(event) => setRuleTitle(event.target.value)}
                placeholder="规则名称（例如：自动整理会议纪要）"
                aria-label="规则名称"
                className="h-8 text-xs"
              />
              <Input
                value={ruleAction}
                onChange={(event) => setRuleAction(event.target.value)}
                placeholder="允许动作（例如：read / write / organize）"
                aria-label="允许动作"
                className="h-8 text-xs"
              />
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                value={ruleTarget}
                onChange={(event) => setRuleTarget(event.target.value)}
                placeholder="适用范围（项目文件夹地址）"
                aria-label="适用范围"
                className="h-8 flex-1 font-mono text-xs"
              />
              <select
                aria-label="风险上限"
                value={ruleRisk}
                onChange={(event) => setRuleRisk(event.target.value as 'low' | 'medium')}
                className="h-8 rounded-sm border border-input bg-background px-2 text-xs"
              >
                <option value="low">仅低风险</option>
                <option value="medium">低至中风险</option>
              </select>
              <Button
                type="button"
                size="sm"
                disabled={!ruleTitle.trim() || !ruleAction.trim() || !ruleTarget.trim() || actions.createGrant?.isPending}
                onClick={() => void handleCreateGrant({
                  title: ruleTitle,
                  action: ruleAction,
                  target: ruleTarget,
                  riskCeiling: ruleRisk,
                })}
                className="h-8 shrink-0 gap-1 px-3 text-xs [@media(pointer:coarse)]:min-h-10"
              >
                {actions.createGrant?.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                保存规则
              </Button>
            </div>
          </div>
        ) : null}

        {ruleError ? <p role="alert" className="text-xs text-destructive">{ruleError}</p> : null}

        {isLoading && grants.length === 0 ? (
          <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在读取规则…
          </div>
        ) : grants.length === 0 ? (
          <div className="rounded-md border border-border/70 bg-muted/20 px-4 py-5 text-center text-xs text-muted-foreground">
            还没有允许自动处理的规则。点上方快捷按钮或「新增规则」添加一条。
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

      {/* 2. Pending decisions for this project */}
      <section aria-label="待你拍板" className="space-y-3">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <ShieldAlert className="h-4 w-4 text-destructive" aria-hidden="true" />
            待你拍板（{pendingDecisions.length}）
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">超出自动审批范围、需要你亲自确认的事。</p>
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
                <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={Boolean(grantOnApprove[approval.id])}
                    onChange={(event) => setGrantOnApprove((current) => ({
                      ...current,
                      [approval.id]: event.target.checked,
                    }))}
                  />
                  以后这类事直接让助手判断
                </label>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 px-2.5 text-xs [@media(pointer:coarse)]:min-h-10"
                    disabled={actions.resolveApproval.isPending}
                    onClick={() => actions.resolveApproval.mutate({
                      approval,
                      decision: 'approved',
                      ...(grantOnApprove[approval.id] ? { grant: { highImpactConfirmed: false } } : {}),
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

      {/* 3. AI auto-decisions audit */}
      <section aria-label="AI 已代决" className="space-y-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground">AI 已代决（{aiDecisions.length}）</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">按你允许的规则自动处理的事，没有打扰你；随时可以认可或改回问你。</p>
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
    </div>
  )

  if (embedded) {
    return <div className={className}>{body}</div>
  }

  return <ScrollArea className={cn('h-full', className)}>{body}</ScrollArea>
}
