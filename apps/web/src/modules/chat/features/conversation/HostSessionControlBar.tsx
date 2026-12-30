import { useEffect, useState } from 'react'
import { AlertCircle, GitFork, Lock, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  HOST_HARNESS_READONLY_SEND_MESSAGE,
  type HostHarnessContinuationError,
  type HostHarnessContinuationMode,
  type HostHarnessStatusBadgeKind,
} from './host-harness-conversation'

export const HOST_SESSION_TAKEOVER_CONFIRM_TEXT = '确认结束电脑端进程并接管此会话？'

export function HostSessionStatusBadge({
  kind,
  reason,
  className,
}: {
  kind: HostHarnessStatusBadgeKind
  reason?: string | null
  className?: string
}) {
  if (!kind) return null
  if (kind === 'readonly') {
    return (
      <span
        data-testid="host-session-status-badge"
        data-status="readonly"
        title={reason ?? undefined}
        className={cn(
          'inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium leading-none text-muted-foreground',
          className,
        )}
      >
        <Lock className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
        <span>只读</span>
      </span>
    )
  }
  return (
    <span
      data-testid="host-session-status-badge"
      data-status="active"
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium leading-none text-amber-700 dark:text-amber-300',
        className,
      )}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
      <span>运行中</span>
    </span>
  )
}

export interface HostSessionSendChoiceCardProps {
  error: HostHarnessContinuationError
  retryingMode?: HostHarnessContinuationMode | null
  onChooseMode: (mode: HostHarnessContinuationMode) => void
  onKeepReadOnly: () => void
}

function describeChoiceCard(error: HostHarnessContinuationError): {
  title: string
  subtitle?: string
  showResumeRetry: boolean
  resumeLabel: string
} {
  if (error.code === 'session_readonly') {
    const trimmedMessage = error.message?.trim()
    const baseReason = trimmedMessage && trimmedMessage !== HOST_HARNESS_READONLY_SEND_MESSAGE
      ? trimmedMessage.replace(/[。.]$/u, '')
      : '该工具暂未开放原地续聊接口，当前仅同步历史记录'
    return {
      title: '当前会话仅支持只读，无法原地续聊',
      subtitle: error.canFork
        ? `${baseReason}。可点「FORK 出来」基于当前上下文新开分支继续对话。`
        : `${baseReason}。`,
      showResumeRetry: false,
      resumeLabel: '重试',
    }
  }
  if (error.code === 'session_busy') {
    return {
      title: '电脑端正在运行此会话，直接续聊会冲突',
      subtitle: error.canTakeover
        ? '点「FORK 出来」基于当前上下文新开一条继续；点「杀掉接过来」会尝试结束电脑端进程（远程托管会话可能无法接管，建议直接 FORK）。'
        : error.canFork
          ? '电脑端远程托管/锁定中，无法直接接管，请点「FORK 出来」基于当前上下文新开分支继续。'
          : error.message || '电脑端正在运行此会话，当前无法直接接管。',
      showResumeRetry: false,
      resumeLabel: '重试',
    }
  }
  if (error.code === 'device_offline') {
    return {
      title: '宿主机未在线，暂时无法续聊',
      subtitle: '确认电脑上已运行 xpod worker 后重试。',
      showResumeRetry: true,
      resumeLabel: '重试发送',
    }
  }
  if (error.code === 'execution_failed') {
    return {
      title: '续聊或接管失败',
      subtitle: error.message,
      showResumeRetry: true,
      resumeLabel: '重试',
    }
  }
  return {
    title: error.message,
    showResumeRetry: true,
    resumeLabel: '重试',
  }
}

export function HostSessionSendChoiceCard({
  error,
  retryingMode = null,
  onChooseMode,
  onKeepReadOnly,
}: HostSessionSendChoiceCardProps) {
  const [confirmingTakeover, setConfirmingTakeover] = useState(false)
  const busy = retryingMode !== null
  const copy = describeChoiceCard(error)

  useEffect(() => {
    setConfirmingTakeover(false)
  }, [error])

  return (
    <div
      role="alert"
      data-testid="host-session-send-choice-card"
      className="shrink-0 border-t border-amber-500/30 bg-background px-4 py-3"
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex w-full min-w-0 items-start gap-2 sm:flex-1">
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
            {!confirmingTakeover && copy.subtitle ? (
              <p className="mt-0.5 break-words text-xs text-muted-foreground">{copy.subtitle}</p>
            ) : null}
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
                  onChooseMode('takeover')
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
                  onClick={() => onChooseMode('fork')}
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
              {copy.showResumeRetry ? (
                <Button
                  size="sm"
                  variant={error.canFork ? 'outline' : 'default'}
                  className="max-md:min-h-11 max-md:px-4"
                  disabled={busy}
                  onClick={() => onChooseMode('resume')}
                >
                  {retryingMode === 'resume' ? '正在重试…' : copy.resumeLabel}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                className="max-md:min-h-11 max-md:px-3"
                onClick={() => {
                  setConfirmingTakeover(false)
                  onKeepReadOnly()
                }}
              >
                保持只读
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
