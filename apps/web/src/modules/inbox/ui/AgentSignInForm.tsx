import { useId, useState } from 'react'
import { ExternalLink } from 'lucide-react'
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

/** Sign in on the official page. Its code goes back to the device, or the device's code goes there. */
export function AgentSignInForm({ signIn, disabled = false, busy = null, error = null, onSubmitCode, onGiveUp, onLater }: AgentSignInFormProps) {
  const inputId = useId()
  const [value, setValue] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [copied, setCopied] = useState<'code' | 'link' | null>(null)
  const { agentName, request } = signIn
  const locked = disabled || busy !== null
  const giveUp = (
    <Button type="button" size="sm" variant="ghost" disabled={locked} onClick={onGiveUp}>
      {busy === 'reject' ? '正在停止…' : '不登录了'}
    </Button>
  )
  const later = onLater ? <Button type="button" size="sm" variant="ghost" onClick={onLater}>稍后</Button> : null
  const problem = error ?? (invalid ? '验证码里不能有空格或中文，请重新复制一次。' : null)

  if (!request) {
    return (
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">这个登录请求不完整，没法在这里登录。停止后让助手重新开始即可。</p>
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        <div className="flex flex-wrap items-center gap-2">{giveUp}{later}</div>
      </div>
    )
  }

  const { userCode } = request
  const page = new URL(request.url)
  const copy = async (what: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(what === 'code' ? userCode ?? '' : request.url)
      setCopied(what)
    } catch {
      // Code and link stay on screen and can still be used by hand.
      setCopied(null)
    }
  }

  return (
    <form
      className="space-y-3"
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
      {request.message ? (
        <p role={request.retry ? 'alert' : undefined} className={request.retry ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
          {request.message}
        </p>
      ) : null}
      {userCode ? (
        <div className="space-y-1">
          <p className="text-xs text-foreground">在登录页面输入这个验证码</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="select-all text-lg font-semibold tracking-wider text-foreground">{userCode}</code>
            <Button type="button" size="sm" variant="ghost" onClick={() => void copy('code')}>{copied === 'code' ? '已复制' : '复制'}</Button>
          </div>
        </div>
      ) : null}
      <div className="space-y-1">
        <Button asChild size="sm" variant="outline">
          <a href={request.url} target="_blank" rel="noopener noreferrer">
            去登录 {agentName} <ExternalLink className="ml-1 h-3 w-3" aria-hidden="true" />
          </a>
        </Button>
        <div className="flex flex-wrap items-center gap-x-2">
          {/* The query of a sign-in link is long and says nothing to the owner; the link keeps it. */}
          <a href={request.url} target="_blank" rel="noopener noreferrer" className="break-all text-xs text-foreground underline underline-offset-2">
            {`${page.origin}${page.pathname}`}
          </a>
          <Button type="button" size="sm" variant="ghost" onClick={() => void copy('link')}>{copied === 'link' ? '已复制' : '复制链接'}</Button>
        </div>
        <p className="text-xs text-muted-foreground">密码只在这个官方页面输入</p>
      </div>
      {userCode ? null : <div className="space-y-1">
        <label htmlFor={inputId} className="text-xs text-foreground">登录后，把页面上的验证码粘贴到这里</label>
        <Input
          id={inputId}
          value={value}
          disabled={locked}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={invalid}
          onChange={(event) => { setValue(event.target.value); setInvalid(false) }}
          className="text-base sm:text-sm"
        />
      </div>}
      {problem ? <p role="alert" className="text-xs text-destructive">{problem}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={locked || (!userCode && !value.trim())}>
          {busy === 'code' ? '正在提交…' : error ? '再试一次' : userCode ? '登录好了' : '提交验证码'}
        </Button>
        {giveUp}
        {later}
      </div>
    </form>
  )
}
