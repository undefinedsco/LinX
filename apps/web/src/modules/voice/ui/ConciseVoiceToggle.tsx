import { Switch } from '@/components/ui/switch'
import {
  CONCISE_VOICE_RESPONSE_STYLE,
  VOICE_RESPONSE_STYLE_HEADER,
} from '../domain/voice-preferences'

export interface ConciseVoiceToggleProps {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  id?: string
  showHeaderHint?: boolean
}

export function ConciseVoiceToggle({
  checked,
  onCheckedChange,
  disabled = false,
  id = 'concise-voice-toggle',
  showHeaderHint = true,
}: ConciseVoiceToggleProps) {
  return (
    <div
      className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3"
      data-testid="concise-voice-toggle-row"
    >
      <div className="min-w-0 space-y-0.5">
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          精简语音回复
        </label>
        <p className="text-xs leading-5 text-muted-foreground">
          适合耳机播报：回答更短、更口语化。
          {showHeaderHint ? ` 启用后请求携带 ${VOICE_RESPONSE_STYLE_HEADER}: ${CONCISE_VOICE_RESPONSE_STYLE}。` : null}
        </p>
      </div>
      <Switch
        id={id}
        aria-label="精简语音回复"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  )
}
