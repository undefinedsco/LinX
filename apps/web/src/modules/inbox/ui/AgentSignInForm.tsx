import { useEffect, useId, useRef, useState } from 'react'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { normalizeSignInCode, type AgentSignIn } from '../domain/agent-sign-in'

export interface AgentSignInFormProps {
  signIn: AgentSignIn
  disabled?: boolean
  /** Which button is working. */
  busy?: 'code' | 'reject' | null
  error?: string | null
  /** The code is null when it was typed on the sign-in page, so nothing has to go back. */
  onSubmitCode: (code: string | null, publicKey: string) => void
  onGiveUp: () => void
  /** Puts the request away for now, where the surface supports it. */
  onLater?: () => void
}

function shouldShowRequestMessage(message: string | null | undefined, retry: boolean | undefined, userCode: string | null | undefined): boolean {
  const trimmed = message?.trim() ?? ''
  if (!trimmed) return false
  if (retry) return true
  if (userCode && trimmed.includes(userCode)) return false
  return trimmed.length <= 120
}

/** Sign in on the official page. Its code goes back to the device, or the device's code goes there. */
export function AgentSignInForm({ signIn, disabled = false, busy = null, error = null, onSubmitCode, onGiveUp, onLater }: AgentSignInFormProps) {
  const inputId = useId()
  const [value, setValue] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [copied, setCopied] = useState<'code' | 'link' | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const { agentName, request } = signIn
  const locked = disabled || busy !== null

  useEffect(() => () => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current)
    }
  }, [])

  const giveUp = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={locked}
      onClick={onGiveUp}
      className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground max-md:min-h-11 max-md:px-3"
    >
      {busy === 'reject' ? '正在停止…' : '不登录了'}
    </Button>
  )
  const later = onLater ? (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      onClick={onLater}
      className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground max-md:min-h-11 max-md:px-3"
    >
      稍后
    </Button>
  ) : null
  const problem = error ?? (invalid ? '验证码里不能有空格或中文，请重新复制一次。' : null)

  if (!request) {
    return (
      <div className="space-y-3">
        <p className="text-xs leading-relaxed text-muted-foreground">这个登录请求不完整，没法在这里登录。停止后让助手重新开始即可。</p>
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        <div className="flex flex-wrap items-center gap-1">{giveUp}{later}</div>
      </div>
    )
  }

  const { userCode } = request
  const page = new URL(request.url)
  const copy = async (what: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(what === 'code' ? userCode ?? '' : request.url)
      setCopied(what)
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied((current) => (current === what ? null : current))
      }, 2000)
    } catch {
      // Code and link stay on screen and can still be used by hand.
      setCopied(null)
    }
  }

  const showMessage = shouldShowRequestMessage(request.message, request.retry, userCode)
  const captionLine = (
    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
      <span className="min-w-0 truncate">{page.host} · 仅在官方页输入密码</span>
      <button
        type="button"
        aria-label="复制链接"
        title={copied === 'link' ? '已复制链接' : '复制链接'}
        onClick={() => void copy('link')}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:h-11 max-md:w-11"
      >
        {copied === 'link' ? (
          <Check className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
        ) : (
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </button>
    </div>
  )

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (userCode) {
          onSubmitCode(null, request.publicKey)
          return
        }
        const code = normalizeSignInCode(value)
        setInvalid(code === null)
        if (code !== null) onSubmitCode(code, request.publicKey)
      }}
    >
      {showMessage ? (
        <p
          role={request.retry ? 'alert' : undefined}
          className={request.retry ? 'text-xs leading-relaxed text-destructive' : 'text-xs leading-relaxed text-muted-foreground'}
        >
          {request.message.trim()}
        </p>
      ) : null}

      {userCode ? (
        <>
          <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/30 px-4 py-3.5">
            <div className="min-w-0 space-y-1">
              <p className="text-[11px] text-muted-foreground">一次性设备码</p>
              <code className="block select-all font-mono text-2xl font-semibold tracking-[0.16em] tabular-nums text-foreground">
                {userCode}
              </code>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void copy('code')}
              className="h-8 shrink-0 gap-1.5 rounded-full px-3 text-xs max-md:min-h-11 max-md:px-4"
            >
              {copied === 'code' ? (
                <>
                  <Check className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  复制
                </>
              )}
            </Button>
          </div>

          <div className="space-y-2">
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button asChild size="sm" variant="outline" className="h-9 flex-1 max-md:min-h-11">
                <a href={request.url} target="_blank" rel="noopener noreferrer">
                  去登录 {agentName}
                  <ExternalLink className="ml-1.5 h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </Button>
              <Button type="submit" size="sm" disabled={locked} className="h-9 flex-1 max-md:min-h-11">
                {busy === 'code' ? '正在提交…' : error ? '再试一次' : '登录好了'}
              </Button>
            </div>
            {captionLine}
          </div>
        </>
      ) : (
        <>
          <div className="space-y-2">
            <Button asChild size="sm" variant="outline" className="h-9 w-full max-md:min-h-11">
              <a href={request.url} target="_blank" rel="noopener noreferrer">
                去登录 {agentName}
                <ExternalLink className="ml-1.5 h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </Button>
            {captionLine}
          </div>

          <div className="space-y-2">
            <Input
              id={inputId}
              value={value}
              disabled={locked}
              placeholder="粘贴登录页显示的验证码"
              aria-label="验证码"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={invalid}
              onChange={(event) => { setValue(event.target.value); setInvalid(false) }}
              className="h-9 text-base sm:text-sm max-md:min-h-11"
            />
            <Button type="submit" size="sm" disabled={locked || !value.trim()} className="h-9 w-full max-md:min-h-11">
              {busy === 'code' ? '正在提交…' : error ? '再试一次' : '提交验证码'}
            </Button>
          </div>
        </>
      )}

      {problem ? <p role="alert" className="text-xs text-destructive">{problem}</p> : null}

      <div className="flex items-center gap-1">
        {giveUp}
        {later}
      </div>
    </form>
  )
}
