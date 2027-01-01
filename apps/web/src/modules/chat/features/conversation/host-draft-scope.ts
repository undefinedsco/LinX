import type { ChatDraftScope } from '../../draft-store'

export interface HostDraftIdentity {
  podBaseUrl: string | null
  deviceId: string | null
  harnessId: string | null
  nativeSessionId: string | null
  sessionKey: string
}

/** Only the old canonical catalog key can safely recover an unscoped host draft. */
export async function resolveHostDraftScope(legacy: ChatDraftScope, identity: HostDraftIdentity): Promise<{ scope: ChatDraftScope | null; legacyUnverified: boolean }> {
  const { podBaseUrl, deviceId, harnessId, nativeSessionId, sessionKey } = identity
  if (!podBaseUrl || !deviceId || !harnessId || !nativeSessionId || !sessionKey) return { scope: null, legacyUnverified: true }
  if ([deviceId, harnessId, nativeSessionId].every((value) => !value.includes(':')) && globalThis.crypto?.subtle) {
    const bytes = new TextEncoder().encode(`${deviceId}:${harnessId}:${nativeSessionId}`)
    const digest = await crypto.subtle.digest('SHA-256', bytes).catch(() => null)
    const hex = digest ? Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('') : ''
    /* A failed digest is never evidence that the old scope is safe. */
    const canonical = `hs_${hex.slice(0, 20)}`
    if (hex && legacy.threadId === canonical && sessionKey === canonical) return { scope: legacy, legacyUnverified: false }
  }
  return {
    scope: { ...legacy, accountScope: JSON.stringify(['host-draft-v2', legacy.accountScope, podBaseUrl, deviceId, harnessId, nativeSessionId, sessionKey]) },
    legacyUnverified: true,
  }
}
