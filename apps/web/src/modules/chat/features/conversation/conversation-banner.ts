export type ConversationBannerKind =
  | 'service-access'
  | 'matrix-authorization'
  | 'offline'
  | 'load-error'
  | 'host-session-continuation'
  | 'host-session-readonly'
  | 'reconnect'

export interface ConversationBannerState {
  serviceAccessRequired: boolean
  matrixAuthorizationRequired: boolean
  online: boolean
  loadError: boolean
  hostSessionContinuationError?: boolean
  hostSessionReadOnly?: boolean
  reconnectStatus: 'idle' | 'syncing' | 'error'
}

/** The banners share one slot; the one that needs the user's action wins. */
export function selectConversationBanner(state: ConversationBannerState): ConversationBannerKind | null {
  if (state.serviceAccessRequired) return 'service-access'
  if (state.matrixAuthorizationRequired) return 'matrix-authorization'
  if (!state.online) return 'offline'
  if (state.loadError) return 'load-error'
  if (state.hostSessionContinuationError) return 'host-session-continuation'
  if (state.hostSessionReadOnly) return 'host-session-readonly'
  if (state.reconnectStatus !== 'idle') return 'reconnect'
  return null
}
