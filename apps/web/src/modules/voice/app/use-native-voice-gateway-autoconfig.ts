import { createElement, useCallback, useEffect, useMemo, useRef } from 'react'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import {
  NATIVE_VOICE_TOKEN_REFRESH_LEAD_MS,
  clearNativeVoiceGatewayAuth,
  computeNativeVoiceRefreshDelayMs,
  getNativeVoiceBridge,
  isNativeVoiceBridgeAvailable,
  normalizeNativeVoiceGatewayBaseUrl,
  registerNativeVoiceAuthClearListener,
  registerNativeVoiceDialogOpenListener,
  requestNativeVoiceAudioToken,
  resolveNativeVoiceGatewayBaseUrl,
  resolveNativeVoiceModels,
  type NativeVoiceAudioTokenResponse,
} from '@/lib/pwa/native-voice-bridge'
import { useModelServices } from '@/modules/model-services/data/use-model-services'
import type { AIProvider } from '@/modules/model-services/domain/types'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { useSession } from '@/providers/solid-session-context'
import type { AudioCapableModelCandidate } from '../domain/audio-presets'
import { useVoicePrefsStore } from './voice-prefs-store'

export interface NativeVoiceGatewayConfigSyncOptions {
  isLoggedIn: boolean
  sessionFetch: typeof fetch | null | undefined
  gatewayBaseUrl: string | null
  byokModels?: readonly AudioCapableModelCandidate[]
  active?: boolean
  refreshLeadMs?: number
  listenToDialogOpenEvent?: boolean
}

function projectByokAudioCandidates(
  providers: Record<string, AIProvider>,
): AudioCapableModelCandidate[] {
  return Object.values(providers).flatMap((provider) => (
    provider.models.map((model) => ({
      id: model.id,
      name: model.name,
      providerId: provider.id,
      providerName: provider.name,
      capabilities: model.capabilities,
      enabled: provider.enabled && model.enabled,
    }))
  ))
}

function buildByokSignature(models: readonly AudioCapableModelCandidate[]): string {
  return models
    .map((model) => `${model.id}:${model.enabled !== false ? 1 : 0}:${(model.capabilities ?? []).join(',')}`)
    .join('|')
}

function isCachedTokenFresh(
  cached: NativeVoiceAudioTokenResponse | null,
  leadMs: number,
  nowMs = Date.now(),
): cached is NativeVoiceAudioTokenResponse {
  if (!cached) return false
  const expiresMs = Date.parse(cached.expiresAt)
  if (!Number.isFinite(expiresMs)) return false
  return expiresMs - nowMs > leadMs
}

/**
 * Synchronizes short-lived `/api/ai/audio-token` credentials and resolved
 * STT/TTS model selection into `window.LinxVoice.configureGateway(...)`.
 *
 * Security invariant: tokens live strictly in memory (ref) and are cleared on
 * logout, session teardown, or HTTP 401 — never persisted or logged.
 */
export function useNativeVoiceGatewayConfigSync(options: NativeVoiceGatewayConfigSyncOptions): void {
  const {
    isLoggedIn,
    sessionFetch,
    gatewayBaseUrl,
    byokModels = [],
    active = false,
    refreshLeadMs = NATIVE_VOICE_TOKEN_REFRESH_LEAD_MS,
    listenToDialogOpenEvent = false,
  } = options

  const sttModelId = useVoicePrefsStore((state) => state.sttModelId)
  const ttsModelId = useVoicePrefsStore((state) => state.ttsModelId)
  const ttsVoice = useVoicePrefsStore((state) => state.ttsVoice)
  const ttsFormat = useVoicePrefsStore((state) => state.ttsFormat)

  const cachedTokenRef = useRef<NativeVoiceAudioTokenResponse | null>(null)
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  const wasAuthenticatedRef = useRef(false)
  const wasActiveRef = useRef(active)
  const generationRef = useRef(0)

  const latestRef = useRef({
    isLoggedIn,
    sessionFetch,
    gatewayBaseUrl,
    byokModels,
    sttModelId,
    ttsModelId,
    ttsVoice,
    ttsFormat,
    refreshLeadMs,
  })
  latestRef.current = {
    isLoggedIn,
    sessionFetch,
    gatewayBaseUrl,
    byokModels,
    sttModelId,
    ttsModelId,
    ttsVoice,
    ttsFormat,
    refreshLeadMs,
  }

  const byokSignature = useMemo(() => buildByokSignature(byokModels), [byokModels])

  const cancelPending = useCallback(() => {
    if (refreshTimerRef.current !== null) {
      clearTimeout(refreshTimerRef.current)
      refreshTimerRef.current = null
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
  }, [])

  const applyGatewayConfig = useCallback((tokenData: NativeVoiceAudioTokenResponse) => {
    const bridge = getNativeVoiceBridge()
    if (!bridge) return
    const current = latestRef.current
    const fallbackBase = normalizeNativeVoiceGatewayBaseUrl(current.gatewayBaseUrl)
    const baseUrl = normalizeNativeVoiceGatewayBaseUrl(tokenData.baseUrl) ?? fallbackBase
    if (!baseUrl) return

    const { sttModel, ttsModel } = resolveNativeVoiceModels({
      preferredSttModelId: current.sttModelId,
      preferredTtsModelId: current.ttsModelId,
      byokModels: current.byokModels,
      defaultSttModel: tokenData.defaultSttModel,
      defaultTtsModel: tokenData.defaultTtsModel,
    })

    bridge.configureGateway({
      baseUrl,
      authToken: tokenData.token,
      sttModel,
      ttsModel,
      ttsVoice: current.ttsVoice,
      ttsFormat: current.ttsFormat,
    })
  }, [])

  const scheduleRefreshRef = useRef<(expiresAt: string) => void>(() => undefined)

  const fetchAndConfigure = useCallback(async () => {
    const bridge = getNativeVoiceBridge()
    const current = latestRef.current
    if (!bridge || !current.isLoggedIn || !current.sessionFetch || !current.gatewayBaseUrl) {
      return
    }

    cancelPending()
    const requestGeneration = generationRef.current + 1
    generationRef.current = requestGeneration
    const controller = new AbortController()
    abortControllerRef.current = controller

    const result = await requestNativeVoiceAudioToken({
      gatewayBaseUrl: current.gatewayBaseUrl,
      authFetch: current.sessionFetch,
      signal: controller.signal,
    })

    if (!mountedRef.current || controller.signal.aborted || generationRef.current !== requestGeneration) {
      return
    }
    abortControllerRef.current = null

    if (result.status === 'unauthorized') {
      cachedTokenRef.current = null
      clearNativeVoiceGatewayAuth()
      return
    }

    if (result.status !== 'ok') {
      // Graceful degradation on 404 / 5xx / network error: never crash UI.
      return
    }

    cachedTokenRef.current = result.data
    applyGatewayConfig(result.data)
    scheduleRefreshRef.current(result.data.expiresAt)
  }, [applyGatewayConfig, cancelPending])

  scheduleRefreshRef.current = (expiresAt: string) => {
    if (refreshTimerRef.current !== null) {
      clearTimeout(refreshTimerRef.current)
      refreshTimerRef.current = null
    }
    const delayMs = computeNativeVoiceRefreshDelayMs(
      expiresAt,
      Date.now(),
      latestRef.current.refreshLeadMs,
    )
    if (delayMs === null) return
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null
      void fetchAndConfigure()
    }, delayMs)
  }

  useEffect(() => {
    mountedRef.current = true
    const unregisterClear = registerNativeVoiceAuthClearListener(() => {
      generationRef.current += 1
      cachedTokenRef.current = null
      cancelPending()
    })
    const unregisterOpen = listenToDialogOpenEvent
      ? registerNativeVoiceDialogOpenListener(() => {
        if (latestRef.current.isLoggedIn && latestRef.current.sessionFetch && latestRef.current.gatewayBaseUrl) {
          void fetchAndConfigure()
        }
      })
      : () => undefined
    return () => {
      mountedRef.current = false
      generationRef.current += 1
      unregisterClear()
      unregisterOpen()
      cancelPending()
      cachedTokenRef.current = null
    }
  }, [cancelPending, fetchAndConfigure, listenToDialogOpenEvent])

  // Mint token on login / gateway URL change; clear native auth on logout transition.
  useEffect(() => {
    if (!isNativeVoiceBridgeAvailable()) return

    const canAuthenticate = Boolean(isLoggedIn && sessionFetch && gatewayBaseUrl)
    if (!canAuthenticate) {
      if (wasAuthenticatedRef.current) {
        wasAuthenticatedRef.current = false
        clearNativeVoiceGatewayAuth()
      } else {
        generationRef.current += 1
        cachedTokenRef.current = null
        cancelPending()
      }
      return
    }

    wasAuthenticatedRef.current = true
    void fetchAndConfigure()
  }, [cancelPending, fetchAndConfigure, gatewayBaseUrl, isLoggedIn, sessionFetch])

  // Refresh token whenever voice dialog opens.
  useEffect(() => {
    if (!isNativeVoiceBridgeAvailable()) return
    const becameActive = active && !wasActiveRef.current
    wasActiveRef.current = active
    if (becameActive && isLoggedIn && sessionFetch && gatewayBaseUrl) {
      void fetchAndConfigure()
    }
  }, [active, fetchAndConfigure, gatewayBaseUrl, isLoggedIn, sessionFetch])

  // Push updated model/voice/format immediately when prefs or BYOK models change.
  useEffect(() => {
    if (!isNativeVoiceBridgeAvailable() || !isLoggedIn || !sessionFetch || !gatewayBaseUrl) return
    const cached = cachedTokenRef.current
    if (isCachedTokenFresh(cached, refreshLeadMs)) {
      applyGatewayConfig(cached)
    }
  }, [
    applyGatewayConfig,
    byokSignature,
    gatewayBaseUrl,
    isLoggedIn,
    refreshLeadMs,
    sessionFetch,
    sttModelId,
    ttsFormat,
    ttsModelId,
    ttsVoice,
  ])
}

function NativeVoiceGatewayAutoConfigInner() {
  const { session } = useSession()
  const database = useSolidDatabase()
  const { providers } = useModelServices()
  const podBaseUrl = database.db ? resolveCurrentPodBaseUrl(database.db) : null
  const gatewayBaseUrl = useMemo(
    () => resolveNativeVoiceGatewayBaseUrl(podBaseUrl, session.info.webId),
    [podBaseUrl, session.info.webId],
  )
  const byokModels = useMemo(() => projectByokAudioCandidates(providers), [providers])

  useNativeVoiceGatewayConfigSync({
    isLoggedIn: Boolean(session.info.isLoggedIn && session.info.webId),
    sessionFetch: session.fetch,
    gatewayBaseUrl,
    byokModels,
    listenToDialogOpenEvent: true,
  })

  return null
}

/**
 * Headless root bridge that keeps `window.LinxVoice` configured with a
 * short-lived in-memory gateway token while logged in. Returns null with zero
 * queries/effects in standard non-native browsers.
 */
export function NativeVoiceGatewayAutoConfig() {
  if (!isNativeVoiceBridgeAvailable()) return null
  return createElement(NativeVoiceGatewayAutoConfigInner)
}
