import { useCallback, useEffect, useMemo, useState } from 'react'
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
import { useSession } from '@/providers/solid-session-context'
import { usePodInterfaceAccess } from '@/lib/matrix/usePodInterfaceAccess'
import { chatCollection } from '../../collections'
import { useChatStore } from '../../store'
import { rememberSharedRoom } from '../../data/shared-room-index'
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
  const matrixAccess = usePodInterfaceAccess()
  const selectChat = useChatStore((state) => state.selectChat)
  const chatQuery = useLiveQuery(chatCollection)
  const chatRows = (chatQuery.data ?? []) as Array<{ id: string; metadata?: Record<string, unknown> | null }>

  const handleRedeem = async () => {
    if (!normalizedToken) return
    setJoinState({ kind: 'joining' })

    try {
      const result = await redeemRoomInvite({
        issuerOrigin,
        token: normalizedToken,
        input: {
          bringSuperAgent: preview.allowSuperAgentJoin ? bringSuperAgent : false,
        },
        access: matrixAccess,
        sessionFetch: session.fetch,
      })

      if (result.status === 'pending_acl') {
        setJoinState({
          kind: 'pending_acl',
          message: result.message || '已提交入群申请，等待群主确认',
        })
        return
      }

      const storageBinding = result.storageBinding ?? preview.storageBinding
      const roomContainer = result.roomContainer ?? preview.roomContainer
      const chatIri = result.chatIri ?? preview.chatIri
      const threadIri = result.threadIri ?? preview.threadIri
      const roomId = result.roomId || preview.roomId
      const roomName = result.roomName || preview.roomName

      let selectedChatId: string | null = null
      if (storageBinding && roomContainer && chatIri && threadIri && roomId) {
        const reference: SharedRoomReference = {
          roomId,
          storageBinding,
          roomContainer,
          chatIri,
          threadIri,
          name: roomName,
        }
        const saved = await rememberSharedRoom(reference, chatRows)
        selectedChatId = saved.id
      }

      if (selectedChatId) {
        markInviteJoinBannerPending(selectedChatId)
        selectChat(selectedChatId)
      }

      await navigate({ to: '/$microAppId', params: { microAppId: 'chat' } })
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '加入群聊失败，请稍后重试。'
      setJoinState({ kind: 'error', message })
    }
  }

  if (joinState.kind === 'pending_acl') {
    return (
      <div data-testid="invite-pending-acl" role="status" className="space-y-3 rounded-xl border border-primary/25 bg-primary/5 p-4 text-center">
        <p className="text-sm font-medium text-foreground">已提交入群申请，等待群主确认</p>
        <p className="text-xs text-muted-foreground">
          群主批准后即可查看群消息。你也可以稍后点击刷新查看最新状态。
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5"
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
        <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-border/70 bg-background/70 px-3.5 py-2.5 text-xs">
          <input
            type="checkbox"
            checked={bringSuperAgent}
            onChange={(event) => setBringSuperAgent(event.target.checked)}
            className="h-4 w-4 rounded border-border accent-primary"
          />
          <span className="text-foreground">同时携带我的 SuperAgent 加入群聊</span>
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
        disabled={joinState.kind === 'joining'}
        onClick={() => void handleRedeem()}
      >
        {joinState.kind === 'joining' ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            正在加入…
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
  const [showCustomPod, setShowCustomPod] = useState(false)
  const [customPodUrl, setCustomPodUrl] = useState('')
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
      setPreviewState({ kind: 'error', message: '邀请服务地址不安全或无效，仅支持 HTTPS 或本机回环地址。' })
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

  const handleLogin = async () => {
    setLoginError(null)
    const targetIssuer = showCustomPod && customPodUrl.trim()
      ? validateInviteIssuerOrigin(customPodUrl.trim())
      : issuerOrigin

    if (!targetIssuer) {
      setLoginError('请输入有效的 Pod 服务地址（仅支持 HTTPS 或本机回环地址）。')
      return
    }

    setLoggingIn(true)
    try {
      setPendingPostLoginPath(returnPath)
      await connect(targetIssuer, {
        returnToMicroAppId: 'chat',
        authorizationSurface: 'window',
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
                <Button type="button" variant="outline" className="flex-1" onClick={() => void loadPreview()}>
                  重试
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="flex-1"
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
                    {preview.superAgentCount} 个 SuperAgent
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
                      <a href={registerUrl}>没有账号？创建账号并直接进群</a>
                    </Button>
                  ) : null}

                  <Button
                    type="button"
                    variant="outline"
                    className="h-10 w-full text-sm"
                    disabled={loggingIn}
                    onClick={() => void handleLogin()}
                  >
                    {loggingIn ? '正在跳转登录…' : '已有账号，登录并加入'}
                  </Button>

                  <div className="pt-1">
                    <button
                      type="button"
                      className="flex w-full items-center justify-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                      onClick={() => setShowCustomPod((current) => !current)}
                    >
                      <span>使用自定义 Pod 服务地址</span>
                      {showCustomPod ? (
                        <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>

                    {showCustomPod ? (
                      <div className="mt-2.5 space-y-1.5 rounded-xl border border-border/70 bg-muted/20 p-3">
                        <Label htmlFor="invite-custom-pod-url" className="text-[11px] text-muted-foreground">
                          Pod / Identity 服务地址
                        </Label>
                        <Input
                          id="invite-custom-pod-url"
                          type="url"
                          value={customPodUrl}
                          onChange={(event) => setCustomPodUrl(event.target.value)}
                          placeholder={issuerOrigin}
                          className="h-8 text-xs"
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
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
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
