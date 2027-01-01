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

interface ScopedCachedAudioToken {
  data: NativeVoiceAudioTokenResponse
  sessionFetch: typeof fetch
  gatewayBaseUrl: string
}

function isTokenScopeMatching(
  cached: ScopedCachedAudioToken | null,
  sessionFetch: typeof fetch | null | undefined,
  normalizedGatewayBaseUrl: string | null,
): cached is ScopedCachedAudioToken {
  if (!cached || !sessionFetch || !normalizedGatewayBaseUrl) return false
  return cached.sessionFetch === sessionFetch && cached.gatewayBaseUrl === normalizedGatewayBaseUrl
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

  const normalizedGatewayBaseUrl = useMemo(
    () => normalizeNativeVoiceGatewayBaseUrl(gatewayBaseUrl),
    [gatewayBaseUrl],
  )

  const cachedTokenRef = useRef<ScopedCachedAudioToken | null>(null)
  const activeScopeRef = useRef<{ sessionFetch: typeof fetch; gatewayBaseUrl: string } | null>(null)
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  const wasAuthenticatedRef = useRef(false)
  const wasActiveRef = useRef(active)
  const generationRef = useRef(0)

  const latestRef = useRef({
    isLoggedIn,
    sessionFetch,
    gatewayBaseUrl: normalizedGatewayBaseUrl,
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
    gatewayBaseUrl: normalizedGatewayBaseUrl,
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

  const clearLocalAuthState = useCallback(() => {
    generationRef.current += 1
    cachedTokenRef.current = null
    cancelPending()
  }, [cancelPending])

  const applyGatewayConfig = useCallback((scoped: ScopedCachedAudioToken) => {
    const bridge = getNativeVoiceBridge()
    if (!bridge) return
    const current = latestRef.current
    if (!current.isLoggedIn || !isTokenScopeMatching(scoped, current.sessionFetch, current.gatewayBaseUrl)) {
      return
    }
    const baseUrl = normalizeNativeVoiceGatewayBaseUrl(scoped.data.baseUrl) ?? scoped.gatewayBaseUrl
    if (!baseUrl) return

    const { sttModel, ttsModel } = resolveNativeVoiceModels({
      preferredSttModelId: current.sttModelId,
      preferredTtsModelId: current.ttsModelId,
      byokModels: current.byokModels,
      defaultSttModel: scoped.data.defaultSttModel,
      defaultTtsModel: scoped.data.defaultTtsModel,
    })

    bridge.configureGateway({
      baseUrl,
      authToken: scoped.data.token,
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
    const requestSessionFetch = current.sessionFetch
    const requestGatewayBaseUrl = current.gatewayBaseUrl
    if (!bridge || !current.isLoggedIn || !requestSessionFetch || !requestGatewayBaseUrl) {
      return
    }

    cancelPending()
    const requestGeneration = generationRef.current + 1
    generationRef.current = requestGeneration
    const controller = new AbortController()
    abortControllerRef.current = controller

    const result = await requestNativeVoiceAudioToken({
      gatewayBaseUrl: requestGatewayBaseUrl,
      authFetch: requestSessionFetch,
      signal: controller.signal,
    })

    const latest = latestRef.current
    if (
      !mountedRef.current
      || controller.signal.aborted
      || generationRef.current !== requestGeneration
      || !latest.isLoggedIn
      || latest.sessionFetch !== requestSessionFetch
      || latest.gatewayBaseUrl !== requestGatewayBaseUrl
    ) {
      return
    }
    abortControllerRef.current = null

    if (result.status === 'unauthorized') {
      clearNativeVoiceGatewayAuth()
      return
    }

    if (result.status !== 'ok') {
      // Graceful degradation on 404 / 5xx / network error: never crash UI.
      return
    }

    const scoped: ScopedCachedAudioToken = {
      data: result.data,
      sessionFetch: requestSessionFetch,
      gatewayBaseUrl: requestGatewayBaseUrl,
    }
    cachedTokenRef.current = scoped
    applyGatewayConfig(scoped)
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
    // Listener only clears local state (never re-invokes clearNativeVoiceGatewayAuth)
    // so external and internal clears cannot recurse.
    const unregisterClear = registerNativeVoiceAuthClearListener(clearLocalAuthState)
    const unregisterOpen = listenToDialogOpenEvent
      ? registerNativeVoiceDialogOpenListener(() => {
        if (latestRef.current.isLoggedIn && latestRef.current.sessionFetch && latestRef.current.gatewayBaseUrl) {
          void fetchAndConfigure()
        }
      })
      : () => undefined
    return () => {
      mountedRef.current = false
      unregisterClear()
      unregisterOpen()
      clearLocalAuthState()
    }
  }, [clearLocalAuthState, fetchAndConfigure, listenToDialogOpenEvent])

  // Mint token on login / scope switch; clear native auth immediately on logout or scope change.
  useEffect(() => {
    if (!isNativeVoiceBridgeAvailable()) return

    const canAuthenticate = Boolean(isLoggedIn && sessionFetch && normalizedGatewayBaseUrl)
    if (!canAuthenticate || !sessionFetch || !normalizedGatewayBaseUrl) {
      if (wasAuthenticatedRef.current || activeScopeRef.current) {
        wasAuthenticatedRef.current = false
        activeScopeRef.current = null
        clearNativeVoiceGatewayAuth()
      } else {
        clearLocalAuthState()
      }
      return
    }

    const previousScope = activeScopeRef.current
    const scopeChanged = previousScope !== null && (
      previousScope.sessionFetch !== sessionFetch
      || previousScope.gatewayBaseUrl !== normalizedGatewayBaseUrl
    )
    activeScopeRef.current = { sessionFetch, gatewayBaseUrl: normalizedGatewayBaseUrl }
    wasAuthenticatedRef.current = true

    if (scopeChanged) {
      // Never retain or re-apply Account A's token against Account B's gateway/session.
      clearNativeVoiceGatewayAuth()
    }
    void fetchAndConfigure()
  }, [clearLocalAuthState, fetchAndConfigure, isLoggedIn, normalizedGatewayBaseUrl, sessionFetch])

  // Refresh token whenever voice dialog opens.
  useEffect(() => {
    if (!isNativeVoiceBridgeAvailable()) return
    const becameActive = active && !wasActiveRef.current
    wasActiveRef.current = active
    if (becameActive && isLoggedIn && sessionFetch && normalizedGatewayBaseUrl) {
      void fetchAndConfigure()
    }
  }, [active, fetchAndConfigure, isLoggedIn, normalizedGatewayBaseUrl, sessionFetch])

  // Push updated model/voice/format immediately when prefs or BYOK models change for the active scope.
  useEffect(() => {
    if (!isNativeVoiceBridgeAvailable()) return
    const current = latestRef.current
    if (!current.isLoggedIn || !current.sessionFetch || !current.gatewayBaseUrl) return
    const cached = cachedTokenRef.current
    if (
      isTokenScopeMatching(cached, current.sessionFetch, current.gatewayBaseUrl)
      && isCachedTokenFresh(cached.data, refreshLeadMs)
    ) {
      applyGatewayConfig(cached)
    }
  }, [
    applyGatewayConfig,
    byokSignature,
    refreshLeadMs,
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
