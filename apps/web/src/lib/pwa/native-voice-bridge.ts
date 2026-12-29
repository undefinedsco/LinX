/**
 * Web <-> HarmonyOS NEXT native voice JSBridge wrapper.
 *
 * Matches `undefinedsco/LinX-Mobile` (`harmonyos/entry/src/main/ets/voice/`):
 * - Global proxy object: `window.LinxVoice`
 * - Event name: `CustomEvent('linx-voice-event', { detail: NativeVoiceEventPayload })`
 *
 * Security invariant: `authToken` is passed straight through to native memory
 * and is NEVER persisted to web storage or written to logs.
 */

export type VoiceCaptureMode =
  | 'idle'
  | 'phone_mic_vad'
  | 'earphone_continuous'
  | 'push_to_talk'

export type VoicePermissionState = 'unknown' | 'granted' | 'denied'

export type VoiceAudioRoute =
  | 'none'
  | 'phone_mic'
  | 'bluetooth_sco'
  | 'bluetooth_a2dp'
  | 'wired_headset'
  | 'speaker'

export type VoiceSegmentReason = 'vad_silence' | 'max_duration' | 'manual_stop'

export interface NativeVoiceGatewayConfig {
  baseUrl: string
  authToken?: string
  sttModel?: string
  ttsModel?: string
  ttsVoice?: string
  ttsFormat?: string
  language?: string
}

export interface NativeVoiceSegmentEvent {
  id: string
  mode: VoiceCaptureMode
  inputRoute: VoiceAudioRoute
  durationMs: number
  sampleRate: number
  byteLength: number
  startedAtMs: number
  endedAtMs: number
  reason: VoiceSegmentReason
  transcript?: string
  error?: string
}

export interface NativeVoiceStatusSnapshot {
  mode: VoiceCaptureMode
  capturing: boolean
  speechActive: boolean
  playing: boolean
  permission: VoicePermissionState
  backgroundTaskActive: boolean
  gatewayConfigured: boolean
  hasAuthToken: boolean
  inputRoute: VoiceAudioRoute
  outputRoute: VoiceAudioRoute
  bluetoothInputAvailable: boolean
  bluetoothOutputAvailable: boolean
  activeInputDeviceName: string
  activeOutputDeviceName: string
  lastRms: number
  segmentCount: number
  lastError: string
  lastTranscript: string
}

export interface NativeVoiceEventPayload {
  type: string
  status: NativeVoiceStatusSnapshot
  segment?: NativeVoiceSegmentEvent
  message?: string
}

export interface NativeVoiceJsProxy {
  getStatus: () => string
  setMode: (mode: string) => string
  startDefault: () => string
  stop: () => string
  beginPushToTalk: () => string
  endPushToTalk: () => string
  configureGateway: (configJson: string) => string
  clearGatewayAuth: () => string
  speak: (text: string) => string
  stopSpeaking: () => string
}

export const NATIVE_VOICE_BRIDGE_GLOBAL = 'LinxVoice'
export const NATIVE_VOICE_EVENT_NAME = 'linx-voice-event'
export const NATIVE_VOICE_DEFAULT_MODE: VoiceCaptureMode = 'phone_mic_vad'

export const NATIVE_VOICE_MODE_OPTIONS: ReadonlyArray<{
  mode: VoiceCaptureMode
  label: string
  description: string
}> = [
  { mode: 'phone_mic_vad', label: '手机远场', description: '手机麦克风自动检测说话' },
  { mode: 'earphone_continuous', label: '耳机持续收音', description: '耳机持续收音，播报时自动防回声' },
  { mode: 'push_to_talk', label: '按住说话', description: '按住开始收音，松开发送' },
  { mode: 'idle', label: '停止', description: '停止收音并释放麦克风' },
]

const REQUIRED_PROXY_METHODS: ReadonlyArray<keyof NativeVoiceJsProxy> = [
  'getStatus',
  'setMode',
  'startDefault',
  'stop',
  'beginPushToTalk',
  'endPushToTalk',
  'configureGateway',
  'clearGatewayAuth',
  'speak',
  'stopSpeaking',
]

function isValidMode(value: unknown): value is VoiceCaptureMode {
  return (
    value === 'idle'
    || value === 'phone_mic_vad'
    || value === 'earphone_continuous'
    || value === 'push_to_talk'
  )
}

export function formatVoiceModeLabel(mode: VoiceCaptureMode): string {
  if (mode === 'phone_mic_vad') return '手机远场'
  if (mode === 'earphone_continuous') return '耳机持续收音'
  if (mode === 'push_to_talk') return '按住说话'
  return '停止'
}

export function formatVoiceRouteLabel(route: VoiceAudioRoute): string {
  if (route === 'bluetooth_sco') return '蓝牙耳机(SCO)'
  if (route === 'bluetooth_a2dp') return '蓝牙耳机(A2DP)'
  if (route === 'wired_headset') return '有线耳机'
  if (route === 'phone_mic') return '手机麦克风'
  if (route === 'speaker') return '扬声器'
  return '未就绪'
}

export function parseVoiceStatusSnapshot(raw: string): NativeVoiceStatusSnapshot | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    if (!isValidMode(record.mode)) return null
    return parsed as NativeVoiceStatusSnapshot
  } catch {
    return null
  }
}

export function getNativeVoiceProxy(): NativeVoiceJsProxy | null {
  if (typeof window === 'undefined') return null
  const candidate = (window as unknown as Record<string, unknown>)[NATIVE_VOICE_BRIDGE_GLOBAL]
  if (!candidate || typeof candidate !== 'object') return null
  const record = candidate as Record<string, unknown>
  for (const method of REQUIRED_PROXY_METHODS) {
    if (typeof record[method] !== 'function') return null
  }
  return candidate as NativeVoiceJsProxy
}

export function isNativeVoiceBridgeAvailable(): boolean {
  return getNativeVoiceProxy() !== null
}

export interface NativeVoiceBridge {
  getStatus: () => NativeVoiceStatusSnapshot | null
  setMode: (mode: VoiceCaptureMode) => NativeVoiceStatusSnapshot | null
  startDefault: () => NativeVoiceStatusSnapshot | null
  stop: () => NativeVoiceStatusSnapshot | null
  beginPushToTalk: () => NativeVoiceStatusSnapshot | null
  endPushToTalk: () => NativeVoiceStatusSnapshot | null
  configureGateway: (config: NativeVoiceGatewayConfig) => NativeVoiceStatusSnapshot | null
  clearGatewayAuth: () => NativeVoiceStatusSnapshot | null
  speak: (text: string) => NativeVoiceStatusSnapshot | null
  stopSpeaking: () => NativeVoiceStatusSnapshot | null
}

function invokeStatus(call: () => string): NativeVoiceStatusSnapshot | null {
  try {
    return parseVoiceStatusSnapshot(call())
  } catch {
    return null
  }
}

export function getNativeVoiceBridge(): NativeVoiceBridge | null {
  const proxy = getNativeVoiceProxy()
  if (!proxy) return null

  return {
    getStatus: () => invokeStatus(() => proxy.getStatus()),
    setMode: (mode) => invokeStatus(() => proxy.setMode(mode)),
    startDefault: () => invokeStatus(() => proxy.startDefault()),
    stop: () => invokeStatus(() => proxy.stop()),
    beginPushToTalk: () => invokeStatus(() => proxy.beginPushToTalk()),
    endPushToTalk: () => invokeStatus(() => proxy.endPushToTalk()),
    configureGateway: (config) => {
      if (!config || typeof config.baseUrl !== 'string' || !config.baseUrl.trim()) return null
      // Strictly in-memory handoff to native shell; never persist or log authToken.
      const serialized = JSON.stringify(config)
      return invokeStatus(() => proxy.configureGateway(serialized))
    },
    clearGatewayAuth: () => invokeStatus(() => proxy.clearGatewayAuth()),
    speak: (text) => {
      const clean = text.trim()
      if (!clean) return null
      return invokeStatus(() => proxy.speak(clean))
    },
    stopSpeaking: () => invokeStatus(() => proxy.stopSpeaking()),
  }
}

function isValidEventPayload(value: unknown): value is NativeVoiceEventPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (typeof record.type !== 'string') return false
  if (!record.status || typeof record.status !== 'object' || Array.isArray(record.status)) return false
  return isValidMode((record.status as Record<string, unknown>).mode)
}

export function subscribeNativeVoiceEvents(
  listener: (event: NativeVoiceEventPayload) => void,
): () => void {
  if (typeof window === 'undefined') return () => undefined
  const handler = (event: Event) => {
    const detail: unknown = (event as CustomEvent<unknown>).detail
    if (isValidEventPayload(detail)) {
      listener(detail)
    }
  }
  window.addEventListener(NATIVE_VOICE_EVENT_NAME, handler)
  return () => {
    window.removeEventListener(NATIVE_VOICE_EVENT_NAME, handler)
  }
}
