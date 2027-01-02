import type { LoginState, StoredAccount, ProviderOption } from '@linx/stores/login'
import type { LocalSpaceKind, LocalOnboardingSnapshot, LocalOnboardingState } from '@/types/electron-api'
import type { StorageConflict } from './storage-reconciliation'

export type { LoginState, StoredAccount, ProviderOption }

export interface LocalPodRuntime {
  kind: 'local-pod'
  providerId?: string
  status: 'running' | 'starting' | 'stopped' | 'error' | 'missing'
  canStart: boolean
  canCreate: boolean
  onboarding?: {
    state: LocalOnboardingState
    spaceKind: LocalSpaceKind | null
    message: string | null
  }
}

export type LoginProviderSource = 'cloud' | 'custom' | 'local' | 'standalone'
export type LocalLoginProviderSource = Extract<LoginProviderSource, 'local' | 'standalone'>
export type LoginEndpointKind = 'cloud' | 'custom' | 'local'

export interface LoginEndpoint {
  kind: LoginEndpointKind
  url: string
  label: string
}

export interface LoginProviderOption extends ProviderOption {
  source: LoginProviderSource
  oidcProvider: LoginEndpoint
  storageProvider: LoginEndpoint
  runtime?: LocalPodRuntime
}

export interface LocalLoginStatus {
  active: boolean
  message: string | null
}

export interface AuthWindowStatus {
  open: boolean
  reason: 'opened' | 'completed' | 'dismissed'
  ready: boolean
}

export interface ConnectingProviderInfo {
  issuerLabel: string
  issuerUrl: string
  storageProviderLabel: string
  storageProviderUrl: string
}

export interface LoginModalProps {
  view: 'default' | 'local'
  state: LoginState
  error: string | null
  storedAccount: StoredAccount | null
  storageConflict: StorageConflict | null
  hasRestorableSession: boolean
  providers: LoginProviderOption[]
  localOnboarding: LocalOnboardingSnapshot | null
  localProviderSource: LocalLoginProviderSource
  onBackFromLocal: () => void
  onContinueLocalLogin: () => void
  onSaveLocalTunnelToken: (token: string) => Promise<void> | void
  onTestLocalConnectivity: () => Promise<void> | void
  onSwitchAccount: () => void
  onForgetRemembered?: () => void
  onContinueStoredAccount: () => void
  onConnect: (providerKey: string) => void
  onCancelConnecting: () => void
  /** 重新打开 the login window (waiting-for-window screen). */
  onReopenAuthWindow?: () => void
  onAddProvider: (url: string, label?: string) => void
  onRemoveProvider?: (url: string) => void
  onClearError: () => void
  onDismissStorageConflict: () => void
  onOpenCurrentSpacePodSetup: () => void
  localLoginStatus: LocalLoginStatus
  authWindowStatus: AuthWindowStatus
  connectingProvider: ConnectingProviderInfo | null
  preferredSpace: 'cloud' | 'local'
  onSelectSpace: (space: 'cloud' | 'local') => void
}
