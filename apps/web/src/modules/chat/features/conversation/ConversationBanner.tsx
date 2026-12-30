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
  hostSessionReadOnlyReason?: string | null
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
      title: '电脑端正在运行此会话，直接续聊会冲突',
      subtitle: error.canTakeover
        ? '点「FORK 出来」基于当前上下文新开一条继续；点「杀掉接过来」会尝试结束电脑端进程（远程托管会话可能无法接管，建议直接 FORK）。'
        : error.canFork
          ? '电脑端远程托管/锁定中，无法直接接管，请点「FORK 出来」基于当前上下文新开分支继续。'
          : error.message || '电脑端正在运行此会话，当前无法直接接管。',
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
  if (error.code === 'execution_failed') {
    return {
      title: '续聊或接管失败',
      subtitle: error.message,
      primaryResumeLabel: '重试',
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
      <div role="alert" className="mx-3 mt-3 flex shrink-0 flex-col gap-2.5 rounded-lg border bg-background/95 px-3 py-2.5 text-sm shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <span className="w-full min-w-0 break-words sm:flex-1">{loadErrorMessage ?? '读不到这个聊天的消息。'}</span>
        <Button size="sm" variant="outline" className="self-start sm:shrink-0 sm:self-auto max-md:min-h-11 max-md:px-4" onClick={onRetryLoad}>重试</Button>
      </div>
    )
  }
  if (kind === 'matrix-authorization') return <MatrixAuthorizationBanner runtime={runtime} />
  if (kind === 'service-access') {
    return (
      <div role="alert" className="mx-3 mt-3 flex shrink-0 flex-col gap-2.5 rounded-xl border bg-background/95 px-4 py-3 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="flex w-full min-w-0 items-start gap-3 sm:flex-1">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-medium">允许 AI 服务读取模型配置</p>
            <p className="break-words text-xs text-muted-foreground">仅授权当前空间中的模型配置。授权后请重新发送刚才的消息。</p>
            {runtime.serviceAccessError ? <p className="mt-1 break-words text-xs text-destructive">{runtime.serviceAccessError}</p> : null}
          </div>
        </div>
        <Button size="sm" className="self-start sm:shrink-0 sm:self-auto max-md:min-h-11 max-md:px-4" disabled={runtime.isGrantingServiceAccess} onClick={() => void runtime.grantServiceAccess().then(() => onSynchronize()).catch(() => undefined)}>
          {runtime.isGrantingServiceAccess ? '正在授权…' : '允许并继续'}
        </Button>
      </div>
    )
  }
  if (kind === 'offline') {
    return (
      <div role="alert" className="mx-3 mt-3 flex shrink-0 items-start gap-2 rounded-lg border bg-background/95 px-3 py-2 text-sm shadow-sm sm:items-center">
        <WifiOff className="mt-0.5 size-4 shrink-0 sm:mt-0" /><span className="min-w-0 break-words">网络已断开。现在发送会失败，连上后请重新发送。</span>
      </div>
    )
  }
  if (kind === 'host-session-continuation' && runtime.hostSessionContinuationError) {
    const error = runtime.hostSessionContinuationError
    const copy = describeContinuationBanner(error)
    const retryingMode = runtime.retryingHostSessionMode ?? null
    const busy = retryingMode !== null
    return (
      <div role="alert" data-testid="host-session-continuation-banner" className="mx-3 mt-3 flex shrink-0 flex-col gap-2.5 rounded-xl border border-amber-500/30 bg-background/95 px-4 py-3 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="flex w-full min-w-0 items-start gap-2.5 sm:flex-1">
          {confirmingTakeover ? (
            <Zap className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          ) : error.canFork ? (
            <GitFork className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          ) : (
            <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-medium text-foreground">
              {confirmingTakeover ? HOST_SESSION_TAKEOVER_CONFIRM_TEXT : copy.title}
            </p>
            {!confirmingTakeover && copy.subtitle ? <p className="mt-0.5 break-words text-xs text-muted-foreground">{copy.subtitle}</p> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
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
      <div role="status" data-testid="host-session-readonly-banner" className="mx-3 mt-3 flex shrink-0 items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground sm:items-center">
        <Info className="mt-0.5 size-4 shrink-0 sm:mt-0" aria-hidden="true" />
        <span className="min-w-0 break-words">
          {runtime.hostSessionReadOnlyReason?.trim() || '该工具暂未开放原地续聊接口，当前仅支持查看历史记录，不支持直接续聊'}
        </span>
      </div>
    )
  }
  if (kind === 'reconnect') {
    return (
      <div
        role={runtime.reconnectStatus === 'error' ? 'alert' : 'status'}
        className="mx-3 mt-3 flex shrink-0 flex-col gap-2.5 rounded-lg border bg-background/95 px-3 py-2.5 text-sm shadow-sm sm:flex-row sm:items-center sm:justify-between"
      >
        <span className="w-full min-w-0 break-words sm:flex-1">{runtime.reconnectStatus === 'syncing' ? '连接已恢复，正在同步最新消息…' : '连接已恢复，但消息同步失败。'}</span>
        {runtime.reconnectStatus === 'error' ? (
          <Button size="sm" variant="outline" className="self-start sm:shrink-0 sm:self-auto max-md:min-h-11 max-md:px-4" onClick={() => void onSynchronize()}>重试同步</Button>
        ) : null}
      </div>
    )
  }
  return null
}
