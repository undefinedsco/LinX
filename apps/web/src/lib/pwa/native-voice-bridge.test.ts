import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NATIVE_VOICE_EVENT_NAME,
  formatVoiceModeLabel,
  formatVoiceRouteLabel,
  getNativeVoiceBridge,
  isNativeVoiceBridgeAvailable,
  parseVoiceStatusSnapshot,
  subscribeNativeVoiceEvents,
  type NativeVoiceJsProxy,
  type NativeVoiceStatusSnapshot,
} from './native-voice-bridge'

function makeSnapshot(overrides: Partial<NativeVoiceStatusSnapshot> = {}): NativeVoiceStatusSnapshot {
  return {
    mode: 'idle',
    capturing: false,
    speechActive: false,
    playing: false,
    permission: 'granted',
    backgroundTaskActive: false,
    gatewayConfigured: true,
    hasAuthToken: true,
    inputRoute: 'bluetooth_sco',
    outputRoute: 'bluetooth_a2dp',
    bluetoothInputAvailable: true,
    bluetoothOutputAvailable: true,
    activeInputDeviceName: 'FreeBuds Pro',
    activeOutputDeviceName: 'FreeBuds Pro',
    lastRms: 0.02,
    segmentCount: 0,
    lastError: '',
    lastTranscript: '',
    ...overrides,
  }
}

function makeProxy(initial: Partial<NativeVoiceStatusSnapshot> = {}): {
  proxy: NativeVoiceJsProxy
  calls: { setMode: string[]; configureGateway: string[]; speak: string[] }
} {
  let state = makeSnapshot(initial)
  const calls = { setMode: [] as string[], configureGateway: [] as string[], speak: [] as string[] }
  const json = () => JSON.stringify(state)
  const proxy: NativeVoiceJsProxy = {
    getStatus: vi.fn(json),
    setMode: vi.fn((mode: string) => {
      calls.setMode.push(mode)
      state = { ...state, mode: mode as NativeVoiceStatusSnapshot['mode'], capturing: mode !== 'idle' }
      return json()
    }),
    startDefault: vi.fn(() => {
      state = { ...state, mode: 'phone_mic_vad', capturing: true }
      return json()
    }),
    stop: vi.fn(() => {
      state = { ...state, mode: 'idle', capturing: false, speechActive: false }
      return json()
    }),
    beginPushToTalk: vi.fn(() => {
      state = { ...state, mode: 'push_to_talk', capturing: true, speechActive: true }
      return json()
    }),
    endPushToTalk: vi.fn(() => {
      state = { ...state, speechActive: false }
      return json()
    }),
    configureGateway: vi.fn((configJson: string) => {
      calls.configureGateway.push(configJson)
      state = { ...state, gatewayConfigured: true, hasAuthToken: true }
      return json()
    }),
    clearGatewayAuth: vi.fn(() => {
      state = { ...state, hasAuthToken: false }
      return json()
    }),
    speak: vi.fn((text: string) => {
      calls.speak.push(text)
      state = { ...state, playing: true }
      return json()
    }),
    stopSpeaking: vi.fn(() => {
      state = { ...state, playing: false }
      return json()
    }),
  }
  return { proxy, calls }
}

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).LinxVoice
  window.localStorage.clear()
  window.sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('native-voice-bridge', () => {
  it('returns null gracefully when window.LinxVoice is absent or incomplete', () => {
    expect(isNativeVoiceBridgeAvailable()).toBe(false)
    expect(getNativeVoiceBridge()).toBeNull()

    ;(window as unknown as Record<string, unknown>).LinxVoice = { getStatus: () => '{}' }
    expect(isNativeVoiceBridgeAvailable()).toBe(false)
    expect(getNativeVoiceBridge()).toBeNull()
  })

  it('parses valid snapshots and rejects malformed JSON or unknown modes', () => {
    expect(parseVoiceStatusSnapshot('')).toBeNull()
    expect(parseVoiceStatusSnapshot('not-json')).toBeNull()
    expect(parseVoiceStatusSnapshot(JSON.stringify({ mode: 'bogus' }))).toBeNull()
    expect(parseVoiceStatusSnapshot(JSON.stringify(makeSnapshot({ mode: 'earphone_continuous' })))?.mode)
      .toBe('earphone_continuous')
  })

  it('switches capture modes, PTT, and TTS playback through the proxy', () => {
    const { proxy, calls } = makeProxy()
    ;(window as unknown as Record<string, unknown>).LinxVoice = proxy

    const bridge = getNativeVoiceBridge()!
    expect(isNativeVoiceBridgeAvailable()).toBe(true)
    expect(bridge.setMode('earphone_continuous')?.mode).toBe('earphone_continuous')
    expect(bridge.beginPushToTalk()?.speechActive).toBe(true)
    expect(bridge.endPushToTalk()?.speechActive).toBe(false)
    expect(bridge.speak('已收到')?.playing).toBe(true)
    expect(bridge.speak('   ')).toBeNull()
    expect(bridge.stopSpeaking()?.playing).toBe(false)
    expect(bridge.stop()?.mode).toBe('idle')
    expect(calls.setMode).toEqual(['earphone_continuous'])
    expect(calls.speak).toEqual(['已收到'])
  })

  it('passes gateway authToken strictly in memory without persisting or logging it', () => {
    const { proxy, calls } = makeProxy()
    ;(window as unknown as Record<string, unknown>).LinxVoice = proxy
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const bridge = getNativeVoiceBridge()!
    const secret = 'sk-super-secret-voice-token-123'
    bridge.configureGateway({ baseUrl: 'https://api.example.com', authToken: secret, sttModel: 'whisper-1' })

    expect(calls.configureGateway).toHaveLength(1)
    expect(JSON.parse(calls.configureGateway[0])).toEqual({
      baseUrl: 'https://api.example.com',
      authToken: secret,
      sttModel: 'whisper-1',
    })
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
    for (const spy of [logSpy, infoSpy, warnSpy, errorSpy]) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(secret)
    }

    expect(bridge.clearGatewayAuth()?.hasAuthToken).toBe(false)
  })

  it('subscribes to linx-voice-event payloads, ignores malformed ones, and unsubscribes', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeNativeVoiceEvents(listener)

    window.dispatchEvent(new CustomEvent(NATIVE_VOICE_EVENT_NAME, { detail: { type: 'bad' } }))
    expect(listener).not.toHaveBeenCalled()

    const payload = {
      type: 'transcript',
      status: makeSnapshot({ mode: 'earphone_continuous', capturing: true, lastTranscript: '打开今日任务' }),
      segment: {
        id: 'seg-1',
        mode: 'earphone_continuous',
        inputRoute: 'bluetooth_sco',
        durationMs: 1200,
        sampleRate: 16000,
        byteLength: 38444,
        startedAtMs: 1,
        endedAtMs: 1201,
        reason: 'vad_silence',
        transcript: '打开今日任务',
      },
    }
    window.dispatchEvent(new CustomEvent(NATIVE_VOICE_EVENT_NAME, { detail: payload }))
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(payload)

    unsubscribe()
    window.dispatchEvent(new CustomEvent(NATIVE_VOICE_EVENT_NAME, { detail: payload }))
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('formats Chinese mode and route labels', () => {
    expect(formatVoiceModeLabel('phone_mic_vad')).toBe('手机远场')
    expect(formatVoiceModeLabel('earphone_continuous')).toBe('耳机持续收音')
    expect(formatVoiceModeLabel('push_to_talk')).toBe('按住说话')
    expect(formatVoiceModeLabel('idle')).toBe('停止')
    expect(formatVoiceRouteLabel('bluetooth_sco')).toBe('蓝牙耳机(SCO)')
    expect(formatVoiceRouteLabel('wired_headset')).toBe('有线耳机')
  })
})
