import { Button } from '@/components/ui/button'
import {
  ASSISTANT_AVATAR_CLASS,
  ASSISTANT_BUBBLE_CLASS,
  ASSISTANT_CONTENT_WRAPPER_CLASS,
  CONVERSATION_STREAM_CLASS,
  WeChatPlainComposer,
} from '../features/conversation/ui/wechat-styles'

export interface SecretaryStarterAction {
  id: string
  label: string
  prompt: string
}

export interface SecretaryWelcomeProps {
  starterActions: readonly SecretaryStarterAction[]
  composerValue: string
  composerStatus?: string
  onStarterAction: (action: SecretaryStarterAction) => void
  onComposerValueChange: (value: string) => void
  onSubmit: () => void
  isSubmitting?: boolean
  retryLabel?: string
  onRetry?: () => void
}

/** Pre-thread LinX 助手 start view: matches regular chat layout (assistant bubble + chips + WeChat bottom bar). */
export function SecretaryWelcome({
  starterActions,
  composerValue,
  composerStatus,
  onStarterAction,
  onComposerValueChange,
  onSubmit,
  isSubmitting = false,
  retryLabel,
  onRetry,
}: SecretaryWelcomeProps) {
  const canSubmit = composerValue.trim().length > 0 && !isSubmitting

  return (
    <section
      data-testid="secretary-welcome"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
      aria-labelledby="secretary-welcome-title"
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={CONVERSATION_STREAM_CLASS}>
          <div className="flex items-start gap-2.5">
            <span aria-hidden="true" title="LinX 助手" className={ASSISTANT_AVATAR_CLASS}>
              AI
            </span>
            <div className={ASSISTANT_CONTENT_WRAPPER_CLASS}>
              <div className={ASSISTANT_BUBBLE_CLASS}>
                <h1 id="secretary-welcome-title" className="font-medium text-foreground">
                  你好，我是 LinX 助手
                </h1>
                <p className="mt-1 text-muted-foreground">
                  我可以帮你整理信息、规划工作，并在当前空间中推进任务。
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {starterActions.map((action) => (
                  <Button
                    key={action.id}
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 rounded-full px-3 text-xs max-md:min-h-9"
                    onClick={() => onStarterAction(action)}
                  >
                    {action.label}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      <WeChatPlainComposer
        value={composerValue}
        onChange={onComposerValueChange}
        onSubmit={onSubmit}
        disabled={!canSubmit}
        placeholder="告诉 LinX 助手你想做什么"
        inputAriaLabel="给 LinX 助手发消息"
        submitAriaLabel="开始对话"
        status={composerStatus}
        extraActions={retryLabel && onRetry ? (
          <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onRetry}>
            {retryLabel}
          </Button>
        ) : null}
      />
    </section>
  )
}
