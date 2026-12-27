/**
 * Declarative TTS / STT capability presets and selection helpers.
 *
 * Policy:
 * - No cloud free TTS/STT fallback is provided. Users configure BYOK
 *   credentials in their own Pod via Model Connections (`modelProvider`).
 * - UI must stay capability-driven: never branch on provider id.
 * - Presets are pure catalog data with zero hardcoded API keys.
 *
 * `@undefineds.co/models@0.2.66` schema alignment notes:
 * - Canonical semantic capability names already exist in `AI_MODEL_CAPABILITY` /
 *   `AI_MODEL_CAPABILITIES`: `speech_recognition` and `speech_synthesis`.
 * - Dedicated model resources already exist: `speechRecognitionModelResource`
 *   and `speechSynthesisModelResource`.
 * - Schema gaps observed in `0.2.66` (tracked here instead of inventing fields):
 *   1. `AI_MODEL_WORKLOAD_REQUIREMENT` lacks `sttModel` / `ttsModel` workload keys.
 *   2. `AIConfigRuntimeCapability` lacks `audio_transcriptions` / `audio_speech`.
 */

import {
  AI_MODEL_CAPABILITIES,
  type AIModelCapability,
} from '@undefineds.co/models'

export type AudioCapability = Extract<
  AIModelCapability,
  'speech_recognition' | 'speech_synthesis'
>

export type AudioGatewayProtocol = 'audioTranscriptions' | 'audioSpeech'

export type AudioPresetCostTier = 'free-tier' | 'low-cost' | 'byok'

export interface AudioModelPreset {
  readonly id: string
  readonly capability: AudioCapability
  readonly protocol: AudioGatewayProtocol
  readonly label: string
  readonly vendorLabel: string
  readonly modelId: string
  readonly suggestedBaseUrl: string
  readonly costTier: AudioPresetCostTier
  readonly notes: string
  readonly requiresApiKey: boolean
  readonly openAiCompatible: true
}

export interface AudioCapableModelCandidate {
  readonly id: string
  readonly name?: string
  readonly providerId?: string
  readonly providerName?: string
  readonly capabilities?: readonly string[]
  readonly protocols?: readonly string[]
  readonly enabled?: boolean
}

export type AudioSlotResolutionStatus =
  | 'configured'
  | 'missing-byok'
  | 'no-cloud-fallback'

export interface AudioSlotResolution {
  readonly capability: AudioCapability
  readonly status: AudioSlotResolutionStatus
  readonly modelId: string | null
  readonly availableModels: AudioCapableModelCandidate[]
  readonly message: string
}

/**
 * Explicit product policy: LinX does not provide a cloud-hosted free TTS/STT
 * fallback. All audio synthesis and transcription run through Pod BYOK.
 */
export const ALLOW_CLOUD_FREE_AUDIO_FALLBACK = false

export const AUDIO_CAPABILITY_KEYS: Readonly<{
  stt: AudioCapability
  tts: AudioCapability
}> = {
  stt: 'speech_recognition',
  tts: 'speech_synthesis',
}

/**
 * Documents which `@undefineds.co/models@0.2.66` contracts are used directly
 * and which slots are currently adapter-local due to upstream schema gaps.
 */
export const AUDIO_MODELS_SCHEMA_ALIGNMENT = {
  modelsVersion: '0.2.66',
  canonicalCapabilitiesAvailable: AI_MODEL_CAPABILITIES.includes('speech_recognition')
    && AI_MODEL_CAPABILITIES.includes('speech_synthesis'),
  sttCapability: AUDIO_CAPABILITY_KEYS.stt,
  ttsCapability: AUDIO_CAPABILITY_KEYS.tts,
  schemaGaps: [
    'AI_MODEL_WORKLOAD_REQUIREMENT lacks sttModel / ttsModel keys',
    'AIConfigRuntimeCapability lacks audio_transcriptions / audio_speech entries',
  ],
} as const

export const AUDIO_MODEL_PRESETS: readonly AudioModelPreset[] = [
  {
    id: 'stt-whisper-large-v3-turbo',
    capability: 'speech_recognition',
    protocol: 'audioTranscriptions',
    label: 'Whisper Large v3 Turbo（免费额度 / 低延迟）',
    vendorLabel: 'OpenAI 兼容（如 Groq 免费层）',
    modelId: 'whisper-large-v3-turbo',
    suggestedBaseUrl: 'https://api.groq.com/openai/v1',
    costTier: 'free-tier',
    notes: '需在「模型连接」中填入你自己的 API Key，无云端免费兜底。',
    requiresApiKey: true,
    openAiCompatible: true,
  },
  {
    id: 'stt-sensevoice-small',
    capability: 'speech_recognition',
    protocol: 'audioTranscriptions',
    label: 'SenseVoice Small（中文友好 / 低成本）',
    vendorLabel: 'OpenAI 兼容（如 SiliconFlow 免费/低价层）',
    modelId: 'FunAudioLLM/SenseVoiceSmall',
    suggestedBaseUrl: 'https://api.siliconflow.cn/v1',
    costTier: 'free-tier',
    notes: '适合中英文混合口语转写；使用个人 Pod BYOK 凭据。',
    requiresApiKey: true,
    openAiCompatible: true,
  },
  {
    id: 'stt-whisper-1',
    capability: 'speech_recognition',
    protocol: 'audioTranscriptions',
    label: 'Whisper-1（通用标准）',
    vendorLabel: 'OpenAI 兼容',
    modelId: 'whisper-1',
    suggestedBaseUrl: 'https://api.openai.com/v1',
    costTier: 'low-cost',
    notes: '标准 `/v1/audio/transcriptions` 接口，按用量计费。',
    requiresApiKey: true,
    openAiCompatible: true,
  },
  {
    id: 'stt-custom-openai-compatible',
    capability: 'speech_recognition',
    protocol: 'audioTranscriptions',
    label: '自定义 OpenAI 兼容 STT 端点',
    vendorLabel: '自建 / 任意兼容服务',
    modelId: '',
    suggestedBaseUrl: '',
    costTier: 'byok',
    notes: '可在「模型连接」填写任意实现 `/v1/audio/transcriptions` 的 Base URL。',
    requiresApiKey: true,
    openAiCompatible: true,
  },
  {
    id: 'tts-cosyvoice2-0.5b',
    capability: 'speech_synthesis',
    protocol: 'audioSpeech',
    label: 'CosyVoice2 0.5B（中文自然 / 低成本）',
    vendorLabel: 'OpenAI 兼容（如 SiliconFlow）',
    modelId: 'FunAudioLLM/CosyVoice2-0.5B',
    suggestedBaseUrl: 'https://api.siliconflow.cn/v1',
    costTier: 'low-cost',
    notes: '中文播报自然且成本较低；需个人 Pod BYOK 凭据。',
    requiresApiKey: true,
    openAiCompatible: true,
  },
  {
    id: 'tts-gpt-4o-mini-tts',
    capability: 'speech_synthesis',
    protocol: 'audioSpeech',
    label: 'GPT-4o Mini TTS（低延迟 / 风格可控）',
    vendorLabel: 'OpenAI 兼容',
    modelId: 'gpt-4o-mini-tts',
    suggestedBaseUrl: 'https://api.openai.com/v1',
    costTier: 'low-cost',
    notes: '支持 `instructions` 语调提示；无云端免费兜底。',
    requiresApiKey: true,
    openAiCompatible: true,
  },
  {
    id: 'tts-tts-1',
    capability: 'speech_synthesis',
    protocol: 'audioSpeech',
    label: 'TTS-1（通用标准 / 低成本）',
    vendorLabel: 'OpenAI 兼容',
    modelId: 'tts-1',
    suggestedBaseUrl: 'https://api.openai.com/v1',
    costTier: 'low-cost',
    notes: '标准 `/v1/audio/speech` 接口，支持 mp3/opus/wav 等格式。',
    requiresApiKey: true,
    openAiCompatible: true,
  },
  {
    id: 'tts-custom-openai-compatible',
    capability: 'speech_synthesis',
    protocol: 'audioSpeech',
    label: '自定义 OpenAI 兼容 TTS 端点',
    vendorLabel: '自建 / 任意兼容服务',
    modelId: '',
    suggestedBaseUrl: '',
    costTier: 'byok',
    notes: '可在「模型连接」填写任意实现 `/v1/audio/speech` 的 Base URL。',
    requiresApiKey: true,
    openAiCompatible: true,
  },
]

const CAPABILITY_PROTOCOLS: Readonly<Record<AudioCapability, readonly AudioGatewayProtocol[]>> = {
  speech_recognition: ['audioTranscriptions'],
  speech_synthesis: ['audioSpeech'],
}

const CAPABILITY_ALIASES: Readonly<Record<AudioCapability, readonly string[]>> = {
  speech_recognition: ['speech_recognition', 'audio_transcriptions', 'audioTranscriptions', 'stt'],
  speech_synthesis: ['speech_synthesis', 'audio_speech', 'audioSpeech', 'tts'],
}

export function getPresetsForCapability(capability: AudioCapability): readonly AudioModelPreset[] {
  return AUDIO_MODEL_PRESETS.filter((preset) => preset.capability === capability)
}

export function modelSupportsAudioCapability(
  model: AudioCapableModelCandidate,
  capability: AudioCapability,
): boolean {
  if (model.enabled === false) return false
  const acceptedCapabilities = new Set(CAPABILITY_ALIASES[capability])
  const acceptedProtocols = new Set<string>(CAPABILITY_PROTOCOLS[capability])

  if (model.capabilities?.some((cap) => acceptedCapabilities.has(cap))) {
    return true
  }
  if (model.protocols?.some((proto) => acceptedProtocols.has(proto))) {
    return true
  }
  return false
}

export function filterModelsByAudioCapability(
  models: readonly AudioCapableModelCandidate[],
  capability: AudioCapability,
): AudioCapableModelCandidate[] {
  return models.filter((model) => modelSupportsAudioCapability(model, capability))
}

export function resolveAudioSlotSelection(
  capability: AudioCapability,
  configuredModelId: string,
  allModels: readonly AudioCapableModelCandidate[],
): AudioSlotResolution {
  const availableModels = filterModelsByAudioCapability(allModels, capability)
  const trimmed = configuredModelId.trim()
  const label = capability === 'speech_recognition' ? 'STT（语音转写）' : 'TTS（语音合成）'

  if (trimmed) {
    return {
      capability,
      status: 'configured',
      modelId: trimmed,
      availableModels,
      message: `已指定 ${label} 模型：${trimmed}`,
    }
  }

  if (availableModels.length > 0) {
    return {
      capability,
      status: 'missing-byok',
      modelId: null,
      availableModels,
      message: `检测到 ${availableModels.length} 个已连接的 ${label} 模型，请在下方选择默认槽位。`,
    }
  }

  return {
    capability,
    status: 'no-cloud-fallback',
    modelId: null,
    availableModels,
    message: `未配置 ${label} BYOK 模型。当前策略不提供云端免费兜底，请先在「模型连接」配置 OpenAI 兼容服务。`,
  }
}

export function audioCostTierLabel(tier: AudioPresetCostTier): string {
  switch (tier) {
    case 'free-tier':
      return '含免费额度'
    case 'low-cost':
      return '低成本'
    case 'byok':
      return '自有端点'
  }
}
