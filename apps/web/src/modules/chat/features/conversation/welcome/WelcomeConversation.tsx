import { useEffect, useState, type ReactNode } from 'react'
import { Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { SecretaryWelcome, type SecretaryWelcomeProps } from '../../../ui/SecretaryWelcome'
import { NamingCard } from '../cards/OtherCards'
import { ConversationProvider, useConversationIdentity, useResolveConversationIdentity } from '../ConversationContext'
import { hasBeenWelcomed, markWelcomed } from './welcome-state'

export const WELCOME_SUGGESTIONS = [
  { id: 'compare', label: '比较几个方案', prompt: '帮我比较几个方案' },
  { id: 'list', label: '整理一份名单', prompt: '帮我整理一份名单' },
  { id: 'weekly', label: '每周提醒我一件事', prompt: '每周提醒我一件事' },
  { id: 'group', label: '拉我进群', prompt: '帮我建一个群，把你拉进来' },
] as const

const ABILITIES: Array<[string, string]> = [
  ['把事做完', '比较方案、整理名单、写文档，做完把文件发给你'],
  ['记住你的做法', '你改过我的结果，可以让我记下来，以后照着做'],
  ['按时帮你', '比如每周一提醒大家排班'],
  ['和朋友一起', '把我拉进群，群里谁都能叫我'],
]

function AssistantBubble({ children, name }: { children: React.ReactNode; name: string }) {
  return (
    <div className="flex items-start gap-2.5">
      <span aria-hidden="true" title={name} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary text-[13px] font-semibold text-primary-foreground">
        AI
      </span>
      <div className="max-w-[72%] space-y-2">{children}</div>
    </div>
  )
}

function IntroBubble({ name }: { name: string }) {
  return (
    <AssistantBubble name={name}>
      <div className="rounded-lg border border-border bg-card px-3 py-2 text-sm leading-relaxed">
        <p>你好，我是你的助手。我能帮你：</p>
        <ul className="mt-1 space-y-0.5">
          {ABILITIES.map(([title, text]) => <li key={title}><strong>{title}</strong>：{text}</li>)}
        </ul>
        <p className="mt-2 text-muted-foreground">你的聊天、文件和我记下的东西，都存在你自己的空间里。</p>
      </div>
    </AssistantBubble>
  )
}

/**
 * The assistant's first words, kept at the top of LinX 助手's chat once the welcome is over,
 * so the conversation still starts where it started. Drawn, not stored: the welcome is not
 * model output and must not take part in branches or retries.
 */
export function WelcomeIntroStatic({ name }: { name: string }) {
  return <div data-testid="welcome-intro-static"><IntroBubble name={name} /></div>
}

/** The assistant's first words: what it can do, a naming card, then a few ways to start. */
export function WelcomeIntro({ name, agentUri, named, onNamed, onSuggestion }: {
  name: string
  agentUri: string | null
  named: string | null
  onNamed: (value: string) => void
  onSuggestion: (suggestion: (typeof WELCOME_SUGGESTIONS)[number]) => void
}) {
  return (
    <>
      <p className="text-center text-xs text-muted-foreground">你的空间已经准备好，{name}也在了</p>
      <IntroBubble name={name} />
      <AssistantBubble name={name}>
        {named === null ? (
          <NamingCard uri={agentUri} onNamed={onNamed} />
        ) : (
          <>
            <div className="rounded-lg border border-border bg-card px-3 py-2 text-sm">好，以后我叫{named}。想先做点什么？</div>
            <div className="flex flex-wrap gap-2">
              {WELCOME_SUGGESTIONS.map((suggestion) => (
                <Button key={suggestion.id} size="sm" variant="outline" onClick={() => onSuggestion(suggestion)}>
                  {suggestion.label}
                </Button>
              ))}
            </div>
          </>
        )}
      </AssistantBubble>
    </>
  )
}

/** What the conversation shows above an empty thread while the welcome is due. */
export interface InlineWelcome {
  content: (start: (prompt: string) => void) => ReactNode
  /** The first message went out: the welcome is over. */
  onStarted: () => void
}

const welcomedPhaseByPod = new Map<string, 'first' | 'done'>()

function useWelcomePhase() {
  const { session } = useSession()
  const { db } = useSolidDatabase()
  const podBase = db ? resolveCurrentPodBaseUrl(db) : null
  const cachedPhase = podBase ? welcomedPhaseByPod.get(podBase) : undefined
  const [phase, setPhase] = useState<'checking' | 'first' | 'done'>(cachedPhase ?? 'checking')
  useEffect(() => {
    if (!podBase || !session.fetch) return
    const cached = welcomedPhaseByPod.get(podBase)
    if (cached) {
      setPhase(cached)
      return
    }
    let disposed = false
    hasBeenWelcomed(podBase, session.fetch)
      .then((welcomed) => {
        const next: 'first' | 'done' = welcomed ? 'done' : 'first'
        welcomedPhaseByPod.set(podBase, next)
        if (!disposed) setPhase(next)
      })
      .catch(() => { if (!disposed) setPhase('done') })
    return () => { disposed = true }
  }, [podBase, session.fetch])
  const finish = (leave = false) => {
    if (podBase) welcomedPhaseByPod.set(podBase, 'done')
    if (leave) setPhase('done')
    if (podBase && session.fetch) void markWelcomed(podBase, session.fetch).catch(() => undefined)
  }
  return { phase, finish }
}

function InlineWelcomeContent({ named, onNamed, start }: { named: string | null; onNamed: (value: string) => void; start: (prompt: string) => void }) {
  const identity = useConversationIdentity()
  return (
    <WelcomeIntro
      name={named ?? identity.agentName}
      agentUri={identity.agentUri}
      named={named}
      onNamed={onNamed}
      onSuggestion={(suggestion) => start(suggestion.prompt)}
    />
  )
}

/**
 * W0 inside an existing topic: the conversation (with its composer tools, `/` menu and
 * dialogs) is always the real one; while the welcome is due it only adds the assistant's
 * first words above the empty thread. Sending anything ends the welcome.
 */
export function InlineWelcomeHost({ render, active = true }: {
  render: (welcome: InlineWelcome | undefined) => ReactNode
  /** Whether this topic may show the welcome; when false it renders the plain conversation in the same place. */
  active?: boolean
}) {
  const { phase, finish } = useWelcomePhase()
  const [named, setNamed] = useState<string | null>(null)
  if (!active || phase !== 'first') return <>{render(undefined)}</>
  return (
    <>
      {render({
        content: (start) => (
          <InlineWelcomeContent named={named} onNamed={(value) => { setNamed(value); finish() }} start={start} />
        ),
        onStarted: () => finish(true),
      })}
    </>
  )
}

/**
 * W0 before any topic exists: LinX speaks first, with a simple composer that creates
 * the topic. Afterwards (any device) the usual start page shows.
 */
export function WelcomeConversation(props: SecretaryWelcomeProps & { chatId: string }) {
  const { phase, finish } = useWelcomePhase()
  const [named, setNamed] = useState<string | null>(null)
  const identity = useResolveConversationIdentity({ chatId: props.chatId, threadId: '', threadUri: null })

  if (phase === 'checking') {
    return <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground" role="status">正在准备…</div>
  }
  if (phase === 'done') return <SecretaryWelcome {...props} />

  const canSend = props.composerValue.trim().length > 0 && !props.isSubmitting
  return (
    <ConversationProvider value={identity}>
      <section data-testid="welcome-conversation" className="flex h-full min-h-0 flex-1 flex-col bg-background">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
            <WelcomeIntro
              name={named ?? identity.agentName}
              agentUri={identity.agentUri}
              named={named}
              onNamed={(value) => { setNamed(value); finish() }}
              onSuggestion={(suggestion) => { finish(true); props.onStarterAction(suggestion) }}
            />
          </div>
        </div>
        <div className="border-t border-border px-4 py-3">
          <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-lg border border-border bg-card px-2 py-1.5 transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-1 focus-within:ring-ring">
            <textarea
              aria-label="消息"
              rows={1}
              placeholder="消息"
              value={props.composerValue}
              onChange={(event) => props.onComposerValueChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && canSend) {
                  event.preventDefault()
                  finish(true)
                  props.onSubmit()
                }
              }}
              className="min-h-8 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
            />
            <Button size="sm" disabled={!canSend} onClick={() => { finish(true); props.onSubmit() }}>
              <Send className="mr-1 h-3.5 w-3.5" aria-hidden="true" />发送
            </Button>
          </div>
          {props.composerStatus ? <p className="mx-auto mt-1 max-w-3xl text-xs text-muted-foreground">{props.composerStatus}</p> : null}
          {props.onRetry ? <Button size="sm" variant="outline" className="mt-2" onClick={props.onRetry}>{props.retryLabel}</Button> : null}
        </div>
      </section>
    </ConversationProvider>
  )
}
