import { useCallback, useEffect, useReducer, useRef } from 'react'
import { EVENTS } from '@inrupt/solid-client-authn-browser'
import { useSession } from '@/providers/solid-session-context'
import { useNavigate } from '@tanstack/react-router'
import { defaultMicroAppId } from '@/modules/layout/micro-app-registry'
import { isLocalAccessUrl } from '@/lib/local-access-url'
import { SESSION_EXPIRED_USER_MESSAGE } from '@/lib/user-facing-errors'
import { getRememberedAccount, useLoginStore, type StoredAccount } from '@linx/stores/login'
import { useSessionRestore } from './hooks/use-session-restore'
import { useOidcConnect } from './hooks/use-oidc-connect'
import { useProviders } from './hooks/use-providers'
import { useEmbeddedAuthorizationState } from './hooks/use-embedded-authorization-state'
import {
  clearPendingCallbackError,
  clearPendingLoginAttempt,
  clearPendingPostLoginMicroAppId,
  clearSolidClientRegistrationForAccount,
  clearSolidSessionForAccount,
  clearSolidSessionPreservingClient,
  clearStoredSolidRefreshState,
  clearStoredSolidSession,
  clearUnrestorableSolidAuthState,
  ensurePendingPostLoginMicroAppId,
  getPendingLoginAttempt,
  getPendingLoginTransaction,
  getStoredSolidSession,
  getPendingCallbackError,
  isInvalidClientError,
  isInvalidClientErrorCode,
  markLoginClientSchemaCurrent,
  rememberSolidClientRegistration,
  resolveAndConsumePostLoginTarget,
  resolvePostLoginMicroAppId,
  SIGN_OUT_EVENT,
  SOLID_SESSION_EXPIRED_EVENT,
  getPendingPostLoginPath,
  normalizeSafeRelativePath,
  setPendingPostLoginPath,
  type SwitchAccountOptions,
  SWITCH_ACCOUNT_EVENT,
  type SolidSessionExpiredDetail,
} from './login-utils'
import {
  getLoginTransactionRetryEntryUrl,
  type LoginTransaction,
} from './login-transaction'
import type { ConnectingProviderInfo, LocalLoginProviderSource, LoginProviderOption } from './types'
import type { LocalOnboardingSnapshot } from '@/types/electron-api'
import { detectStorageConflict, type StorageConflict } from './storage-reconciliation'
import {
  isLocalLoginProviderSource,
  resolveLoginProviderSource,
} from './provider-model'
import { formatLoginErrorForUser } from './error-messages'
import {
  createInitialLoginFlowState,
  loginFlowReducer,
  selectLoginFlowVisibleError,
  type LoginErrorScope,
} from './login-flow'
import { LINQ_OFFICIAL_ISSUER } from './constants'

const LOCAL_RESTORE_TIMEOUT_MS = 5000
function normalizeUrl(url: string): string {
  return url.replace(/\/$/, '')
}

function restoreStoredSolidSession(session: ReturnType<typeof useSession>['session']) {
  return Promise.race([
    session.handleIncomingRedirect({
      url: window.location.href,
      restorePreviousSession: true,
    }),
    new Promise<undefined>((resolve) => {
      window.setTimeout(() => resolve(undefined), LOCAL_RESTORE_TIMEOUT_MS)
    }),
  ])
}

export function useLoginController() {
  const { session, logout, sessionRequestInProgress } = useSession()
  const navigate = useNavigate()

  const {
    state: legacyState,
    error: storeError,
    storedAccount,
    preferredSpace,
    setState: setLegacyState,
    setError: setStoreError,
    setStoredAccount,
    setPreferredSpace,
    loginSuccess: legacyLoginSuccess,
    reset: legacyReset,
  } = useLoginStore()
  const [flow, dispatchFlow] = useReducer(loginFlowReducer, legacyState, createInitialLoginFlowState)
  const state = flow.phase
  const setState = useCallback((nextState: typeof legacyState) => {
    dispatchFlow({ type: 'set-phase', phase: nextState })
    setLegacyState(nextState)
  }, [setLegacyState])
  const loginSuccess = useCallback((account: StoredAccount) => {
    markLoginClientSchemaCurrent()
    sessionExpiryHandledRef.current = false
    sessionExpiredRef.current = false
    explicitSignOutRef.current = false
    dispatchFlow({ type: 'set-phase', phase: 'authenticated' })
    legacyLoginSuccess(account)
  }, [legacyLoginSuccess])
  const reset = useCallback(() => {
    dispatchFlow({ type: 'reset-default' })
    legacyReset()
  }, [legacyReset])
  const view = flow.view
  const setView = useCallback((nextView: 'default' | 'local') => {
    dispatchFlow({ type: 'set-view', view: nextView })
  }, [])
  const setError = useCallback((message: string | null, scope: LoginErrorScope = 'global') => {
    if (message) {
      dispatchFlow({ type: 'set-error', scope, message })
    } else {
      dispatchFlow({ type: 'clear-error' })
    }
    setStoreError(message)
  }, [setStoreError])

  const initRef = useRef(false)
  const suppressAutoLoginRef = useRef(false)
  const localConnectKeyRef = useRef<string | null>(null)
  const lastConnectKeyRef = useRef<string | null>(null)
  const desktopAuthPendingRef = useRef(false)
  const desktopAuthSurfaceOpenedRef = useRef(false)
  const silentLocalFallbackStartedRef = useRef(false)
  const desktopAutoRestoreAttemptedRef = useRef(false)
  const webSilentRestoreAttemptedRef = useRef(false)
  const desktopRememberedAccountHydratedRef = useRef(false)
  const loginFinalizeGenerationRef = useRef(0)
  const isMountedRef = useRef(true)
  const phaseRef = useRef(state)
  phaseRef.current = state
  const sessionExpiryHandledRef = useRef(false)
  const sessionExpiredRef = useRef(false)
  const explicitSignOutRef = useRef(false)
  const wasSessionLoggedInWhileAuthenticatedRef = useRef(false)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])
  const restore = useSessionRestore()
  const oidc = useOidcConnect()
  const embeddedAuthorization = useEmbeddedAuthorizationState()
  const {
    providers,
    addProvider,
    removeProvider,
    localOnboarding,
    startLocal,
  } = useProviders()
  const localLoginActive = flow.localLoginActive
  const activeLocalProviderSource = flow.localProviderSource
  const storageConflict = flow.storageConflict
  const connectingProvider = flow.connectingProvider
  const setLocalLoginActive = useCallback((active: boolean) => {
    dispatchFlow({ type: 'set-local-login-active', active })
  }, [])
  const setActiveLocalProviderSource = useCallback((source: LocalLoginProviderSource) => {
    dispatchFlow({ type: 'set-local-provider-source', source })
  }, [])
  const setStorageConflict = useCallback((conflict: StorageConflict | null) => {
    dispatchFlow({ type: 'set-storage-conflict', conflict })
  }, [])
  const setConnectingProvider = useCallback((provider: ConnectingProviderInfo | null) => {
    dispatchFlow({ type: 'set-connecting-provider', provider })
  }, [])
  const error = selectLoginFlowVisibleError({
    flow,
    storeError,
    localOnboarding,
  })
  const isDesktop = typeof window !== 'undefined' && Boolean(window.xpodDesktop?.auth)
  const resetDesktopAuthState = useCallback((): void => {
    desktopAuthPendingRef.current = false
    desktopAuthSurfaceOpenedRef.current = false
  }, [])

  const connectReadyLocalSnapshot = useCallback(async (
    snapshot: LocalOnboardingSnapshot,
    source: LocalLoginProviderSource,
    options?: { restoreAccount?: StoredAccount | null; isInvalidClientRetry?: boolean; forceInteractive?: boolean },
  ) => {
    const storedSolidSession = getStoredSolidSession()
    const accountForReuse = options?.restoreAccount ?? storedAccount
    const shouldTrySilentDesktopAuth = isDesktop
      && !options?.forceInteractive
      && session.info.isLoggedIn !== true
      && canReuseSessionForLocalSpace({
        account: accountForReuse,
        providers,
        activeWebId: session.info.webId,
        storedSolidSession,
      })

    const isStandalone = source === 'standalone'
    const localProviderUrl = isStandalone
      ? normalizeRememberedUrl(snapshot.localUrl) ?? normalizeRememberedUrl(snapshot.baseUrl)
      : normalizeRememberedUrl(snapshot.publicUrl)
    if (!localProviderUrl) {
      setError(isStandalone
        ? '独立空间已启动，但本机登录入口尚未准备好。请稍后重试。'
        : '本机空间还没有完成准备。请回到登录方式页，再点一次“本机空间”。')
      return
    }

    const accountIssuerUrl = isStandalone
      ? localProviderUrl
      : normalizeRememberedUrl(snapshot.cloudIdentityUrl) ?? LINQ_OFFICIAL_ISSUER

    if (!isStandalone && !snapshot.provisionCode) {
      setError('本机空间还没有完成准备。请回到登录方式页，再点一次“本机空间”。')
      return
    }

    const oidcEntryUrl = accountIssuerUrl

    const connectKey = `${oidcEntryUrl}|${accountIssuerUrl}|${localProviderUrl}|${snapshot.provisionCode ?? ''}`
    if (localConnectKeyRef.current === connectKey) return
    localConnectKeyRef.current = connectKey
    silentLocalFallbackStartedRef.current = false

    setLocalLoginActive(false)
    setState('connecting')
    setError(null)
    clearPendingCallbackError()
    if (isDesktop) {
      desktopAuthPendingRef.current = true
      desktopAuthSurfaceOpenedRef.current = false
    }
    setConnectingProvider({
      issuerLabel: isStandalone ? 'Standalone' : 'Cloud',
      issuerUrl: accountIssuerUrl,
      storageProviderLabel: isStandalone ? 'Standalone' : 'Local',
      storageProviderUrl: localProviderUrl,
    })

    const connectOptions = {
      authorizationSurface: isDesktop ? 'embedded' : 'window',
      route: source,
      accountIssuerUrl,
      accountIssuerLabel: isStandalone ? 'Standalone' : 'Cloud',
      storageProviderUrl: localProviderUrl,
      storageProviderLabel: isStandalone ? 'Standalone' : 'Local',
      issuerLabel: isStandalone ? 'Standalone' : 'Cloud',
      authorizationQuery: isStandalone
        ? undefined
        : { provisionCode: snapshot.provisionCode },
      ...(shouldTrySilentDesktopAuth
        ? { prompt: 'none' as const }
        : {}),
      ...(isStandalone ? { strictDiscovery: true as const } : {}),
      nodeId: snapshot.nodeId ?? undefined,
    } as const

    try {
      await oidc.connect(oidcEntryUrl, connectOptions)
    } catch (error: any) {
      resetDesktopAuthState()
      localConnectKeyRef.current = null
      if (isInvalidClientError(error) && !options?.isInvalidClientRetry) {
        // Local pods keep dynamic client registrations in memory; a pod restart
        // invalidates the stored client. Drop only THIS account's registration
        // and retry once — the next login() registers exactly once and then
        // reuses that client. Other providers keep their registrations.
        clearSolidClientRegistrationForAccount({ issuerUrl: accountIssuerUrl })
        clearSolidSessionForAccount({ issuerUrl: accountIssuerUrl })
        return connectReadyLocalSnapshot(snapshot, source, { ...options, isInvalidClientRetry: true })
      }
      setConnectingProvider(null)
      setState('idle')
      if (isInvalidClientError(error)) {
        // Forget only this account; another provider's session must survive.
        clearSolidSessionForAccount({ issuerUrl: accountIssuerUrl })
      }
      setError(formatLoginErrorForUser(error, isStandalone ? '登录页没有打开。请稍后重试。' : '登录页没有打开。请返回登录方式页重试。'))
    }
  }, [
    isDesktop,
    oidc,
    providers,
    resetDesktopAuthState,
    session.info.isLoggedIn,
    session.info.webId,
    setConnectingProvider,
    setError,
    setLocalLoginActive,
    setState,
    storedAccount,
  ])

  useEffect(() => {
    if (initRef.current) return
    initRef.current = true

    if (session.info.isLoggedIn) {
      return
    }

    if (!isDesktop && restore.hasStoredSession) {
      setState('restoring')
    } else {
      setState('idle')
    }
  }, [isDesktop, restore.hasStoredSession, session.info.isLoggedIn, setState])

  useEffect(() => {
    if (session.info.isLoggedIn) return

    if (storedAccount) {
      const isLocalAccount = storedAccount.issuerLabel === 'Local'
        || storedAccount.issuerLabel === 'Standalone'
        || storedAccount.storageProviderLabel === 'Local'
        || storedAccount.storageProviderLabel === 'Standalone'
        || isLocalAccessUrl(storedAccount.issuerUrl)
        || isLocalAccessUrl(storedAccount.storageProviderUrl)
      // Cloud accounts can resume directly from the persisted Zustand store.
      // Local accounts must go through their startup/conflict checks first.
      desktopRememberedAccountHydratedRef.current = !isLocalAccount
      return
    }

    const rememberedAccount = getRememberedAccount()
    if (!rememberedAccount) return

    desktopRememberedAccountHydratedRef.current = true
    setStoredAccount(rememberedAccount)
  }, [session.info.isLoggedIn, setStoredAccount, storedAccount])

  useEffect(() => {
    if (restore.restoreComplete || !restore.restoreFailed) return

    const path = window.location.pathname
    const hasCallbackError =
      new URLSearchParams(window.location.search).has('error')
      || Boolean(getPendingCallbackError())
    const callbackRestoreFailed = path.startsWith('/auth/callback') && !hasCallbackError

    const pendingAttempt = getPendingLoginAttempt()
    const pendingTransaction = getPendingLoginTransaction()
    const callbackError = getPendingCallbackError()
    if (callbackError && isInvalidClientErrorCode(callbackError.error)) {
      // The provider rejected a stale/invalid OIDC client on the callback.
      // Purge only that account's session/registration, so a rejected login
      // cannot sign the user out of a different provider.
      const rejectedIssuer = pendingTransaction?.oidcIssuerUrl
        ?? pendingAttempt?.accountIssuerUrl
        ?? pendingAttempt?.issuerUrl
        ?? storedAccount?.issuerUrl
        ?? null
      clearSolidClientRegistrationForAccount({ issuerUrl: rejectedIssuer })
      clearSolidSessionForAccount({ issuerUrl: rejectedIssuer })
      clearPendingLoginAttempt()
      clearPendingPostLoginMicroAppId()
      setConnectingProvider(null)
      setError(formatLoginErrorForUser(
        callbackError.description ?? callbackError.error,
        '登录凭据已失效（OIDC 客户端未注册），请重新登录。',
      ))
      navigate({
        to: '/$microAppId',
        params: { microAppId: defaultMicroAppId },
        replace: true,
      })
      setState('idle')
      return
    }

    if (
      pendingAttempt?.prompt === 'none'
      && callbackError?.error
      && isSilentAuthError(callbackError.error)
      && !silentLocalFallbackStartedRef.current
    ) {
      silentLocalFallbackStartedRef.current = true
      const retryEntryUrl = pendingTransaction
        ? getLoginTransactionRetryEntryUrl(pendingTransaction)
        : pendingAttempt.issuerUrl
      void oidc.connect(retryEntryUrl, {
        authorizationSurface: pendingAttempt.authorizationSurface,
        returnToMicroAppId: pendingAttempt.returnToMicroAppId,
        route: pendingTransaction?.route,
        accountIssuerUrl: pendingTransaction?.accountIssuerUrl ?? pendingAttempt.accountIssuerUrl,
        accountIssuerLabel: pendingTransaction?.accountIssuerLabel ?? pendingAttempt.accountIssuerLabel,
        storageProviderUrl: pendingTransaction?.storageProviderUrl ?? pendingAttempt.storageProviderUrl,
        storageProviderLabel: pendingTransaction?.storageProviderLabel ?? pendingAttempt.storageProviderLabel,
        authorizationQuery: pendingTransaction?.authorizationQuery ?? pendingAttempt.authorizationQuery,
        ...(shouldUseStrictDiscoveryForRetry(pendingTransaction, pendingAttempt)
          ? { strictDiscovery: true as const }
          : {}),
        nodeId: pendingTransaction?.nodeId,
      }).catch((error: any) => {
        resetDesktopAuthState()
        setConnectingProvider(null)
        setError(formatLoginErrorForUser(error, '重新发起登录失败。请返回登录页后再试。'))
        setState('idle')
      })
      return
    }

    // Only act on callback restore failures — don't interfere with user-initiated connecting state
    if (!callbackRestoreFailed && state === 'restoring') {
      setState('idle')
      return
    }

    if (!callbackRestoreFailed) return

    clearPendingLoginAttempt()
    clearPendingPostLoginMicroAppId()
    setConnectingProvider(null)
    setError('登录未完成，请重试。')

    navigate({
      to: '/$microAppId',
      params: { microAppId: defaultMicroAppId },
      replace: true,
    })

    setState('idle')
  }, [
    navigate,
    oidc,
    resetDesktopAuthState,
    restore.restoreComplete,
    restore.restoreFailed,
    setConnectingProvider,
    setError,
    setState,
    state,
  ])

  useEffect(() => {
    if (!isDesktop || !desktopAuthPendingRef.current) return

    if (embeddedAuthorization.open && embeddedAuthorization.reason === 'opened') {
      desktopAuthSurfaceOpenedRef.current = true
      return
    }

    if (embeddedAuthorization.open) return
    if (!desktopAuthSurfaceOpenedRef.current) return

    resetDesktopAuthState()

    if (embeddedAuthorization.reason === 'completed') {
      sessionExpiryHandledRef.current = false
      sessionExpiredRef.current = false
      explicitSignOutRef.current = false
      setError(null)
      setState('restoring')
      return
    }

    if (state === 'connecting' || view === 'local' || connectingProvider) {
      oidc.cancel()
      clearPendingLoginAttempt()
      clearPendingPostLoginMicroAppId()
      clearPendingCallbackError()
      setStorageConflict(null)
      setStoredAccount(null)
      setConnectingProvider(null)
      setError(null)
      setView('default')
      setActiveLocalProviderSource('local')
      setLocalLoginActive(false)
      localConnectKeyRef.current = null
      silentLocalFallbackStartedRef.current = false
      setState('idle')
    }
  }, [
    embeddedAuthorization.open,
    embeddedAuthorization.reason,
    connectingProvider,
    isDesktop,
    oidc,
    setError,
    resetDesktopAuthState,
    setActiveLocalProviderSource,
    setConnectingProvider,
    setState,
    setStoredAccount,
    setLocalLoginActive,
    setStorageConflict,
    setView,
    state,
    view,
  ])

  useEffect(() => {
    if (sessionRequestInProgress) return
    if (!session.info.isLoggedIn) return
    if (state === 'authenticated') return
    if (storageConflict) return
    if (suppressAutoLoginRef.current) return
    if (sessionExpiredRef.current) return

    const resolvedAccountContext = resolveAccountContext(storedAccount, providers)
    const storageProviderLabel = resolvedAccountContext.storageProviderLabel
    const storageProviderUrl = storageProviderLabel === 'Local'
      ? resolveCanonicalLocalStorageProviderUrl({
          storageProviderUrl: resolvedAccountContext.storageProviderUrl,
          localPublicUrl: localOnboarding?.publicUrl,
        })
      : resolvedAccountContext.storageProviderUrl
    const issuerUrl = resolvedAccountContext.issuerUrl
    const issuerLabel = resolvedAccountContext.issuerLabel
    const account: StoredAccount = {
      displayName: storedAccount?.displayName || 'LinX 用户',
      avatarUrl: storedAccount?.avatarUrl,
      issuerUrl,
      issuerLabel,
      storageProviderUrl,
      storageProviderLabel,
      webId: session.info.webId,
    }

    let cancelled = false

    loginFinalizeGenerationRef.current += 1
    const finalizeGeneration = loginFinalizeGenerationRef.current
    const isFinalizeCurrent = () => finalizeGeneration === loginFinalizeGenerationRef.current
    const isSameRememberedAccount = Boolean(
      storedAccount?.webId
      && session.info.webId
      && normalizeWebId(storedAccount.webId) === normalizeWebId(session.info.webId)
      && storedAccount.storageProviderUrl
      && storageProviderUrl
      && normalizeUrl(storedAccount.storageProviderUrl) === normalizeUrl(storageProviderUrl),
    )

    const navigateFromEntryRouteIfNeeded = () => {
      const path = window.location.pathname
      if (path === '/' || path.startsWith('/auth/callback')) {
        const target = resolveAndConsumePostLoginTarget(session.info.sessionId)
        if (target.kind === 'path') {
          navigate({
            to: target.pathname as never,
            search: target.search as never,
            replace: true,
          })
          return
        }
        navigate({ to: '/$microAppId', params: { microAppId: target.microAppId }, replace: true })
      }
    }

    const applyStorageConflict = async (conflict: StorageConflict) => {
      setStorageConflict(resolveStorageConflictAction(conflict, {
        storageProviderLabel,
        provisionCode: localOnboarding?.provisionCode,
        provisionUrl: localOnboarding?.provisionUrl,
      }))
      setStoredAccount(account)
      setView('default')
      setActiveLocalProviderSource('local')
      setLocalLoginActive(false)
      setConnectingProvider(null)
      localConnectKeyRef.current = null
      resetDesktopAuthState()
      clearPendingCallbackError()
      clearPendingLoginAttempt()
      clearPendingPostLoginMicroAppId()
      try {
        await logout()
      } catch {
        // ignore logout failures; local cleanup still runs below.
      }
      clearStoredSolidSession()
      setState('idle')
    }

    const completeLoginState = () => {
      setStorageConflict(null)
      loginSuccess(account)
      setView('default')
      setActiveLocalProviderSource('local')
      setLocalLoginActive(false)
      setConnectingProvider(null)
      localConnectKeyRef.current = null
      resetDesktopAuthState()
      clearPendingCallbackError()
      clearPendingLoginAttempt()
    }

    const finalizeLogin = async () => {
      const storageProviderPublicUrl = resolveConflictCheckPublicUrl({
        storageProviderLabel,
        storageProviderUrl,
        localPublicUrl: localOnboarding?.publicUrl,
      })
      if (storageProviderLabel === 'Local' && !storageProviderPublicUrl) {
        throw new Error('本机空间还没有完成准备。请回到登录方式页，再点一次“本机空间”。')
      }

      const runConflictCheck = () => detectStorageConflict({
        webId: session.info.webId ?? '',
        storageProviderUrl,
        storageProviderPublicUrl,
        strictStoragePath: shouldUseStrictStoragePath({
          storageProviderLabel,
          storageProviderUrl,
          providers,
        }),
        fetch: session.fetch,
      })

      if (isSameRememberedAccount) {
        completeLoginState()

        void runConflictCheck()
          .then(async (conflict) => {
            if (!isMountedRef.current || !isFinalizeCurrent()) return
            if (conflict) {
              await applyStorageConflict(conflict)
              return
            }
            navigateFromEntryRouteIfNeeded()
          })
          .catch((bgError) => {
            if (!isMountedRef.current || !isFinalizeCurrent()) return
            console.warn('[login] background storage conflict check failed', {
              errorName: bgError instanceof Error ? bgError.name : undefined,
              errorMessage: bgError instanceof Error ? bgError.message : String(bgError),
              webId: account.webId,
              storageProviderUrl: account.storageProviderUrl,
            })
            navigateFromEntryRouteIfNeeded()
          })
        return
      }

      const conflict = await runConflictCheck()

      if (cancelled || !isFinalizeCurrent()) return

      if (conflict) {
        await applyStorageConflict(conflict)
        return
      }

      completeLoginState()
      navigateFromEntryRouteIfNeeded()
    }

    void finalizeLogin().catch(async (error: any) => {
      if (cancelled || !isFinalizeCurrent()) return
      console.warn('[login] finalize failed', {
        errorName: error instanceof Error ? error.name : undefined,
        errorMessage: error instanceof Error ? error.message : String(error),
        webId: account.webId,
        issuerUrl: account.issuerUrl,
        issuerLabel: account.issuerLabel,
        storageProviderUrl: account.storageProviderUrl,
        storageProviderLabel: account.storageProviderLabel,
      })
      suppressAutoLoginRef.current = true
      if (account.storageProviderUrl) {
        setStoredAccount(account)
      }
      resetDesktopAuthState()
      setConnectingProvider(null)
      clearPendingCallbackError()
      clearPendingLoginAttempt()
      clearPendingPostLoginMicroAppId()
      try {
        await logout()
      } catch {
        // ignore logout failures; local cleanup still runs below.
      }
      clearStoredSolidSession()
      setState('idle')
      setError(formatLoginErrorForUser(error, '登录后初始化失败。请返回登录页后重试。'))
    })

    return () => {
      cancelled = true
    }
  }, [
    localOnboarding?.provisionCode,
    localOnboarding?.provisionUrl,
    localOnboarding?.publicUrl,
    loginSuccess,
    logout,
    navigate,
    providers,
    sessionRequestInProgress,
    session.info.isLoggedIn,
    session.info.webId,
    session.fetch,
    setActiveLocalProviderSource,
    setConnectingProvider,
    setError,
    setLocalLoginActive,
    setState,
    setStoredAccount,
    setStorageConflict,
    setView,
    storageConflict,
    state,
    storedAccount,
    resetDesktopAuthState,
  ])

  const startLocalLogin = useCallback(async (
    source: LocalLoginProviderSource,
    options?: { restoreAccount?: StoredAccount | null; forceInteractive?: boolean },
  ) => {
    loginFinalizeGenerationRef.current += 1
    suppressAutoLoginRef.current = false
    explicitSignOutRef.current = false
    setStorageConflict(null)
    setError(null)
    setState('idle')
    setConnectingProvider(null)
    resetDesktopAuthState()
    ensurePendingPostLoginMicroAppId(resolvePostLoginMicroAppId())
    setView('local')
    setActiveLocalProviderSource(source)
    setLocalLoginActive(false)
    localConnectKeyRef.current = null
    silentLocalFallbackStartedRef.current = false

    try {
      const canRestoreLocalSession = Boolean(
        !options?.forceInteractive
        && options?.restoreAccount
        && canReuseSessionForLocalSpace({
          account: options.restoreAccount,
          providers,
          activeWebId: session.info.webId,
          storedSolidSession: getStoredSolidSession(),
        }),
      )

      if (!canRestoreLocalSession && session.info.isLoggedIn) {
        try {
          suppressAutoLoginRef.current = true
          explicitSignOutRef.current = true
          await logout({ logoutType: 'app' })
        } finally {
          suppressAutoLoginRef.current = false
          explicitSignOutRef.current = false
        }
      }

      const snapshot = await startLocal(source)

      if (!snapshot) {
        setView('default')
        setLocalLoginActive(false)
        setError('未检测到可连接的本机空间。请先启动 xpod 后重试。')
        return
      }

      if (snapshot.state === 'error') {
        setLocalLoginActive(false)
        setError(formatLoginErrorForUser(snapshot.message, '本机空间启动失败。请稍后重试。'))
        return
      }

      if (snapshot.state === 'repair_required') {
        setLocalLoginActive(false)
        return
      }

      if (canRestoreLocalSession && snapshot.state === 'ready') {
        if (session.info.isLoggedIn) {
          setState('restoring')
          return
        }

        if (!isDesktop && getStoredSolidSession()) {
          setState('restoring')

          try {
            const restored = await restoreStoredSolidSession(session)

            if (restored?.isLoggedIn || session.info.isLoggedIn) {
              setState('restoring')
              return
            }
          } catch {
            // fall through to interactive login
          } finally {
            setState('idle')
          }
        }
      }

      if (snapshot.state === 'ready') {
        await connectReadyLocalSnapshot(snapshot, source, {
          restoreAccount: options?.restoreAccount ?? storedAccount,
          forceInteractive: options?.forceInteractive,
        })
        return
      }

      setLocalLoginActive(isLocalStartupSnapshot(snapshot))
    } catch (error: any) {
      setLocalLoginActive(false)
      setError(formatLoginErrorForUser(error, '本机空间启动失败。请稍后重试。'))
    }
  }, [
    connectReadyLocalSnapshot,
    isDesktop,
    logout,
    providers,
    resetDesktopAuthState,
    session,
    setActiveLocalProviderSource,
    setConnectingProvider,
    setError,
    setLocalLoginActive,
    setState,
    setStorageConflict,
    setView,
    startLocal,
    storedAccount,
  ])

  const connect = useCallback(async (providerKey: string, options?: { prompt?: 'none' | 'consent' | 'login'; isInvalidClientRetry?: boolean }) => {
    loginFinalizeGenerationRef.current += 1
    suppressAutoLoginRef.current = false
    explicitSignOutRef.current = false
    sessionExpiryHandledRef.current = false
    sessionExpiredRef.current = false
    lastConnectKeyRef.current = providerKey
    setStorageConflict(null)
    const normalizedProviderKeyUrl = normalizeUrl(providerKey)
    const provider = resolveProviderByKey(providerKey, providers)
    const source = resolveLoginProviderSource(provider)
    if (isLocalLoginProviderSource(source)) {
      await startLocalLogin(source, {
        restoreAccount: getReusableLocalStoredAccount(storedAccount, providers, source),
      })
      return
    }
    const issuerUrl = provider?.oidcProvider?.url ?? normalizedProviderKeyUrl
    const storageProviderUrl = provider?.storageProvider?.url ?? normalizedProviderKeyUrl

    setView('default')
    setState('connecting')
    setError(null)
    setConnectingProvider({
      issuerLabel: provider?.oidcProvider?.label ?? resolveProviderDisplayName(provider, issuerUrl),
      issuerUrl,
      storageProviderLabel: provider?.storageProvider?.label ?? resolveProviderDisplayName(provider, storageProviderUrl),
      storageProviderUrl,
    })

    try {
      // A previous interrupted/expired browser session can leave orphaned
      // Inrupt keys without a currentSession pointer. In that state login()
      // resolves without navigating, so the UI eventually reports a timeout.
      // Remove only unrestorable auth metadata before starting a fresh flow;
      // a complete restorable session is preserved.
      clearUnrestorableSolidAuthState()
      const desktopApi = typeof window !== 'undefined' ? window.xpodDesktop : undefined
      const surface = desktopApi ? 'embedded' : 'window'
      if (desktopApi) {
        desktopAuthPendingRef.current = true
        desktopAuthSurfaceOpenedRef.current = false
      }
      await oidc.connect(issuerUrl, {
        authorizationSurface: surface,
        route: source,
        storageProviderUrl,
        storageProviderLabel: provider?.storageProvider?.label ?? provider?.label,
        issuerLabel: provider?.oidcProvider?.label ?? resolveProviderDisplayName(provider, issuerUrl),
        ...(options?.prompt ? { prompt: options.prompt } : {}),
      })
    } catch (err: any) {
      if (options?.prompt === 'none' && isSilentAuthFailure(err)) {
        // A remembered account can still require first-party consent (for
        // example after the IdP or dynamic client was recreated). Retry once
        // interactively instead of leaving the user on a timed-out spinner.
        //
        // The retry must NOT re-register: `useOidcConnect` reads the client this
        // browser already stored and passes it back as clientId/clientSecret,
        // so the consent prompt covers the same client the silent attempt used.
        // Nothing is purged here — a silent failure is not a rejected client.
        return connect(providerKey, { ...options, prompt: 'consent' })
      }
      if (isInvalidClientError(err) && !options?.isInvalidClientRetry) {
        // The provider forgot our dynamic client registration (server restart or
        // registration expiry). Clear only this provider/account's registration
        // and retry once — the next login() performs one fresh DCR without user
        // involvement, and never destroys another provider's client.
        clearSolidClientRegistrationForAccount({ issuerUrl })
        return connect(providerKey, { ...options, isInvalidClientRetry: true })
      }
      resetDesktopAuthState()
      setConnectingProvider(null)
      if (isInvalidClientError(err)) {
        // The bounded retry above already failed, so this client is genuinely
        // unusable. Forget ONLY this provider's registration instead of wiping
        // every provider's client, and leave no invalid client persisted.
        clearSolidClientRegistrationForAccount({ issuerUrl })
        clearSolidSessionForAccount({ issuerUrl })
      }
      setError(formatLoginErrorForUser(err, '连接失败。请检查网络后重试。'))
      setState('idle')
    }
  }, [
    oidc,
    providers,
    resetDesktopAuthState,
    setConnectingProvider,
    setError,
    setState,
    setStorageConflict,
    setView,
    startLocalLogin,
    storedAccount,
  ])

  const continueStoredAccount = useCallback(async () => {
    const forceInteractiveRelogin = sessionExpiredRef.current
    suppressAutoLoginRef.current = false
    explicitSignOutRef.current = false
    setStorageConflict(null)
    setError(null)
    ensurePendingPostLoginMicroAppId(resolvePostLoginMicroAppId())

    const targetStorageProviderUrl =
      normalizeRememberedUrl(storedAccount?.storageProviderUrl)
      ?? normalizeRememberedUrl(storedAccount?.issuerUrl)
      ?? (storedAccount?.webId && isLocalAccessUrl(storedAccount.webId) ? 'http://localhost:5737' : null)
    if (!targetStorageProviderUrl) {
      sessionExpiredRef.current = false
      sessionExpiryHandledRef.current = false
      setState('idle')
      return
    }

    const matched = resolveStoredAccountProvider(targetStorageProviderUrl, providers)
    const isRememberedLocal =
      isLocalLoginProviderSource(resolveLoginProviderSource(matched))
      || isLocalAccessUrl(targetStorageProviderUrl)
      || storedAccount?.storageProviderLabel === 'Local'
      || storedAccount?.storageProviderLabel === 'Standalone'
      || storedAccount?.issuerLabel === 'Local'
      || storedAccount?.issuerLabel === 'Standalone'
    if (isRememberedLocal) {
      sessionExpiredRef.current = false
      sessionExpiryHandledRef.current = false
      void startLocalLogin(resolveLocalSourceForStoredAccount(storedAccount, matched), {
        restoreAccount: forceInteractiveRelogin ? null : storedAccount,
        forceInteractive: forceInteractiveRelogin,
      })
      return
    }

    if (forceInteractiveRelogin) {
      if (session.info.isLoggedIn) {
        try {
          suppressAutoLoginRef.current = true
          explicitSignOutRef.current = true
          await logout({ logoutType: 'app' })
        } catch {
          // ignore logout failures; local cleanup still runs below.
        } finally {
          suppressAutoLoginRef.current = false
          explicitSignOutRef.current = false
        }
      }
      clearSolidSessionForAccount({
        issuerUrl: storedAccount?.issuerUrl ?? targetStorageProviderUrl,
        webId: session.info.webId ?? storedAccount?.webId,
        storageProviderUrl: storedAccount?.storageProviderUrl,
      })
      clearStoredSolidRefreshState()
      sessionExpiredRef.current = false
      sessionExpiryHandledRef.current = false
      if (matched) {
        const matchedSource = resolveLoginProviderSource(matched)
        if (isLocalLoginProviderSource(matchedSource)) {
          void startLocalLogin(matchedSource, { forceInteractive: true })
          return
        }
        void connect(matched.id)
        return
      }
      if (isLocalAccessUrl(targetStorageProviderUrl)) {
        void startLocalLogin('standalone', { forceInteractive: true })
        return
      }
      void connect(targetStorageProviderUrl)
      return
    }

    if (session.info.isLoggedIn) {
      setState('restoring')
      return
    }

    let storedSolidSession = getStoredSolidSession()
    if (isDesktop && shouldAttemptDesktopStoredSessionRestore(storedSolidSession)) {
      setState('restoring')
      try {
        const restored = await restoreStoredSolidSession(session)
        if (restored?.isLoggedIn || session.info.isLoggedIn) {
          return
        }
      } catch (restoreError) {
        if (isInvalidClientError(restoreError)) {
          clearSolidClientRegistrationForAccount({
            issuerUrl: storedSolidSession?.issuerUrl ?? targetStorageProviderUrl,
            webId: storedAccount?.webId,
          })
          clearSolidSessionForAccount({
            issuerUrl: storedSolidSession?.issuerUrl ?? targetStorageProviderUrl,
            webId: storedAccount?.webId,
          })
          storedSolidSession = null
        }
      }
    }

    const isRememberedCloudAccount = Boolean(storedAccount?.webId)
      && !isLocalAccessUrl(targetStorageProviderUrl)
      && storedAccount?.issuerLabel !== 'Local'
      && storedAccount?.issuerLabel !== 'Standalone'
    const shouldTrySilentDesktopAuth = isDesktop
      && (isRememberedCloudAccount
        || hasRestorableSessionForStoredAccount(storedAccount, session.info.webId, storedSolidSession))
    const connectOptions = shouldTrySilentDesktopAuth ? { prompt: 'none' as const } : undefined
    if (!isDesktop && storedSolidSession) {
      setState('restoring')
      void session.handleIncomingRedirect({
        url: window.location.href,
        restorePreviousSession: true,
      }).then((restored) => {
        if (restored?.isLoggedIn || session.info.isLoggedIn) {
          setState('restoring')
          return
        }

        setState('idle')
        const matched = resolveStoredAccountProvider(targetStorageProviderUrl, providers)
        if (matched) {
          const matchedSource = resolveLoginProviderSource(matched)
          if (isLocalLoginProviderSource(matchedSource)) {
            void startLocalLogin(matchedSource)
            return
          }
          void connect(matched.id, connectOptions)
          return
        }

        if (isLocalAccessUrl(targetStorageProviderUrl)) {
          void startLocalLogin('standalone')
          return
        }

        void connect(targetStorageProviderUrl, connectOptions)
      }).catch((restoreError) => {
        if (isInvalidClientError(restoreError)) {
          clearSolidClientRegistrationForAccount({ issuerUrl: storedSolidSession?.issuerUrl ?? targetStorageProviderUrl })
          clearSolidSessionForAccount({ issuerUrl: storedSolidSession?.issuerUrl ?? targetStorageProviderUrl })
          setError(formatLoginErrorForUser(restoreError, '登录凭据已失效（OIDC 客户端未注册），请重新登录。'))
        }
        setState('idle')
      })
      return
    }

    if (matched) {
      const matchedSource = resolveLoginProviderSource(matched)
      if (isLocalLoginProviderSource(matchedSource)) {
        void startLocalLogin(matchedSource)
        return
      }
      void connect(matched.id, connectOptions)
      return
    }

    if (isLocalAccessUrl(targetStorageProviderUrl)) {
      void startLocalLogin('standalone')
      return
    }

    void connect(targetStorageProviderUrl, connectOptions)
  }, [connect, isDesktop, logout, providers, session, setError, setState, setStorageConflict, startLocalLogin, storedAccount])

  // Desktop cannot rely on the SessionProvider iframe restore path because
  // the identity provider callback must return through Electron's loopback
  // window. Re-enter the existing top-level restore flow once after the
  // remembered account has been hydrated instead.
  useEffect(() => {
    if (!isDesktop || desktopAutoRestoreAttemptedRef.current) return
    if (!desktopRememberedAccountHydratedRef.current) return
    if (!storedAccount || session.info.isLoggedIn || sessionRequestInProgress) return
    if (sessionExpiredRef.current || suppressAutoLoginRef.current) return

    desktopAutoRestoreAttemptedRef.current = true
    continueStoredAccount()
  }, [continueStoredAccount, isDesktop, session.info.isLoggedIn, sessionRequestInProgress, storedAccount])

  // Browser session restore uses a cross-site hidden iframe. Modern browsers
  // may withhold the IdP account cookie there even while its first-party SSO
  // session is still valid. Retry once as a normal top-level authorization
  // flow: remembered consent completes silently, while missing consent opens
  // the provider page instead of returning another consent_required loop.
  useEffect(() => {
    if (isDesktop || !restore.restoreFailed || webSilentRestoreAttemptedRef.current) return
    if (!storedAccount || session.info.isLoggedIn || sessionRequestInProgress) return
    if (sessionExpiredRef.current || suppressAutoLoginRef.current) return
    if (window.location.pathname.startsWith('/auth/callback')) return
    if (
      storedAccount.issuerLabel === 'Local'
      || storedAccount.issuerLabel === 'Standalone'
      || isLocalAccessUrl(storedAccount.issuerUrl)
    ) {
      return
    }

    const issuerUrl = normalizeRememberedUrl(storedAccount.issuerUrl)
    if (!issuerUrl) return

    webSilentRestoreAttemptedRef.current = true
    const provider = resolveProviderByKey(issuerUrl, providers)
    void connect(provider?.id ?? issuerUrl)
  }, [
    connect,
    isDesktop,
    providers,
    restore.restoreFailed,
    session.info.isLoggedIn,
    sessionRequestInProgress,
    storedAccount,
  ])

  const signInLocalOnboarding = useCallback(async () => {
    if (!localOnboarding || localOnboarding.state !== 'ready') {
      void startLocalLogin(activeLocalProviderSource, {
        restoreAccount: getReusableLocalStoredAccount(storedAccount, providers, activeLocalProviderSource),
      })
      return
    }

    if (localOnboarding.spaceKind !== activeLocalProviderSource) {
      void startLocalLogin(activeLocalProviderSource, {
        restoreAccount: getReusableLocalStoredAccount(storedAccount, providers, activeLocalProviderSource),
      })
      return
    }

    await connectReadyLocalSnapshot(localOnboarding, activeLocalProviderSource, {
      restoreAccount: getReusableLocalStoredAccount(storedAccount, providers, activeLocalProviderSource),
    })
  }, [
    activeLocalProviderSource,
    connectReadyLocalSnapshot,
    localOnboarding,
    providers,
    startLocalLogin,
    storedAccount,
  ])

  const saveLocalTunnelToken = useCallback(async (token: string) => {
    const desktopApi = typeof window !== 'undefined' ? window.xpodDesktop : undefined
    if (!desktopApi?.localOnboarding?.saveTunnelToken) {
      setError('当前桌面端不支持保存隧道密钥。')
      return
    }

    setError(null)
    setLocalLoginActive(true)
    try {
      await desktopApi.localOnboarding.saveTunnelToken({ token })
    } catch (error: any) {
      setError(formatLoginErrorForUser(error, '保存隧道密钥失败。请稍后重试。'))
    } finally {
      setLocalLoginActive(false)
    }
  }, [setError, setLocalLoginActive])

  const testLocalConnectivity = useCallback(async () => {
    const desktopApi = typeof window !== 'undefined' ? window.xpodDesktop : undefined
    if (!desktopApi?.localOnboarding?.testConnectivity) {
      setError('当前桌面端不支持测试本机空间连接。')
      return
    }

    setError(null)
    setLocalLoginActive(true)
    try {
      await desktopApi.localOnboarding.testConnectivity()
    } catch (error: any) {
      setError(formatLoginErrorForUser(error, '测试本机空间连接失败。请稍后重试。'))
    } finally {
      setLocalLoginActive(false)
    }
  }, [setError, setLocalLoginActive])

  const backFromLocal = useCallback(() => {
    oidc.cancel()
    setError(null)
    setStorageConflict(null)
    clearPendingCallbackError()
    clearPendingLoginAttempt()
    clearPendingPostLoginMicroAppId()
    setView('default')
    setActiveLocalProviderSource('local')
    setLocalLoginActive(false)
    setStoredAccount(null)
    setConnectingProvider(null)
    localConnectKeyRef.current = null
    setState('idle')
    resetDesktopAuthState()
    void Promise.resolve(embeddedAuthorization.close()).catch(() => undefined)
  }, [
    embeddedAuthorization,
    oidc,
    resetDesktopAuthState,
    setActiveLocalProviderSource,
    setConnectingProvider,
    setError,
    setLocalLoginActive,
    setState,
    setStorageConflict,
    setStoredAccount,
    setView,
  ])

  /** 重新打开: close the login window and start the same sign-in again. */
  const reopenAuthWindow = useCallback(() => {
    const providerKey = lastConnectKeyRef.current
    if (!providerKey) return
    oidc.cancel()
    resetDesktopAuthState()
    void Promise.resolve(embeddedAuthorization.close())
      .catch(() => undefined)
      .then(() => connect(providerKey))
  }, [connect, embeddedAuthorization, oidc, resetDesktopAuthState])

  const cancelConnecting = useCallback(() => {
    oidc.cancel()
    setError(null)
    setStorageConflict(null)
    setStoredAccount(null)
    setView('default')
    setActiveLocalProviderSource('local')
    setLocalLoginActive(false)
    setConnectingProvider(null)
    localConnectKeyRef.current = null
    silentLocalFallbackStartedRef.current = false
    resetDesktopAuthState()
    clearPendingCallbackError()
    clearPendingLoginAttempt()
    clearPendingPostLoginMicroAppId()
    if (state === 'connecting') {
      setState('idle')
    }
    void Promise.resolve(embeddedAuthorization.close()).catch(() => undefined)
  }, [
    embeddedAuthorization,
    oidc,
    resetDesktopAuthState,
    setActiveLocalProviderSource,
    setConnectingProvider,
    setError,
    setLocalLoginActive,
    setState,
    setStorageConflict,
    setStoredAccount,
    setView,
    state,
  ])

  const switchAccount = useCallback(async (options?: SwitchAccountOptions) => {
    const preservedPostLoginPath = options?.returnPath
      ? normalizeSafeRelativePath(options.returnPath)
      : options?.preservePostLoginPath
        ? getPendingPostLoginPath()
        : null
    loginFinalizeGenerationRef.current += 1
    oidc.cancel()
    suppressAutoLoginRef.current = true
    explicitSignOutRef.current = true
    sessionExpiredRef.current = false
    sessionExpiryHandledRef.current = false
    wasSessionLoggedInWhileAuthenticatedRef.current = false
    try {
      await logout()
    } catch {
      // ignore
    }
    clearPendingLoginAttempt()
    clearPendingPostLoginMicroAppId()
    clearStoredSolidSession()
    if (preservedPostLoginPath) {
      setPendingPostLoginPath(preservedPostLoginPath)
    }
    setError(null)
    setStorageConflict(null)
    setStoredAccount(null)
    setState('idle')
    setView('default')
    setActiveLocalProviderSource('local')
    setLocalLoginActive(false)
    setConnectingProvider(null)
    localConnectKeyRef.current = null
    resetDesktopAuthState()
    void Promise.resolve(embeddedAuthorization.close()).catch(() => undefined)
  }, [
    embeddedAuthorization,
    logout,
    oidc,
    resetDesktopAuthState,
    setActiveLocalProviderSource,
    setConnectingProvider,
    setError,
    setLocalLoginActive,
    setState,
    setStorageConflict,
    setStoredAccount,
    setView,
  ])

  const signOut = useCallback(async () => {
    loginFinalizeGenerationRef.current += 1
    oidc.cancel()
    suppressAutoLoginRef.current = true
    explicitSignOutRef.current = true
    sessionExpiredRef.current = false
    sessionExpiryHandledRef.current = false
    wasSessionLoggedInWhileAuthenticatedRef.current = false
    try {
      await logout()
    } catch {
      // ignore
    }
    clearPendingLoginAttempt()
    clearPendingPostLoginMicroAppId()
    clearStoredSolidSession()
    setStorageConflict(null)
    setView('default')
    setActiveLocalProviderSource('local')
    setLocalLoginActive(false)
    setConnectingProvider(null)
    localConnectKeyRef.current = null
    resetDesktopAuthState()
    void Promise.resolve(embeddedAuthorization.close()).catch(() => undefined)
    reset()
  }, [
    embeddedAuthorization,
    logout,
    oidc,
    reset,
    resetDesktopAuthState,
    setActiveLocalProviderSource,
    setConnectingProvider,
    setLocalLoginActive,
    setStorageConflict,
    setView,
  ])

  const handleSessionExpired = useCallback((detail?: SolidSessionExpiredDetail) => {
    if (sessionExpiryHandledRef.current) return
    if (explicitSignOutRef.current) return
    if (suppressAutoLoginRef.current) return
    if (phaseRef.current !== 'authenticated') return

    sessionExpiryHandledRef.current = true
    sessionExpiredRef.current = true
    suppressAutoLoginRef.current = true
    desktopAutoRestoreAttemptedRef.current = true
    webSilentRestoreAttemptedRef.current = true
    wasSessionLoggedInWhileAuthenticatedRef.current = false
    loginFinalizeGenerationRef.current += 1

    rememberSolidClientRegistration()
    const clearedAccountSession = clearSolidSessionForAccount({
      issuerUrl: detail?.issuerUrl ?? storedAccount?.issuerUrl,
      webId: detail?.webId ?? session.info.webId ?? storedAccount?.webId,
      storageProviderUrl: detail?.storageProviderUrl ?? storedAccount?.storageProviderUrl,
    })
    if (!clearedAccountSession) {
      clearSolidSessionPreservingClient()
    }
    clearStoredSolidRefreshState()
    clearPendingLoginAttempt()
    clearPendingCallbackError()

    setStorageConflict(null)
    setView('default')
    setActiveLocalProviderSource('local')
    setLocalLoginActive(false)
    setConnectingProvider(null)
    localConnectKeyRef.current = null
    silentLocalFallbackStartedRef.current = false
    resetDesktopAuthState()
    setState('idle')
    setError(SESSION_EXPIRED_USER_MESSAGE)

    if (session.info.isLoggedIn) {
      void logout({ logoutType: 'app' }).catch(() => undefined)
    }
  }, [
    logout,
    resetDesktopAuthState,
    session.info.isLoggedIn,
    session.info.webId,
    setActiveLocalProviderSource,
    setConnectingProvider,
    setError,
    setLocalLoginActive,
    setState,
    setStorageConflict,
    setView,
    storedAccount,
  ])

  const handleSessionExpiredRef = useRef(handleSessionExpired)
  handleSessionExpiredRef.current = handleSessionExpired

  useEffect(() => {
    const onWindowSessionExpired = (event: Event) => {
      const detail = event instanceof CustomEvent
        ? (event.detail as SolidSessionExpiredDetail | undefined)
        : undefined
      handleSessionExpiredRef.current(detail)
    }
    const onSdkSessionExpired = () => {
      handleSessionExpiredRef.current({
        reason: 'session-expired',
        webId: session.info.webId ?? null,
      })
    }
    const onSdkSessionAuthenticated = () => {
      sessionExpiryHandledRef.current = false
      sessionExpiredRef.current = false
      explicitSignOutRef.current = false
    }

    window.addEventListener(SOLID_SESSION_EXPIRED_EVENT, onWindowSessionExpired)
    session.events?.on?.(EVENTS.SESSION_EXPIRED, onSdkSessionExpired)
    session.events?.on?.(EVENTS.LOGIN, onSdkSessionAuthenticated)
    session.events?.on?.(EVENTS.SESSION_RESTORED, onSdkSessionAuthenticated)

    return () => {
      window.removeEventListener(SOLID_SESSION_EXPIRED_EVENT, onWindowSessionExpired)
      session.events?.off?.(EVENTS.SESSION_EXPIRED, onSdkSessionExpired)
      session.events?.off?.(EVENTS.LOGIN, onSdkSessionAuthenticated)
      session.events?.off?.(EVENTS.SESSION_RESTORED, onSdkSessionAuthenticated)
    }
  }, [session.events, session.info])

  useEffect(() => {
    if (state === 'authenticated' && session.info.isLoggedIn) {
      wasSessionLoggedInWhileAuthenticatedRef.current = true
      sessionExpiryHandledRef.current = false
      sessionExpiredRef.current = false
      return
    }
    if (state !== 'authenticated') {
      wasSessionLoggedInWhileAuthenticatedRef.current = false
      return
    }
    if (wasSessionLoggedInWhileAuthenticatedRef.current) {
      wasSessionLoggedInWhileAuthenticatedRef.current = false
      handleSessionExpiredRef.current({
        reason: 'session-logged-out',
        webId: storedAccount?.webId ?? null,
      })
    }
  }, [session.info.isLoggedIn, state, storedAccount?.webId])

  // Listen for sign-out events from other components (e.g. PrimaryLayout)
  useEffect(() => {
    const handler = () => void signOut()
    window.addEventListener(SIGN_OUT_EVENT, handler)
    return () => window.removeEventListener(SIGN_OUT_EVENT, handler)
  }, [signOut])

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<SwitchAccountOptions | undefined>).detail
      void switchAccount(detail)
    }
    window.addEventListener(SWITCH_ACCOUNT_EVENT, handler)
    return () => window.removeEventListener(SWITCH_ACCOUNT_EVENT, handler)
  }, [switchAccount])

  const clearError = useCallback(() => setError(null), [setError])
  const dismissStorageConflict = useCallback(() => {
    loginFinalizeGenerationRef.current += 1
    oidc.cancel()
    setStoredAccount(null)
    setError(null)
    setStorageConflict(null)
    setState('idle')
    setView('default')
    setLocalLoginActive(false)
    setConnectingProvider(null)
    localConnectKeyRef.current = null
    resetDesktopAuthState()
    void Promise.resolve(embeddedAuthorization.close()).catch(() => undefined)
  }, [
    embeddedAuthorization,
    oidc,
    resetDesktopAuthState,
    setConnectingProvider,
    setError,
    setLocalLoginActive,
    setState,
    setStorageConflict,
    setStoredAccount,
    setView,
  ])
  const openCurrentSpacePodSetup = useCallback(() => {
    const setupUrl = storageConflict?.setupUrl ?? storageConflict?.managementUrl
    if (!setupUrl || typeof window === 'undefined') {
      return
    }

    const desktopApi = window.xpodDesktop
    if (desktopApi?.auth?.openEmbeddedAuthorization) {
      void desktopApi.auth.openEmbeddedAuthorization(setupUrl, {
        providerLabel: storageConflict?.setupKind === 'create-pod' ? 'Local' : undefined,
      })
      return
    }

    if (desktopApi?.app?.openExternal) {
      void desktopApi.app.openExternal(setupUrl)
      return
    }

    window.open(setupUrl, '_blank', 'noopener,noreferrer')
  }, [storageConflict?.managementUrl, storageConflict?.setupKind, storageConflict?.setupUrl])

  const localStartupStatusActive = localLoginActive && isLocalStartupSnapshot(localOnboarding)

  return {
    view,
    state,
    error,
    storedAccount,
    storageConflict,
    hasRestorableSession: hasRestorableSessionForStoredAccount(
      storedAccount,
      session.info.webId,
      getStoredSolidSession(),
    ),
    providers,
    localOnboarding,
    localProviderSource: activeLocalProviderSource,
    localLoginStatus: {
      active: localStartupStatusActive,
      message: localStartupStatusActive
        ? (localOnboarding?.message ?? (activeLocalProviderSource === 'standalone' ? '正在启动独立空间…' : '正在启动本机空间…'))
        : null,
    },
    authWindowStatus: {
      open: embeddedAuthorization.open,
      reason: embeddedAuthorization.reason,
      ready: embeddedAuthorization.ready,
    },
    connectingProvider,
    isRestoring: restore.isRestoring,
    preferredSpace,
    selectSpace: setPreferredSpace,
    connect,
    continueStoredAccount,
    continueLocalLogin: signInLocalOnboarding,
    saveLocalTunnelToken,
    testLocalConnectivity,
    backFromLocal,
    cancelConnecting,
    reopenAuthWindow,
    switchAccount,
    addProvider,
    removeProvider,
    signOut,
    clearError,
    dismissStorageConflict,
    openCurrentSpacePodSetup,
  }
}

function isLocalStartupSnapshot(snapshot: LocalOnboardingSnapshot | null | undefined): boolean {
  if (!snapshot) {
    return true
  }

  return snapshot.state === 'checking' || snapshot.state === 'starting'
}

function isSilentAuthError(error: string): boolean {
  return error === 'login_required'
    || error === 'interaction_required'
    || error === 'consent_required'
    || error === 'account_selection_required'
}

function isSilentAuthFailure(error: unknown): boolean {
  const candidate = error as { code?: unknown; error?: unknown; message?: unknown } | null
  const values = [candidate?.code, candidate?.error, candidate?.message, error]
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.toLowerCase())

  return values.some((value) =>
    isSilentAuthError(value)
    || /requested scopes not granted|consent required|login required|interaction required/.test(value),
  )
}

function resolveStorageConflictAction(
  conflict: StorageConflict,
  input: {
    storageProviderLabel?: string
    provisionCode?: string | null
    provisionUrl?: string | null
  },
): StorageConflict {
  if (input.storageProviderLabel !== 'Local' || !input.provisionCode) {
    return {
      ...conflict,
      setupUrl: conflict.managementUrl,
      setupKind: 'account-management',
    }
  }

  const createPodUrl = normalizeRememberedUrl(input.provisionUrl)
  if (!createPodUrl) {
    return {
      ...conflict,
      setupUrl: conflict.managementUrl,
      setupKind: 'account-management',
    }
  }

  return {
    ...conflict,
    setupUrl: createPodUrl,
    setupKind: 'create-pod',
  }
}

function resolveStoredAccountProvider(
  issuerUrl: string,
  providers: LoginProviderOption[],
): LoginProviderOption | null {
  const normalized = normalizeUrl(issuerUrl)
  if (isLocalAccessUrl(normalized)) {
    return providers.find((provider) => resolveLoginProviderSource(provider) === 'standalone')
      ?? null
  }

  const exact = providers.find((provider) => normalizeUrl(provider.url) === normalized)
  if (exact) return exact

  return null
}

function resolveProviderByKey(
  providerKey: string,
  providers: LoginProviderOption[],
): LoginProviderOption | undefined {
  const byId = providers.find((provider) => provider.id === providerKey)
  if (byId) {
    return byId
  }

  const normalized = normalizeUrl(providerKey)
  return providers.find((provider) => normalizeUrl(provider.url) === normalized)
}

function resolveLocalSourceForStoredAccount(
  account: StoredAccount | null,
  matched: LoginProviderOption | null,
): 'local' | 'standalone' {
  const resolved = resolveStoredAccountLocalSource(account, matched)
  if (resolved) {
    return resolved
  }

  const matchedSource = resolveLoginProviderSource(matched)
  if (isLocalLoginProviderSource(matchedSource)) {
    return matchedSource
  }

  return 'standalone'
}

function getReusableLocalStoredAccount(
  account: StoredAccount | null,
  providers: LoginProviderOption[],
  source: 'local' | 'standalone',
): StoredAccount | null {
  if (!account) {
    return null
  }

  return resolveStoredAccountLocalSource(account, resolveStoredAccountProviderForAccount(account, providers)) === source
    ? account
    : null
}

function isLocalStoredAccount(
  account: StoredAccount | null,
  providers: LoginProviderOption[],
): account is StoredAccount {
  return Boolean(account && resolveStoredAccountLocalSource(account, resolveStoredAccountProviderForAccount(account, providers)))
}

function resolveStoredAccountProviderForAccount(
  account: StoredAccount,
  providers: LoginProviderOption[],
): LoginProviderOption | null {
  const storageProviderUrl = normalizeRememberedUrl(account.storageProviderUrl)
    ?? normalizeRememberedUrl(account.issuerUrl)
    ?? (account.webId && isLocalAccessUrl(account.webId) ? account.webId : null)
  if (!storageProviderUrl) {
    return null
  }

  return resolveStoredAccountProvider(storageProviderUrl, providers)
}

function resolveStoredAccountLocalSource(
  account: StoredAccount | null,
  matched: LoginProviderOption | null,
): 'local' | 'standalone' | null {
  if (!account) {
    return null
  }

  const storageProviderUrl = normalizeRememberedUrl(account.storageProviderUrl)
    ?? normalizeRememberedUrl(account.issuerUrl)
    ?? (account.webId && isLocalAccessUrl(account.webId) ? account.webId : null)
  const issuerUrl = normalizeRememberedUrl(account.issuerUrl)
  const webId = normalizeRememberedUrl(account.webId)
  const storageProviderLabel = account.storageProviderLabel?.trim().toLowerCase()
  const issuerLabel = account.issuerLabel?.trim().toLowerCase()

  if (storageProviderLabel === 'standalone' || issuerLabel === 'standalone') {
    return 'standalone'
  }

  if (storageProviderLabel === 'local') {
    if (issuerLabel === 'standalone' || (issuerUrl && isLocalAccessUrl(issuerUrl))) {
      return 'standalone'
    }
    if (
      issuerLabel === 'cloud'
      || (issuerUrl && !isLocalAccessUrl(issuerUrl))
      || (storageProviderUrl && !isLocalAccessUrl(storageProviderUrl))
    ) {
      return 'local'
    }
    return 'standalone'
  }

  if (issuerLabel === 'local') {
    return 'standalone'
  }

  if (
    issuerUrl
    && storageProviderUrl
    && !sameUrlOrigin(issuerUrl, storageProviderUrl)
    && !isLocalAccessUrl(issuerUrl)
  ) {
    return 'local'
  }

  const matchedSource = resolveLoginProviderSource(matched)
  if (isLocalLoginProviderSource(matchedSource)) {
    return matchedSource
  }

  if ((issuerUrl && isLocalAccessUrl(issuerUrl)) || (webId && isLocalAccessUrl(webId)) || (storageProviderUrl && isLocalAccessUrl(storageProviderUrl))) {
    return 'standalone'
  }

  return null
}

function canReuseSessionForLocalSpace(input: {
  account: StoredAccount | null | undefined
  providers: LoginProviderOption[]
  activeWebId?: string
  storedSolidSession: ReturnType<typeof getStoredSolidSession>
}): boolean {
  if (!isLocalStoredAccount(input.account ?? null, input.providers)) {
    return false
  }

  const accountWebId = normalizeRememberedUrl(input.account?.webId)
  if (!accountWebId) {
    return false
  }

  if (input.activeWebId && normalizeWebId(input.activeWebId) === normalizeWebId(accountWebId)) {
    return true
  }

  const storedWebId = normalizeRememberedUrl(input.storedSolidSession?.webId)
  return Boolean(storedWebId && normalizeWebId(storedWebId) === normalizeWebId(accountWebId))
}

function hasRestorableSessionForStoredAccount(
  account: StoredAccount | null,
  activeWebId: string | undefined,
  storedSolidSession: ReturnType<typeof getStoredSolidSession>,
): boolean {
  const accountWebId = normalizeRememberedUrl(account?.webId)
  if (!accountWebId) {
    return false
  }

  if (activeWebId && normalizeWebId(activeWebId) === normalizeWebId(accountWebId)) {
    return true
  }

  const storedWebId = normalizeRememberedUrl(storedSolidSession?.webId)
  return Boolean(storedWebId && normalizeWebId(storedWebId) === normalizeWebId(accountWebId))
}

function hasStoredSolidRefreshToken(sessionId: string): boolean {
  if (typeof window === 'undefined') return false
  for (const key of [
    `solidClientAuthn:secure:solidClientAuthenticationUser:${sessionId}`,
    `solidClientAuthenticationUser:${sessionId}`,
  ]) {
    const raw = window.localStorage.getItem(key)
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (typeof parsed.refreshToken === 'string' && parsed.refreshToken.length > 0) {
        return true
      }
    } catch {
      // ignore malformed storage entry
    }
  }
  return false
}

function shouldAttemptDesktopStoredSessionRestore(
  storedSolidSession: ReturnType<typeof getStoredSolidSession>,
): boolean {
  if (!storedSolidSession) return false
  if (hasStoredSolidRefreshToken(storedSolidSession.sessionId)) {
    return true
  }
  // Without a refresh token, Inrupt's restorePreviousSession=true relies on
  // an iframe redirect to stored redirectUrl. On Desktop, a loopback
  // redirectUrl is not listening and hangs until LOCAL_RESTORE_TIMEOUT_MS.
  return !storedSolidSession.redirectUrl || !isLocalAccessUrl(storedSolidSession.redirectUrl)
}

function normalizeWebId(webId: string): string {
  return webId.trim()
}

function resolveAccountContext(
  storedAccount: StoredAccount | null,
  providers: LoginProviderOption[],
): Pick<StoredAccount, 'issuerUrl' | 'issuerLabel' | 'storageProviderUrl' | 'storageProviderLabel'> {
  const pendingLoginAttempt = getPendingLoginAttempt()
  const pendingTransaction = getPendingLoginTransaction()
  const storedSolidSession = getStoredSolidSession()
  const issuerUrl =
    pendingTransaction?.accountIssuerUrl
    ?? pendingLoginAttempt?.accountIssuerUrl
    ?? pendingLoginAttempt?.issuerUrl
    ?? storedAccount?.issuerUrl
    ?? storedSolidSession?.issuerUrl
    ?? ''
  const storageProviderUrl =
    pendingTransaction?.storageProviderUrl
    ?? pendingLoginAttempt?.storageProviderUrl
    ?? storedAccount?.storageProviderUrl
    ?? issuerUrl

  return {
    issuerUrl,
    issuerLabel: pendingTransaction?.accountIssuerLabel
      ?? pendingLoginAttempt?.accountIssuerLabel
      ?? resolveIssuerLabel(issuerUrl, providers, storedAccount?.issuerLabel),
    storageProviderUrl,
    storageProviderLabel: pendingTransaction?.storageProviderLabel
      ?? pendingLoginAttempt?.storageProviderLabel
      ?? resolveStorageProviderLabel(storageProviderUrl, providers, storedAccount?.storageProviderLabel),
  }
}

function resolveIssuerLabel(
  issuerUrl: string,
  providers: LoginProviderOption[],
  fallback?: string,
): string | undefined {
  if (!issuerUrl) {
    return fallback
  }

  if (isLocalAccessUrl(issuerUrl)) {
    return 'Standalone'
  }

  const matched = resolveStoredAccountProvider(issuerUrl, providers)
  if (matched) {
    const source = resolveLoginProviderSource(matched)
    if (source === 'cloud') return 'Cloud'
    if (source === 'local') return 'Local'
    if (source === 'standalone') return 'Standalone'
    return matched.label
  }

  try {
    return new URL(issuerUrl).hostname
  } catch {
    return fallback
  }
}

function resolveStorageProviderLabel(
  storageProviderUrl: string,
  providers: LoginProviderOption[],
  fallback?: string,
): string | undefined {
  if (!storageProviderUrl) {
    return fallback
  }

  const matched = resolveStoredAccountProvider(storageProviderUrl, providers)
  if (matched) {
    const source = resolveLoginProviderSource(matched)
    if (source === 'cloud') return 'Cloud'
    if (source === 'local') return 'Local'
    if (source === 'standalone') return 'Standalone'
    return matched.label
  }

  if (fallback === 'Local') {
    return 'Local'
  }

  if (fallback === 'Standalone') {
    return 'Standalone'
  }

  if (isLocalAccessUrl(storageProviderUrl)) {
    return 'Standalone'
  }

  try {
    return new URL(storageProviderUrl).hostname
  } catch {
    return fallback
  }
}

function resolveProviderDisplayName(provider: LoginProviderOption | undefined, fallbackUrl: string): string {
  const source = resolveLoginProviderSource(provider)
  if (source === 'cloud') return 'Cloud'
  if (source === 'local') return 'Local'
  if (source === 'standalone') return 'Standalone'
  if (provider?.label) return provider.label

  try {
    return new URL(fallbackUrl).hostname
  } catch {
    return fallbackUrl
  }
}

function shouldUseStrictDiscoveryForRetry(
  transaction: LoginTransaction | null,
  attempt: ReturnType<typeof getPendingLoginAttempt>,
): boolean {
  if (transaction?.strictDiscovery === true || attempt?.strictDiscovery === true) {
    return true
  }

  if (transaction?.route === 'standalone') {
    return true
  }

  if (transaction?.route === 'local') {
    return false
  }

  return isStandaloneOrLoopbackPendingLoginAttempt(attempt)
}

function isStandaloneOrLoopbackPendingLoginAttempt(attempt: ReturnType<typeof getPendingLoginAttempt>): boolean {
  if (!attempt) {
    return false
  }

  const storageProviderLabel = attempt.storageProviderLabel?.trim().toLowerCase()
  if (storageProviderLabel === 'local') {
    return false
  }
  if (storageProviderLabel === 'standalone') {
    return true
  }

  const accountIssuerLabel = attempt.accountIssuerLabel?.trim().toLowerCase()
  if (accountIssuerLabel === 'standalone') {
    return true
  }

  return Boolean(
    attempt.storageProviderUrl && isLocalAccessUrl(attempt.storageProviderUrl),
  ) || Boolean(
    attempt.issuerUrl && isLocalAccessUrl(attempt.issuerUrl),
  )
}

function sameUrlOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin
  } catch {
    return false
  }
}

function normalizeRememberedUrl(url?: string | null): string | null {
  if (typeof url !== 'string') {
    return null
  }

  const trimmed = url.trim()
  return trimmed.length > 0 ? trimmed : null
}

function resolveConflictCheckPublicUrl(input: {
  storageProviderLabel?: string
  storageProviderUrl?: string
  localPublicUrl?: string | null
}): string | null {
  const urls = input.storageProviderLabel === 'Local'
    ? [input.localPublicUrl, input.storageProviderUrl && !isLocalAccessUrl(input.storageProviderUrl) ? input.storageProviderUrl : null]
    : [input.storageProviderUrl]

  for (const url of urls) {
    const normalized = normalizeRememberedUrl(url)
    if (!normalized) {
      continue
    }
    return normalized
  }
  return null
}

function shouldUseStrictStoragePath(input: {
  storageProviderLabel?: string
  storageProviderUrl?: string
  providers: LoginProviderOption[]
}): boolean {
  const matchedProvider = input.storageProviderUrl
    ? resolveStoredAccountProvider(input.storageProviderUrl, input.providers)
    : null
  if (matchedProvider && resolveLoginProviderSource(matchedProvider) === 'custom') {
    return false
  }

  const normalized = input.storageProviderLabel?.trim().toLowerCase()
  return normalized === 'cloud' || normalized === 'local' || normalized === 'standalone'
}

function resolveCanonicalLocalStorageProviderUrl(input: {
  storageProviderUrl?: string
  localPublicUrl?: string | null
}): string {
  const publicUrl = normalizeRememberedUrl(input.localPublicUrl)
  if (publicUrl) {
    return publicUrl
  }

  const storageProviderUrl = normalizeRememberedUrl(input.storageProviderUrl)
  if (storageProviderUrl && !isLocalAccessUrl(storageProviderUrl)) {
    return storageProviderUrl
  }

  return ''
}
