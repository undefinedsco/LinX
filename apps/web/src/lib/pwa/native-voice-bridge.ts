import { resolveLinxRuntimeApiBaseUrlForIssuerUrl } from '@undefineds.co/models/client'
import {
  filterModelsByAudioCapability,
  type AudioCapableModelCandidate,
} from '@/modules/voice/domain/audio-presets'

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
export const NATIVE_VOICE_DEFAULT_STT_MODEL = 'linx-stt'
export const NATIVE_VOICE_DEFAULT_TTS_MODEL = 'linx-tts'
export const NATIVE_VOICE_AUDIO_TOKEN_PATH = '/api/ai/audio-token'
export const NATIVE_VOICE_TOKEN_REFRESH_LEAD_MS = 60_000
export const NATIVE_VOICE_MIN_REFRESH_DELAY_MS = 5_000

export interface NativeVoiceAudioTokenResponse {
  token: string
  expiresAt: string
  baseUrl?: string | null
  defaultSttModel?: string | null
  defaultTtsModel?: string | null
}

export type NativeVoiceAudioTokenResult =
  | { status: 'ok'; data: NativeVoiceAudioTokenResponse }
  | { status: 'unauthorized' }
  | { status: 'unavailable' }

export interface ResolveNativeVoiceModelsInput {
  preferredSttModelId?: string
  preferredTtsModelId?: string
  byokModels?: readonly AudioCapableModelCandidate[]
  defaultSttModel?: string | null
  defaultTtsModel?: string | null
}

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

const authClearListeners = new Set<() => void>()
const dialogOpenListeners = new Set<() => void>()

export function registerNativeVoiceAuthClearListener(listener: () => void): () => void {
  authClearListeners.add(listener)
  return () => {
    authClearListeners.delete(listener)
  }
}

export function registerNativeVoiceDialogOpenListener(listener: () => void): () => void {
  dialogOpenListeners.add(listener)
  return () => {
    dialogOpenListeners.delete(listener)
  }
}

export function notifyNativeVoiceDialogOpened(): void {
  for (const listener of dialogOpenListeners) {
    try {
      listener()
    } catch {
      // Never let a bridge listener break dialog rendering.
    }
  }
}

/**
 * Clears any in-memory native voice gateway auth token and notifies active
 * refresh coordinators to cancel timers and wipe cached tokens.
 */
export function clearNativeVoiceGatewayAuth(): NativeVoiceStatusSnapshot | null {
  for (const listener of authClearListeners) {
    try {
      listener()
    } catch {
      // Ensure native proxy teardown still runs even if a listener fails.
    }
  }
  return getNativeVoiceBridge()?.clearGatewayAuth() ?? null
}

/**
 * Normalizes a gateway base URL to its origin/prefix without trailing `/` or `/v1`.
 */
export function normalizeNativeVoiceGatewayBaseUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return null
  const withoutV1 = trimmed.endsWith('/v1') ? trimmed.slice(0, -3).replace(/\/+$/, '') : trimmed
  return withoutV1 || null
}

/**
 * Derives the canonical Xpod AI Gateway base URL from the active Pod URL or WebID
 * using `@undefineds.co/models/client` — never hardcoding deployment hostnames.
 */
export function resolveNativeVoiceGatewayBaseUrl(
  podBaseUrl?: string | null,
  webId?: string | null,
): string | null {
  const candidate = podBaseUrl?.trim() || webId?.trim()
  if (!candidate) return null
  let issuerUrl = candidate
  try {
    issuerUrl = new URL(candidate).origin
  } catch {
    if (issuerUrl.includes('/profile/card#me')) {
      issuerUrl = issuerUrl.replace('/profile/card#me', '')
    }
  }
  try {
    return normalizeNativeVoiceGatewayBaseUrl(resolveLinxRuntimeApiBaseUrlForIssuerUrl(issuerUrl))
  } catch {
    return null
  }
}

function firstNonEmpty(...values: ReadonlyArray<string | null | undefined>): string | null {
  for (const value of values) {
    const trimmed = typeof value === 'string' ? value.trim() : ''
    if (trimmed) return trimmed
  }
  return null
}

/**
 * Resolves STT/TTS models for native voice gateway config:
 *   user voice prefs -> first Pod BYOK model matching capability -> server default -> linx-stt/linx-tts.
 */
export function resolveNativeVoiceModels(
  input: ResolveNativeVoiceModelsInput = {},
): { sttModel: string; ttsModel: string } {
  const byok = input.byokModels ?? []
  const byokSttId = filterModelsByAudioCapability(byok, 'speech_recognition')[0]?.id
  const byokTtsId = filterModelsByAudioCapability(byok, 'speech_synthesis')[0]?.id

  return {
    sttModel: firstNonEmpty(
      input.preferredSttModelId,
      byokSttId,
      input.defaultSttModel,
      NATIVE_VOICE_DEFAULT_STT_MODEL,
    ) ?? NATIVE_VOICE_DEFAULT_STT_MODEL,
    ttsModel: firstNonEmpty(
      input.preferredTtsModelId,
      byokTtsId,
      input.defaultTtsModel,
      NATIVE_VOICE_DEFAULT_TTS_MODEL,
    ) ?? NATIVE_VOICE_DEFAULT_TTS_MODEL,
  }
}

export function computeNativeVoiceRefreshDelayMs(
  expiresAt: string,
  nowMs = Date.now(),
  leadMs = NATIVE_VOICE_TOKEN_REFRESH_LEAD_MS,
): number | null {
  const expiresMs = Date.parse(expiresAt)
  if (!Number.isFinite(expiresMs)) return null
  // Avoid unbounded 5s retry loops when server clock skew returns an already-expired token;
  // wait for the next explicit dialog open or auth change instead.
  if (expiresMs <= nowMs) return null
  return Math.max(NATIVE_VOICE_MIN_REFRESH_DELAY_MS, expiresMs - nowMs - leadMs)
}

export function parseNativeVoiceAudioTokenResponse(
  raw: unknown,
): NativeVoiceAudioTokenResponse | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const token = typeof record.token === 'string' ? record.token.trim() : ''
  const expiresAt = typeof record.expiresAt === 'string' ? record.expiresAt.trim() : ''
  if (!token || !expiresAt || !Number.isFinite(Date.parse(expiresAt))) return null

  return {
    token,
    expiresAt,
    baseUrl: typeof record.baseUrl === 'string' && record.baseUrl.trim() ? record.baseUrl.trim() : null,
    defaultSttModel: typeof record.defaultSttModel === 'string' && record.defaultSttModel.trim()
      ? record.defaultSttModel.trim()
      : null,
    defaultTtsModel: typeof record.defaultTtsModel === 'string' && record.defaultTtsModel.trim()
      ? record.defaultTtsModel.trim()
      : null,
  }
}

/**
 * Mints a short-lived, audio-scoped gateway token via DPoP `session.fetch`.
 * Security invariant: never logs, throws on 404/5xx, or persists the token.
 */
export async function requestNativeVoiceAudioToken(input: {
  gatewayBaseUrl: string
  authFetch: typeof fetch
  signal?: AbortSignal
}): Promise<NativeVoiceAudioTokenResult> {
  const baseUrl = normalizeNativeVoiceGatewayBaseUrl(input.gatewayBaseUrl)
  if (!baseUrl) return { status: 'unavailable' }

  try {
    const response = await input.authFetch(`${baseUrl}${NATIVE_VOICE_AUDIO_TOKEN_PATH}`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Cache-Control': 'no-store',
      },
      signal: input.signal,
    })
    if (response.status === 401) {
      return { status: 'unauthorized' }
    }
    if (!response.ok) {
      return { status: 'unavailable' }
    }
    const payload: unknown = await response.json()
    const parsed = parseNativeVoiceAudioTokenResponse(payload)
    if (!parsed) return { status: 'unavailable' }
    return { status: 'ok', data: parsed }
  } catch {
    return { status: 'unavailable' }
  }
}
