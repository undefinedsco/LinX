import { useEffect, useState } from 'react'
import { AlertCircle, GitFork, Info, ShieldCheck, WifiOff, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { MatrixAuthorizationBanner, type MatrixAuthorizationState } from './MatrixAuthorizationBanner'
import type { ConversationBannerKind } from './conversation-banner'
import type { HostHarnessContinuationError, HostHarnessContinuationMode } from './host-harness-conversation'
import { HOST_SESSION_TAKEOVER_CONFIRM_TEXT } from './HostSessionControlBar'

export interface ConversationBannerRuntime extends MatrixAuthorizationState {
  serviceAccessError: string | null
  isGrantingServiceAccess: boolean
  grantServiceAccess: () => Promise<unknown>
  reconnectStatus: 'idle' | 'syncing' | 'error'
  hostSessionContinuationError?: HostHarnessContinuationError | null
  retryingHostSessionMode?: HostHarnessContinuationMode | null
  dismissHostSessionContinuationError?: () => void
}

export interface ConversationBannerProps {
  kind: ConversationBannerKind | null
  runtime: ConversationBannerRuntime
  loadErrorMessage: string | null
  onRetryLoad: () => void
  onSynchronize: () => Promise<unknown>
  onRetryHostSessionContinuation?: (mode: HostHarnessContinuationMode) => void
}

function describeContinuationBanner(error: HostHarnessContinuationError): {
  title: string
  subtitle?: string
  primaryResumeLabel: string
} {
  if (error.code === 'session_busy') {
    return {
      title: '电脑端正在使用此会话，无法原地续聊',
      subtitle: error.canTakeover
        ? '可 FORK 出新分支继续，或结束电脑端进程接管此会话。'
        : '可用最近上下文新开分支继续对话，不影响电脑端当前窗口。',
      primaryResumeLabel: '重试',
    }
  }
  if (error.code === 'device_offline') {
    return {
      title: '宿主机未在线，暂时无法续聊',
      subtitle: '确认电脑上已运行 xpod worker 后点重试。',
      primaryResumeLabel: '重试发送',
    }
  }
  return {
    title: error.message,
    primaryResumeLabel: '重试',
  }
}

export function ConversationBanner({
  kind,
  runtime,
  loadErrorMessage,
  onRetryLoad,
  onSynchronize,
  onRetryHostSessionContinuation,
}: ConversationBannerProps) {
  const [confirmingTakeover, setConfirmingTakeover] = useState(false)
  const continuationError = runtime.hostSessionContinuationError ?? null

  useEffect(() => {
    setConfirmingTakeover(false)
  }, [continuationError, kind])

  if (kind === 'load-error') {
    return (
      <div role="alert" className="mx-3 mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border bg-background/95 px-3 py-2 text-sm shadow-sm">
        <span className="min-w-0 flex-1 break-words">{loadErrorMessage ?? '读不到这个聊天的消息。'}</span>
        <Button size="sm" variant="outline" className="shrink-0 max-md:min-h-11 max-md:px-4" onClick={onRetryLoad}>重试</Button>
      </div>
    )
  }
  if (kind === 'matrix-authorization') return <MatrixAuthorizationBanner runtime={runtime} />
  if (kind === 'service-access') {
    return (
      <div role="alert" className="mx-3 mt-3 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border bg-background/95 px-4 py-3 shadow-sm">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
          <div className="min-w-0">
            <p className="text-sm font-medium">允许 AI 服务读取模型配置</p>
            <p className="text-xs text-muted-foreground">仅授权当前空间中的模型配置。授权后请重新发送刚才的消息。</p>
            {runtime.serviceAccessError ? <p className="mt-1 text-xs text-destructive">{runtime.serviceAccessError}</p> : null}
          </div>
        </div>
        <Button size="sm" className="shrink-0 max-md:min-h-11 max-md:px-4" disabled={runtime.isGrantingServiceAccess} onClick={() => void runtime.grantServiceAccess().then(() => onSynchronize()).catch(() => undefined)}>
          {runtime.isGrantingServiceAccess ? '正在授权…' : '允许并继续'}
        </Button>
      </div>
    )
  }
  if (kind === 'offline') {
    return (
      <div role="alert" className="mx-3 mt-3 flex shrink-0 items-center gap-2 rounded-lg border bg-background/95 px-3 py-2 text-sm shadow-sm">
        <WifiOff className="size-4 shrink-0" /><span>网络已断开。现在发送会失败，连上后请重新发送。</span>
      </div>
    )
  }
  if (kind === 'host-session-continuation' && runtime.hostSessionContinuationError) {
    const error = runtime.hostSessionContinuationError
    const copy = describeContinuationBanner(error)
    const retryingMode = runtime.retryingHostSessionMode ?? null
    const busy = retryingMode !== null
    return (
      <div role="alert" data-testid="host-session-continuation-banner" className="mx-3 mt-3 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-background/95 px-4 py-3 shadow-sm">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          {confirmingTakeover ? (
            <Zap className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          ) : error.canFork ? (
            <GitFork className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          ) : (
            <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">
              {confirmingTakeover ? HOST_SESSION_TAKEOVER_CONFIRM_TEXT : copy.title}
            </p>
            {!confirmingTakeover && copy.subtitle ? <p className="mt-0.5 text-xs text-muted-foreground">{copy.subtitle}</p> : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {confirmingTakeover ? (
            <>
              <Button
                size="sm"
                variant="destructive"
                className="max-md:min-h-11 max-md:px-4"
                disabled={busy}
                onClick={() => {
                  setConfirmingTakeover(false)
                  onRetryHostSessionContinuation?.('takeover')
                }}
              >
                {retryingMode === 'takeover' ? '正在接管…' : '确认接管'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="max-md:min-h-11 max-md:px-3"
                onClick={() => setConfirmingTakeover(false)}
              >
                取消
              </Button>
            </>
          ) : (
            <>
              {error.canFork ? (
                <Button
                  size="sm"
                  className="max-md:min-h-11 max-md:px-4"
                  disabled={busy}
                  onClick={() => onRetryHostSessionContinuation?.('fork')}
                >
                  {retryingMode === 'fork' ? '正在 FORK…' : 'FORK 出来'}
                </Button>
              ) : null}
              {error.canTakeover ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="border-amber-500/40 text-amber-700 hover:bg-amber-500/10 dark:text-amber-300 max-md:min-h-11 max-md:px-4"
                  disabled={busy}
                  onClick={() => setConfirmingTakeover(true)}
                >
                  {retryingMode === 'takeover' ? '正在接管…' : '杀掉接过来'}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant={error.canFork || error.canTakeover ? 'outline' : 'default'}
                className="max-md:min-h-11 max-md:px-4"
                disabled={busy}
                onClick={() => onRetryHostSessionContinuation?.('resume')}
              >
                {retryingMode === 'resume' ? '正在重试…' : copy.primaryResumeLabel}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="max-md:min-h-11 max-md:px-3"
                onClick={() => {
                  setConfirmingTakeover(false)
                  runtime.dismissHostSessionContinuationError?.()
                }}
              >
                关闭
              </Button>
            </>
          )}
        </div>
      </div>
    )
  }
  if (kind === 'host-session-readonly') {
    return (
      <div role="status" data-testid="host-session-readonly-banner" className="mx-3 mt-3 flex shrink-0 items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        <Info className="size-4 shrink-0" aria-hidden="true" />
        <span>此会话为只读记录，不支持直接续聊</span>
      </div>
    )
  }
  if (kind === 'reconnect') {
    return (
      <div
        role={runtime.reconnectStatus === 'error' ? 'alert' : 'status'}
        className="mx-3 mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border bg-background/95 px-3 py-2 text-sm shadow-sm"
      >
        <span className="min-w-0 flex-1 break-words">{runtime.reconnectStatus === 'syncing' ? '连接已恢复，正在同步最新消息…' : '连接已恢复，但消息同步失败。'}</span>
        {runtime.reconnectStatus === 'error' ? (
          <Button size="sm" variant="outline" className="shrink-0 max-md:min-h-11 max-md:px-4" onClick={() => void onSynchronize()}>重试同步</Button>
        ) : null}
      </div>
    )
  }
  return null
}
