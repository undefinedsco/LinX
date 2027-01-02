/**
 * Local UI preferences store for voice capability slots & concise-voice mode.
 *
 * Credentials (API keys, proxy URLs) are NEVER stored here; they live solely
 * in the user's Pod via `modelProvider` / AI Connections (BYOK).
 */

import { create } from 'zustand'
import {
  DEFAULT_VOICE_PREFERENCES,
  clampSpeechSpeed,
  isAudioSpeechFormat,
  type AudioSpeechFormat,
  type VoicePreferences,
} from '../domain/voice-preferences'
import type { AudioModelPreset } from '../domain/audio-presets'

const STORAGE_KEY = 'linx.voice.preferences.v1'

function readStoredPreferences(): VoicePreferences {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_VOICE_PREFERENCES }
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_VOICE_PREFERENCES }
    const parsed = JSON.parse(raw) as Partial<VoicePreferences>
    return {
      sttModelId: typeof parsed.sttModelId === 'string' ? parsed.sttModelId : '',
      ttsModelId: typeof parsed.ttsModelId === 'string' ? parsed.ttsModelId : '',
      ttsVoice: typeof parsed.ttsVoice === 'string' && parsed.ttsVoice.trim()
        ? parsed.ttsVoice.trim()
        : DEFAULT_VOICE_PREFERENCES.ttsVoice,
      ttsSpeed: typeof parsed.ttsSpeed === 'number'
        ? clampSpeechSpeed(parsed.ttsSpeed)
        : DEFAULT_VOICE_PREFERENCES.ttsSpeed,
      ttsFormat: isAudioSpeechFormat(parsed.ttsFormat)
        ? parsed.ttsFormat
        : DEFAULT_VOICE_PREFERENCES.ttsFormat,
      conciseVoiceReply: Boolean(parsed.conciseVoiceReply),
    }
  } catch {
    return { ...DEFAULT_VOICE_PREFERENCES }
  }
}

function writeStoredPreferences(prefs: VoicePreferences): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Ignore quota or restricted-storage errors in ephemeral browser contexts.
  }
}

function pickPreferences(state: VoicePrefsState): VoicePreferences {
  return {
    sttModelId: state.sttModelId,
    ttsModelId: state.ttsModelId,
    ttsVoice: state.ttsVoice,
    ttsSpeed: state.ttsSpeed,
    ttsFormat: state.ttsFormat,
    conciseVoiceReply: state.conciseVoiceReply,
  }
}

export interface VoicePrefsState extends VoicePreferences {
  setSttModelId: (modelId: string) => void
  setTtsModelId: (modelId: string) => void
  setTtsVoice: (voice: string) => void
  setTtsSpeed: (speed: number) => void
  setTtsFormat: (format: AudioSpeechFormat) => void
  setConciseVoiceReply: (enabled: boolean) => void
  applyPreset: (preset: AudioModelPreset) => void
  reset: () => void
}

export const useVoicePrefsStore = create<VoicePrefsState>((set, get) => ({
  ...readStoredPreferences(),
  setSttModelId: (modelId) => {
    set({ sttModelId: modelId.trim() })
    writeStoredPreferences(pickPreferences(get()))
  },
  setTtsModelId: (modelId) => {
    set({ ttsModelId: modelId.trim() })
    writeStoredPreferences(pickPreferences(get()))
  },
  setTtsVoice: (voice) => {
    set({ ttsVoice: voice.trim() || DEFAULT_VOICE_PREFERENCES.ttsVoice })
    writeStoredPreferences(pickPreferences(get()))
  },
  setTtsSpeed: (speed) => {
    set({ ttsSpeed: clampSpeechSpeed(speed) })
    writeStoredPreferences(pickPreferences(get()))
  },
  setTtsFormat: (format) => {
    set({ ttsFormat: format })
    writeStoredPreferences(pickPreferences(get()))
  },
  setConciseVoiceReply: (enabled) => {
    set({ conciseVoiceReply: enabled })
    writeStoredPreferences(pickPreferences(get()))
  },
  applyPreset: (preset) => {
    if (preset.capability === 'speech_recognition') {
      set({ sttModelId: preset.modelId.trim() })
    } else {
      set({ ttsModelId: preset.modelId.trim() })
    }
    writeStoredPreferences(pickPreferences(get()))
  },
  reset: () => {
    set({ ...DEFAULT_VOICE_PREFERENCES })
    writeStoredPreferences({ ...DEFAULT_VOICE_PREFERENCES })
  },
}))
