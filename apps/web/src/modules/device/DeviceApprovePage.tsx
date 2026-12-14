import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ArrowLeft, CheckCircle2, Laptop, QrCode, Server, ShieldCheck, Smartphone, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useSession } from '@/providers/solid-session-provider'
import { getPendingPostLoginPath, setPendingPostLoginPath } from '@/modules/login/login-utils'
import { usePwaEnvironment } from '@/lib/pwa/pwa-runtime'
import { PwaGuideDialog } from '@/modules/layout/PwaGuideDialog'

export type DeviceRole = 'workstation' | 'controller'

export interface DeviceApprovePageProps {
  initialCode?: string
}

/** Normalizes 8-char user codes like `ab12cd34` into `AB12-CD34`. */
export function formatDeviceVerificationCode(raw: string): string {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
  if (cleaned.length <= 4) return cleaned
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`
}

export function resolveDeviceApiOrigin(webId?: string | null): string {
  if (webId) {
    try {
      const url = new URL(webId)
      return url.origin
    } catch {
      // fall through
    }
  }
  if (typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null') {
    return window.location.origin
  }
  return ''
}

type SubmitState =
  | { kind: 'idle' }
  | { kind: 'submitting'; decision: 'approved' | 'rejected' }
  | { kind: 'approved'; deviceName?: string }
  | { kind: 'rejected' }
  | { kind: 'error'; message: string }

function resolveInitialDeviceCode(initialCode: string): string {
  const direct = formatDeviceVerificationCode(initialCode)
  if (direct) return direct
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search)
    const fromLocation = formatDeviceVerificationCode(params.get('code') ?? params.get('user_code') ?? '')
    if (fromLocation) return fromLocation
  }
  const pendingPath = getPendingPostLoginPath()
  if (pendingPath && pendingPath.startsWith('/device')) {
    try {
      const parsed = new URL(pendingPath, 'https://linx.local')
      const fromPending = formatDeviceVerificationCode(parsed.searchParams.get('code') ?? '')
      if (fromPending) return fromPending
    } catch {
      // ignore
    }
  }
  return ''
}

/**
 * Headless device cross-device approval page (`/device?code=XXXX-YYYY`).
 * Implements the single forward OAuth Device Grant flow:
 * headless workstation prints QR + 8-char code -> logged-in phone or laptop approves here.
 */
export function DeviceApprovePage({ initialCode = '' }: DeviceApprovePageProps) {
  const navigate = useNavigate()
  const { session, sessionRequestInProgress } = useSession()
  const { env } = usePwaEnvironment()

  const [code, setCode] = useState(() => resolveInitialDeviceCode(initialCode))
  const [role, setRole] = useState<DeviceRole>('workstation')
  const [workspaceHint, setWorkspaceHint] = useState('~/develop')
  const [submitState, setSubmitState] = useState<SubmitState>({ kind: 'idle' })
  const [pwaGuideOpen, setPwaGuideOpen] = useState(false)

  useEffect(() => {
    if (initialCode) {
      setCode(formatDeviceVerificationCode(initialCode))
    }
  }, [initialCode])

  const isLoggedIn = Boolean(session.info.isLoggedIn && !sessionRequestInProgress)
  const normalizedCode = useMemo(() => formatDeviceVerificationCode(code), [code])
  const isCodeComplete = normalizedCode.replace('-', '').length === 8

  // Preserve `/device?code=...` across same-page Redirect OIDC login on phones & HarmonyOS browsers.
  useEffect(() => {
    if (sessionRequestInProgress || session.info.isLoggedIn) return
    const targetPath = normalizedCode
      ? `/device?code=${encodeURIComponent(normalizedCode)}`
      : '/device'
    setPendingPostLoginPath(targetPath)
  }, [normalizedCode, session.info.isLoggedIn, sessionRequestInProgress])

  const submitDecision = async (decision: 'approved' | 'rejected') => {
    if (!isCodeComplete || !isLoggedIn) return
    setSubmitState({ kind: 'submitting', decision })

    const apiOrigin = resolveDeviceApiOrigin(session.info.webId)
    const endpoint = `${apiOrigin}/api/device/${decision === 'approved' ? 'approve' : 'reject'}`
    const fetcher = session.fetch ?? fetch

    try {
      const response = await fetcher(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userCode: normalizedCode,
          role,
          workspacePaths: workspaceHint.trim() ? [workspaceHint.trim()] : [],
        }),
      })

      if (!response.ok) {
        if (response.status === 404 || response.status === 501) {
          setSubmitState({
            kind: 'error',
            message: '当前 Pod 服务端尚未开启无头设备配对接口（/api/device/approve），请确认 Xpod 已升级至支持设备码的版本。',
          })
          return
        }
        const detail = await response.text().catch(() => '')
        setSubmitState({
          kind: 'error',
          message: detail.trim() || `请求被服务端拒绝（HTTP ${response.status}），请检查核对码是否已过期。`,
        })
        return
      }

      const payload = await response.json().catch(() => ({} as Record<string, unknown>)) as Record<string, unknown>
      if (decision === 'approved') {
        setSubmitState({
          kind: 'approved',
          deviceName: typeof payload.deviceName === 'string' ? payload.deviceName : undefined,
        })
      } else {
        setSubmitState({ kind: 'rejected' })
      }
    } catch (error) {
      const message = error instanceof Error && error.message
        ? error.message
        : '网络连接失败，请稍后重试。'
      setSubmitState({ kind: 'error', message })
    }
  }

  return (
    <div className="min-h-app-viewport bg-background px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))] text-foreground">
      <div className="mx-auto flex w-full max-w-md flex-col gap-4">
        <header className="flex items-center justify-between">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-9 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => void navigate({ to: '/$microAppId', params: { microAppId: 'chat' } })}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            返回 LinX
          </Button>
          <span className="text-xs text-muted-foreground">无头设备配对</span>
        </header>

        <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <QrCode className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-semibold text-foreground">批准无头设备接入你的 Pod</h1>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                你正在用当前已登录设备，替运行 <code className="rounded bg-muted px-1 py-0.5 text-[11px]">xpod login --device</code> 的无头主机批准接入许可。
              </p>
            </div>
          </div>

          {!isLoggedIn ? (
            <div role="status" className="mt-5 rounded-xl border border-primary/25 bg-primary/5 p-4 text-xs leading-relaxed text-foreground">
              <p className="font-medium">请先登录你的 LinX 账号</p>
              <p className="mt-1 text-muted-foreground">
                登录完成后会自动回到此页，并保留核对码 {normalizedCode || '（扫码自动填入）'}。
              </p>
            </div>
          ) : submitState.kind === 'approved' ? (
            <div data-testid="device-approved-receipt" className="mt-5 space-y-4">
              <div className="rounded-xl border border-success/30 bg-success/10 p-4">
                <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />
                  {submitState.deviceName ? `${submitState.deviceName} 已批准接入` : '设备已批准接入'}
                </p>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  核对码 <span className="font-mono font-medium text-foreground">{normalizedCode}</span> 已生效，无头主机将在几秒内自动上线。
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <Button onClick={() => void navigate({ to: '/$microAppId', params: { microAppId: 'chat' } })}>
                  回到 POA 对话
                </Button>
                {!env.isStandalone ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="gap-1.5"
                    onClick={() => setPwaGuideOpen(true)}
                  >
                    <Smartphone className="h-4 w-4" aria-hidden="true" />
                    添加到主屏幕，锁屏接收审批提醒
                  </Button>
                ) : null}
              </div>
            </div>
          ) : submitState.kind === 'rejected' ? (
            <div data-testid="device-rejected-receipt" className="mt-5 space-y-4">
              <div className="rounded-xl border border-border bg-muted/40 p-4">
                <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <XCircle className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  已拒绝该设备的接入申请
                </p>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  核对码 {normalizedCode} 已作废，未向该机器签发任何凭据。
                </p>
              </div>
              <Button variant="outline" className="w-full" onClick={() => void navigate({ to: '/$microAppId', params: { microAppId: 'chat' } })}>
                返回 LinX
              </Button>
            </div>
          ) : (
            <div className="mt-5 space-y-4">
              {/* 1. 8-char verification code */}
              <div className="space-y-1.5">
                <Label htmlFor="device-user-code" className="text-xs text-muted-foreground">
                  1. 核对 8 位配对码（与无头机终端一致）
                </Label>
                <Input
                  id="device-user-code"
                  value={normalizedCode}
                  onChange={(event) => setCode(formatDeviceVerificationCode(event.target.value))}
                  placeholder="XXXX-YYYY"
                  inputMode="text"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  className="h-12 text-center font-mono text-lg font-semibold tracking-[0.22em]"
                />
              </div>

              {/* 2. Role selection */}
              <fieldset className="space-y-2">
                <legend className="text-xs text-muted-foreground">2. 选择该设备的角色</legend>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    aria-pressed={role === 'workstation'}
                    onClick={() => setRole('workstation')}
                    className={role === 'workstation'
                      ? 'flex flex-col items-start gap-1 rounded-xl border border-primary bg-primary/10 p-3 text-left'
                      : 'flex flex-col items-start gap-1 rounded-xl border border-border bg-background p-3 text-left hover:bg-muted/50'}
                  >
                    <Server className="h-4 w-4 text-primary" aria-hidden="true" />
                    <span className="text-xs font-semibold text-foreground">执行工作站</span>
                    <span className="text-[11px] text-muted-foreground">常驻主机 / 并发编码</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={role === 'controller'}
                    onClick={() => setRole('controller')}
                    className={role === 'controller'
                      ? 'flex flex-col items-start gap-1 rounded-xl border border-primary bg-primary/10 p-3 text-left'
                      : 'flex flex-col items-start gap-1 rounded-xl border border-border bg-background p-3 text-left hover:bg-muted/50'}
                  >
                    <Laptop className="h-4 w-4 text-primary" aria-hidden="true" />
                    <span className="text-xs font-semibold text-foreground">移动控制端</span>
                    <span className="text-[11px] text-muted-foreground">随身笔记本 / 终端</span>
                  </button>
                </div>
              </fieldset>

              {/* 3. Workspace scope hint */}
              <div className="space-y-1.5">
                <Label htmlFor="device-workspace-scope" className="text-xs text-muted-foreground">
                  3. 授权工作目录范围（可选）
                </Label>
                <Input
                  id="device-workspace-scope"
                  value={workspaceHint}
                  onChange={(event) => setWorkspaceHint(event.target.value)}
                  placeholder="~/develop"
                  className="font-mono text-xs"
                />
                <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                  凭据仅限本设备使用，删除、推送等不可逆操作仍需经你审批。
                </p>
              </div>

              {submitState.kind === 'error' ? (
                <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive">
                  {submitState.message}
                </p>
              ) : null}

              {/* 4. Actions */}
              <div className="flex flex-col gap-2 pt-1">
                <Button
                  type="button"
                  disabled={!isCodeComplete || submitState.kind === 'submitting'}
                  onClick={() => void submitDecision('approved')}
                  className="h-11 w-full text-sm font-medium"
                >
                  {submitState.kind === 'submitting' && submitState.decision === 'approved'
                    ? '正在批准接入…'
                    : '批准接入'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!isCodeComplete || submitState.kind === 'submitting'}
                  onClick={() => void submitDecision('rejected')}
                  className="h-10 w-full text-sm"
                >
                  拒绝
                </Button>
              </div>
            </div>
          )}
        </section>
      </div>

      <PwaGuideDialog open={pwaGuideOpen} onOpenChange={setPwaGuideOpen} />
    </div>
  )
}

export default DeviceApprovePage
