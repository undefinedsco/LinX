import { useMemo } from 'react'
import { useModelServices } from '@/modules/model-services/data/use-model-services'
import { useVoicePrefsStore } from '../app/voice-prefs-store'
import type { AudioCapableModelCandidate } from '../domain/audio-presets'
import { AudioCapabilitySettingsPanel } from '../ui/AudioCapabilitySettingsPanel'
import { ConciseVoiceToggle } from '../ui/ConciseVoiceToggle'

export interface AudioSettingsCardProps {
  onOpenModelServices?: () => void
}

export function AudioSettingsCard({ onOpenModelServices }: AudioSettingsCardProps) {
  const { providers } = useModelServices()
  const sttModelId = useVoicePrefsStore((state) => state.sttModelId)
  const ttsModelId = useVoicePrefsStore((state) => state.ttsModelId)
  const ttsVoice = useVoicePrefsStore((state) => state.ttsVoice)
  const ttsSpeed = useVoicePrefsStore((state) => state.ttsSpeed)
  const ttsFormat = useVoicePrefsStore((state) => state.ttsFormat)
  const conciseVoiceReply = useVoicePrefsStore((state) => state.conciseVoiceReply)
  const setSttModelId = useVoicePrefsStore((state) => state.setSttModelId)
  const setTtsModelId = useVoicePrefsStore((state) => state.setTtsModelId)
  const setTtsVoice = useVoicePrefsStore((state) => state.setTtsVoice)
  const setTtsSpeed = useVoicePrefsStore((state) => state.setTtsSpeed)
  const setTtsFormat = useVoicePrefsStore((state) => state.setTtsFormat)
  const setConciseVoiceReply = useVoicePrefsStore((state) => state.setConciseVoiceReply)
  const applyPreset = useVoicePrefsStore((state) => state.applyPreset)

  // Project Pod models strictly by declared capability (no provider-id branching).
  const models = useMemo<AudioCapableModelCandidate[]>(() => (
    Object.values(providers).flatMap((provider) => (
      provider.models.map((model) => ({
        id: model.id,
        name: model.name,
        providerId: provider.id,
        providerName: provider.name,
        capabilities: model.capabilities,
        enabled: provider.enabled && model.enabled,
      }))
    ))
  ), [providers])

  return (
    <AudioCapabilitySettingsPanel
      models={models}
      sttModelId={sttModelId}
      ttsModelId={ttsModelId}
      ttsVoice={ttsVoice}
      ttsSpeed={ttsSpeed}
      ttsFormat={ttsFormat}
      conciseVoiceReply={conciseVoiceReply}
      onSttModelIdChange={setSttModelId}
      onTtsModelIdChange={setTtsModelId}
      onTtsVoiceChange={setTtsVoice}
      onTtsSpeedChange={setTtsSpeed}
      onTtsFormatChange={setTtsFormat}
      onConciseVoiceReplyChange={setConciseVoiceReply}
      onApplyPreset={applyPreset}
      onOpenModelServices={onOpenModelServices}
    />
  )
}

export function ConciseVoiceToggleConnected({ id }: { id?: string }) {
  const checked = useVoicePrefsStore((state) => state.conciseVoiceReply)
  const setChecked = useVoicePrefsStore((state) => state.setConciseVoiceReply)
  return (
    <ConciseVoiceToggle
      id={id}
      checked={checked}
      onCheckedChange={setChecked}
    />
  )
}
