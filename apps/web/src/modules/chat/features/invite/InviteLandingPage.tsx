import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useLiveQuery } from '@tanstack/react-db'
import {
  Bot,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Users,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { usePwaEnvironment } from '@/lib/pwa/pwa-runtime'
import { PwaGuideDialog } from '@/modules/layout/PwaGuideDialog'
import { useOidcConnect } from '@/modules/login/hooks/use-oidc-connect'
import { setPendingPostLoginPath } from '@/modules/login/login-utils'
import { agentResource } from '@undefineds.co/models'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { useSession } from '@/providers/solid-session-context'
import { usePodInterfaceAccess } from '@/lib/matrix/usePodInterfaceAccess'
import { LINX_DEFAULT_SECRETARY, chatCollection } from '../../collections'
import { agentCollection } from '../../contacts-port'
import { useChatStore } from '../../store'
import { readMatrixRoomId } from '../../data/matrix-service'
import { rememberSharedRoom, setPendingSharedRoomJoin, sharedRoomIndexFromChat } from '../../data/shared-room-index'
import type { SharedRoomReference } from '../../data/shared-room-reference'
import {
  LINX_RELEASES_LATEST_URL,
  MatrixInviteApiError,
  buildInviteRegisterUrl,
  fetchPublicInvitePreview,
  markInviteJoinBannerPending,
  normalizeInviteToken,
  redeemRoomInvite,
  resolveDefaultInviteIssuerOrigin,
  validateInviteIssuerOrigin,
  type InviteStatus,
  type PublicInvitePreview,
} from '../../data/matrix-room-invites'

export const PENDING_AUTO_JOIN_TOKEN_KEY = 'linx:invite-pending-auto-join-token:v1'
const PENDING_ACL_POLL_INTERVAL_MS = 5000
const MATRIX_ACCESS_WAIT_TIMEOUT_MS = 5000

export function setPendingAutoJoinToken(token: string): void {
  if (typeof window === 'undefined' || !token.trim()) return
  try {
    window.sessionStorage.setItem(PENDING_AUTO_JOIN_TOKEN_KEY, token.trim())
  } catch {
    // Best-effort session hint.
  }
}

export function readPendingAutoJoinToken(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(PENDING_AUTO_JOIN_TOKEN_KEY)
    return raw && raw.trim() ? raw.trim() : null
  } catch {
    return null
  }
}

export function clearPendingAutoJoinToken(): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(PENDING_AUTO_JOIN_TOKEN_KEY)
  } catch {
    // Best-effort session hint.
  }
}

export interface InviteLandingPageProps {
  token: string
  issuer?: string
}

type PreviewState =
  | { kind: 'loading' }
  | { kind: 'ready'; preview: PublicInvitePreview }
  | { kind: 'error'; message: string }

type JoinState =
  | { kind: 'idle' }
  | { kind: 'joining' }
  | { kind: 'pending_acl'; message: string }
  | { kind: 'error'; message: string }

function statusLabel(status: InviteStatus): { text: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' } {
  switch (status) {
    case 'active': return { text: '有效', variant: 'default' }
    case 'expired': return { text: '已过期', variant: 'secondary' }
    case 'revoked': return { text: '已撤销', variant: 'destructive' }
    case 'exhausted': return { text: '名额已满', variant: 'outline' }
  }
}

function formatExpirySummary(expiresAt: string | null): string {
  if (!expiresAt) return '永久有效'
  const ts = Date.parse(expiresAt)
  if (!Number.isFinite(ts)) return expiresAt
  const diffMs = ts - Date.now()
  if (diffMs <= 0) return '已过期'
  const diffMinutes = Math.ceil(diffMs / 60000)
  if (diffMinutes < 60) return `${diffMinutes} 分钟后过期`
  const diffHours = Math.ceil(diffMinutes / 60)
  if (diffHours < 24) return `${diffHours} 小时后过期`
  const diffDays = Math.ceil(diffHours / 24)
  return `${diffDays} 天后过期`
}

function buildCurrentInvitePath(token: string, rawIssuer?: string): string {
  const safeToken = encodeURIComponent(token)
  const validated = validateInviteIssuerOrigin(rawIssuer)
  return validated
    ? `/invite/${safeToken}?issuer=${encodeURIComponent(validated)}`
    : `/invite/${safeToken}`
}

function buildAbsoluteInviteUrl(token: string, rawIssuer?: string): string {
  const path = buildCurrentInvitePath(token, rawIssuer)
  if (typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null') {
    return `${window.location.origin}${path}`
  }
  return `https://linx.undefineds.co${path}`
}

function resolveUserSuperAgent(podBaseUrl: string | null): {
  kind: 'superagent'
  agentUri: string
  displayName?: string
} | null {
  try {
    const secretary = agentCollection.get(LINX_DEFAULT_SECRETARY.agentId) as { id?: string; name?: string } | undefined
    const candidate = secretary ?? (Array.from(agentCollection.state?.values?.() ?? [])[0] as { id?: string; name?: string } | undefined)
    const rawId = candidate?.id?.trim()
    const displayName = typeof candidate?.name === 'string' && candidate.name.trim() ? candidate.name.trim() : undefined

    if (rawId && /^https?:\/\//i.test(rawId)) {
      return { kind: 'superagent', agentUri: rawId, ...(displayName ? { displayName } : {}) }
    }
    if (podBaseUrl) {
      const relativeId = rawId || agentResource.buildId({ id: LINX_DEFAULT_SECRETARY.agentId })
      const base = podBaseUrl.endsWith('/') ? podBaseUrl : `${podBaseUrl}/`
      const resolved = new URL(relativeId.replace(/^\/+/, ''), base).toString()
      return { kind: 'superagent', agentUri: resolved, ...(displayName ? { displayName } : {}) }
    }
    return null
  } catch {
    return null
  }
}

function AuthenticatedJoinControls({
  normalizedToken,
  issuerOrigin,
  preview,
  joinState,
  setJoinState,
  bringSuperAgent,
  setBringSuperAgent,
}: {
  normalizedToken: string | null
  issuerOrigin: string
  preview: PublicInvitePreview
  joinState: JoinState
  setJoinState: (state: JoinState) => void
  bringSuperAgent: boolean
  setBringSuperAgent: (checked: boolean) => void
}) {
  const navigate = useNavigate()
  const { session } = useSession()
  const { db, status: dbStatus } = useSolidDatabase()
  const matrixAccess = usePodInterfaceAccess()
  const selectChat = useChatStore((state) => state.selectChat)
  const chatQuery = useLiveQuery(chatCollection)
  const chatRows = (chatQuery.data ?? []) as Array<{ id: string; metadata?: Record<string, unknown> | null }>
  const podBaseUrl = db ? resolveCurrentPodBaseUrl(db) : null
  const superAgent = useMemo(() => resolveUserSuperAgent(podBaseUrl), [podBaseUrl])
  const superAgentAvailable = Boolean(superAgent)
  const [accessWaitExpired, setAccessWaitExpired] = useState(false)
  const waitingForMatrixAccess = !matrixAccess
    && !accessWaitExpired
    && (dbStatus === 'initializing' || dbStatus === 'idle')

  useEffect(() => {
    if (matrixAccess || (dbStatus !== 'initializing' && dbStatus !== 'idle')) {
      setAccessWaitExpired(false)
      return undefined
    }
    const timer = window.setTimeout(() => {
      setAccessWaitExpired(true)
    }, MATRIX_ACCESS_WAIT_TIMEOUT_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [dbStatus, matrixAccess])

  const mountedRef = useRef(true)
  const redeemingRef = useRef(false)
  const autoRedeemAttemptedRef = useRef<string | null>(null)
  const sessionFetchRef = useRef(session.fetch)
  sessionFetchRef.current = session.fetch
  const matrixAccessRef = useRef(matrixAccess)
  matrixAccessRef.current = matrixAccess
  const chatRowsRef = useRef(chatRows)
  chatRowsRef.current = chatRows
  const bringSuperAgentRef = useRef(bringSuperAgent)
  bringSuperAgentRef.current = bringSuperAgent
  const superAgentRef = useRef(superAgent)
  superAgentRef.current = superAgent
  const dbReadyRef = useRef(Boolean(db && dbStatus === 'ready'))
  dbReadyRef.current = Boolean(db && dbStatus === 'ready')

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const handleRedeem = useCallback(async (options?: { silent?: boolean }) => {
    if (!normalizedToken || redeemingRef.current) return
    redeemingRef.current = true
    if (!options?.silent) {
      setJoinState({ kind: 'joining' })
    }

    try {
      const access = matrixAccessRef.current
      if (!options?.silent && access && !access.get()) {
        try {
          await access.authorize()
        } catch (authCause) {
          if (!mountedRef.current) return
          const message = authCause instanceof Error ? authCause.message : '空间授权未完成，请重试。'
          setJoinState({ kind: 'error', message })
          return
        }
      }

      if (!mountedRef.current) return

      const selectedSuperAgent = preview.allowSuperAgentJoin && bringSuperAgentRef.current
        ? superAgentRef.current
        : null
      const result = await redeemRoomInvite({
        issuerOrigin,
        token: normalizedToken,
        input: selectedSuperAgent ? { bringSuperAgent: selectedSuperAgent } : undefined,
        access,
        sessionFetch: sessionFetchRef.current,
      })

      if (!mountedRef.current) return

      if (result.status === 'pending_acl') {
        setJoinState({
          kind: 'pending_acl',
          message: result.message || '已申请，通过后会通知你',
        })
        return
      }

      const storageBinding = result.storageBinding ?? preview.storageBinding
      const roomContainer = result.roomContainer ?? preview.roomContainer
      const chatIri = result.chatIri ?? preview.chatIri
      const threadIri = result.threadIri ?? preview.threadIri
      const roomId = result.roomId || preview.roomId
      const roomName = result.roomName || preview.roomName

      const existingRow = roomId
        ? chatRowsRef.current.find((row) => (
            readMatrixRoomId(row.metadata) === roomId
            || sharedRoomIndexFromChat(row)?.roomId === roomId
          )) ?? null
        : null

      let selectedChatId: string | null = existingRow?.id ?? null
      if (!selectedChatId && storageBinding && roomContainer && chatIri && threadIri && roomId) {
        const reference: SharedRoomReference = {
          roomId,
          storageBinding,
          roomContainer,
          chatIri,
          threadIri,
          name: roomName,
        }
        if (dbReadyRef.current) {
          try {
            const saved = await rememberSharedRoom(reference, chatRowsRef.current)
            selectedChatId = saved.id
          } catch {
            setPendingSharedRoomJoin(reference)
          }
        } else {
          setPendingSharedRoomJoin(reference)
        }
      }

      if (!mountedRef.current) return

      if (selectedChatId) {
        if (!existingRow) {
          markInviteJoinBannerPending(selectedChatId)
        }
        selectChat(selectedChatId)
      }

      await navigate({ to: '/$microAppId', params: { microAppId: 'chat' } })
    } catch (cause) {
      if (!mountedRef.current) return
      const isTerminalPollError = options?.silent
        && cause instanceof MatrixInviteApiError
        && (cause.status === 403 || cause.status === 404 || cause.status === 410)
      if (!options?.silent || isTerminalPollError) {
        const message = cause instanceof Error ? cause.message : '加入群聊失败，请稍后重试。'
        setJoinState({ kind: 'error', message })
      }
    } finally {
      redeemingRef.current = false
    }
  }, [issuerOrigin, navigate, normalizedToken, preview, selectChat, setJoinState])

  // Auto-redeem once after returning from login/register when auto_grant matches pendingAutoJoinToken.
  useEffect(() => {
    if (waitingForMatrixAccess) {
      return
    }
    if (!normalizedToken || preview.status !== 'active' || preview.joinMode !== 'auto_grant') {
      return
    }
    if (autoRedeemAttemptedRef.current === normalizedToken) {
      return
    }
    if (readPendingAutoJoinToken() !== normalizedToken) {
      return
    }
    autoRedeemAttemptedRef.current = normalizedToken
    clearPendingAutoJoinToken()
    void handleRedeem()
  }, [handleRedeem, normalizedToken, preview.joinMode, preview.status, waitingForMatrixAccess])

  // Lightweight polling while awaiting owner approval, cleanly stopped on unmount or state change.
  useEffect(() => {
    if (joinState.kind !== 'pending_acl') {
      return undefined
    }
    const timer = window.setInterval(() => {
      void handleRedeem({ silent: true })
    }, PENDING_ACL_POLL_INTERVAL_MS)
    return () => {
      window.clearInterval(timer)
    }
  }, [handleRedeem, joinState.kind])

  if (joinState.kind === 'pending_acl') {
    return (
      <div data-testid="invite-pending-acl" role="status" className="space-y-3 rounded-xl border border-primary/25 bg-primary/5 p-4 text-center">
        <p className="text-sm font-medium text-foreground">已申请，通过后会通知你</p>
        <p className="text-xs text-muted-foreground">
          群主确认后会自动进入群聊，你也可以随时点击下方按钮刷新状态。
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5 max-md:min-h-11 max-md:px-4"
          onClick={() => void handleRedeem()}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          刷新状态
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {preview.allowSuperAgentJoin ? (
        <label
          className={`flex min-h-11 items-center gap-2.5 rounded-xl border border-border/70 bg-background/70 px-3.5 py-2.5 text-xs ${
            superAgentAvailable ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
          }`}
        >
          <input
            type="checkbox"
            checked={superAgentAvailable && bringSuperAgent}
            disabled={!superAgentAvailable}
            onChange={(event) => setBringSuperAgent(event.target.checked)}
            className="h-4 w-4 rounded border-border accent-primary disabled:cursor-not-allowed"
          />
          <span className="text-foreground">
            同时携带我的 AI 助手加入群聊
            {!superAgentAvailable ? (
              <span className="ml-1 text-[11px] text-muted-foreground">（尚未就绪）</span>
            ) : null}
          </span>
        </label>
      ) : null}

      {joinState.kind === 'error' ? (
        <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {joinState.message}
        </p>
      ) : null}

      <Button
        type="button"
        className="h-11 w-full text-sm font-medium"
        disabled={joinState.kind === 'joining' || waitingForMatrixAccess}
        onClick={() => void handleRedeem()}
      >
        {joinState.kind === 'joining' ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            正在加入…
          </>
        ) : waitingForMatrixAccess ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            正在准备空间授权…
          </>
        ) : (
          '立即加入群聊'
        )}
      </Button>
    </div>
  )
}

export function InviteLandingPage({ token, issuer }: InviteLandingPageProps) {
  const navigate = useNavigate()
  const { session, sessionRequestInProgress } = useSession()
  const { connect } = useOidcConnect()
  const { env } = usePwaEnvironment()

  const normalizedToken = useMemo(() => normalizeInviteToken(token), [token])
  const hasInvalidIssuerParam = Boolean(issuer && issuer.trim() && !validateInviteIssuerOrigin(issuer))
  const issuerOrigin = useMemo(
    () => validateInviteIssuerOrigin(issuer) ?? resolveDefaultInviteIssuerOrigin(),
    [issuer],
  )

  const [previewState, setPreviewState] = useState<PreviewState>({ kind: 'loading' })
  const [joinState, setJoinState] = useState<JoinState>({ kind: 'idle' })
  const [bringSuperAgent, setBringSuperAgent] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [customSpaceUrl, setCustomSpaceUrl] = useState('')
  const [loginError, setLoginError] = useState<string | null>(null)
  const [loggingIn, setLoggingIn] = useState(false)
  const [pwaGuideOpen, setPwaGuideOpen] = useState(false)

  const isLoggedIn = Boolean(session.info.isLoggedIn && !sessionRequestInProgress)
  const returnPath = useMemo(
    () => (normalizedToken ? buildCurrentInvitePath(normalizedToken, issuerOrigin) : '/invite'),
    [issuerOrigin, normalizedToken],
  )
  const returnAbsoluteUrl = useMemo(
    () => (normalizedToken ? buildAbsoluteInviteUrl(normalizedToken, issuerOrigin) : ''),
    [issuerOrigin, normalizedToken],
  )

  const loadPreview = useCallback(async (signal?: AbortSignal) => {
    if (!normalizedToken) {
      setPreviewState({ kind: 'error', message: '邀请链接格式无效，请确认链接是否完整。' })
      return
    }
    if (hasInvalidIssuerParam) {
      setPreviewState({ kind: 'error', message: '邀请链接地址无效，请输入有效的 https:// 地址。' })
      return
    }

    setPreviewState({ kind: 'loading' })
    try {
      const preview = await fetchPublicInvitePreview({
        issuerOrigin,
        token: normalizedToken,
        signal,
      })
      setPreviewState({ kind: 'ready', preview })
    } catch (cause) {
      if (cause && typeof cause === 'object' && (cause as { name?: string }).name === 'AbortError') {
        return
      }
      const message = cause instanceof MatrixInviteApiError
        ? cause.status === 404
          ? '找不到该邀请链接，可能已被撤销或输入有误。'
          : cause.message
        : cause instanceof Error
          ? cause.message
          : '无法加载邀请信息，请稍后重试。'
      setPreviewState({ kind: 'error', message })
    }
  }, [hasInvalidIssuerParam, issuerOrigin, normalizedToken])

  useEffect(() => {
    const controller = new AbortController()
    void loadPreview(controller.signal)
    return () => controller.abort()
  }, [loadPreview])

  const persistReturnForAutoJoin = () => {
    if (normalizedToken) {
      setPendingAutoJoinToken(normalizedToken)
    }
    setPendingPostLoginPath(returnPath)
  }

  const handleLogin = async () => {
    setLoginError(null)
    const targetIssuer = showAdvanced && customSpaceUrl.trim()
      ? validateInviteIssuerOrigin(customSpaceUrl.trim())
      : issuerOrigin

    if (!targetIssuer) {
      setLoginError('请输入有效的 https:// 地址。')
      return
    }

    setLoggingIn(true)
    try {
      persistReturnForAutoJoin()
      await connect(targetIssuer, {
        returnToMicroAppId: 'chat',
        ...(env.isMobile ? {} : { authorizationSurface: 'window' as const }),
      })
    } catch (cause) {
      setLoginError(cause instanceof Error ? cause.message : '发起登录失败，请稍后重试。')
      setLoggingIn(false)
    }
  }

  const registerUrl = useMemo(() => {
    if (!returnAbsoluteUrl || hasInvalidIssuerParam) return null
    try {
      return buildInviteRegisterUrl({
        issuerOrigin,
        returnToUrl: returnAbsoluteUrl,
      })
    } catch {
      return null
    }
  }, [hasInvalidIssuerParam, issuerOrigin, returnAbsoluteUrl])

  const preview = previewState.kind === 'ready' ? previewState.preview : null
  const canJoin = preview?.status === 'active'
  const badgeInfo = preview ? statusLabel(preview.status) : null

  return (
    <div className="min-h-app-viewport flex flex-col justify-between bg-background px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(2rem,env(safe-area-inset-top))] text-foreground">
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center">
        <section className="rounded-2xl border border-border bg-card p-6 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Users className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <p className="text-xs text-muted-foreground">LinX 群聊邀请</p>
                <h1 className="text-base font-semibold text-foreground">
                  {preview ? preview.roomName : '加入群聊'}
                </h1>
              </div>
            </div>
            {badgeInfo ? <Badge variant={badgeInfo.variant}>{badgeInfo.text}</Badge> : null}
          </div>

          {previewState.kind === 'loading' ? (
            <div className="flex flex-col items-center gap-2 py-10 text-xs text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden="true" />
              <span>正在读取邀请信息…</span>
            </div>
          ) : previewState.kind === 'error' ? (
            <div className="mt-5 space-y-4">
              <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 p-3.5 text-xs leading-relaxed text-destructive">
                {previewState.message}
              </p>
              <div className="flex gap-2">
                <Button type="button" variant="outline" className="flex-1 max-md:min-h-11" onClick={() => void loadPreview()}>
                  重试
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="flex-1 max-md:min-h-11"
                  onClick={() => void navigate({ to: '/$microAppId', params: { microAppId: 'chat' } })}
                >
                  前往 LinX
                </Button>
              </div>
            </div>
          ) : preview ? (
            <div className="mt-5 space-y-5">
              {/* Safe Public Preview Card */}
              <div className="space-y-2.5 rounded-xl border border-border/70 bg-muted/25 p-4 text-xs">
                {preview.inviterName ? (
                  <p className="text-muted-foreground">
                    邀请人：<span className="font-medium text-foreground">{preview.inviterName}</span>
                  </p>
                ) : null}

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Users className="h-3.5 w-3.5" aria-hidden="true" />
                    {preview.memberCount} 位成员
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                    {preview.superAgentCount} 个 AI 助手
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border/50 pt-2.5 text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    {formatExpirySummary(preview.expiresAt)}
                  </span>
                  {preview.remainingUses !== null ? (
                    <span>剩余名额：{preview.remainingUses}</span>
                  ) : null}
                </div>

                <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                  {preview.joinMode === 'auto_grant'
                    ? '免审批链接：验证账号后可直接加入群聊。'
                    : '审批链接：提交后需等待群主确认入群。'}
                </p>
              </div>

              {!canJoin ? (
                <div role="status" className="rounded-xl border border-border bg-muted/40 p-3.5 text-center text-xs text-muted-foreground">
                  该邀请链接当前{badgeInfo?.text ?? '不可用'}，请联系群主重新获取。
                </div>
              ) : isLoggedIn ? (
                <AuthenticatedJoinControls
                  normalizedToken={normalizedToken}
                  issuerOrigin={issuerOrigin}
                  preview={preview}
                  joinState={joinState}
                  setJoinState={setJoinState}
                  bringSuperAgent={bringSuperAgent}
                  setBringSuperAgent={setBringSuperAgent}
                />
              ) : (
                <div className="space-y-3">
                  {registerUrl ? (
                    <Button asChild className="h-11 w-full text-sm font-medium">
                      <a href={registerUrl} onClick={persistReturnForAutoJoin}>
                        没有账号？创建账号并直接进群
                      </a>
                    </Button>
                  ) : null}

                  <Button
                    type="button"
                    variant="outline"
                    className="h-11 w-full text-sm"
                    disabled={loggingIn}
                    onClick={() => void handleLogin()}
                  >
                    {loggingIn ? '正在跳转登录…' : '已有账号，登录并加入'}
                  </Button>

                  <div className="pt-1">
                    <button
                      type="button"
                      aria-expanded={showAdvanced}
                      className="flex min-h-9 max-md:min-h-11 w-full items-center justify-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                      onClick={() => setShowAdvanced((current) => !current)}
                    >
                      <span>高级选项</span>
                      {showAdvanced ? (
                        <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>

                    {showAdvanced ? (
                      <div className="mt-2.5 space-y-1.5 rounded-xl border border-border/70 bg-muted/20 p-3">
                        <Label htmlFor="invite-custom-space-url" className="text-[11px] text-muted-foreground">
                          自定义空间地址
                        </Label>
                        <Input
                          id="invite-custom-space-url"
                          type="url"
                          value={customSpaceUrl}
                          onChange={(event) => setCustomSpaceUrl(event.target.value)}
                          placeholder={issuerOrigin}
                          className="h-9 max-md:min-h-11 text-xs"
                        />
                      </div>
                    ) : null}
                  </div>

                  {loginError ? (
                    <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                      {loginError}
                    </p>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}
        </section>
      </main>

      <footer className="mx-auto mt-6 flex w-full max-w-md justify-center">
        {env.isMobile ? (
          <button
            type="button"
            className="inline-flex min-h-11 items-center gap-1.5 px-3 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setPwaGuideOpen(true)}
          >
            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
            下载 LinX 客户端
          </button>
        ) : (
          <a
            href={LINX_RELEASES_LATEST_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            下载 LinX 客户端
          </a>
        )}
      </footer>

      <PwaGuideDialog open={pwaGuideOpen} onOpenChange={setPwaGuideOpen} />
    </div>
  )
}

export default InviteLandingPage
