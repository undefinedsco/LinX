import { useEffect, useState } from 'react'
import { Eye, GitFork, RotateCcw, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { HostHarnessContinuationMode, HostHarnessControlCapabilities } from './host-harness-conversation'

export type HostSessionControlMode = 'resume' | 'view-only' | 'takeover' | 'fork'

export interface HostSessionControlBarProps {
  capabilities: HostHarnessControlCapabilities
  mode: HostSessionControlMode
  retryingMode?: HostHarnessContinuationMode | null
  onModeChange: (mode: HostSessionControlMode) => void
  onConfirmTakeover?: () => void
}

export const HOST_SESSION_FORK_PLACEHOLDER = '输入消息，带着当前上下文 FORK 出新会话…'
export const HOST_SESSION_TAKEOVER_PLACEHOLDER = '输入消息，发送后将结束电脑端进程并接管…'
export const HOST_SESSION_TAKEOVER_CONFIRM_TEXT = '确认结束电脑端进程并接管此会话？'

export function getHostSessionComposerCopy(params: {
  isHostHarness: boolean
  mode: HostSessionControlMode
  capabilities: HostHarnessControlCapabilities
}): { sendLocked: boolean; disabledReason?: string; placeholder?: string } {
  if (!params.isHostHarness) return { sendLocked: false }
  if (params.mode === 'view-only') {
    const disabledReason = params.capabilities.isReadOnly
      ? (params.capabilities.canFork
          ? '此会话为只读记录，点击上方「FORK 出来」可新开分支继续'
          : '此会话为只读记录，暂不支持续聊')
      : '当前为只读模式，仅实时同步，不会影响电脑端'
    return { sendLocked: true, disabledReason }
  }
  if (params.mode === 'fork') {
    return { sendLocked: false, placeholder: HOST_SESSION_FORK_PLACEHOLDER }
  }
  if (params.mode === 'takeover') {
    return { sendLocked: false, placeholder: HOST_SESSION_TAKEOVER_PLACEHOLDER }
  }
  return { sendLocked: false }
}

function describeSessionStatus(capabilities: HostHarnessControlCapabilities): string {
  const status = capabilities.sessionStatus?.toLowerCase()
  if (status === 'active' || status === 'running' || status === 'in_progress' || status === 'working') {
    return '电脑端运行中'
  }
  if (status === 'waiting_input' || status === 'waiting') {
    return '等待输入'
  }
  return '宿主机在线会话'
}

export function HostSessionControlBar({
  capabilities,
  mode,
  retryingMode = null,
  onModeChange,
  onConfirmTakeover,
}: HostSessionControlBarProps) {
  const [confirmingTakeover, setConfirmingTakeover] = useState(false)
  const busy = retryingMode !== null

  useEffect(() => {
    if (!capabilities.canTakeover || mode === 'takeover' || mode === 'fork') {
      setConfirmingTakeover(false)
    }
  }, [capabilities.canTakeover, mode])

  const exitMode = capabilities.isReadOnly ? 'view-only' : 'resume'

  if (confirmingTakeover) {
    return (
      <div
        role="alertdialog"
        aria-label="确认接管会话"
        data-testid="host-session-takeover-confirm"
        className="mx-3 mt-2 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-foreground"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Zap className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <span className="font-medium">{HOST_SESSION_TAKEOVER_CONFIRM_TEXT}</span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="destructive"
            className="max-md:min-h-11 max-md:px-4"
            disabled={busy}
            onClick={() => {
              setConfirmingTakeover(false)
              if (onConfirmTakeover) {
                onConfirmTakeover()
              } else {
                onModeChange('takeover')
              }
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
        </div>
      </div>
    )
  }

  if (mode === 'fork') {
    return (
      <div
        role="status"
        data-testid="host-session-control-bar"
        className="mx-3 mt-2 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs"
      >
        <span data-testid="host-session-fork-pill" className="inline-flex min-w-0 items-center gap-1.5 font-medium text-primary">
          <GitFork className="size-3.5 shrink-0" aria-hidden="true" />
          <span>FORK 模式 · 将新开可续聊分支</span>
        </span>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 shrink-0 px-2.5 text-xs max-md:min-h-11 max-md:px-4"
          onClick={() => onModeChange(exitMode)}
        >
          退出
        </Button>
      </div>
    )
  }

  if (mode === 'takeover') {
    return (
      <div
        role="status"
        data-testid="host-session-control-bar"
        className="mx-3 mt-2 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs"
      >
        <span data-testid="host-session-takeover-pill" className="inline-flex min-w-0 items-center gap-1.5 font-medium text-amber-700 dark:text-amber-300">
          <Zap className="size-3.5 shrink-0" aria-hidden="true" />
          <span>接管模式 · 下条消息将结束电脑端进程并接管</span>
        </span>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 shrink-0 px-2.5 text-xs max-md:min-h-11 max-md:px-4"
          onClick={() => onModeChange('resume')}
        >
          取消
        </Button>
      </div>
    )
  }

  const isViewOnly = mode === 'view-only'

  return (
    <div
      role="region"
      aria-label="宿主机控制模式"
      data-testid="host-session-control-bar"
      className="mx-3 mt-2 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <Eye className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">
          {isViewOnly
            ? (capabilities.isReadOnly ? '此会话为只读记录，仅实时同步' : '只读模式 · 仅实时同步，不影响电脑端')
            : describeSessionStatus(capabilities)}
        </span>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {isViewOnly ? (
          !capabilities.isReadOnly ? (
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs max-md:min-h-11 max-md:px-3"
              disabled={busy}
              onClick={() => onModeChange('resume')}
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              <span>恢复续聊</span>
            </Button>
          ) : null
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2.5 text-xs max-md:min-h-11 max-md:px-3"
            disabled={busy}
            onClick={() => onModeChange('view-only')}
          >
            <Eye className="size-3" aria-hidden="true" />
            <span>只读</span>
          </Button>
        )}
        {capabilities.canTakeover ? (
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1 border-amber-500/40 px-2.5 text-xs text-amber-700 hover:bg-amber-500/10 dark:text-amber-300 max-md:min-h-11 max-md:px-3"
            disabled={busy}
            onClick={() => setConfirmingTakeover(true)}
          >
            <Zap className="size-3" aria-hidden="true" />
            <span>杀掉接过来</span>
          </Button>
        ) : null}
        {capabilities.canFork ? (
          <Button
            size="sm"
            variant={isViewOnly ? 'default' : 'outline'}
            className="h-7 gap-1 px-2.5 text-xs max-md:min-h-11 max-md:px-3"
            disabled={busy}
            onClick={() => onModeChange('fork')}
          >
            <GitFork className="size-3" aria-hidden="true" />
            <span>FORK 出来</span>
          </Button>
        ) : null}
      </div>
    </div>
  )
}
