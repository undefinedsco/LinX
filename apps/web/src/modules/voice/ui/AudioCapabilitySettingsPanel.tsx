import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  AUDIO_CAPABILITY_KEYS,
  ALLOW_CLOUD_FREE_AUDIO_FALLBACK,
  audioCostTierLabel,
  getPresetsForCapability,
  resolveAudioSlotSelection,
  type AudioCapability,
  type AudioCapableModelCandidate,
  type AudioModelPreset,
} from '../domain/audio-presets'
import {
  AUDIO_SPEECH_FORMATS,
  MAX_SPEECH_SPEED,
  MIN_SPEECH_SPEED,
  type AudioSpeechFormat,
} from '../domain/voice-preferences'
import { ConciseVoiceToggle } from './ConciseVoiceToggle'

export interface AudioCapabilitySettingsPanelProps {
  models: readonly AudioCapableModelCandidate[]
  sttModelId: string
  ttsModelId: string
  ttsVoice: string
  ttsSpeed: number
  ttsFormat: AudioSpeechFormat
  conciseVoiceReply: boolean
  onSttModelIdChange: (modelId: string) => void
  onTtsModelIdChange: (modelId: string) => void
  onTtsVoiceChange: (voice: string) => void
  onTtsSpeedChange: (speed: number) => void
  onTtsFormatChange: (format: AudioSpeechFormat) => void
  onConciseVoiceReplyChange: (enabled: boolean) => void
  onApplyPreset: (preset: AudioModelPreset) => void
  onOpenModelServices?: () => void
}

function SlotSection({
  capability,
  title,
  description,
  value,
  allModels,
  onChange,
  onApplyPreset,
  onOpenModelServices,
}: {
  capability: AudioCapability
  title: string
  description: string
  value: string
  allModels: readonly AudioCapableModelCandidate[]
  onChange: (value: string) => void
  onApplyPreset: (preset: AudioModelPreset) => void
  onOpenModelServices?: () => void
}) {
  const resolution = resolveAudioSlotSelection(capability, value, allModels)
  const presets = getPresetsForCapability(capability)
  const inputId = `voice-slot-${capability}`

  return (
    <section aria-label={title} className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <h4 className="text-sm font-medium text-foreground">{title}</h4>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <Badge variant={resolution.status === 'configured' ? 'secondary' : 'outline'}>
          {resolution.status === 'configured'
            ? '已配置'
            : resolution.status === 'missing-byok'
              ? '待选模型'
              : '需 BYOK'}
        </Badge>
      </div>

      <div className="space-y-2">
        <label htmlFor={inputId} className="text-xs text-muted-foreground">
          当前默认模型 ID（仅使用 Pod BYOK 凭据）
        </label>
        <div className="flex gap-2">
          <Input
            id={inputId}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={
              capability === AUDIO_CAPABILITY_KEYS.stt
                ? '例如：whisper-large-v3-turbo'
                : '例如：FunAudioLLM/CosyVoice2-0.5B'
            }
          />
          {resolution.availableModels.length > 0 ? (
            <select
              aria-label={`选择已连接的${title}模型`}
              value={resolution.availableModels.some((item) => item.id === value) ? value : ''}
              onChange={(event) => {
                if (event.target.value) onChange(event.target.value)
              }}
              className="h-9 max-w-48 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="">已连接模型…</option>
              {resolution.availableModels.map((model) => (
                <option key={`${model.providerId ?? 'pod'}:${model.id}`} value={model.id}>
                  {model.name || model.id}
                </option>
              ))}
            </select>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground" role="status">
          {resolution.message}
        </p>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-muted-foreground">
            OpenAI 兼容免费额度 / 低成本预设
          </span>
          {onOpenModelServices ? (
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onOpenModelServices}>
              去填写 API Key
            </Button>
          ) : null}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {presets.map((preset) => (
            <div
              key={preset.id}
              className="flex flex-col justify-between gap-2 rounded-md border border-border/70 bg-background/60 p-3"
              data-testid={`audio-preset-${preset.id}`}
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium text-foreground">{preset.label}</span>
                  <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                    {audioCostTierLabel(preset.costTier)}
                  </Badge>
                </div>
                <p className="text-[11px] text-muted-foreground">{preset.vendorLabel}</p>
                {preset.suggestedBaseUrl ? (
                  <p className="truncate font-mono text-[10px] text-muted-foreground">
                    {preset.suggestedBaseUrl}
                  </p>
                ) : null}
                <p className="text-[11px] leading-4 text-muted-foreground">{preset.notes}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 self-start px-2.5 text-xs"
                onClick={() => onApplyPreset(preset)}
              >
                {preset.modelId ? '填入模型 ID' : '使用自定义端点'}
              </Button>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

export function AudioCapabilitySettingsPanel(props: AudioCapabilitySettingsPanelProps) {
  return (
    <div className="space-y-4" data-testid="audio-capability-settings-panel">
      <div className="flex items-center justify-between px-1">
        <h3 className="text-xs text-muted-foreground">语音能力（TTS / STT · BYOK）</h3>
        {!ALLOW_CLOUD_FREE_AUDIO_FALLBACK ? (
          <Badge variant="outline" className="text-[10px]">
            无云端免费兜底
          </Badge>
        ) : null}
      </div>

      <ConciseVoiceToggle
        checked={props.conciseVoiceReply}
        onCheckedChange={props.onConciseVoiceReplyChange}
      />

      <SlotSection
        capability={AUDIO_CAPABILITY_KEYS.stt}
        title="STT（语音转写）"
        description="对齐网关 POST /v1/audio/transcriptions，使用个人 Pod BYOK 凭据。"
        value={props.sttModelId}
        allModels={props.models}
        onChange={props.onSttModelIdChange}
        onApplyPreset={props.onApplyPreset}
        onOpenModelServices={props.onOpenModelServices}
      />

      <SlotSection
        capability={AUDIO_CAPABILITY_KEYS.tts}
        title="TTS（语音合成）"
        description="对齐网关 POST /v1/audio/speech，使用个人 Pod BYOK 凭据。"
        value={props.ttsModelId}
        allModels={props.models}
        onChange={props.onTtsModelIdChange}
        onApplyPreset={props.onApplyPreset}
        onOpenModelServices={props.onOpenModelServices}
      />

      <section aria-label="语音合成输出参数" className="grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-3">
        <div className="space-y-1">
          <label htmlFor="tts-voice-input" className="text-xs text-muted-foreground">
            音色（voice）
          </label>
          <Input
            id="tts-voice-input"
            value={props.ttsVoice}
            onChange={(event) => props.onTtsVoiceChange(event.target.value)}
            placeholder="alloy"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="tts-format-select" className="text-xs text-muted-foreground">
            输出格式
          </label>
          <select
            id="tts-format-select"
            aria-label="输出格式"
            value={props.ttsFormat}
            onChange={(event) => props.onTtsFormatChange(event.target.value as AudioSpeechFormat)}
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {AUDIO_SPEECH_FORMATS.map((format) => (
              <option key={format} value={format}>{format}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="tts-speed-input" className="text-xs text-muted-foreground">
            语速（{MIN_SPEECH_SPEED}–{MAX_SPEECH_SPEED}）
          </label>
          <Input
            id="tts-speed-input"
            type="number"
            min={MIN_SPEECH_SPEED}
            max={MAX_SPEECH_SPEED}
            step="0.05"
            value={props.ttsSpeed}
            onChange={(event) => props.onTtsSpeedChange(Number(event.target.value))}
          />
        </div>
      </section>
    </div>
  )
}
