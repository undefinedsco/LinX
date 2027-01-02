import { describe, expect, it } from 'vitest'
import {
  ALLOW_CLOUD_FREE_AUDIO_FALLBACK,
  AUDIO_MODELS_SCHEMA_ALIGNMENT,
  AUDIO_MODEL_PRESETS,
  filterModelsByAudioCapability,
  getPresetsForCapability,
  resolveAudioSlotSelection,
} from './audio-presets'
import {
  CONCISE_VOICE_RESPONSE_STYLE,
  VOICE_RESPONSE_STYLE_HEADER,
  buildVoiceRequestHeaders,
  clampSpeechSpeed,
} from './voice-preferences'

describe('audio-presets', () => {
  it('enforces no cloud free TTS/STT fallback policy', () => {
    expect(ALLOW_CLOUD_FREE_AUDIO_FALLBACK).toBe(false)
    expect(AUDIO_MODELS_SCHEMA_ALIGNMENT.canonicalCapabilitiesAvailable).toBe(true)
    expect(AUDIO_MODELS_SCHEMA_ALIGNMENT.sttCapability).toBe('speech_recognition')
    expect(AUDIO_MODELS_SCHEMA_ALIGNMENT.ttsCapability).toBe('speech_synthesis')
    expect(AUDIO_MODELS_SCHEMA_ALIGNMENT.schemaGaps.length).toBeGreaterThan(0)
  })

  it('declares OpenAI-compatible STT and TTS presets with no hardcoded API keys', () => {
    const stt = getPresetsForCapability('speech_recognition')
    const tts = getPresetsForCapability('speech_synthesis')

    expect(stt.length).toBeGreaterThanOrEqual(2)
    expect(tts.length).toBeGreaterThanOrEqual(2)
    expect(stt.every((preset) => preset.openAiCompatible && preset.requiresApiKey && preset.protocol === 'audioTranscriptions')).toBe(true)
    expect(tts.every((preset) => preset.openAiCompatible && preset.requiresApiKey && preset.protocol === 'audioSpeech')).toBe(true)

    const serialized = JSON.stringify(AUDIO_MODEL_PRESETS)
    expect(serialized).not.toMatch(/sk-[a-zA-Z0-9]{10,}|gsk_[a-zA-Z0-9]{10,}|apiKey/)
  })

  it('filters models strictly by capability or protocol without provider-id branching', () => {
    const candidates = [
      { id: 'custom-chat', providerId: 'arbitrary-a', capabilities: ['chat'], enabled: true },
      { id: 'custom-stt', providerId: 'arbitrary-b', capabilities: ['speech_recognition'], enabled: true },
      { id: 'custom-stt-proto', providerId: 'arbitrary-c', protocols: ['audioTranscriptions'], enabled: true },
      { id: 'custom-tts', providerId: 'arbitrary-d', capabilities: ['speech_synthesis'], enabled: true },
      { id: 'disabled-tts', providerId: 'arbitrary-e', capabilities: ['speech_synthesis'], enabled: false },
    ]

    expect(filterModelsByAudioCapability(candidates, 'speech_recognition').map((m) => m.id)).toEqual([
      'custom-stt',
      'custom-stt-proto',
    ])
    expect(filterModelsByAudioCapability(candidates, 'speech_synthesis').map((m) => m.id)).toEqual([
      'custom-tts',
    ])
  })

  it('resolves slot states cleanly across configured, missing-byok, and no-cloud-fallback', () => {
    const models = [{ id: 'my-whisper', capabilities: ['speech_recognition'], enabled: true }]

    expect(resolveAudioSlotSelection('speech_recognition', 'my-whisper', models).status).toBe('configured')
    expect(resolveAudioSlotSelection('speech_recognition', '', models).status).toBe('missing-byok')
    expect(resolveAudioSlotSelection('speech_synthesis', '', models).status).toBe('no-cloud-fallback')
    expect(resolveAudioSlotSelection('speech_synthesis', '', models).message).toContain('不提供云端免费兜底')
  })
})

describe('voice-preferences', () => {
  it('sets or clears X-Xpod-Response-Style header for concise-voice mode', () => {
    const enabled = buildVoiceRequestHeaders(true, { Authorization: 'Bearer token' })
    expect(enabled.get(VOICE_RESPONSE_STYLE_HEADER)).toBe(CONCISE_VOICE_RESPONSE_STYLE)
    expect(enabled.get('Authorization')).toBe('Bearer token')

    const disabled = buildVoiceRequestHeaders(false, enabled)
    expect(disabled.has(VOICE_RESPONSE_STYLE_HEADER)).toBe(false)
    expect(disabled.get('Authorization')).toBe('Bearer token')
  })

  it('clamps speech speed to xpod #460 range 0.25..4.0', () => {
    expect(clampSpeechSpeed(0.1)).toBe(0.25)
    expect(clampSpeechSpeed(1.256)).toBe(1.26)
    expect(clampSpeechSpeed(9)).toBe(4)
    expect(clampSpeechSpeed(Number.NaN)).toBe(1)
  })
})
