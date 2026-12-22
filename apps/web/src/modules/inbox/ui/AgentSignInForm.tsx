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
  onSubmitCode: (code: string, publicKey: string) => void
  onGiveUp: () => void
  /** Puts the request away for now, where the surface supports it. */
  onLater?: () => void
}

/** Sign in on the official page, then hand the code it shows back to the device. */
export function AgentSignInForm({ signIn, disabled = false, busy = null, error = null, onSubmitCode, onGiveUp, onLater }: AgentSignInFormProps) {
  const inputId = useId()
  const [value, setValue] = useState('')
  const [invalid, setInvalid] = useState(false)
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

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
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
      <div className="space-y-1">
        <Button asChild size="sm" variant="outline">
          <a href={request.url} target="_blank" rel="noopener noreferrer">
            去登录 {agentName} <ExternalLink className="ml-1 h-3 w-3" aria-hidden="true" />
          </a>
        </Button>
        <p className="break-all text-xs text-muted-foreground">会打开 {new URL(request.url).host}，密码只在那里输入</p>
      </div>
      <div className="space-y-1">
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
      </div>
      {problem ? <p role="alert" className="text-xs text-destructive">{problem}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={locked || !value.trim()}>
          {busy === 'code' ? '正在提交…' : error ? '再试一次' : '提交验证码'}
        </Button>
        {giveUp}
        {later}
      </div>
    </form>
  )
}
