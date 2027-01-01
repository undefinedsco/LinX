import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearNativeVoiceGatewayAuth,
  notifyNativeVoiceDialogOpened,
  type NativeVoiceJsProxy,
  type NativeVoiceStatusSnapshot,
} from '@/lib/pwa/native-voice-bridge'
import { useVoicePrefsStore } from './voice-prefs-store'
import { useNativeVoiceGatewayConfigSync } from './use-native-voice-gateway-autoconfig'

function makeNativeProxy() {
  let state: NativeVoiceStatusSnapshot = {
    mode: 'idle',
    capturing: false,
    speechActive: false,
    playing: false,
    permission: 'granted',
    backgroundTaskActive: false,
    gatewayConfigured: false,
    hasAuthToken: false,
    inputRoute: 'phone_mic',
    outputRoute: 'speaker',
    bluetoothInputAvailable: false,
    bluetoothOutputAvailable: false,
    activeInputDeviceName: '',
    activeOutputDeviceName: '',
    lastRms: 0,
    segmentCount: 0,
    lastError: '',
    lastTranscript: '',
  }
  const configs: Array<Record<string, unknown>> = []
  const proxy: NativeVoiceJsProxy = {
    getStatus: vi.fn(() => JSON.stringify(state)),
    setMode: vi.fn(() => JSON.stringify(state)),
    startDefault: vi.fn(() => JSON.stringify(state)),
    stop: vi.fn(() => JSON.stringify(state)),
    beginPushToTalk: vi.fn(() => JSON.stringify(state)),
    endPushToTalk: vi.fn(() => JSON.stringify(state)),
    configureGateway: vi.fn((raw: string) => {
      configs.push(JSON.parse(raw) as Record<string, unknown>)
      state = { ...state, gatewayConfigured: true, hasAuthToken: true }
      return JSON.stringify(state)
    }),
    clearGatewayAuth: vi.fn(() => {
      state = { ...state, hasAuthToken: false }
      return JSON.stringify(state)
    }),
    speak: vi.fn(() => JSON.stringify(state)),
    stopSpeaking: vi.fn(() => JSON.stringify(state)),
  }
  return { proxy, configs }
}

function tokenResponse(
  token: string,
  expiresAt: string,
  overrides: Record<string, unknown> = {},
) {
  return new Response(JSON.stringify({
    token,
    expiresAt,
    baseUrl: 'https://gw.example',
    defaultSttModel: 'linx-stt',
    defaultTtsModel: 'linx-tts',
    ...overrides,
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'))
  window.localStorage.clear()
  window.sessionStorage.clear()
  useVoicePrefsStore.getState().reset()
})

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).LinxVoice
  window.localStorage.clear()
  window.sessionStorage.clear()
  useVoicePrefsStore.getState().reset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useNativeVoiceGatewayConfigSync', () => {
  it('auto-configures linx-stt/linx-tts defaults strictly in memory and never logs or persists token', async () => {
    const { proxy, configs } = makeNativeProxy()
    ;(window as unknown as Record<string, unknown>).LinxVoice = proxy
    const secret = 'xpod_inv_v1.secret-token-alpha'
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValue(
      tokenResponse(secret, '2027-01-01T00:10:00.000Z'),
    )

    renderHook(() => useNativeVoiceGatewayConfigSync({
      isLoggedIn: true,
      sessionFetch,
      gatewayBaseUrl: 'https://gw.example',
    }))

    await flushMicrotasks()

    expect(sessionFetch).toHaveBeenCalledTimes(1)
    expect(sessionFetch).toHaveBeenCalledWith(
      'https://gw.example/api/ai/audio-token',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(configs).toEqual([{
      baseUrl: 'https://gw.example',
      authToken: secret,
      sttModel: 'linx-stt',
      ttsModel: 'linx-tts',
      ttsVoice: 'alloy',
      ttsFormat: 'mp3',
    }])

    // Prefs store writes non-secret model prefs only; token must never appear anywhere.
    expect(window.localStorage.getItem('linx.voice.preferences.v1') ?? '').not.toContain(secret)
    expect(window.sessionStorage.length).toBe(0)
    for (const spy of [logSpy, infoSpy, warnSpy, errorSpy]) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(secret)
    }
  })

  it('applies BYOK Pod models and useVoicePrefsStore overrides without leaking or refetching unnecessarily', async () => {
    const { proxy, configs } = makeNativeProxy()
    ;(window as unknown as Record<string, unknown>).LinxVoice = proxy
    const secret = 'xpod_inv_v1.secret-token-byok'
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValue(
      tokenResponse(secret, '2027-01-01T00:10:00.000Z', {
        defaultSttModel: null,
        defaultTtsModel: null,
      }),
    )

    const { rerender } = renderHook(
      (props: { byokModels: Array<{ id: string; capabilities: string[]; enabled: boolean }> }) => (
        useNativeVoiceGatewayConfigSync({
          isLoggedIn: true,
          sessionFetch,
          gatewayBaseUrl: 'https://gw.example',
          byokModels: props.byokModels,
        })
      ),
      { initialProps: { byokModels: [] } },
    )
    await flushMicrotasks()

    expect(configs[0]).toMatchObject({ sttModel: 'linx-stt', ttsModel: 'linx-tts' })

    // Pod BYOK models arrive -> immediately pushed using in-memory token.
    rerender({
      byokModels: [
        { id: 'byok/whisper-large-v3-turbo', capabilities: ['speech_recognition'], enabled: true },
        { id: 'byok/cosyvoice2', capabilities: ['speech_synthesis'], enabled: true },
      ],
    })
    await flushMicrotasks()

    expect(sessionFetch).toHaveBeenCalledTimes(1)
    expect(configs[configs.length - 1]).toMatchObject({
      authToken: secret,
      sttModel: 'byok/whisper-large-v3-turbo',
      ttsModel: 'byok/cosyvoice2',
    })

    // User prefs override BYOK models.
    act(() => {
      useVoicePrefsStore.getState().setSttModelId('custom/stt')
      useVoicePrefsStore.getState().setTtsModelId('custom/tts')
      useVoicePrefsStore.getState().setTtsVoice('nova')
      useVoicePrefsStore.getState().setTtsFormat('opus')
    })
    await flushMicrotasks()

    expect(configs[configs.length - 1]).toMatchObject({
      authToken: secret,
      sttModel: 'custom/stt',
      ttsModel: 'custom/tts',
      ttsVoice: 'nova',
      ttsFormat: 'opus',
    })
  })

  it('refreshes 60s before expiresAt and on dialog-open notifications', async () => {
    const { proxy, configs } = makeNativeProxy()
    ;(window as unknown as Record<string, unknown>).LinxVoice = proxy

    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse('xpod_inv_v1.tok-1', '2027-01-01T00:10:00.000Z'))
      .mockResolvedValueOnce(tokenResponse('xpod_inv_v1.tok-2', '2027-01-01T00:19:00.000Z'))
      .mockResolvedValueOnce(tokenResponse('xpod_inv_v1.tok-3', '2027-01-01T00:25:00.000Z'))

    renderHook(() => useNativeVoiceGatewayConfigSync({
      isLoggedIn: true,
      sessionFetch,
      gatewayBaseUrl: 'https://gw.example',
      listenToDialogOpenEvent: true,
    }))
    await flushMicrotasks()
    expect(configs.map((entry) => entry.authToken)).toEqual(['xpod_inv_v1.tok-1'])

    // Advance just before 9 minutes (60s before 10m expiry) -> no refresh yet.
    await act(async () => {
      vi.advanceTimersByTime(8 * 60_000 + 59_000)
    })
    expect(sessionFetch).toHaveBeenCalledTimes(1)

    // Cross the 9-minute mark -> refresh triggers.
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    await flushMicrotasks()
    expect(sessionFetch).toHaveBeenCalledTimes(2)
    expect(configs.map((entry) => entry.authToken)).toEqual(['xpod_inv_v1.tok-1', 'xpod_inv_v1.tok-2'])

    // Voice dialog opens -> refreshes token immediately.
    act(() => {
      notifyNativeVoiceDialogOpened()
    })
    await flushMicrotasks()
    expect(sessionFetch).toHaveBeenCalledTimes(3)
    expect(configs.at(-1)?.authToken).toBe('xpod_inv_v1.tok-3')
  })

  it('clears auth and cancels refresh timer on logout, external clear, and HTTP 401', async () => {
    const { proxy } = makeNativeProxy()
    ;(window as unknown as Record<string, unknown>).LinxVoice = proxy

    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse('xpod_inv_v1.tok-logout', '2027-01-01T00:10:00.000Z'))
      .mockResolvedValueOnce(new Response('', { status: 401 }))

    const { rerender } = renderHook(
      (props: { isLoggedIn: boolean }) => useNativeVoiceGatewayConfigSync({
        isLoggedIn: props.isLoggedIn,
        sessionFetch,
        gatewayBaseUrl: 'https://gw.example',
      }),
      { initialProps: { isLoggedIn: true } },
    )
    await flushMicrotasks()
    expect(proxy.configureGateway).toHaveBeenCalledTimes(1)

    // Logout transition clears auth and cancels scheduled refresh.
    rerender({ isLoggedIn: false })
    expect(proxy.clearGatewayAuth).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(10 * 60_000)
    })
    expect(sessionFetch).toHaveBeenCalledTimes(1)

    // Re-login returns 401 -> clears auth immediately.
    rerender({ isLoggedIn: true })
    await flushMicrotasks()
    expect(sessionFetch).toHaveBeenCalledTimes(2)
    expect(proxy.clearGatewayAuth).toHaveBeenCalledTimes(2)

    // External clear (e.g. SolidSessionProvider logout) also wipes state & timers.
    act(() => {
      clearNativeVoiceGatewayAuth()
    })
    expect(proxy.clearGatewayAuth).toHaveBeenCalledTimes(3)
  })

  it('degrades silently on 404/5xx without throwing or calling configureGateway', async () => {
    const { proxy } = makeNativeProxy()
    ;(window as unknown as Record<string, unknown>).LinxVoice = proxy

    const sessionFetch404 = vi.fn<typeof fetch>().mockResolvedValue(new Response('not found', { status: 404 }))
    const { rerender } = renderHook(
      (props: { fetchImpl: typeof fetch }) => useNativeVoiceGatewayConfigSync({
        isLoggedIn: true,
        sessionFetch: props.fetchImpl,
        gatewayBaseUrl: 'https://gw.example',
      }),
      { initialProps: { fetchImpl: sessionFetch404 } },
    )
    await flushMicrotasks()
    expect(proxy.configureGateway).not.toHaveBeenCalled()

    const sessionFetch500 = vi.fn<typeof fetch>().mockResolvedValue(new Response('boom', { status: 500 }))
    rerender({ fetchImpl: sessionFetch500 })
    await flushMicrotasks()
    expect(proxy.configureGateway).not.toHaveBeenCalled()
  })

  it('does nothing when window.LinxVoice is absent', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
    renderHook(() => useNativeVoiceGatewayConfigSync({
      isLoggedIn: true,
      sessionFetch,
      gatewayBaseUrl: 'https://gw.example',
    }))
    await flushMicrotasks()
    expect(sessionFetch).not.toHaveBeenCalled()
  })

  it('clears cached token immediately and never leaks Account A token when gatewayBaseUrl switches (even on 404/500)', async () => {
    const { proxy, configs } = makeNativeProxy()
    ;(window as unknown as Record<string, unknown>).LinxVoice = proxy

    const tokenA = 'xpod_inv_v1.account-a-token'
    const sessionFetch = vi.fn<typeof fetch>()
      // Account A returns baseUrl: null so fallback uses gatewayBaseUrl.
      .mockResolvedValueOnce(tokenResponse(tokenA, '2027-01-01T00:10:00.000Z', { baseUrl: null }))
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(new Response('server error', { status: 500 }))

    const { rerender } = renderHook(
      (props: { gatewayBaseUrl: string; byokModels?: Array<{ id: string; capabilities: string[]; enabled: boolean }> }) => (
        useNativeVoiceGatewayConfigSync({
          isLoggedIn: true,
          sessionFetch,
          gatewayBaseUrl: props.gatewayBaseUrl,
          byokModels: props.byokModels,
        })
      ),
      { initialProps: { gatewayBaseUrl: 'https://gw-a.example' } },
    )
    await flushMicrotasks()

    expect(configs).toEqual([expect.objectContaining({ baseUrl: 'https://gw-a.example', authToken: tokenA })])
    expect(proxy.clearGatewayAuth).toHaveBeenCalledTimes(0)

    // Switch to gateway B (returns 404): must immediately clear A's token once (no recursion)
    // and NEVER call configureGateway with tokenA + gw-b.example.
    rerender({ gatewayBaseUrl: 'https://gw-b.example' })
    await flushMicrotasks()

    expect(proxy.clearGatewayAuth).toHaveBeenCalledTimes(1)
    expect(configs).toHaveLength(1)
    expect(configs.some((entry) => entry.baseUrl === 'https://gw-b.example' && entry.authToken === tokenA)).toBe(false)

    // Even if prefs/BYOK change while on gateway B, Account A's token must never be re-applied.
    rerender({
      gatewayBaseUrl: 'https://gw-b.example',
      byokModels: [{ id: 'byok/stt-b', capabilities: ['speech_recognition'], enabled: true }],
    })
    act(() => {
      useVoicePrefsStore.getState().setTtsVoice('nova')
    })
    await flushMicrotasks()

    expect(configs).toHaveLength(1)

    // Switch to gateway C (returns 500): clears again, still never leaks tokenA.
    rerender({ gatewayBaseUrl: 'https://gw-c.example' })
    await flushMicrotasks()

    expect(proxy.clearGatewayAuth).toHaveBeenCalledTimes(2)
    expect(configs).toHaveLength(1)
  })

  it('clears Account A token and fetches fresh token with Account B sessionFetch without listener loops', async () => {
    const { proxy, configs } = makeNativeProxy()
    ;(window as unknown as Record<string, unknown>).LinxVoice = proxy

    const tokenA = 'xpod_inv_v1.fetch-a-token'
    const tokenB = 'xpod_inv_v1.fetch-b-token'
    const fetchA = vi.fn<typeof fetch>().mockResolvedValue(
      tokenResponse(tokenA, '2027-01-01T00:10:00.000Z', { baseUrl: null }),
    )
    const fetchB = vi.fn<typeof fetch>().mockResolvedValue(
      tokenResponse(tokenB, '2027-01-01T00:10:00.000Z', { baseUrl: null }),
    )

    const { rerender } = renderHook(
      (props: { sessionFetch: typeof fetch }) => useNativeVoiceGatewayConfigSync({
        isLoggedIn: true,
        sessionFetch: props.sessionFetch,
        gatewayBaseUrl: 'https://gw.example',
      }),
      { initialProps: { sessionFetch: fetchA } },
    )
    await flushMicrotasks()

    expect(fetchA).toHaveBeenCalledTimes(1)
    expect(configs).toHaveLength(1)
    expect(configs[0]).toMatchObject({ baseUrl: 'https://gw.example', authToken: tokenA })

    // Switch sessionFetch while isLoggedIn stays true.
    rerender({ sessionFetch: fetchB })
    await flushMicrotasks()

    expect(proxy.clearGatewayAuth).toHaveBeenCalledTimes(1)
    expect(fetchB).toHaveBeenCalledTimes(1)
    expect(configs).toHaveLength(2)
    expect(configs[1]).toMatchObject({ baseUrl: 'https://gw.example', authToken: tokenB })
  })

  it('does not schedule a tight retry loop when server returns an already-expired expiresAt', async () => {
    const { proxy } = makeNativeProxy()
    ;(window as unknown as Record<string, unknown>).LinxVoice = proxy

    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValue(
      tokenResponse('xpod_inv_v1.expired-clock-skew', '2026-12-31T23:59:00.000Z'),
    )

    renderHook(() => useNativeVoiceGatewayConfigSync({
      isLoggedIn: true,
      sessionFetch,
      gatewayBaseUrl: 'https://gw.example',
    }))
    await flushMicrotasks()

    expect(sessionFetch).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    expect(sessionFetch).toHaveBeenCalledTimes(1)
  })
})
