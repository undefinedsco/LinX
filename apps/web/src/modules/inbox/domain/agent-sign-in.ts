/**
 * "重新登录": an approval in which a device asks its owner to sign an agent in
 * again. The owner signs in on the official page and hands back the one-time
 * code it shows. The code is encrypted for the device's key of that one
 * request, so the Pod and the audit trail only ever hold ciphertext.
 * Some agents work the other way round: the request carries a code the owner
 * types on the official page, and nothing comes back.
 * The format is shared with xpod (`src/shared/agent-sign-in-approval.ts`).
 */
const ACTION_PREFIX = 'urn:xpod:acp:sign-in:'
const REPLY_VERSION = 'v1'
const KEY_INFO = new TextEncoder().encode('xpod-acp-sign-in-v1')
const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const
/** An uncompressed P-256 point. */
const PUBLIC_KEY_BYTES = 65
const USER_CODE_PATTERN = /^[A-Z0-9-]{4,32}$/u
const CODE_PATTERN = /^[\x21-\x7e]{1,2048}$/u

/** Agents that can be signed in from here, and the only hosts their login may open. */
const AGENTS: Record<string, { name: string; loginHosts: readonly string[] }> = {
  claude: { name: 'Claude', loginHosts: ['claude.com', 'claude.ai'] },
  codex: { name: 'Codex', loginHosts: ['auth.openai.com'] },
}

export interface AgentSignInRequest {
  /** Official sign-in page: https, on one of the agent's own login hosts. */
  url: string
  /** Raw P-256 public key of this request, base64url. */
  publicKey: string
  /** The code to type on the sign-in page; without it the page shows one to bring back. */
  userCode?: string
  /** Epoch milliseconds. */
  expiresAt: number
  message: string
  /** The previous code was refused. */
  retry: boolean
}

export interface AgentSignIn {
  agentName: string
  /** Null when the request cannot be read: there is nothing safe to open. */
  request: AgentSignInRequest | null
}

export interface SignInApprovalLike {
  action?: string | null
  target?: string | null
  context?: string | null
  status?: string | null
  createdAt?: string | Date | null
  expiresAt?: string | Date | null
}

export function isAgentSignInAction(action: string | null | undefined): boolean {
  return Boolean(action?.startsWith(ACTION_PREFIX))
}

function executorOf(action: string | null | undefined): string {
  return action?.slice(ACTION_PREFIX.length) ?? ''
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replace(/-/gu, '+').replace(/_/gu, '/')), (char) => char.charCodeAt(0))
}

function toBase64Url(value: ArrayBuffer | Uint8Array<ArrayBuffer>): string {
  return btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
}

function isDeviceKey(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const bytes = fromBase64Url(value)
    return bytes.length === PUBLIC_KEY_BYTES && bytes[0] === 4
  } catch {
    return false
  }
}

function isLoginPage(value: unknown, hosts: readonly string[]): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && hosts.includes(url.host)
  } catch {
    return false
  }
}

function readRequest({ action, context }: SignInApprovalLike): AgentSignInRequest | null {
  const hosts = AGENTS[executorOf(action)]?.loginHosts ?? []
  try {
    const parsed = JSON.parse(context ?? '') as Record<string, unknown> | null
    if (parsed?.type !== 'agent-sign-in') return null
    const { url, publicKey, userCode, expiresAt, message, retry } = parsed
    if (!isLoginPage(url, hosts) || !isDeviceKey(publicKey) || typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null
    if (userCode !== undefined && (typeof userCode !== 'string' || !USER_CODE_PATTERN.test(userCode))) return null
    return { url, publicKey, ...(userCode !== undefined && { userCode }), expiresAt, message: typeof message === 'string' ? message : '', retry: retry === true }
  } catch {
    return null
  }
}

export function readAgentSignIn(approval: SignInApprovalLike): AgentSignIn | null {
  if (!approval.action || !isAgentSignInAction(approval.action)) return null
  const executor = executorOf(approval.action)
  return { agentName: AGENTS[executor]?.name ?? executor, request: readRequest(approval) }
}

function toTime(value: string | Date | null | undefined): number {
  return value ? new Date(value).getTime() : Number.NaN
}

/** When a pending sign-in stops being answerable; null when it never says. */
export function signInExpiry(approval: SignInApprovalLike): number | null {
  const expiresAt = readRequest(approval)?.expiresAt ?? toTime(approval.expiresAt)
  return Number.isFinite(expiresAt) ? expiresAt : null
}

/**
 * The device leaves a request behind when it reopens the login, so a pending
 * one may be out of date: past its time, or replaced by a newer one.
 */
export function signInStatus<T extends SignInApprovalLike>(approval: T, approvals: readonly T[], now: number): string {
  const status = approval.status ?? 'pending'
  if (status !== 'pending') return status
  const replaced = approvals.some((other) => (
    other.action === approval.action
    && other.target === approval.target
    && toTime(other.createdAt) > toTime(approval.createdAt)
  ))
  if (replaced) return 'cancelled'
  const expiresAt = signInExpiry(approval)
  return expiresAt !== null && expiresAt <= now ? 'expired' : 'pending'
}

/** What happened to a sign-in. An answered request is not a finished login. */
export function describeSignInStatus(status: string | null | undefined): string | null {
  switch (status) {
    case 'approved':
      return '已提交，登录成功后任务会继续'
    case 'rejected':
      return '已选择不登录，任务已停止'
    case 'expired':
      return '登录已过期，任务没有继续'
    case 'cancelled':
      return '这个登录请求已作废，不用再处理'
    default:
      return null
  }
}

export function signInStatusLabel(status: string | null | undefined): string {
  switch (status) {
    case 'approved':
      return '已提交'
    case 'rejected':
      return '不登录'
    case 'expired':
      return '已过期'
    case 'cancelled':
      return '已作废'
    default:
      return '待登录'
  }
}

/** The pasted code without surrounding blanks; null when it cannot be one. */
export function normalizeSignInCode(value: string): string | null {
  const code = value.trim()
  return CODE_PATTERN.test(code) ? code : null
}

export async function encryptAgentSignInCode(code: string, devicePublicKey: string): Promise<string> {
  const deviceBytes = fromBase64Url(devicePublicKey)
  const deviceKey = await crypto.subtle.importKey('raw', deviceBytes, CURVE, false, [])
  const pair = await crypto.subtle.generateKey(CURVE, false, ['deriveBits'])
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: deviceKey }, pair.privateKey, 256)
  const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: KEY_INFO },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: deviceBytes },
    key,
    new TextEncoder().encode(code),
  )
  const sender = await crypto.subtle.exportKey('raw', pair.publicKey)
  return [REPLY_VERSION, toBase64Url(sender), toBase64Url(iv), toBase64Url(ciphertext)].join('.')
}
