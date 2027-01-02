import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ApprovalRow } from '@undefineds.co/models'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { withAssistantName } from '@/lib/assistant-name'
import { cn } from '@/lib/utils'
import {
  decidedByAssistant,
  decisionRemainingMs,
  decisionSteps,
  decisionVerdict,
  describeAssistantState,
  formatDecisionCountdown,
  isPendingDecision,
  readAssistantDecision,
  VERDICT_LABEL,
  type AssistantDecisionState,
  type DecisionVerdict,
} from '../domain/assistant-decision'
import { isDisagreement, type DecisionMaterial, type DecisionReview, type DecisionReviewOutcome } from '../domain/decision-material'

/** What the person can do about one request; the feature layer connects it to the Pod. */
export interface AssistantDecisionControls {
  state: AssistantDecisionState | null
  /** The name the person gave the assistant. */
  name: string
  busy: DecisionVerdict | 'hand-over' | 'kind' | null
  error: string | null
  decide: (verdict: DecisionVerdict) => Promise<void>
  handOver: () => Promise<void>
  toggleKind: () => Promise<void>
  kindTakenBack: boolean
}

/** What the request was decided on, and the person's word about it afterwards. */
export interface DecisionEvidenceControls {
  material: DecisionMaterial | null
  review: DecisionReview | null
  reason: string | null
  saving: boolean
  failed: boolean
  saveReview: (outcome: DecisionReviewOutcome, why?: string) => Promise<void>
  saveReason: (reason: string) => Promise<void>
}

/** A second is only worth a redraw while something counts down. */
export function useDecisionClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return undefined
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [running])
  return now
}

/**
 * Who decided, at a glance: the person's own seal is solid and square, the
 * assistant's is an outline with its name.
 */
export function DecisionStamp({ verdict, assistantName, large = false, fresh = false }: {
  verdict: DecisionVerdict
  /** Set when the assistant decided. */
  assistantName?: string | null
  large?: boolean
  fresh?: boolean
}) {
  const label = VERDICT_LABEL[verdict]
  return (
    <span
      role="img"
      aria-label={assistantName ? withAssistantName(`{名}定的：${label}`, assistantName) : `我定的：${label}`}
      className={cn(
        'inline-flex max-w-[9rem] shrink-0 -rotate-[7deg] flex-col items-center text-center font-decision-seal font-bold leading-tight',
        assistantName ? 'rounded-2xl border-primary text-primary' : 'rounded-[3px] border-seal bg-seal text-seal-foreground',
        large ? 'border-[3px] px-4 py-2 text-2xl' : 'border-2 px-2.5 py-1 text-base',
        fresh && 'motion-safe:animate-decision-stamp',
      )}
    >
      <span>{label}</span>
      {assistantName ? <span className={cn('max-w-full break-words', large ? 'text-sm' : 'text-xs')}>{assistantName}</span> : null}
    </span>
  )
}

/** True from the moment a request that was open here gets decided. */
function useDecidedWhileOpen(approval: ApprovalRow): boolean {
  const wasOpen = useRef<string | null>(null)
  const open = isPendingDecision(approval)
  useEffect(() => {
    if (open) wasOpen.current = approval.id
  }, [approval.id, open])
  return !open && wasOpen.current === approval.id
}

function DecisionButtons({ approval, decision, now }: {
  approval: ApprovalRow
  decision: AssistantDecisionControls
  now: number
}) {
  const { state, name, busy, error } = decision
  const remaining = decisionRemainingMs(approval, now)
  const judged = Boolean(state?.lean) && !state?.takenBack
  const handedOver = busy === 'hand-over'
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button className="max-md:min-h-11" disabled={busy !== null} onClick={() => void decision.decide('approved')}>
          {busy === 'approved' ? '正在提交…' : '同意'}
        </Button>
        <Button className="max-md:min-h-11" variant="outline" disabled={busy !== null} onClick={() => void decision.decide('rejected')}>
          {busy === 'rejected' ? '正在提交…' : '不同意'}
        </Button>
        {judged ? (
          <Button className="flex-1 border-primary tabular-nums text-primary max-md:min-h-11" variant="outline" disabled={busy !== null} onClick={() => void decision.handOver()}>
            {handedOver ? '正在交给它…' : withAssistantName('让{名}定', name)}
            {!handedOver && remaining !== null ? ` · ${formatDecisionCountdown(remaining)}` : ''}
          </Button>
        ) : null}
      </div>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </>
  )
}

function Lean({ approval, name, now }: { approval: ApprovalRow; name: string; now: number }) {
  const state = readAssistantDecision(approval)
  if (!state) return null
  if (!state.lean || state.takenBack) {
    return <p role="status" className="text-sm text-muted-foreground">{describeAssistantState(approval, name, now)}</p>
  }
  return (
    <p className="text-sm">
      {withAssistantName(state.phase === 'asking' ? '{名}拿不准，等你定。它偏向' : '{名}倾向', name)}
      <strong className="font-semibold text-primary">{VERDICT_LABEL[state.lean]}</strong>
      ：{state.reason}
      {state.switched ? <span className="mt-1 block text-xs text-muted-foreground">原来的模型没有回应，已经换了一个。</span> : null}
    </p>
  )
}

/** Always optional: leaving it empty is an answer too. */
function Why({ label, saved, evidence, onSave }: {
  label: string
  saved: string | null
  evidence: DecisionEvidenceControls
  onSave: (why: string) => Promise<void>
}) {
  const [value, setValue] = useState('')
  if (saved) return <p className="text-sm text-muted-foreground">你的理由：{saved}</p>
  const why = value.trim()
  return (
    <form className="space-y-1.5" onSubmit={(event) => { event.preventDefault(); if (why) void onSave(why) }}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="flex gap-2">
        <Input className="max-md:min-h-11" aria-label="理由" placeholder="可以不写" maxLength={500} value={value} onChange={(event) => setValue(event.target.value)} />
        <Button type="submit" className="max-md:min-h-11" variant="outline" disabled={!why || evidence.saving}>记下</Button>
      </div>
      {evidence.failed ? <p role="alert" className="text-xs text-destructive">没记下来，请再试一次。</p> : null}
    </form>
  )
}

function DisagreementReason({ name, evidence }: { name: string; evidence: DecisionEvidenceControls }) {
  return <Why label={withAssistantName('你和{名}想的不一样，为什么？', name)} saved={evidence.reason} evidence={evidence} onSave={evidence.saveReason} />
}

/** Silence is no approval, so the assistant's own decision only counts once the person said so. */
function Review({ name, evidence }: { name: string; evidence: DecisionEvidenceControls }) {
  const { review, saving, failed, saveReview } = evidence
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">{withAssistantName('{名}定得对吗？', name)}</h3>
      {review ? (
        <>
          <p className="text-foreground">{review.outcome === 'upheld' ? '你说没问题。' : '你说不该这么定。已经做了的不会撤回。'}</p>
          {review.outcome === 'overturned' ? (
            <Why label="为什么？" saved={review.why} evidence={evidence} onSave={(why) => saveReview('overturned', why)} />
          ) : null}
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button className="max-md:min-h-11" variant="outline" disabled={saving} onClick={() => void saveReview('upheld')}>没问题</Button>
          <Button className="max-md:min-h-11" variant="outline" disabled={saving} onClick={() => void saveReview('overturned')}>不该这么定</Button>
        </div>
      )}
      {failed && !review ? <p role="alert" className="text-xs text-destructive">没记下来，请再试一次。</p> : null}
    </section>
  )
}

const CODE = 'max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 font-mono text-xs text-foreground'

function Material({ material }: { material: DecisionMaterial }) {
  const { command, files, changes, claim, redacted, truncated } = material
  return (
    <Collapsible className="space-y-2">
      <CollapsibleTrigger className="text-sm text-primary hover:underline max-md:min-h-11">看原始的命令和改动</CollapsibleTrigger>
      <CollapsibleContent className="space-y-3">
        {command ? <pre className={CODE}>{command}</pre> : null}
        {files.length > 0 && changes.length === 0 ? <pre className={CODE}>{files.join('\n')}</pre> : null}
        {changes.map((change, index) => (
          <div key={index} className="space-y-1">
            {change.path ? <p className="break-all text-xs text-muted-foreground">{change.path}</p> : null}
            <pre className={CODE}>{change.text}</pre>
          </div>
        ))}
        {claim ? <p className="text-foreground"><span className="text-muted-foreground">电脑上的 AI 自己说：</span>{claim}</p> : null}
        {redacted ? <p className="text-xs text-muted-foreground">里面像密钥的内容已经去掉。</p> : null}
        {truncated ? <p className="text-xs text-muted-foreground">内容太长，只留了一部分。</p> : null}
      </CollapsibleContent>
    </Collapsible>
  )
}

/** The request as a card in the conversation. */
export function AssistantDecisionCard({ approval, decision, evidence, title, onOpenDetail }: {
  approval: ApprovalRow
  decision: AssistantDecisionControls
  evidence: DecisionEvidenceControls
  title: string
  onOpenDetail?: () => void
}) {
  const now = useDecisionClock(decision.state?.phase === 'counting' && isPendingDecision(approval))
  const fresh = useDecidedWhileOpen(approval)
  const verdict = decisionVerdict(approval)
  const { state, name } = decision
  const question = state?.question || title
  const detail = onOpenDetail ? (
    <button type="button" onClick={onOpenDetail} className="self-start text-sm text-primary hover:underline max-md:min-h-11">
      {verdict && decidedByAssistant(approval) ? '看它为什么这么定' : '看详情'}
    </button>
  ) : null
  if (!isPendingDecision(approval)) {
    return (
      <DecisionFrame label={question} quiet>
        <div className="flex items-center gap-3 py-1 pr-1">
          <p className="min-w-0 flex-1 font-medium text-foreground">{question}</p>
          {verdict ? <DecisionStamp verdict={verdict} assistantName={decidedByAssistant(approval) ? name : null} fresh={fresh} /> : null}
        </div>
        {fresh && isDisagreement(approval) ? <DisagreementReason name={name} evidence={evidence} /> : null}
        {verdict ? null : <p className="text-xs">{describeAssistantState(approval, name, now)}</p>}
        {detail}
      </DecisionFrame>
    )
  }
  return (
    <DecisionFrame label={question}>
      <div>
        <p className="font-medium">{question}</p>
        {state?.why ? <p className="mt-0.5 text-xs text-muted-foreground">{state.why}</p> : null}
      </div>
      <Lean approval={approval} name={name} now={now} />
      {detail}
      <DecisionButtons approval={approval} decision={decision} now={now} />
    </DecisionFrame>
  )
}

function DecisionFrame({ label, quiet = false, children }: { label: string; quiet?: boolean; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className={cn(
      'flex w-full max-w-[440px] flex-col gap-2.5 rounded-lg border p-3 text-sm',
      quiet ? 'border-border bg-muted/50 text-muted-foreground' : 'border-primary/25 bg-card text-foreground shadow-sm',
    )}>
      {children}
    </div>
  )
}

/** The whole story of one request: what, why, who decided and how it went. */
export function AssistantDecisionDetail({ approval, decision, evidence, title, onOpenConversation, meta }: {
  approval: ApprovalRow
  decision: AssistantDecisionControls
  evidence: DecisionEvidenceControls
  title: string
  onOpenConversation?: () => void
  meta?: string | null
}) {
  const open = isPendingDecision(approval)
  const now = useDecisionClock(decision.state?.phase === 'counting' && open)
  const fresh = useDecidedWhileOpen(approval)
  const verdict = decisionVerdict(approval)
  const { state, name, busy, error } = decision
  const byAssistant = decidedByAssistant(approval)
  const steps = decisionSteps(approval, name)
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 p-4 text-sm">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold text-foreground">{state?.question || title}</h2>
        {state?.why ? <p className="text-muted-foreground">{state.why}</p> : null}
      </header>
      {verdict ? (
        <div className="py-1 pl-2"><DecisionStamp verdict={verdict} assistantName={byAssistant ? name : null} large fresh={fresh} /></div>
      ) : null}
      {open ? (
        <div className="flex flex-col gap-3">
          <Lean approval={approval} name={name} now={now} />
          <DecisionButtons approval={approval} decision={decision} now={now} />
        </div>
      ) : null}
      {isDisagreement(approval) ? <DisagreementReason name={name} evidence={evidence} /> : null}
      {!open && !verdict ? <p className="text-muted-foreground">{describeAssistantState(approval, name, now)}</p> : null}
      {state?.action ? (
        <section className="space-y-1">
          <h3 className="text-xs font-medium text-muted-foreground">具体要做什么</h3>
          <p className="text-foreground">{state.action}</p>
        </section>
      ) : null}
      {evidence.material ? <Material material={evidence.material} /> : null}
      {verdict && byAssistant ? <Review name={name} evidence={evidence} /> : null}
      {steps.length > 0 ? (
        <section className="space-y-1">
          <h3 className="text-xs font-medium text-muted-foreground">经过</h3>
          <ol className="divide-y divide-border border-b border-border">
            {steps.map((step) => <li key={step} className="py-2 text-foreground">{step}</li>)}
          </ol>
          {meta ? <p className="pt-1 text-xs text-muted-foreground">{meta}</p> : null}
        </section>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {onOpenConversation ? (
          <Button className="max-md:min-h-11" variant="outline" onClick={onOpenConversation}>去那段对话</Button>
        ) : null}
        {byAssistant && state?.kind ? (
          <Button className="max-md:min-h-11" variant="outline" disabled={busy !== null} onClick={() => void decision.toggleKind()}>
            {decision.kindTakenBack ? withAssistantName('交还给{名}', name) : '以后这类问我'}
          </Button>
        ) : null}
        {decision.kindTakenBack && byAssistant ? <span className="text-xs text-muted-foreground">“{state?.kindLabel}”只问你</span> : null}
      </div>
      {error && !open ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  )
}
