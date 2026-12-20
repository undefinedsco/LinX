export type CloudRegionId = 'cn' | 'co'

export interface CloudRegionOption {
  id: CloudRegionId
  label: string
  shortLabel: string
  issuerUrl: string
  hostLabel: string
}

export const CLOUD_REGION_STORAGE_KEY = 'linx-cloud-region'

export const CLOUD_REGION_OPTIONS: readonly CloudRegionOption[] = [
  {
    id: 'cn',
    label: '中国区',
    shortLabel: '中国区 · .cn',
    issuerUrl: 'https://id.undefineds.cn',
    hostLabel: 'id.undefineds.cn',
  },
  {
    id: 'co',
    label: '国际区',
    shortLabel: '国际区 · .co',
    issuerUrl: 'https://id.undefineds.co',
    hostLabel: 'id.undefineds.co',
  },
] as const

const CHINA_CLOUD_IDENTITY_URL = 'https://id.undefineds.cn'
const DEFAULT_CLOUD_IDENTITY_URL = 'https://id.undefineds.co'
const GUANGZHOU_WEB_HOST = 'undefineds-gz.sealosgzg.site'
const GUANGZHOU_CLOUD_IDENTITY_URL = 'https://undefineds-gz-id.sealosgzg.site'

const CHINA_TIME_ZONES = new Set([
  'Asia/Shanghai',
  'Asia/Chongqing',
  'Asia/Chungking',
  'Asia/Harbin',
  'Asia/Urumqi',
  'PRC',
])

function isChinaHost(hostname: string): boolean {
  return hostname === 'undefineds.cn' || hostname.endsWith('.undefineds.cn')
}

function isInternationalHost(hostname: string): boolean {
  return hostname === 'undefineds.co' || hostname.endsWith('.undefineds.co')
}

export function isKnownRegionalCloudHost(hostname?: string): boolean {
  const current = (hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')).toLowerCase()
  return current === GUANGZHOU_WEB_HOST || isChinaHost(current) || isInternationalHost(current)
}

function detectSystemTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  } catch {
    return ''
  }
}

/**
 * Resolve the account authority for the current deployment.
 *
 * One static Web bundle serves multiple regions, so hostname-based regional
 * routing binds `*.undefineds.cn` to `https://id.undefineds.cn`,
 * `*.undefineds.co` to `https://id.undefineds.co`, and the Guangzhou Sealos
 * test host to its dedicated Guangzhou identity service. Offline desktop
 * (`file:`) defaults by system time zone (`Asia/Shanghai` -> `.cn`, else `.co`).
 */
export function resolveDefaultCloudIdentityUrl(
  hostname?: string,
  options?: { protocol?: string; timeZone?: string },
): string {
  const currentHostname = (
    hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')
  ).toLowerCase()

  if (currentHostname === GUANGZHOU_WEB_HOST) {
    return GUANGZHOU_CLOUD_IDENTITY_URL
  }
  if (isChinaHost(currentHostname)) {
    return CHINA_CLOUD_IDENTITY_URL
  }
  if (isInternationalHost(currentHostname)) {
    return DEFAULT_CLOUD_IDENTITY_URL
  }

  const protocol = options?.protocol ?? (typeof window !== 'undefined' ? window.location.protocol : '')
  if (!currentHostname && protocol === 'file:') {
    const timeZone = options?.timeZone ?? detectSystemTimeZone()
    if (CHINA_TIME_ZONES.has(timeZone)) {
      return CHINA_CLOUD_IDENTITY_URL
    }
  }

  return DEFAULT_CLOUD_IDENTITY_URL
}

export function getCloudRegionOption(region: CloudRegionId): CloudRegionOption {
  return CLOUD_REGION_OPTIONS.find((item) => item.id === region) ?? CLOUD_REGION_OPTIONS[1]
}

export function resolveCloudRegionFromUrl(rawUrl?: string | null): CloudRegionId | null {
  if (!rawUrl) return null
  const normalized = rawUrl.trim().replace(/\/+$/, '').toLowerCase()
  if (normalized === CHINA_CLOUD_IDENTITY_URL) return 'cn'
  if (normalized === DEFAULT_CLOUD_IDENTITY_URL) return 'co'
  return null
}

export function getRememberedCloudRegion(): CloudRegionId | null {
  if (typeof window === 'undefined') return null
  try {
    const value = window.localStorage.getItem(CLOUD_REGION_STORAGE_KEY)
    return value === 'cn' || value === 'co' ? value : null
  } catch {
    return null
  }
}

export function setRememberedCloudRegion(region: CloudRegionId): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(CLOUD_REGION_STORAGE_KEY, region)
  } catch {
    // Ignore storage quota or private mode restrictions.
  }
}

export function resolveInitialCloudRegion(defaultIssuerUrl?: string | null): CloudRegionId {
  const remembered = getRememberedCloudRegion()
  if (remembered) return remembered
  return resolveCloudRegionFromUrl(defaultIssuerUrl) ?? 'co'
}

function resolveRuntimeOfficialIssuer(): string {
  // Known regional hosts (*.undefineds.cn, *.undefineds.co, Guangzhou Sealos)
  // always derive from runtime hostname so a single immutable Web image can be
  // promoted across regions without cross-region login mismatches.
  if (isKnownRegionalCloudHost()) {
    return resolveDefaultCloudIdentityUrl()
  }
  const configured = import.meta.env.VITE_CLOUD_IDENTITY_URL
  if (typeof configured === 'string' && configured.trim()) {
    return configured.trim()
  }
  return resolveDefaultCloudIdentityUrl()
}

export const LINQ_OFFICIAL_ISSUER = resolveRuntimeOfficialIssuer().replace(/\/$/, '')
export const LOCAL_DEV_ISSUER = import.meta.env.VITE_SOLID_DEV_ISSUER ?? 'http://localhost:5737'

export const ISSUER_STORAGE_KEY = 'linx-solid-issuers'
// Using a fixed session key for this app instance
export const SESSION_STORAGE_KEY = 'solidClientAuthenticationUser:linx-session'
export const SESSION_SKIP_RESTORE_KEY = 'linx-solid-skip-restore'

export const MODAL_DIMENSIONS = { width: 280, height: 380 }
