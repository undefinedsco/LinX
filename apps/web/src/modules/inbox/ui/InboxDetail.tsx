import { CheckCircle2, ExternalLink, KeyRound, MessageSquareText } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { SlideToApprove } from '@/components/ui/slide-to-approve'
import { Textarea } from '@/components/ui/textarea'
import { formatLoginErrorForUser } from '@/modules/login/error-messages'
import { isAgentSignInAction } from '../domain/agent-sign-in'
import { devicePermissionTitle } from '../domain/device-permission'
import { isGrantableApproval } from '../domain/grant-shape'
import type { InboxItem } from '../domain/inbox-item'
import type { InputRequestOption } from '../domain/input-request'
import type { AuditPresentation } from '../domain/presentation'
import { AgentSignInForm } from './AgentSignInForm'

/** What the detail shows when LinX is waiting to approve, or already did. */
export type InboxAutoDetail =
  | { kind: 'waiting'; remainingLabel: string; confidenceLabel: string }
  | {
      kind: 'approved'
      confidenceLabel: string
      grantTitle: string | null
      grantDate: string | null
      grantRevoked: boolean
      decidedAt: string
      reviewed: boolean
      canRevoke: boolean
    }

export interface InboxInputRequestForm {
  prompt: string
  context: string | null
  options: InputRequestOption[]
  secret: boolean
  canSteer?: boolean
  response: string | null
}

/** A file or folder name instead of the raw resource address. */
function readableTargetName(target: string | null | undefined): string {
  if (!target) return '—'
  try {
    const url = new URL(target)
    const segments = url.pathname.split('/').filter(Boolean)
    const name = segments[segments.length - 1] ?? url.host
    return decodeURIComponent(url.hash ? `${name} · ${url.hash.slice(1)}` : name)
  } catch {
    return target
  }
}

function formatRiskLabel(risk: string | null | undefined): string {
  if (!risk) return '—'
  const normalized = risk.trim().toLowerCase()
  if (normalized === 'high') return '高'
  if (normalized === 'medium') return '中'
  if (normalized === 'low') return '低'
  if (normalized === 'critical') return '极高'
  return risk
}

function badgeLabel(item: InboxItem): string {
  if (item.signIn) return '需要登录验证'
  if (item.kind === 'approval') return '等你批准'
  if (item.kind === 'input_request') return '需要输入'
  if (item.category === 'auth_required') return '需要登录验证'
  return '操作记录'
}

/** W7b: why this request can no longer be answered here. */
export type InboxRequestState =
  | { kind: 'expired' }
  | { kind: 'elsewhere'; title: string; timeLabel: string | null }

export interface InboxDetailProps {
  selectedItem: InboxItem
  /** Mobile narrow layout: irreversible high-risk approvals require Slide to Approve. */
  compact?: boolean
  /** No network: decisions wait until it is back. */
  offline?: boolean
  requestState?: InboxRequestState | null
  reason: string
  setReason: (v: string) => void
  noteOpen?: boolean
  setNoteOpen?: (open: boolean) => void
  isPendingApproval: boolean
  isPendingAuthRequired: boolean
  isPendingSignIn?: boolean
  signInBusy?: 'code' | 'reject' | null
  signInError?: string | null
  handleSubmitSignInCode?: (code: string | null, publicKey: string) => void
  handleGiveUpSignIn?: () => void
  isResolvedAuthRequired: boolean
  isPendingInputRequest?: boolean
  inputRequestForm?: InboxInputRequestForm | null
  inputAnswer?: string
  setInputAnswer?: (value: string) => void
  handleSubmitInput?: (mode?: 'queue' | 'steer') => void
  steerError?: string | null
  isMutating: boolean
  approvalMeta: { createdAt: string; resolvedAt: string | null } | null
  auditPresentation: AuditPresentation | null
  auditTime: string | null
  statusLabel: string | null
  error: Error | null
  handleResolve: (decision: 'approved' | 'rejected') => void
  grantChecked?: boolean
  setGrantChecked?: (value: boolean) => void
  /** 花钱 / 删除 / 对外发送 when the request is one of those. */
  impactLabel?: string | null
  confirmGrantOpen?: boolean
  setConfirmGrantOpen?: (open: boolean) => void
  handleConfirmGrant?: () => void
  autoDetail?: InboxAutoDetail | null
  handleTakeOver?: () => void
  handleMarkReviewed?: () => void
  handleRevokeGrant?: () => void
  handleOpenConversation: () => void
  formatAuditActorRole: (role?: string) => string
}

export function InboxDetail({
  selectedItem,
  compact = false,
  offline = false,
  requestState = null,
  reason,
  setReason,
  noteOpen = false,
  setNoteOpen,
  isPendingApproval,
  isPendingAuthRequired,
  isPendingSignIn = false,
  signInBusy = null,
  signInError = null,
  handleSubmitSignInCode,
  handleGiveUpSignIn,
  isResolvedAuthRequired,
  isPendingInputRequest = false,
  inputRequestForm = null,
  inputAnswer = '',
  setInputAnswer,
  handleSubmitInput,
  steerError = null,
  isMutating,
  approvalMeta,
  auditPresentation,
  auditTime,
  statusLabel,
  error,
  handleResolve,
  grantChecked = false,
  setGrantChecked,
  impactLabel = null,
  confirmGrantOpen = false,
  setConfirmGrantOpen,
  handleConfirmGrant,
  autoDetail = null,
  handleTakeOver,
  handleMarkReviewed,
  handleRevokeGrant,
  handleOpenConversation,
  formatAuditActorRole,
}: InboxDetailProps) {
  // Its answer is a sealed login code, not a note, and handing one in approves nothing.
  const isSignInApproval = isAgentSignInAction(selectedItem.approval?.action)

  if (isPendingSignIn && selectedItem.signIn) {
    return (
      <ScrollArea className="h-full">
        <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <KeyRound className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <CardTitle className="truncate text-base">{selectedItem.title}</CardTitle>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">需要登录验证</span>
              </div>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              {offline && (
                <p role="status" className="rounded-xl border border-border/50 bg-muted/30 px-4 py-2.5 text-sm text-muted-foreground">
                  没有网络，恢复后才能处理
                </p>
              )}

              <AgentSignInForm
                key={selectedItem.id}
                signIn={selectedItem.signIn}
                disabled={isMutating}
                busy={signInBusy}
                error={signInError}
                onSubmitCode={(code, publicKey) => handleSubmitSignInCode?.(code, publicKey)}
                onGiveUp={() => handleGiveUpSignIn?.()}
              />

              {(selectedItem.chatId || approvalMeta?.createdAt) ? (
                <div className="space-y-2 border-t border-border/60 pt-3 text-xs text-muted-foreground">
                  {selectedItem.chatId ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 px-0 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground max-md:min-h-11"
                      onClick={handleOpenConversation}
                    >
                      <MessageSquareText className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                      打开会话
                    </Button>
                  ) : null}
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer select-none">详细信息</summary>
                    <div className="mt-2 grid gap-2 rounded-lg border border-border/50 bg-muted/20 p-3">
                      {selectedItem.description ? (
                        <div>
                          <div className="text-muted-foreground">说明</div>
                          <div className="mt-0.5 text-foreground">{selectedItem.description}</div>
                        </div>
                      ) : null}
                      {approvalMeta?.createdAt ? (
                        <div>
                          <div className="text-muted-foreground">创建时间</div>
                          <div className="mt-0.5 text-foreground">{approvalMeta.createdAt}</div>
                        </div>
                      ) : null}
                      {statusLabel ? (
                        <div>
                          <div className="text-muted-foreground">状态</div>
                          <div className="mt-0.5 text-foreground">{statusLabel}</div>
                        </div>
                      ) : null}
                    </div>
                  </details>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </ScrollArea>
    )
  }

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-4">
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-lg">{selectedItem.title}</CardTitle>
              <Badge variant={selectedItem.kind === 'audit' ? 'secondary' : 'default'}>
                {badgeLabel(selectedItem)}
              </Badge>
              {statusLabel && <Badge variant="outline">{statusLabel}</Badge>}
              {autoDetail?.kind === 'approved' ? (
                <Badge variant="secondary" data-testid="inbox-decision-source-badge">按你习惯代放行</Badge>
              ) : selectedItem.approval && !isSignInApproval && selectedItem.approval.status === 'approved' ? (
                <Badge variant="outline" data-testid="inbox-decision-source-badge">你已批准</Badge>
              ) : null}
            </div>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            {offline && (
              <p role="status" className="rounded-xl border border-border/50 bg-muted/30 px-4 py-2.5 text-sm text-muted-foreground">
                没有网络，恢复后才能处理
              </p>
            )}
            {requestState?.kind === 'expired' && (
              <div role="status" className="rounded-xl border border-border/50 bg-muted/30 p-4">
                <p className="text-sm font-medium text-foreground">这个请求已经过期</p>
                <p className="mt-1 text-xs text-muted-foreground">助手没有继续做。需要的话在会话里让它重新问你。</p>
              </div>
            )}
            {requestState?.kind === 'elsewhere' && (
              <div role="status" className="space-y-2 rounded-xl border border-border/50 bg-muted/30 p-4">
                <p className="text-sm font-medium text-foreground">正在看的请求在别处被处理了</p>
                <p className="text-xs text-muted-foreground">
                  {requestState.title}{requestState.timeLabel ? ` · ${requestState.timeLabel}` : ''}
                </p>
                {selectedItem.chatId && (
                  <Button variant="outline" size="sm" onClick={handleOpenConversation}>回到会话</Button>
                )}
              </div>
            )}
            {selectedItem.approval && !isSignInApproval ? (
              <div className="space-y-3 rounded-xl border border-border/50 bg-muted/20 p-4">
                <p className="leading-6 text-foreground">{selectedItem.description}</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <div className="text-xs text-muted-foreground">操作内容</div>
                    <div className="mt-1 font-medium text-foreground">{devicePermissionTitle(selectedItem.approval.action) ?? selectedItem.title}</div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">影响什么</div>
                    <div className="mt-1 break-all font-medium text-foreground">{readableTargetName(selectedItem.approval.target)}</div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">影响程度</div>
                    <div className="mt-1 font-medium text-foreground">
                      {formatRiskLabel(selectedItem.approval.risk)}
                      {impactLabel ? ` · ${impactLabel}` : ''}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div>
                <p className="leading-6 text-foreground">{selectedItem.description}</p>
              </div>
            )}

            {(selectedItem.chatId || selectedItem.authUrl) && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/50 bg-muted/20 p-4">
                {selectedItem.chatId && (
                  <Button variant="outline" size="sm" onClick={handleOpenConversation}>
                    <MessageSquareText className="mr-1.5 h-4 w-4" />
                    打开会话
                  </Button>
                )}
                {selectedItem.authUrl && (
                  <Button asChild size="sm">
                    <a href={selectedItem.authUrl} target="_blank" rel="noreferrer">
                      <ExternalLink className="mr-1.5 h-4 w-4" />
                      打开认证页
                    </a>
                  </Button>
                )}
              </div>
            )}

            {isPendingSignIn && selectedItem.signIn && (
              <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
                <AgentSignInForm
                  key={selectedItem.id}
                  signIn={selectedItem.signIn}
                  disabled={isMutating}
                  busy={signInBusy}
                  error={signInError}
                  onSubmitCode={(code, publicKey) => handleSubmitSignInCode?.(code, publicKey)}
                  onGiveUp={() => handleGiveUpSignIn?.()}
                />
              </div>
            )}

            {autoDetail?.kind === 'waiting' && (
              <div className="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-4">
                <p className="text-sm font-medium text-foreground">LinX 会在 {autoDetail.remainingLabel} 自动通过</p>
                <p className="text-xs text-muted-foreground">{autoDetail.confidenceLabel}，你之前授权过这类事。你可以提前决定，或者改成自己来判断。</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void handleResolve('approved')} disabled={isMutating}>现在批准</Button>
                  <Button size="sm" variant="outline" onClick={() => void handleResolve('rejected')} disabled={isMutating}>拒绝</Button>
                  <Button size="sm" variant="outline" onClick={handleTakeOver} disabled={isMutating}>我来判断</Button>
                </div>
              </div>
            )}

            {autoDetail?.kind === 'approved' && (
              <div className="space-y-3 rounded-xl border border-border/50 bg-muted/20 p-4">
                <p className="text-sm font-medium text-foreground">LinX 替你批准 · {autoDetail.decidedAt}</p>
                <div>
                  <div className="text-xs text-muted-foreground">为什么批</div>
                  <p className="mt-1 text-foreground">
                    你授权过：{autoDetail.grantTitle ?? '这类事'}{autoDetail.grantDate ? ` · ${autoDetail.grantDate}` : ''}
                    {autoDetail.grantRevoked ? '（已收回）' : ''}
                  </p>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">怎么过的</div>
                  <p className="mt-1 text-foreground">{autoDetail.confidenceLabel}，等了一阵没人管，自动通过</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size={compact ? 'default' : 'sm'}
                    className={compact ? 'flex-1' : undefined}
                    onClick={handleMarkReviewed}
                    disabled={isMutating || autoDetail.reviewed}
                  >
                    {autoDetail.reviewed ? '已确认没问题' : '没问题'}
                  </Button>
                  {autoDetail.canRevoke && (
                    <Button
                      size={compact ? 'default' : 'sm'}
                      variant="outline"
                      className={compact ? 'flex-1' : undefined}
                      onClick={handleRevokeGrant}
                      disabled={isMutating}
                    >
                      以后这类都问我
                    </Button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">收回后，这类事回到“等你判断”。已经做了的不会撤回。</p>
              </div>
            )}

            {isPendingApproval && autoDetail?.kind !== 'waiting' && (
              <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-4">
                {selectedItem.approval && isGrantableApproval(selectedItem.approval) && (
                  <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
                    <input
                      type="checkbox"
                      checked={grantChecked}
                      onChange={(event) => setGrantChecked?.(event.target.checked)}
                      className="accent-primary"
                    />
                    以后这类交给 LinX 判断（授权）
                  </label>
                )}
                {compact && (Boolean(impactLabel) || selectedItem.approval?.risk === 'high' || selectedItem.approval?.risk === 'critical') ? (
                  <div className="space-y-2.5">
                    <p className="text-xs font-medium text-destructive">
                      此操作无法撤销{impactLabel ? `（${impactLabel}）` : ''}，向右滑动确认
                    </p>
                    <SlideToApprove
                      label={`右滑批准这一次${impactLabel ? `（${impactLabel}）` : ''}`}
                      confirmedLabel="已批准，正在通知执行…"
                      disabled={isMutating}
                      busy={isMutating}
                      onConfirm={() => void handleResolve('approved')}
                    />
                    <Button
                      variant="outline"
                      className="w-full"
                      onClick={() => void handleResolve('rejected')}
                      disabled={isMutating}
                    >
                      拒绝
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      className={compact ? 'h-10 flex-1' : undefined}
                      onClick={() => void handleResolve('rejected')}
                      disabled={isMutating}
                    >
                      拒绝
                    </Button>
                    <Button
                      className={compact ? 'h-10 flex-1' : undefined}
                      onClick={() => void handleResolve('approved')}
                      disabled={isMutating}
                    >
                      {isMutating ? '处理中...' : '批准这一次'}
                    </Button>
                  </div>
                )}
                {noteOpen || reason ? (
                  <Textarea
                    aria-label="处理备注"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder="可选：写一句备注，方便以后查看"
                    className="min-h-[96px]"
                  />
                ) : (
                  <Button type="button" variant="ghost" size="sm" className="h-auto px-0 text-xs text-muted-foreground" onClick={() => setNoteOpen?.(true)}>添加备注</Button>
                )}
                {error && (
                  <p className="text-xs text-destructive">
                    {formatLoginErrorForUser(error, '处理审批失败。请稍后重试。')}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">处理后会话里同步显示。</p>
                <ConfirmDialog
                  open={confirmGrantOpen}
                  onOpenChange={(open) => setConfirmGrantOpen?.(open)}
                  title={`要把“${impactLabel ?? '这类事'}”交给 LinX 判断吗？`}
                  description="以后这类事 LinX 拿得准时会自己通过，等一阵没人管就会做。你可以随时在授权里收回。"
                  confirmLabel="批准并授权"
                  destructive
                  busy={isMutating}
                  onConfirm={() => handleConfirmGrant?.()}
                />
              </div>
            )}

            {inputRequestForm && isPendingInputRequest && (
              <form
                className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-4"
                onSubmit={(event) => {
                  event.preventDefault()
                  handleSubmitInput?.('queue')
                }}
              >
                {inputRequestForm.context && (
                  <p className="whitespace-pre-wrap text-xs leading-6 text-muted-foreground">{inputRequestForm.context}</p>
                )}
                {inputRequestForm.options.length > 0 && (
                  <fieldset className="flex flex-wrap gap-2">
                    <legend className="sr-only">{inputRequestForm.prompt}</legend>
                    {inputRequestForm.options.map((option) => (
                      <label
                        key={option.value}
                        className="flex cursor-pointer items-center gap-2 rounded-md border border-border/60 bg-background px-3 py-1.5 text-sm has-[:checked]:border-primary has-[:checked]:text-primary focus-within:border-ring focus-within:ring-1 focus-within:ring-ring"
                      >
                        <input
                          type="radio"
                          name="inbox-input-option"
                          value={option.value}
                          checked={inputAnswer === option.value}
                          onChange={() => setInputAnswer?.(option.value)}
                          className="accent-primary outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
                        />
                        {option.label}
                      </label>
                    ))}
                  </fieldset>
                )}
                <div>
                  <label htmlFor="inbox-input-answer" className="text-xs text-muted-foreground">
                    {inputRequestForm.options.length > 0 ? '或者直接填写' : '你的回答'}
                  </label>
                  {inputRequestForm.secret ? (
                    <input
                      id="inbox-input-answer"
                      type="password"
                      autoComplete="off"
                      value={inputAnswer}
                      onChange={(event) => setInputAnswer?.(event.target.value)}
                      className="mt-2 h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0"
                    />
                  ) : (
                    <Textarea
                      id="inbox-input-answer"
                      value={inputAnswer}
                      onChange={(event) => setInputAnswer?.(event.target.value)}
                      className="mt-2 min-h-[72px]"
                    />
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button type="submit" disabled={isMutating || !inputAnswer.trim()}>
                    {isMutating ? '提交中...' : '提交'}
                  </Button>
                  {inputRequestForm.canSteer ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isMutating || !inputAnswer.trim()}
                      onClick={() => handleSubmitInput?.('steer')}
                    >
                      立即插话
                    </Button>
                  ) : null}
                  {error && (
                    <span className="text-xs text-destructive">
                      {formatLoginErrorForUser(error, '没有提交成功，你填的内容还在。')}
                    </span>
                  )}
                </div>
                {steerError ? <p className="text-xs text-destructive">{steerError}</p> : null}
                <p className="text-xs text-muted-foreground">
                  {inputRequestForm.secret
                    ? '只会排队交给等待中的运行，不会出现在聊天记录里。'
                    : inputRequestForm.canSteer
                      ? '提交：排队，等它下次来取，不打断正在做的事。立即插话：同时发进原来的聊天，马上交给它。'
                      : '提交后排队交给等待中的那次运行，不会重新开始。'}
                </p>
              </form>
            )}

            {inputRequestForm && !isPendingInputRequest && inputRequestForm.response && (
              <div className="rounded-xl border border-border/50 bg-muted/20 p-4 text-sm">
                <div className="text-xs text-muted-foreground">你的回答</div>
                <div className="mt-1 whitespace-pre-wrap text-foreground">{inputRequestForm.response}</div>
              </div>
            )}

            {isPendingAuthRequired && (
              <div className="rounded-xl border border-boundary/20 bg-boundary/5 p-4">
                <div className="flex items-start gap-3">
                  <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-boundary" />
                  <div className="space-y-2">
                    <p className="text-sm font-medium text-foreground">还需要你验证一次登录</p>
                    <p className="text-xs leading-6 text-muted-foreground">
                      完成后回到对话查看结果。会记入操作记录。
                    </p>
                    {(selectedItem.authMethod || selectedItem.authMessage || selectedItem.authUrl) && (
                      <div className="grid gap-3 text-xs text-foreground sm:grid-cols-2">
                        <div>
                          <div className="text-muted-foreground">认证方式</div>
                          <div className="mt-1">{selectedItem.authMethod || '—'}</div>
                        </div>
                        {selectedItem.authMessage && (
                          <div className="sm:col-span-2">
                            <div className="text-muted-foreground">说明</div>
                            <div className="mt-1 whitespace-pre-wrap">{selectedItem.authMessage}</div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {isResolvedAuthRequired && (
              <div className="rounded-xl border border-success/20 bg-success/5 p-4">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                  <div className="space-y-2">
                    <p className="text-sm font-medium text-foreground">验证已完成</p>
                    <p className="text-xs leading-6 text-muted-foreground">
                      可以回到对话继续了。
                    </p>
                  </div>
                </div>
              </div>
            )}

            {selectedItem.approval && !isSignInApproval && (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer select-none">详细信息</summary>
                <div className="mt-2 grid gap-3 rounded-xl border border-border/50 bg-muted/20 p-4 sm:grid-cols-2">
                  <div>
                    <div className="text-muted-foreground">创建时间</div>
                    <div className="mt-1 text-foreground">{approvalMeta?.createdAt ?? '—'}</div>
                  </div>
                  {approvalMeta?.resolvedAt && (
                    <div>
                      <div className="text-muted-foreground">处理时间</div>
                      <div className="mt-1 text-foreground">{approvalMeta.resolvedAt}</div>
                    </div>
                  )}
                  <div>
                    <div className="text-muted-foreground">原始操作名</div>
                    <div className="mt-1 break-all font-mono text-foreground">{selectedItem.approval.toolName}</div>
                  </div>
                  {selectedItem.approval.action && selectedItem.approval.action !== selectedItem.approval.toolName && (
                    <div>
                      <div className="text-muted-foreground">原始动作</div>
                      <div className="mt-1 break-all font-mono text-foreground">{selectedItem.approval.action}</div>
                    </div>
                  )}
                  <div>
                    <div className="text-muted-foreground">原始风险等级</div>
                    <div className="mt-1 font-mono text-foreground">{selectedItem.approval.risk}</div>
                  </div>
                  {selectedItem.approval.target && (
                    <div className="sm:col-span-2">
                      <div className="text-muted-foreground">涉及</div>
                      <div className="mt-1 break-all font-mono text-foreground">{selectedItem.approval.target}</div>
                    </div>
                  )}
                  {selectedItem.approval.reason && (
                    <div className="sm:col-span-2">
                      <div className="text-muted-foreground">处理备注</div>
                      <div className="mt-1 whitespace-pre-wrap text-foreground">{selectedItem.approval.reason}</div>
                    </div>
                  )}
                </div>
              </details>
            )}

            {selectedItem.audit && (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer select-none">详细信息</summary>
                <div className="mt-2 space-y-3 rounded-xl border border-border/50 bg-muted/20 p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <div className="text-muted-foreground">事件</div>
                      <div className="mt-1 font-medium text-foreground">{auditPresentation?.title || selectedItem.title}</div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">来源</div>
                      <div className="mt-1 font-medium text-foreground">
                        {auditPresentation?.actorRoleLabel || formatAuditActorRole(selectedItem.audit.actorRole)}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">会话</div>
                      <div className="mt-1 break-all text-foreground">{selectedItem.audit.session || '—'}</div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">时间</div>
                      <div className="mt-1 text-foreground">{auditTime}</div>
                    </div>
                    {statusLabel && (
                      <div>
                        <div className="text-muted-foreground">状态</div>
                        <div className="mt-1 text-foreground">{statusLabel}</div>
                      </div>
                    )}
                  </div>
                  <div>
                    <div>原始动作</div>
                    <div className="mt-1 break-all font-mono text-foreground">{selectedItem.audit.action}</div>
                  </div>
                  {selectedItem.audit.entry && (
                    <div>
                      <div>事件详情</div>
                      <div className="mt-1 break-all rounded-xl border border-border/50 bg-card/70 p-3 font-mono leading-6 text-foreground">
                        {selectedItem.audit.entry}
                      </div>
                    </div>
                  )}
                </div>
              </details>
            )}
          </CardContent>
        </Card>
      </div>
    </ScrollArea>
  )
}
