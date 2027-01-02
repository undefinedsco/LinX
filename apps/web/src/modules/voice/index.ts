export {
  ALLOW_CLOUD_FREE_AUDIO_FALLBACK,
  AUDIO_CAPABILITY_KEYS,
  AUDIO_MODELS_SCHEMA_ALIGNMENT,
  AUDIO_MODEL_PRESETS,
  audioCostTierLabel,
  filterModelsByAudioCapability,
  getPresetsForCapability,
  modelSupportsAudioCapability,
  resolveAudioSlotSelection,
  type AudioCapability,
  type AudioCapableModelCandidate,
  type AudioGatewayProtocol,
  type AudioModelPreset,
  type AudioPresetCostTier,
  type AudioSlotResolution,
  type AudioSlotResolutionStatus,
} from './domain/audio-presets'
export {
  AUDIO_SPEECH_FORMATS,
  CONCISE_VOICE_RESPONSE_STYLE,
  DEFAULT_VOICE_PREFERENCES,
  MAX_AUDIO_UPLOAD_BYTES,
  MAX_SPEECH_INPUT_CHARS,
  MAX_SPEECH_SPEED,
  MIN_SPEECH_SPEED,
  VOICE_RESPONSE_STYLE_HEADER,
  buildVoiceRequestHeaders,
  clampSpeechSpeed,
  isAudioSpeechFormat,
  type AudioSpeechFormat,
  type VoicePreferences,
} from './domain/voice-preferences'
export {
  useVoicePrefsStore,
  type VoicePrefsState,
} from './app/voice-prefs-store'
export {
  NativeVoiceGatewayAutoConfig,
  useNativeVoiceGatewayConfigSync,
  type NativeVoiceGatewayConfigSyncOptions,
} from './app/use-native-voice-gateway-autoconfig'
export {
  AudioGatewayError,
  createAudioGatewayClient,
  createConciseVoiceHeaders,
  type AudioGatewayClient,
  type AudioGatewayClientOptions,
  type AudioSpeechRequest,
  type AudioSpeechResult,
  type AudioTranscriptionRequest,
  type AudioTranscriptionResult,
} from './data/audio-gateway-client'
export {
  claimVoiceprint,
  createVoiceprint,
  deleteVoiceprint,
  hashAudioSampleSha256,
  listVoiceprints,
  revokeVoiceprintRecord,
  updateVoiceprintRecord,
  type CreateVoiceprintInput,
  type VoiceprintDatabase,
} from './data/voiceprint-service'
export {
  checkAudioRecordingSupport,
  describeRecordingError,
  startAudioRecording,
  type ActiveAudioRecording,
  type AudioRecordingSupport,
} from './data/audio-recorder'
export {
  ConciseVoiceToggle,
  type ConciseVoiceToggleProps,
} from './ui/ConciseVoiceToggle'
export {
  AudioCapabilitySettingsPanel,
  type AudioCapabilitySettingsPanelProps,
} from './ui/AudioCapabilitySettingsPanel'
export {
  VoiceprintManager,
  type VoiceprintDraft,
  type VoiceprintManagerProps,
} from './ui/VoiceprintManager'
export {
  AudioSettingsCard,
  ConciseVoiceToggleConnected,
  type AudioSettingsCardProps,
} from './features/AudioSettingsCard'
export {
  VoiceprintManagerPanel,
  type VoiceprintManagerPanelProps,
} from './features/VoiceprintManagerPanel'
