import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Infinity as InfinityIcon,
  Link2,
  Lock,
  QrCode,
  RefreshCw,
  Share2,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useToast } from '@/components/ui/use-toast'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { usePodInterfaceAccess } from '@/lib/matrix/usePodInterfaceAccess'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { useSession } from '@/providers/solid-session-context'
import { InfoGroup, InfoRow } from '../../ui/ChatInfoParts'
import {
  INVITE_EXPIRY_OPTIONS,
  INVITE_MAX_USES_OPTIONS,
  buildInviteLinkUrl,
  createRoomInvite,
  ensureOwnerTaskCredentialGrant,
  listRoomInvites,
  resolveDefaultInviteIssuerOrigin,
  revokeRoomInvite,
  validateInviteIssuerOrigin,
  type InviteJoinMode,
  type RoomInviteRecord,
} from '../../data/matrix-room-invites'
import { QrCodeSvg } from './QrCodeSvg'

export interface GroupInviteLinkSectionProps {
  roomId: string
  roomName: string
  storageBinding?: string | null
  roomContainer?: string | null
  chatIri?: string | null
  threadIri?: string | null
  defaultOpen?: boolean
  openRequest?: number
  onOpenRequestConsumed?: () => void
}

const INVITE_TOKEN_CACHE_KEY = 'linx:invite-tokens:v1'
const inviteTokenMemoryCache = new Map<string, Map<string, string>>()

function readRoomTokenCache(roomId: string): Map<string, string> {
  const cached = inviteTokenMemoryCache.get(roomId)
  if (cached) return new Map(cached)
  const map = new Map<string, string>()
  if (typeof window === 'undefined') return map
  try {
    const raw = window.sessionStorage.getItem(INVITE_TOKEN_CACHE_KEY)
    if (!raw) return map
    const parsed = JSON.parse(raw) as Record<string, Record<string, string>> | null
    const roomEntries = parsed?.[roomId]
    if (roomEntries && typeof roomEntries === 'object') {
      for (const [inviteId, token] of Object.entries(roomEntries)) {
        if (typeof inviteId === 'string' && typeof token === 'string' && token.trim()) {
          map.set(inviteId, token.trim())
        }
      }
    }
  } catch {
    // Best-effort token cache.
  }
  if (map.size > 0) {
    inviteTokenMemoryCache.set(roomId, new Map(map))
  }
  return map
}

function writeRoomTokenCache(roomId: string, map: Map<string, string>): void {
  if (map.size === 0) {
    inviteTokenMemoryCache.delete(roomId)
  } else {
    inviteTokenMemoryCache.set(roomId, new Map(map))
  }
  if (typeof window === 'undefined') return
  try {
    const raw = window.sessionStorage.getItem(INVITE_TOKEN_CACHE_KEY)
    const parsed = (raw ? JSON.parse(raw) : {}) as Record<string, Record<string, string>>
    const next = parsed && typeof parsed === 'object' ? { ...parsed } : {}
    if (map.size === 0) {
      delete next[roomId]
    } else {
      next[roomId] = Object.fromEntries(map.entries())
    }
    window.sessionStorage.setItem(INVITE_TOKEN_CACHE_KEY, JSON.stringify(next))
  } catch {
    // Best-effort token cache.
  }
}

export function clearInviteTokenCacheForTests(): void {
  inviteTokenMemoryCache.clear()
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(INVITE_TOKEN_CACHE_KEY)
  } catch {
    // Ignore storage errors.
  }
}

function rememberInviteToken(roomId: string, inviteId: string, token: string): void {
  if (!roomId || !inviteId || !token.trim()) return
  const map = readRoomTokenCache(roomId)
  map.set(inviteId, token.trim())
  writeRoomTokenCache(roomId, map)
}

function forgetInviteToken(roomId: string, inviteId: string): void {
  if (!roomId || !inviteId) return
  const map = readRoomTokenCache(roomId)
  if (!map.delete(inviteId)) return
  writeRoomTokenCache(roomId, map)
}

function formatExpiry(expiresAt: string | null): string {
  if (!expiresAt) return '永久有效'
  const ts = Date.parse(expiresAt)
  if (!Number.isFinite(ts)) return expiresAt
  const diffMs = ts - Date.now()
  if (diffMs <= 0) return '已过期'
  const diffHours = Math.ceil(diffMs / 3600000)
  if (diffHours < 24) return `${diffHours} 小时后过期`
  const diffDays = Math.ceil(diffHours / 24)
  return `${diffDays} 天后过期`
}

function formatCompactExpiry(expiresAt: string | null): string {
  if (!expiresAt) return '永久有效'
  const ts = Date.parse(expiresAt)
  if (!Number.isFinite(ts)) return expiresAt
  const diffMs = ts - Date.now()
  if (diffMs <= 0) return '已过期'
  const diffHours = Math.ceil(diffMs / 3600000)
  if (diffHours < 24) return `${diffHours}小时`
  const diffDays = Math.ceil(diffHours / 24)
  return `${diffDays}天`
}

function statusBadgeLabel(status: RoomInviteRecord['status']): string {
  switch (status) {
    case 'active': return '有效'
    case 'expired': return '已过期'
    case 'revoked': return '已撤销'
    case 'exhausted': return '已用完'
  }
}

function resolveApiBaseOrigin(
  accountOrigin: string | null | undefined,
  podBaseUrl: string | null | undefined,
): string {
  const fromAccount = validateInviteIssuerOrigin(accountOrigin)
  if (fromAccount) return fromAccount
  const fromPod = validateInviteIssuerOrigin(podBaseUrl)
  if (fromPod) return fromPod
  return resolveDefaultInviteIssuerOrigin()
}

export function GroupInviteLinkSection({
  roomId,
  roomName,
  storageBinding,
  roomContainer,
  chatIri,
  threadIri,
  defaultOpen = false,
  openRequest,
  onOpenRequestConsumed,
}: GroupInviteLinkSectionProps) {
  const { toast } = useToast()
  const { db } = useSolidDatabase()
  const { session } = useSession()
  const matrixAccess = usePodInterfaceAccess()

  const podBaseUrl = db ? resolveCurrentPodBaseUrl(db) : null
  const apiBaseOrigin = useMemo(
    () => resolveApiBaseOrigin(matrixAccess?.accountOrigin(), podBaseUrl),
    [matrixAccess, podBaseUrl],
  )
  const matrixAccessRef = useRef(matrixAccess)
  matrixAccessRef.current = matrixAccess
  const sessionFetchRef = useRef(session.fetch)
  sessionFetchRef.current = session.fetch

  const [open, setOpen] = useState(defaultOpen || Boolean(openRequest && openRequest > 0))

  useEffect(() => {
    if (!openRequest || openRequest <= 0) return
    setOpen(true)
    onOpenRequestConsumed?.()
  }, [openRequest, onOpenRequestConsumed])
  const [joinMode, setJoinMode] = useState<InviteJoinMode>('auto_grant')
  const [expiresInSeconds, setExpiresInSeconds] = useState<number>(INVITE_EXPIRY_OPTIONS[2].seconds)
  const [maxUses, setMaxUses] = useState<number>(INVITE_MAX_USES_OPTIONS[2])
  const [allowSuperAgentJoin, setAllowSuperAgentJoin] = useState(true)
  const [showOptions, setShowOptions] = useState(false)

  const [invites, setInvites] = useState<RoomInviteRecord[]>([])
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [authorizing, setAuthorizing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedInvite, setSelectedInvite] = useState<RoomInviteRecord | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const hasMatrixAuth = Boolean(matrixAccess?.get())
  const activeInvites = useMemo(
    () => invites.filter((item) => item.status === 'active'),
    [invites],
  )

  const fetchInvites = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const rawItems = await listRoomInvites({
        apiBaseUrl: apiBaseOrigin,
        roomId,
        access: matrixAccessRef.current,
        sessionFetch: sessionFetchRef.current,
      })
      const tokenCache = readRoomTokenCache(roomId)
      const items = rawItems.map((item) => {
        if (item.token) {
          tokenCache.set(item.inviteId, item.token)
          return item
        }
        const cachedToken = tokenCache.get(item.inviteId)
        return cachedToken ? { ...item, token: cachedToken } : item
      })
      writeRoomTokenCache(roomId, tokenCache)
      setInvites(items)
      setSelectedInvite((current) => {
        if (current) {
          return items.find((item) => item.inviteId === current.inviteId) ?? null
        }
        return items.find((item) => item.status === 'active' && item.token) ?? null
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '读取邀请链接失败。')
    } finally {
      setLoading(false)
    }
  }, [apiBaseOrigin, roomId])

  useEffect(() => {
    if (!open) return
    void fetchInvites()
  }, [open, fetchInvites])

  const handleAuthorize = async () => {
    if (!matrixAccess) return
    setAuthorizing(true)
    setError(null)
    try {
      await matrixAccess.authorize()
      await fetchInvites()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '群聊管理授权未完成。')
    } finally {
      setAuthorizing(false)
    }
  }

  const handleCreate = async () => {
    setCreating(true)
    setError(null)
    try {
      if (joinMode === 'auto_grant' && matrixAccess) {
        await ensureOwnerTaskCredentialGrant({
          apiBaseUrl: apiBaseOrigin,
          access: matrixAccess,
          sessionFetch: session.fetch,
        })
      }
      const created = await createRoomInvite({
        apiBaseUrl: apiBaseOrigin,
        roomId,
        access: matrixAccess,
        sessionFetch: session.fetch,
        input: {
          roomName,
          joinMode,
          allowSuperAgentJoin,
          expiresInSeconds,
          maxUses,
          storageBinding: storageBinding ?? podBaseUrl,
          roomContainer,
          chatIri,
          threadIri,
        },
      })
      if (created.token) {
        rememberInviteToken(roomId, created.inviteId, created.token)
      }
      setInvites((current) => [created, ...current.filter((item) => item.inviteId !== created.inviteId)])
      setSelectedInvite(created)
      toast({ description: '邀请链接已生成。' })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '生成邀请链接失败。')
    } finally {
      setCreating(false)
    }
  }

  const handleRevoke = async (invite: RoomInviteRecord) => {
    setRevokingId(invite.inviteId)
    setError(null)
    try {
      await revokeRoomInvite({
        apiBaseUrl: apiBaseOrigin,
        roomId,
        inviteId: invite.inviteId,
        access: matrixAccess,
        sessionFetch: session.fetch,
      })
      forgetInviteToken(roomId, invite.inviteId)
      setInvites((current) => current.filter((item) => item.inviteId !== invite.inviteId))
      setSelectedInvite((current) => (current?.inviteId === invite.inviteId ? null : current))
      toast({ description: '已撤销该邀请链接。' })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '撤销邀请链接失败。')
    } finally {
      setRevokingId(null)
    }
  }

  const getInviteUrl = (invite: RoomInviteRecord): string => (
    buildInviteLinkUrl({
      token: invite.token,
      issuerOrigin: apiBaseOrigin,
    })
  )

  const handleCopy = async (invite: RoomInviteRecord) => {
    try {
      const url = getInviteUrl(invite)
      await navigator.clipboard.writeText(url)
      setCopiedId(invite.inviteId)
      window.setTimeout(() => {
        setCopiedId((current) => (current === invite.inviteId ? null : current))
      }, 2000)
      toast({ description: '邀请链接已复制。' })
    } catch {
      toast({ description: '复制失败，请手动选中链接复制。', variant: 'destructive' })
    }
  }

  const canWebShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  const handleShare = async (invite: RoomInviteRecord) => {
    if (!canWebShare) return
    try {
      const url = getInviteUrl(invite)
      await navigator.share({
        title: `邀请你加入「${roomName}」`,
        text: `点击链接加入 LinX 群聊「${roomName}」`,
        url,
      })
    } catch (cause) {
      if (cause && typeof cause === 'object' && (cause as { name?: string }).name === 'AbortError') {
        return
      }
      toast({ description: '暂无法唤起系统分享，请复制链接发送。', variant: 'destructive' })
    }
  }

  const selectedUrl = selectedInvite?.token
    ? (() => {
        try {
          return getInviteUrl(selectedInvite)
        } catch {
          return null
        }
      })()
    : null

  const selectedExpiryLabel = INVITE_EXPIRY_OPTIONS.find((item) => item.seconds === expiresInSeconds)?.label ?? '7天'
  const optionsSummary = [
    selectedExpiryLabel,
    `${maxUses}人`,
    joinMode === 'auto_grant' ? '免审批' : '需审批',
    allowSuperAgentJoin ? '可携助手' : '仅真人',
  ].join(' · ')
  const isDefaultOptions = (
    joinMode === 'auto_grant'
    && allowSuperAgentJoin
    && expiresInSeconds === INVITE_EXPIRY_OPTIONS[2].seconds
    && maxUses === INVITE_MAX_USES_OPTIONS[2]
  )

  return (
    <>
      <InfoGroup title="群聊邀请">
        <InfoRow
          label="邀请链接"
          value={activeInvites.length > 0 ? `${activeInvites.length} 个有效` : '生成链接'}
          onClick={() => setOpen(true)}
          last
        />
      </InfoGroup>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Link2 className="h-4 w-4 text-primary" aria-hidden="true" />
              群聊邀请链接
            </DialogTitle>
            <DialogDescription className="text-xs">
              邀请新成员加入「{roomName}」。链接仅授予群聊空间访问权限，可随时撤销。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {!hasMatrixAuth && matrixAccess ? (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary/5 p-3 text-xs">
                <span className="flex items-center gap-2 text-foreground">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  生成或撤销链接前，需先授权群聊服务访问当前空间。
                </span>
                <Button size="sm" variant="outline" className="h-7 shrink-0 text-xs max-md:min-h-11 max-md:px-3" disabled={authorizing} onClick={() => void handleAuthorize()}>
                  {authorizing ? '授权中…' : '立即授权'}
                </Button>
              </div>
            ) : null}

            {/* Primary Action + Collapsible Invite Creation Options */}
            <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-3.5">
              <Button
                type="button"
                className="w-full max-md:min-h-11"
                disabled={creating}
                onClick={() => void handleCreate()}
              >
                {creating ? '正在生成…' : '生成邀请链接'}
              </Button>

              <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-muted-foreground">
                <span className="min-w-0 truncate">
                  {isDefaultOptions ? `默认：${optionsSummary}` : optionsSummary}
                </span>
                <button
                  type="button"
                  aria-expanded={showOptions}
                  onClick={() => setShowOptions((current) => !current)}
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium text-foreground hover:bg-muted max-md:min-h-11 max-md:px-2.5"
                >
                  <span>自定义设置</span>
                  {showOptions ? (
                    <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>

              {joinMode === 'auto_grant' ? (
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  免审批直入将授权当前服务器代为向新成员开通本群目录权限
                </p>
              ) : null}

              {showOptions ? (
                <div className="space-y-3 border-t border-border/60 pt-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">持链接直接进群（免审批）</p>
                      <p className="text-[11px] text-muted-foreground">
                        {joinMode === 'auto_grant'
                          ? '对方打开链接登录或创建账号后即可直接加入。'
                          : '对方提交申请后，需由群主确认才可进入群聊。'}
                      </p>
                    </div>
                    <Switch
                      aria-label="持链接直接进群（免审批）"
                      checked={joinMode === 'auto_grant'}
                      onCheckedChange={(checked) => setJoinMode(checked ? 'auto_grant' : 'owner_approval')}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <p className="text-xs text-muted-foreground">有效期</p>
                    <div className="grid grid-cols-4 gap-1.5">
                      {INVITE_EXPIRY_OPTIONS.map((option) => (
                        <Button
                          key={option.seconds}
                          type="button"
                          size="sm"
                          variant={expiresInSeconds === option.seconds ? 'default' : 'outline'}
                          aria-pressed={expiresInSeconds === option.seconds}
                          className="h-8 text-xs max-md:min-h-11"
                          onClick={() => setExpiresInSeconds(option.seconds)}
                        >
                          {option.label}
                        </Button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <p className="text-xs text-muted-foreground">最多使用次数</p>
                    <div className="grid grid-cols-3 gap-1.5">
                      {INVITE_MAX_USES_OPTIONS.map((count) => (
                        <Button
                          key={count}
                          type="button"
                          size="sm"
                          variant={maxUses === count ? 'default' : 'outline'}
                          aria-pressed={maxUses === count}
                          className="h-8 text-xs max-md:min-h-11"
                          onClick={() => setMaxUses(count)}
                        >
                          {count} 次
                        </Button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-1">
                    <div>
                      <p className="text-sm font-medium text-foreground">允许携带 AI 助手</p>
                      <p className="text-[11px] text-muted-foreground">允许受邀者将自己的 AI 助手一并拉入群聊。</p>
                    </div>
                    <Switch
                      aria-label="允许携带 AI 助手"
                      checked={allowSuperAgentJoin}
                      onCheckedChange={setAllowSuperAgentJoin}
                    />
                  </div>
                </div>
              ) : null}
            </div>

            {error ? (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            ) : null}

            {/* Selected Invite Preview & QR Code */}
            {selectedInvite && selectedUrl ? (
              <div data-testid="selected-invite-card" className="space-y-3 rounded-xl border border-border bg-card p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge variant={selectedInvite.joinMode === 'auto_grant' ? 'default' : 'secondary'}>
                      {selectedInvite.joinMode === 'auto_grant' ? '免审批直入' : '需群主确认'}
                    </Badge>
                    <Badge variant="outline">{statusBadgeLabel(selectedInvite.status)}</Badge>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    已用 {selectedInvite.usedCount}
                    {selectedInvite.maxUses !== null ? ` / ${selectedInvite.maxUses}` : ''}
                    {' · '}
                    {formatExpiry(selectedInvite.expiresAt)}
                  </span>
                </div>

                <div className="flex justify-center py-1">
                  <QrCodeSvg value={selectedUrl} size={160} label={`「${roomName}」邀请二维码`} />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    readOnly
                    aria-label="邀请链接地址"
                    value={selectedUrl}
                    className="h-9 min-w-0 flex-1 font-mono text-xs max-md:min-h-11"
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-9 shrink-0 gap-1.5 max-md:min-h-11"
                    onClick={() => void handleCopy(selectedInvite)}
                  >
                    {copiedId === selectedInvite.inviteId ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        已复制
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        复制链接
                      </>
                    )}
                  </Button>
                  {canWebShare ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      className="h-9 shrink-0 gap-1.5 max-md:min-h-11"
                      onClick={() => void handleShare(selectedInvite)}
                    >
                      <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                      分享
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* Active Invites List */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-medium text-muted-foreground">
                  有效邀请（{activeInvites.length}）
                </h4>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1 px-2 text-xs text-muted-foreground max-md:min-h-11 max-md:px-3"
                  disabled={loading}
                  onClick={() => void fetchInvites()}
                >
                  <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                  刷新
                </Button>
              </div>

              {loading && invites.length === 0 ? (
                <p className="py-3 text-center text-xs text-muted-foreground">正在加载邀请列表…</p>
              ) : activeInvites.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border/70 py-4 text-center text-xs text-muted-foreground">
                  暂无有效邀请链接
                </p>
              ) : (
                <ul className="space-y-2">
                  {activeInvites.map((invite) => {
                    const hasToken = Boolean(invite.token)
                    const expiryLabel = formatCompactExpiry(invite.expiresAt)
                    const joinLabel = invite.joinMode === 'auto_grant' ? '免审批直入' : '需群主确认'
                    return (
                      <li
                        key={invite.inviteId}
                        data-testid={`invite-row-${invite.inviteId}`}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/70 px-3 py-2 text-xs"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-muted-foreground">
                          <span
                            title={joinLabel}
                            aria-label={joinLabel}
                            className="inline-flex items-center text-foreground"
                          >
                            {invite.joinMode === 'auto_grant' ? (
                              <ShieldCheck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                            ) : (
                              <Lock className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                            )}
                            <span className="sr-only">{joinLabel}</span>
                          </span>
                          {invite.allowSuperAgentJoin ? (
                            <span
                              title="允许携带 AI 助手"
                              aria-label="允许携带 AI 助手"
                              className="inline-flex items-center"
                            >
                              <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                              <span className="sr-only">允许携带 AI 助手</span>
                            </span>
                          ) : null}
                          <span
                            title={formatExpiry(invite.expiresAt)}
                            aria-label={formatExpiry(invite.expiresAt)}
                            className="inline-flex items-center gap-1 text-[11px]"
                          >
                            {invite.expiresAt === null ? (
                              <>
                                <InfinityIcon className="h-3.5 w-3.5" aria-hidden="true" />
                                <span className="sr-only">永久有效</span>
                              </>
                            ) : (
                              <>
                                <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                                <span>{expiryLabel}</span>
                              </>
                            )}
                          </span>
                          <span
                            title={`已使用 ${invite.usedCount}${invite.maxUses !== null ? ` / ${invite.maxUses}` : ''}`}
                            className="text-[11px] tabular-nums text-foreground"
                          >
                            {invite.usedCount}
                            {invite.maxUses !== null ? `/${invite.maxUses}` : ''}
                          </span>
                          {!hasToken ? (
                            <span className="text-[10px] text-muted-foreground">仅创建时可复制</span>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-0.5">
                          {hasToken ? (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-7 w-7 p-0 max-md:min-h-11 max-md:min-w-11"
                                aria-label="查看二维码"
                                onClick={() => setSelectedInvite(invite)}
                              >
                                <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                              </Button>
                              {canWebShare ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 w-7 p-0 max-md:min-h-11 max-md:min-w-11"
                                  aria-label="分享该邀请链接"
                                  onClick={() => void handleShare(invite)}
                                >
                                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-7 w-7 p-0 max-md:min-h-11 max-md:min-w-11"
                                aria-label="复制该邀请链接"
                                onClick={() => void handleCopy(invite)}
                              >
                                {copiedId === invite.inviteId ? (
                                  <Check className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                              </Button>
                            </>
                          ) : null}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 w-7 p-0 text-destructive hover:text-destructive max-md:min-h-11 max-md:min-w-11"
                            aria-label="撤销邀请"
                            disabled={revokingId === invite.inviteId}
                            onClick={() => void handleRevoke(invite)}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
