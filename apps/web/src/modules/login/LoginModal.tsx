import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Loader2, X, AlertCircle, HardDrive, ArrowLeft, Link2, ShieldAlert } from 'lucide-react'
import {
  PodSignIn,
  type AppIdentity,
  type PodProviderOption,
  type PodSignInNotice,
  type StorageLocation,
} from '@undefineds.co/shared-ui'
import { isCapacitorNative } from '@/lib/pwa/capacitor-bridge'
import { detectMobilePlatform } from '@/lib/pwa/pwa-runtime'
import { isLocalAccessHostname } from '@/lib/local-access-url'
import { cn } from '@/lib/utils'
import type { LoginModalProps, LoginProviderOption } from './types'
import linxLogoUrl from '@/assets/linx-logo.png'
import { getProviderDisplayLabel } from './presentation'
import { resolveLoginProviderSource } from './provider-model'
import {
  CLOUD_REGION_OPTIONS,
  getCloudRegionOption,
  resolveCloudRegionFromUrl,
  resolveInitialCloudRegion,
  setRememberedCloudRegion,
} from './constants'
import { LoginCardShell } from './LoginCardShell'
import { formatLoginErrorForUser } from './error-messages'
import { LocalReachabilitySummary } from './LocalReachabilitySummary'

const LOCAL_PROVIDER_KEY = 'xpod-space://local'
const STANDALONE_PROVIDER_KEY = 'xpod-space://standalone'

const LINX_APP_IDENTITY: AppIdentity = {
  name: 'LinX',
  icon: (
    <span className="flex h-full w-full items-center justify-center overflow-hidden rounded-xl border border-border bg-muted p-0.5">
      <img
        src={linxLogoUrl}
        alt="LinX"
        className="h-full w-full scale-[1.24] object-cover"
      />
    </span>
  ),
}

export function LoginModal(props: LoginModalProps) {
  const { state, storageConflict, view } = props

  if (state === 'authenticated' && !storageConflict) return null

  return (
    <LoginCardShell cardSize="auto">
      {storageConflict ? (
        <StorageConflictView
          storedAccount={props.storedAccount}
          storageConflict={storageConflict}
          onDismiss={props.onDismissStorageConflict}
          onOpenCurrentSpacePodSetup={props.onOpenCurrentSpacePodSetup}
        />
      ) : state === 'restoring' ? (
        <RestoringView storedAccount={props.storedAccount} />
      ) : state === 'connecting' ? (
        <ConnectingView
          authWindowStatus={props.authWindowStatus}
          connectingProvider={props.connectingProvider}
          onCancel={props.onCancelConnecting}
          onReopen={props.onReopenAuthWindow}
        />
      ) : view === 'local' ? (
        <LocalOnboardingView
          localOnboarding={props.localOnboarding}
          localProviderSource={props.localProviderSource}
          error={props.error}
          onBack={props.onBackFromLocal}
          onContinue={props.onContinueLocalLogin}
          onSwitchAccount={props.onSwitchAccount}
          onTestConnectivity={props.onTestLocalConnectivity}
          onClearError={props.onClearError}
        />
      ) : props.storedAccount ? (
        <AccountView
          storedAccount={props.storedAccount}
          busy={props.localLoginStatus.active}
          onContinueStoredAccount={props.onContinueStoredAccount}
          onSwitchAccount={props.onSwitchAccount}
          onForgetRemembered={props.onForgetRemembered}
          error={props.error}
        />
      ) : (
        <ProviderSelectionView
          providers={props.providers}
          error={props.error}
          localLoginStatus={props.localLoginStatus}
          onSelectSpace={props.onSelectSpace}
          onConnect={props.onConnect}
          onAddProvider={props.onAddProvider}
          onRemoveProvider={props.onRemoveProvider}
          onClearError={props.onClearError}
        />
      )}
    </LoginCardShell>
  )
}

function StorageConflictView({
  storedAccount,
  storageConflict,
  onDismiss,
  onOpenCurrentSpacePodSetup,
}: {
  storedAccount: LoginModalProps['storedAccount']
  storageConflict: NonNullable<LoginModalProps['storageConflict']>
  onDismiss: () => void
  onOpenCurrentSpacePodSetup: () => void
}) {
  const accountName = storedAccount?.displayName || 'LinX 用户'
  const canCreateHere = Boolean(storageConflict.setupUrl ?? storageConflict.managementUrl)
  const isCreatePodSetup = storageConflict.setupKind === 'create-pod'

  return (
    <div className="flex h-full flex-1 flex-col">
      <div className="flex shrink-0 flex-col items-center justify-center gap-3 px-6 pb-4 pt-8 text-center min-[400px]:px-8">
        <AccountAvatar
          name={accountName}
          avatarUrl={storedAccount?.avatarUrl}
          size="lg"
          spaceMarker={resolveStoredAccountSpaceMarker(storedAccount)}
        />
        <p className="text-[17px] font-semibold text-foreground">
          {isCreatePodSetup ? `${accountName} 在这里还没有空间` : '这个账号的数据在另一个空间'}
        </p>
        <p className="max-w-[19rem] text-sm leading-6 text-muted-foreground">
          {isCreatePodSetup
            ? '创建后，LinX 会把你的聊天、文件和卡片保存在这里。'
            : '要去那里，还是在这里新建一个？'}
        </p>
      </div>

      <div className="mx-6 min-[400px]:mx-8">
        <Details>
          <div className="space-y-3 rounded-lg border border-border/60 bg-muted/25 p-4">
            <StorageDetail label="当前空间应写入" value={storageConflict.expectedStorageUrl} />
            <StorageDetail label="账号当前绑定" value={storageConflict.actualStorageUrl ?? '未绑定'} />
          </div>
        </Details>
      </div>

      <div className="mt-auto space-y-2 px-6 pb-7 pt-5 min-[400px]:px-8 min-[400px]:pb-8">
        {canCreateHere ? (
          <button
            type="button"
            data-pod-sign-in-primary="true"
            onClick={onOpenCurrentSpacePodSetup}
            className="h-9 [@media(pointer:coarse)]:h-11 w-full cursor-pointer rounded-lg bg-primary text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            在这里创建
          </button>
        ) : null}
        <button
          type="button"
          data-pod-sign-in-primary={canCreateHere ? undefined : 'true'}
          onClick={onDismiss}
          className={canCreateHere
            ? 'h-9 [@media(pointer:coarse)]:h-11 w-full cursor-pointer rounded-lg text-sm font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground'
            : 'h-9 [@media(pointer:coarse)]:h-11 w-full cursor-pointer rounded-lg bg-primary text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90'}
        >
          换个空间
        </button>
      </div>
    </div>
  )
}

// ── RestoringView ─────────────────────────────────────────────────────

function RestoringView({ storedAccount }: Pick<LoginModalProps, 'storedAccount'>) {
  const identity = storedAccount
    ? {
        displayName: storedAccount.displayName,
        avatarUrl: resolveAccountAvatarUrl(storedAccount.avatarUrl),
        storage: resolvePodStorageLocation(storedAccount),
      }
    : undefined

  return (
    <PodSignIn
      app={LINX_APP_IDENTITY}
      state={{ kind: 'restoring', identity }}
      copy={{ restoring: '正在回到上次的位置…' }}
      onPrimary={() => undefined}
    />
  )
}

// ── AccountView (remembered / expired via shared-ui PodSignIn) ───────

function AccountView({
  storedAccount,
  busy,
  onContinueStoredAccount,
  onSwitchAccount,
  onForgetRemembered,
  error,
}: {
  storedAccount: NonNullable<LoginModalProps['storedAccount']>
  busy: boolean
  onContinueStoredAccount: () => void
  onSwitchAccount: () => void
  onForgetRemembered?: () => void
  error: string | null
}) {
  const formattedError = error
    ? formatLoginErrorForUser(error, '操作失败，请返回上一步后重试。')
    : null
  const isSessionExpired = formattedError === '登录状态已失效。请重新登录。'
  const storage = resolvePodStorageLocation(storedAccount)

  const notice: PodSignInNotice | undefined = !isSessionExpired && formattedError
    ? { tone: 'warning', text: formattedError }
    : undefined

  const brand = (
    <div className="flex items-center justify-between gap-2">
      <div className="flex h-6 items-center gap-2 text-[13px] text-muted-foreground">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted p-0.5">
          <img src={linxLogoUrl} alt="LinX" className="h-full w-full scale-[1.24] object-cover" />
        </span>
        <span className="truncate">LinX</span>
      </div>
      {isSessionExpired ? (
        <span className="inline-flex items-center gap-1 rounded-full border border-primary/20 bg-primary/5 px-2.5 py-0.5 text-[11px] font-medium text-primary">
          <ShieldAlert className="h-3 w-3" aria-hidden="true" />
          登录已过期
        </span>
      ) : (
        <span className="text-xs text-muted-foreground">{storage.label}</span>
      )}
    </div>
  )

  return (
    <PodSignIn
      app={LINX_APP_IDENTITY}
      brand={brand}
      state={{
        kind: isSessionExpired ? 'expired' : 'remembered',
        identity: {
          displayName: storedAccount.displayName,
          avatarUrl: resolveAccountAvatarUrl(storedAccount.avatarUrl),
          storage,
        },
        busy,
      }}
      notice={notice}
      copy={{
        enterApp: '进入',
        reauthenticate: '重新登录',
        useAnother: '换个账号',
        forgetAccount: '忘记',
        expiredLine: '没发出的草稿还在这台电脑，重新登录后继续。',
      }}
      onPrimary={onContinueStoredAccount}
      onUseAnother={onSwitchAccount}
      onForgetRemembered={onForgetRemembered}
    />
  )
}

// ── ProviderSelectionView (choose-service via v13 PodSignIn dropdown) ─

function ProviderSelectionView({
  providers,
  error,
  localLoginStatus,
  onSelectSpace,
  onConnect,
  onAddProvider,
  onRemoveProvider,
  onClearError,
}: {
  providers: LoginProviderOption[]
  error: string | null
  localLoginStatus: LoginModalProps['localLoginStatus']
  onSelectSpace: (space: 'cloud' | 'local') => void
  onConnect: (providerKey: string) => void
  onAddProvider: (url: string, label?: string) => void
  onRemoveProvider?: (url: string) => void
  onClearError: () => void
}) {
  const isRemoteOnlyClient = isCapacitorNative() || detectMobilePlatform() !== 'desktop'
  const appIsHttps = typeof window !== 'undefined' ? window.location.protocol === 'https:' : true

  const cloudProvider = providers.find((provider) => resolveLoginProviderSource(provider) === 'cloud')
  const localProvider = providers.find((provider) => resolveLoginProviderSource(provider) === 'local')
  const standaloneProvider = providers.find((provider) => resolveLoginProviderSource(provider) === 'standalone')
  const customProviders = providers.filter((provider) => resolveLoginProviderSource(provider) === 'custom')

  const defaultCloudRegion = resolveCloudRegionFromUrl(cloudProvider?.url)
  const supportsCloudRegionSwitch = Boolean(cloudProvider && defaultCloudRegion !== null)

  const [addedProviders, setAddedProviders] = useState<PodProviderOption[]>([])
  const [removedUrls, setRemovedUrls] = useState<string[]>([])

  const { dropdownProviders, connectHandlers } = useMemo(() => {
    const list: PodProviderOption[] = []
    const handlers = new Map<string, () => void>()
    const seen = new Set<string>()

    const pushOption = (option: PodProviderOption, handler: () => void) => {
      if (seen.has(option.url)) return
      seen.add(option.url)
      list.push(option)
      handlers.set(option.url, handler)
    }

    if (cloudProvider) {
      if (supportsCloudRegionSwitch) {
        const normalizedDefaultUrl = cloudProvider.url.replace(/\/+$/, '').toLowerCase()
        for (const region of CLOUD_REGION_OPTIONS) {
          pushOption(
            {
              url: region.issuerUrl,
              label: `${region.label}（${region.hostLabel}）`,
              builtin: true,
            },
            () => {
              setRememberedCloudRegion(region.id)
              onSelectSpace('cloud')
              onConnect(region.issuerUrl === normalizedDefaultUrl ? cloudProvider.id : region.issuerUrl)
            },
          )
        }
      } else {
        pushOption(
          {
            url: cloudProvider.url,
            label: '云端空间',
            builtin: true,
          },
          () => {
            onSelectSpace('cloud')
            onConnect(cloudProvider.id)
          },
        )
      }
    }

    if (!isRemoteOnlyClient && localProvider) {
      pushOption(
        {
          url: LOCAL_PROVIDER_KEY,
          label: '本机空间（数据保存在这台电脑）',
          builtin: true,
        },
        () => {
          onSelectSpace('local')
          onConnect(localProvider.id)
        },
      )
    }

    if (!isRemoteOnlyClient && standaloneProvider) {
      pushOption(
        {
          url: STANDALONE_PROVIDER_KEY,
          label: '独立空间（仅本机账号与数据）',
          builtin: true,
        },
        () => {
          onConnect(standaloneProvider.id)
        },
      )
    }

    for (const custom of customProviders) {
      const normalizedUrl = custom.url.replace(/\/+$/, '')
      if (removedUrls.includes(normalizedUrl)) continue
      pushOption(
        {
          url: normalizedUrl,
          label: getProviderDisplayLabel(custom),
          builtin: false,
        },
        () => {
          onConnect(custom.id)
        },
      )
    }

    for (const added of addedProviders) {
      if (removedUrls.includes(added.url)) continue
      pushOption(added, () => {
        onConnect(added.url)
      })
    }

    return { dropdownProviders: list, connectHandlers: handlers }
  }, [
    addedProviders,
    cloudProvider,
    customProviders,
    isRemoteOnlyClient,
    localProvider,
    onConnect,
    onSelectSpace,
    removedUrls,
    standaloneProvider,
    supportsCloudRegionSwitch,
  ])

  const defaultSelectedUrl = useMemo(() => {
    if (cloudProvider && supportsCloudRegionSwitch) {
      const initialRegion = resolveInitialCloudRegion(cloudProvider.url)
      return getCloudRegionOption(initialRegion).issuerUrl
    }
    return cloudProvider?.url ?? dropdownProviders[0]?.url ?? ''
  }, [cloudProvider, dropdownProviders, supportsCloudRegionSwitch])

  const [selectedUrl, setSelectedUrl] = useState<string>(defaultSelectedUrl)

  const activeSelectedUrl = connectHandlers.has(selectedUrl)
    ? selectedUrl
    : defaultSelectedUrl

  const formattedError = error
    ? formatLoginErrorForUser(error, '操作失败，请返回上一步后重试。')
    : null

  const notice: PodSignInNotice | undefined = localLoginStatus.active
    ? { tone: 'neutral', text: '正在启动本机空间…' }
    : formattedError
      ? { tone: 'warning', text: formattedError }
      : undefined

  const handleSelectProvider = (url: string) => {
    setSelectedUrl(url)
    const region = resolveCloudRegionFromUrl(url)
    if (region) {
      setRememberedCloudRegion(region)
    }
    if (error) {
      onClearError()
    }
  }

  const handleAddProvider = (url: string) => {
    const normalized = url.replace(/\/+$/, '')
    let parsed: URL
    try {
      parsed = new URL(normalized)
    } catch {
      return { ok: false as const, error: '请输入合法的 URL（如 https://pod.example.com）' }
    }
    if (
      !parsed.hostname
      || ((parsed.hostname === 'http' || parsed.hostname === 'https') && !parsed.port && parsed.pathname === '/')
    ) {
      return { ok: false as const, error: '请输入合法的 URL（如 https://pod.example.com）' }
    }
    const hostLabel = parsed.host
    onAddProvider(normalized)
    setRemovedUrls((current) => current.filter((item) => item !== normalized))
    setAddedProviders((current) => (
      current.some((item) => item.url === normalized)
        ? current
        : [...current, { url: normalized, label: hostLabel, builtin: false }]
    ))
    setSelectedUrl(normalized)
    return { ok: true as const }
  }

  const handleRemoveProvider = (url: string) => {
    const normalized = url.replace(/\/+$/, '')
    setAddedProviders((current) => current.filter((item) => item.url !== normalized))
    setRemovedUrls((current) => (current.includes(normalized) ? current : [...current, normalized]))
    onRemoveProvider?.(normalized)
    if (selectedUrl === normalized) {
      setSelectedUrl(defaultSelectedUrl)
    }
  }

  const handlePrimary = () => {
    const handler = connectHandlers.get(activeSelectedUrl)
    if (handler) {
      handler()
      return
    }
    if (activeSelectedUrl) {
      onConnect(activeSelectedUrl)
    }
  }

  return (
    <PodSignIn
      app={LINX_APP_IDENTITY}
      state={{ kind: 'choose-service', busy: localLoginStatus.active }}
      notice={notice}
      providers={dropdownProviders}
      selectedProviderUrl={activeSelectedUrl}
      appIsHttps={appIsHttps}
      copy={{
        signInTitle: '登录 {service}',
        podProviderLabel: '选择空间服务',
        podProviderAddPlaceholder: '输入其他 Pod 空间地址…',
        podProviderAdd: '添加',
        customSubmit: '继续',
      }}
      onPrimary={handlePrimary}
      onSelectProvider={handleSelectProvider}
      onAddProvider={handleAddProvider}
      onRemoveProvider={handleRemoveProvider}
    />
  )
}

// ── ConnectingView ────────────────────────────────────────────────────

function ConnectingView({
  authWindowStatus,
  connectingProvider,
  onCancel,
  onReopen,
}: {
  authWindowStatus: LoginModalProps['authWindowStatus']
  connectingProvider: LoginModalProps['connectingProvider']
  onCancel: () => void
  onReopen?: () => void
}) {
  let title = '正在连接'
  let detail = connectingProvider
    ? '正在打开登录页'
    : '请稍候...'

  if (authWindowStatus.open) {
    title = '请在登录窗口完成'
    detail = '完成后会自动回到这里。窗口没看到，可以再打开一次。'
  } else if (authWindowStatus.reason === 'completed') {
    title = '正在验证身份'
    detail = connectingProvider?.storageProviderLabel ? '正在进入所选空间' : detail
  }

  return (
    <div className="flex h-full flex-1 flex-col">
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-8 text-center min-[400px]:px-8">
        <Loader2 className="mb-4 h-8 w-8 animate-spin text-primary" aria-hidden="true" />
        <p className="text-[17px] font-semibold text-foreground">{title}</p>
        <p className="mt-1.5 text-sm text-muted-foreground">{detail}</p>
        {connectingProvider ? (
          <div className="mt-5 w-full max-w-[18rem] rounded-lg border border-border/60 bg-muted/30 px-3.5 py-2.5">
            <p className="truncate text-xs font-medium text-foreground">
              {formatProviderLabelForUser(connectingProvider.storageProviderLabel)}
            </p>
            <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
              {formatProviderHost(connectingProvider.storageProviderUrl)}
            </p>
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 gap-2 px-6 pb-7 min-[400px]:px-8 min-[400px]:pb-8">
        <button
          type="button"
          onClick={onCancel}
          className="h-9 [@media(pointer:coarse)]:h-11 flex-1 cursor-pointer rounded-lg text-sm font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
        >
          取消
        </button>
        {authWindowStatus.open && onReopen ? (
          <button
            type="button"
            data-pod-sign-in-primary="true"
            onClick={onReopen}
            className="h-9 [@media(pointer:coarse)]:h-11 flex-1 cursor-pointer rounded-lg border border-border/60 text-sm font-medium text-foreground transition-colors hover:bg-muted/40"
          >
            重新打开
          </button>
        ) : null}
      </div>
    </div>
  )
}

// ── LocalOnboardingView ──────────────────────────────────────────────

function LocalOnboardingView({
  localOnboarding,
  localProviderSource,
  error,
  onBack,
  onContinue,
  onSwitchAccount,
  onTestConnectivity,
  onClearError,
}: {
  localOnboarding: LoginModalProps['localOnboarding']
  localProviderSource: LoginModalProps['localProviderSource']
  error: string | null
  onBack: () => void
  onContinue: () => void
  onSwitchAccount: () => void
  onTestConnectivity: () => Promise<void> | void
  onClearError: () => void
}) {
  const snapshot = localOnboarding
  const autoProbeKeyRef = useRef<string | null>(null)
  const isStandalone = localProviderSource === 'standalone'
  const productLabel = isStandalone ? '独立空间' : '本机空间'
  const onboardingState = snapshot?.state ?? 'idle'
  const isReady = onboardingState === 'ready'
  const connectivity = !isStandalone ? snapshot?.connectivity : null
  const isLocalNetworkBlocked = Boolean(
    isReady
    && connectivity
    && (connectivity.status === 'failed' || connectivity.status === 'mismatch'),
  )
  const isPendingStart = onboardingState === 'space_required' || onboardingState === 'idle'
  const isRepair = onboardingState === 'repair_required'
  const isError = onboardingState === 'error'
  const isStarting = onboardingState === 'starting' || onboardingState === 'checking'
  const progressDetail = getLocalPreparationDetail(onboardingState, snapshot?.progress?.phase)
  const localUrl = snapshot?.localUrl ?? snapshot?.baseUrl ?? null

  useEffect(() => {
    if (!isReady || isStandalone || !snapshot) {
      return
    }

    if (connectivity && connectivity.status !== 'unknown') {
      return
    }

    const probeKey = [
      snapshot.spaceKind ?? '',
      snapshot.localUrl ?? '',
      snapshot.publicUrl ?? '',
    ].join('|')
    if (autoProbeKeyRef.current === probeKey) {
      return
    }

    autoProbeKeyRef.current = probeKey
    void Promise.resolve(onTestConnectivity()).catch(() => undefined)
  }, [
    connectivity,
    isReady,
    isStandalone,
    onTestConnectivity,
    snapshot,
    snapshot?.localUrl,
    snapshot?.publicUrl,
    snapshot?.spaceKind,
  ])

  return (
    <div className="flex h-full flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-6 pb-3 pt-6 min-[400px]:px-8">
        <button
          type="button"
          onClick={onBack}
          className="-ml-2 inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          aria-label="返回空间选择"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          返回
        </button>
        <h2 className="text-[17px] font-semibold text-foreground">{productLabel}</h2>
      </div>

      <ErrorBanner error={error} onClearError={onClearError} />

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-2 min-[400px]:px-8">
        <div className="flex min-h-full flex-col justify-center gap-4">
          {(isPendingStart || isStarting) ? (
            <div className="flex flex-col items-center gap-3 text-center">
              <Loader2 className="h-6 w-6 animate-spin text-primary" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">正在准备{productLabel}</p>
              <p className="max-w-[18rem] text-xs leading-5 text-muted-foreground">{progressDetail}</p>
              {isStarting ? <PreparationProgress progress={snapshot?.progress} /> : null}
            </div>
          ) : null}

          {isReady ? (
            <div className="flex flex-col gap-3">
              <p className="text-center text-sm font-medium text-foreground">
                {isLocalNetworkBlocked ? '本机空间入口异常' : `${productLabel} 已准备好`}
              </p>
              {isLocalNetworkBlocked ? (
                <p className="text-center text-xs leading-relaxed text-muted-foreground">
                  {formatLocalStatusMessageForUser(
                    connectivity?.message,
                    '本机入口不可达。请确认本机空间已启动后重试。',
                  )}
                </p>
              ) : null}
              {isStandalone ? (
                <RouteInfoCard title="本机入口" value={localUrl} />
              ) : null}
              {!isStandalone ? (
                <LocalReachabilitySummary connectivity={connectivity} assumeLocalReachable />
              ) : null}
              <button
                type="button"
                data-pod-sign-in-primary="true"
                onClick={onContinue}
                className="h-9 [@media(pointer:coarse)]:h-11 w-full cursor-pointer rounded-lg bg-primary text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
              >
                {isLocalNetworkBlocked ? '重新检测' : '继续登录'}
              </button>
            </div>
          ) : null}

          {(isRepair || isError) ? (
            <LocalUnavailableRecovery
              canOpenSettings={Boolean(snapshot?.canOpenSettings)}
              canRetry={Boolean(snapshot?.canRetry)}
              onRetry={onContinue}
              onOpenSettings={() => {
                const desktopApi = typeof window !== 'undefined' ? window.xpodDesktop : undefined
                desktopApi?.app?.openConfigWindow?.()
              }}
              onSwitchAccount={onSwitchAccount}
            />
          ) : null}
        </div>
      </div>

      <div className="shrink-0 px-6 pb-7 min-[400px]:px-8 min-[400px]:pb-8" />
    </div>
  )
}

function RouteInfoCard({
  title,
  value,
  action,
}: {
  title: string
  value: string | null
  action?: ReactNode
}) {
  return (
    <div className="rounded-lg border border-border/60 bg-muted/25 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-medium tracking-wide text-muted-foreground/70">{title}</p>
        {action}
      </div>
      <p className="mt-2 break-all font-mono text-[11px] leading-5 text-foreground">
        {value ?? '正在获取入口'}
      </p>
    </div>
  )
}

function LocalUnavailableRecovery({
  canRetry,
  canOpenSettings,
  onRetry,
  onOpenSettings,
  onSwitchAccount,
}: {
  canRetry: boolean
  canOpenSettings: boolean
  onRetry: () => void
  onOpenSettings: () => void
  onSwitchAccount: () => void
}) {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <AlertCircle className="h-6 w-6 text-destructive" aria-hidden="true" />
      <div className="space-y-2">
        <p className="text-sm font-medium text-foreground">本机空间没有启动</p>
        <p className="max-w-[18rem] text-xs leading-5 text-muted-foreground">
          先重新检查；还不行就重启 LinX，它会自己修复。不会自动换成云端空间。
        </p>
      </div>
      <div className="w-full space-y-2">
        <button
          type="button"
          data-pod-sign-in-primary="true"
          onClick={onRetry}
          disabled={!canRetry}
          className="h-9 [@media(pointer:coarse)]:h-11 w-full cursor-pointer rounded-lg bg-primary text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          重新检查
        </button>
        <Details>
          <div className="flex flex-col items-center gap-1">
            <button
              type="button"
              onClick={onOpenSettings}
              disabled={!canOpenSettings}
              className="h-8 cursor-pointer rounded-md px-3 text-xs text-foreground hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              打开本机服务设置
            </button>
            <button
              type="button"
              onClick={onSwitchAccount}
              className="h-8 cursor-pointer rounded-md px-3 text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            >
              换个空间
            </button>
          </div>
        </Details>
      </div>
    </div>
  )
}

/** 技术细节收进“详情”，默认收起。 */
function Details({ children }: { children: ReactNode }) {
  return (
    <details className="group w-full text-center">
      <summary className="inline-flex h-7 cursor-pointer list-none items-center justify-center rounded-md px-2 text-xs text-muted-foreground hover:text-foreground">
        详情
      </summary>
      <div className="mt-1 text-left">{children}</div>
    </details>
  )
}

// ── Shared helpers & secondary avatar ─────────────────────────────────

function AccountAvatar({
  name,
  avatarUrl,
  size = 'md',
  spaceMarker = null,
}: {
  name: string
  avatarUrl?: string
  size?: 'md' | 'lg'
  spaceMarker?: SpaceMarkerKind | null
}) {
  const [productLogoFailed, setProductLogoFailed] = useState(false)
  const dim = size === 'lg' ? 'w-16 h-16' : 'w-11 h-11'
  const textSize = size === 'lg' ? 'text-2xl' : 'text-sm'
  const radius = 'rounded-xl'
  const effectiveAvatarUrl = resolveAccountAvatarUrl(avatarUrl)
  const isProductLogo = isLinxLogoUrl(effectiveAvatarUrl)
  const productLogoInnerScale = 'scale-[1.24]'
  const marker = spaceMarker ? <SpaceMarker kind={spaceMarker} size={size} /> : null

  if (effectiveAvatarUrl) {
    return (
      <div
        className={cn(
          dim,
          radius,
          'relative overflow-hidden shadow-sm',
          isProductLogo && 'border border-border bg-muted p-0.5',
        )}
      >
        <img
          src={effectiveAvatarUrl}
          alt=""
          className={cn('h-full w-full object-cover', isProductLogo && productLogoInnerScale)}
        />
        {marker}
      </div>
    )
  }

  if (!productLogoFailed) {
    return (
      <div className={cn(dim, radius, 'relative overflow-hidden border border-border bg-muted p-0.5')}>
        <img
          src={linxLogoUrl}
          alt="LinX"
          className={cn('h-full w-full object-cover', productLogoInnerScale)}
          onError={() => setProductLogoFailed(true)}
        />
        {marker}
      </div>
    )
  }

  return (
    <div className={cn(dim, radius, 'relative flex items-center justify-center bg-primary/10 shadow-sm')}>
      <span className={cn(textSize, 'font-semibold text-primary')}>
        {name.charAt(0).toUpperCase()}
      </span>
      {marker}
    </div>
  )
}

type SpaceMarkerKind = 'local' | 'standalone'

function SpaceMarker({ kind, size }: { kind: SpaceMarkerKind; size: 'md' | 'lg' }) {
  const isStandalone = kind === 'standalone'
  const Icon = isStandalone ? HardDrive : Link2

  return (
    <span
      data-account-space-marker={kind}
      data-account-local-marker={kind === 'local' ? true : undefined}
      data-account-standalone-marker={kind === 'standalone' ? true : undefined}
      className={cn(
        'absolute flex items-center justify-center border border-white/80 text-white shadow-sm dark:border-zinc-900/80',
        isStandalone ? 'bg-emerald-500' : 'bg-sky-500',
        size === 'lg' ? 'bottom-1 right-1 h-5 w-5 rounded-[7px]' : 'bottom-0.5 right-0.5 h-4 w-4 rounded-[6px]',
      )}
    >
      <Icon className={size === 'lg' ? 'h-3 w-3' : 'h-2.5 w-2.5'} aria-hidden="true" />
    </span>
  )
}

function PreparationProgress({ progress }: { progress: NonNullable<LoginModalProps['localOnboarding']>['progress'] }) {
  if (!progress) return null
  const downloading = progress.phase === 'install-bun' || progress.phase === 'install-npm'
  const percent = parsePreparationPercent(progress)
  return (
    <div className="flex w-full max-w-[18rem] flex-col gap-1.5">
      <div
        role="progressbar"
        aria-label={downloading ? '下载组件' : '准备进度'}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        className="h-1 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn('h-full rounded-full bg-primary', percent === null && 'w-1/3 animate-pulse')}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
      {downloading ? (
        <p className="text-[11px] text-muted-foreground">
          下载组件{percent === null ? '' : ` ${percent}%`} · 只在第一次需要。准备好会自动继续登录。
        </p>
      ) : null}
    </div>
  )
}

export function parsePreparationPercent(progress: { label?: string | null; detail?: string | null }): number | null {
  const match = /(\d{1,3})\s*%/.exec(`${progress.detail ?? ''} ${progress.label ?? ''}`)
  if (!match) return null
  const value = Number(match[1])
  return value >= 0 && value <= 100 ? value : null
}

function getLocalPreparationDetail(
  state: NonNullable<LoginModalProps['localOnboarding']>['state'],
  progressPhase: string | undefined,
): string {
  if (state === 'checking') return '正在验证本机空间'
  if (progressPhase === 'register-cloud') return '正在准备登录授权'
  return '正在启动本机服务'
}

function formatLocalStatusMessageForUser(value: string | null | undefined, fallback: string): string {
  return formatLoginErrorForUser(value, fallback)
}

function formatProviderLabelForUser(value: string | undefined): string {
  if (value === 'Cloud') return '云端空间'
  if (value === 'Local') return '本机空间'
  if (value === 'Standalone') return '独立空间'
  return value ?? '所选空间'
}

function ErrorBanner({ error, onClearError }: { error: string | null; onClearError: () => void }) {
  if (!error) return null
  const message = formatLoginErrorForUser(error, '操作失败，请返回上一步后重试。')

  return (
    <div className="mx-6 mb-3 flex shrink-0 items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2 min-[400px]:mx-8">
      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" aria-hidden="true" />
      <p className="flex-1 text-xs leading-relaxed text-destructive">{message}</p>
      <button
        type="button"
        onClick={onClearError}
        className="shrink-0 cursor-pointer text-destructive/60 hover:text-destructive"
        aria-label="关闭错误提示"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  )
}

function resolvePodStorageLocation(
  account: NonNullable<LoginModalProps['storedAccount']>,
): StorageLocation {
  const marker = resolveStoredAccountSpaceMarker(account)
  const label = getRememberedAccountBindingLabel(account)
  return {
    kind: marker === 'local' || marker === 'standalone' ? 'edge' : 'cloud',
    label,
  }
}

function resolveStoredAccountSpaceMarker(account: LoginModalProps['storedAccount']): SpaceMarkerKind | null {
  if (!account) return null

  if (account.storageProviderLabel === 'Standalone' || account.issuerLabel === 'Standalone') {
    return 'standalone'
  }
  if (account.storageProviderLabel === 'Local') {
    return 'local'
  }
  if (account.issuerLabel === 'Local') {
    return 'standalone'
  }
  if (
    isStandaloneAccountUrl(account.storageProviderUrl)
    || isStandaloneAccountUrl(account.issuerUrl)
    || isStandaloneAccountUrl(account.webId)
  ) {
    return 'standalone'
  }
  return isManagedLocalAccountUrl(account.storageProviderUrl)
    || isManagedLocalAccountUrl(account.issuerUrl)
    || isManagedLocalAccountUrl(account.webId)
    ? 'local'
    : null
}

function getRememberedAccountBindingLabel(account: NonNullable<LoginModalProps['storedAccount']>): string {
  const issuer = resolveRememberedIssuerLabel(account)
  const marker = resolveStoredAccountSpaceMarker(account)

  if (marker === 'local') return issuer === '本机空间' ? issuer : `${issuer} · 本机空间`
  if (marker === 'standalone') return issuer === '独立空间' ? issuer : `${issuer} · 独立空间`

  const storageLabel = account.storageProviderLabel?.toLowerCase()
  const storageUrl = account.storageProviderUrl ?? ''
  if (storageLabel === 'cloud' || /undefineds\.co/i.test(storageUrl)) {
    return issuer === '云端' ? '云端空间' : `${issuer} · 云端空间`
  }

  return account.storageProviderLabel ? `${issuer} · ${localizeAccountLabel(account.storageProviderLabel)}` : issuer
}

function resolveRememberedIssuerLabel(account: NonNullable<LoginModalProps['storedAccount']>): string {
  if (account.issuerLabel?.toLowerCase().includes('undefineds') || account.issuerUrl?.includes('id.undefineds.co')) {
    return 'undefineds'
  }
  return localizeAccountLabel(account.issuerLabel) || '账号'
}

/** Stored labels are English keys (`Standalone`, `Local`, `Cloud`); the card shows Chinese only. */
function localizeAccountLabel(label?: string): string | undefined {
  switch (label?.trim().toLowerCase()) {
    case 'standalone': return '独立空间'
    case 'local': return '本机空间'
    case 'cloud': return '云端'
    default: return label
  }
}

function isStandaloneAccountUrl(url?: string): boolean {
  if (!url) return false
  try {
    return isLocalAccessHostname(new URL(url).hostname)
  } catch {
    return false
  }
}

function isManagedLocalAccountUrl(url?: string): boolean {
  if (!url) return false
  try {
    const hostname = new URL(url).hostname
    return hostname.endsWith('.undefineds.co') && hostname.startsWith('node-')
  } catch {
    return false
  }
}

function resolveAccountAvatarUrl(avatarUrl?: string): string | undefined {
  if (!avatarUrl) return linxLogoUrl
  if (isLinxLogoUrl(avatarUrl)) return linxLogoUrl
  return avatarUrl
}

function isLinxLogoUrl(url?: string): boolean {
  if (!url) return false
  return (
    url.includes('linx-logo')
    || url.includes('/src/assets/')
    || url.includes('/assets/linx-logo')
  )
}

function formatProviderHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function StorageDetail({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[11px] font-medium tracking-wide text-muted-foreground/70">
        {label}
      </p>
      <div className="break-all rounded-lg border border-border/50 bg-background/70 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
        {value}
      </div>
    </div>
  )
}
