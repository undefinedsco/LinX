import type { KeyboardEvent, ReactNode } from 'react'
import { Send } from 'lucide-react'
import { cn } from '@/lib/utils'

/** Shared message layout classes so LinX 助手 intro bubbles match regular AssistantMessage bubbles. */
export const ASSISTANT_AVATAR_CLASS = 'hidden sm:inline-flex h-9 w-9 shrink-0 select-none items-center justify-center rounded-md bg-primary text-[13px] font-semibold text-primary-foreground'
export const ASSISTANT_CONTENT_WRAPPER_CLASS = 'flex w-full min-w-0 max-w-full flex-col items-start gap-1.5 sm:w-auto sm:max-w-[72%]'
export const ASSISTANT_BUBBLE_CLASS = 'w-full min-w-0 max-w-full overflow-x-hidden break-words border-0 bg-transparent px-0 py-0.5 text-sm leading-relaxed text-foreground sm:w-auto sm:max-w-[560px] sm:rounded-lg sm:border sm:border-border sm:bg-card sm:px-3 sm:py-2'

/** Shared viewport inner container so welcome and active threads share identical spacing. */
export const CONVERSATION_STREAM_CLASS = 'mx-auto flex max-w-3xl flex-col gap-4 px-4 py-4 sm:px-6 sm:py-5'

/**
 * Shared WeChat-style composer classes:
 * - Mobile (`< md`): single-row ~52px bottom bar (`bg-muted/30`, rounded white input via `max-md:bg-background`).
 * - Desktop (`>= md`): clean top border, flat borderless textarea, compact bottom-right `发送`.
 * NOTE: keep `max-md:bg-background` (not bare `bg-background`) so desktop `.bg-background` DOM queries
 * resolve to the composer root's 1px `border-t`.
 */
export const WECHAT_COMPOSER_ROOT_CLASS = 'border-t border-border bg-muted/30 px-2 pb-[max(env(safe-area-inset-bottom),6px)] pt-1.5 [[data-native-platform=\'android\']_&]:pb-[max(env(safe-area-inset-bottom),16px)] md:bg-background md:px-4 md:pb-3 md:pt-2'
export const WECHAT_COMPOSER_INPUT_CLASS = 'order-2 block min-h-9 min-w-0 flex-1 resize-none rounded-md border border-border/60 max-md:bg-background px-3 py-2 text-base leading-5 outline-none placeholder:text-[13px] md:placeholder:text-sm placeholder:truncate placeholder:whitespace-nowrap placeholder:text-muted-foreground focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 md:order-none md:min-h-16 md:w-full md:flex-none md:rounded-none md:border-0 md:bg-transparent md:px-1 md:py-1.5 md:text-sm md:leading-relaxed'
export const WECHAT_SEND_BUTTON_CLASS = 'inline-flex h-9 shrink-0 items-center justify-center gap-1 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50 max-md:min-h-9 md:h-8'

/** Shared pre-thread WeChat composer used by welcome views before a topic exists. */
export function WeChatPlainComposer({
  value,
  onChange,
  onSubmit,
  disabled,
  placeholder = '消息',
  inputAriaLabel = '消息',
  submitAriaLabel = '发送',
  status,
  extraActions,
}: {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  disabled: boolean
  placeholder?: string
  inputAriaLabel?: string
  submitAriaLabel?: string
  status?: string
  extraActions?: ReactNode
}) {
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !disabled) {
      event.preventDefault()
      onSubmit()
    }
  }
  return (
    <form
      className={WECHAT_COMPOSER_ROOT_CLASS}
      onSubmit={(event) => {
        event.preventDefault()
        if (!disabled) onSubmit()
      }}
    >
      <div className="mx-auto max-w-3xl">
        <div className="flex items-end gap-2 md:flex-col md:items-stretch md:gap-0">
          <textarea
            aria-label={inputAriaLabel}
            rows={1}
            placeholder={placeholder}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={handleKeyDown}
            className={cn(WECHAT_COMPOSER_INPUT_CLASS, 'order-1 md:max-h-40')}
          />
          <div className="order-2 flex shrink-0 items-center md:order-none md:justify-end md:pt-1">
            <button
              type="submit"
              disabled={disabled}
              aria-label={submitAriaLabel}
              title={submitAriaLabel}
              className={WECHAT_SEND_BUTTON_CLASS}
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />发送
            </button>
          </div>
        </div>
        {status || extraActions ? (
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 px-1">
            {status ? <p role="status" className="text-xs text-muted-foreground">{status}</p> : <span />}
            {extraActions}
          </div>
        ) : null}
      </div>
    </form>
  )
}
