/**
 * Voice reply preferences and HTTP header contract aligned with `xpod #460`.
 */

export const VOICE_RESPONSE_STYLE_HEADER = 'X-Xpod-Response-Style'
export const CONCISE_VOICE_RESPONSE_STYLE = 'concise-voice'

export const AUDIO_SPEECH_FORMATS = ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'] as const
export type AudioSpeechFormat = (typeof AUDIO_SPEECH_FORMATS)[number]

export const MIN_SPEECH_SPEED = 0.25
export const MAX_SPEECH_SPEED = 4.0
export const MAX_SPEECH_INPUT_CHARS = 4096
export const MAX_AUDIO_UPLOAD_BYTES = 25 * 1024 * 1024

export interface VoicePreferences {
  sttModelId: string
  ttsModelId: string
  ttsVoice: string
  ttsSpeed: number
  ttsFormat: AudioSpeechFormat
  conciseVoiceReply: boolean
}

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  sttModelId: '',
  ttsModelId: '',
  ttsVoice: 'alloy',
  ttsSpeed: 1.0,
  ttsFormat: 'mp3',
  conciseVoiceReply: false,
}

export function isAudioSpeechFormat(value: unknown): value is AudioSpeechFormat {
  return typeof value === 'string' && (AUDIO_SPEECH_FORMATS as readonly string[]).includes(value)
}

export function clampSpeechSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1.0
  return Math.min(MAX_SPEECH_SPEED, Math.max(MIN_SPEECH_SPEED, Number(speed.toFixed(2))))
}

/**
 * Builds request headers carrying `X-Xpod-Response-Style: concise-voice` when
 * concise voice reply mode is active, leaving non-voice requests unchanged.
 */
export function buildVoiceRequestHeaders(
  conciseVoiceReply: boolean,
  existing?: HeadersInit,
): Headers {
  const headers = new Headers(existing)
  if (conciseVoiceReply) {
    headers.set(VOICE_RESPONSE_STYLE_HEADER, CONCISE_VOICE_RESPONSE_STYLE)
  } else {
    headers.delete(VOICE_RESPONSE_STYLE_HEADER)
  }
  return headers
}
