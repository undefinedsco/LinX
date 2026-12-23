import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  ArrowLeft,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Laptop,
  Loader2,
  MessageCircle,
  Play,
  QrCode,
  RefreshCw,
  Send,
  ShieldAlert,
  Square,
  Terminal,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useSession } from '@/providers/solid-session-provider'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { useChatStore } from '@/modules/chat/store'
import { chatOps, LINX_DEFAULT_SECRETARY } from '@/modules/chat/collections'
import {
  DEFAULT_RUNNER_LABELS,
  pickPreferredRunner,
  resolveXpodApiOrigin,
  XpodTasksClient,
  type DiscoveredExecutionNode,
  type XpodDeviceCandidate,
  type XpodTaskRun,
  type XpodTaskStep,
  type XpodTaskSummary,
} from './xpod-tasks-client'

interface TaskDetailState {
  loading: boolean
  runs: XpodTaskRun[]
  stepsByRun: Record<string, XpodTaskStep[]>
  error?: string
}

function formatRunnerLabel(runner: string, runnerLabels?: Record<string, string>): string {
  const key = runner.toLowerCase()
  return runnerLabels?.[key] ?? DEFAULT_RUNNER_LABELS[key] ?? runner
}

function formatTaskStatus(status: string, waiting?: boolean): { label: string; className: string } {
  if (waiting || status === 'waiting_input') {
    return { label: '等你拍板', className: 'bg-primary/15 text-primary border-primary/30' }
  }
  switch (status) {
    case 'running':
    case 'queued':
    case 'active':
    case 'in_progress':
      return { label: '进行中', className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' }
    case 'completed':
    case 'succeeded':
    case 'done':
      return { label: '已完成', className: 'bg-muted text-muted-foreground border-border' }
    case 'failed':
    case 'error':
      return { label: '已失败', className: 'bg-destructive/15 text-destructive border-destructive/30' }
    case 'cancelled':
    case 'stopped':
      return { label: '已停止', className: 'bg-muted text-muted-foreground border-border' }
    default:
      return { label: status || '就绪', className: 'bg-muted text-muted-foreground border-border' }
  }
}

function formatUnixTime(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds)) return ''
  const ms = seconds > 1e12 ? seconds : seconds * 1000
  try {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

export function TasksWorkspacePage() {
  const navigate = useNavigate()
  const { session } = useSession()
  const { db } = useSolidDatabase()
  const selectChat = useChatStore((state) => state.selectChat)
  const selectThread = useChatStore((state) => state.selectThread)

  const webId = session.info.webId ?? null
  const podUrl = db ? resolveCurrentPodBaseUrl(db) : null
  const apiOrigin = useMemo(() => resolveXpodApiOrigin(podUrl, webId), [podUrl, webId])

  const client = useMemo(() => {
    if (!apiOrigin || !session.fetch) return null
    return new XpodTasksClient({
      apiOrigin,
      podUrl,
      authFetch: session.fetch,
    })
  }, [apiOrigin, podUrl, session.fetch])

  const [loading, setLoading] = useState(false)
  const [nodes, setNodes] = useState<DiscoveredExecutionNode[]>([])
  const [candidates, setCandidates] = useState<XpodDeviceCandidate[]>([])
  const [tasks, setTasks] = useState<XpodTaskSummary[]>([])
  const [coverageWarning, setCoverageWarning] = useState<string | null>(null)
  const [globalError, setGlobalError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Quick dispatch form
  const [instruction, setInstruction] = useState('')
  const [selectedDeviceId, setSelectedDeviceId] = useState('')
  const [selectedRunner, setSelectedRunner] = useState('')
  const [selectedRole, setSelectedRole] = useState<'superagent' | 'worker'>('superagent')
  const [workspaceInput, setWorkspaceInput] = useState('')
  const [dispatching, setDispatching] = useState(false)
  const [pairingDeviceId, setPairingDeviceId] = useState<string | null>(null)
  const [startingChatDeviceId, setStartingChatDeviceId] = useState<string | null>(null)

  // Expanded task details (runs & steps)
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null)
  const [detailsByTask, setDetailsByTask] = useState<Record<string, TaskDetailState>>({})
  const [confirmApproveRunId, setConfirmApproveRunId] = useState<string | null>(null)
  const [actionBusyId, setActionBusyId] = useState<string | null>(null)

  const onlineNodes = useMemo(() => nodes.filter((node) => node.online && node.runners.length > 0), [nodes])
  const activeNode = useMemo(
    () => onlineNodes.find((node) => node.deviceId === selectedDeviceId) ?? onlineNodes[0] ?? null,
    [onlineNodes, selectedDeviceId],
  )

  const refreshAll = useCallback(async (silent = false) => {
    if (!client) return
    if (!silent) {
      setLoading(true)
      setGlobalError(null)
    }
    try {
      const overview = await client.readTaskOverview()
      setNodes(overview.nodes)
      setCandidates(overview.candidates)
      setTasks(overview.tasks)
      setCoverageWarning(overview.warning)
    } catch (error) {
      if (!silent) {
        setGlobalError(error instanceof Error ? error.message : '加载设备与任务状态失败。')
      }
    } finally {
      if (!silent) setLoading(false)
    }
  }, [client])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  // Keep form defaults synced with the first online workstation.
  useEffect(() => {
    if (!activeNode) return
    if (!selectedDeviceId || !onlineNodes.some((node) => node.deviceId === selectedDeviceId)) {
      setSelectedDeviceId(activeNode.deviceId)
    }
    if (!selectedRunner || !activeNode.runners.includes(selectedRunner)) {
      setSelectedRunner(activeNode.runners[0] ?? '')
    }
    if (!workspaceInput && activeNode.workspace) {
      setWorkspaceInput(activeNode.workspace)
    }
  }, [activeNode, onlineNodes, selectedDeviceId, selectedRunner, workspaceInput])

  // Auto-poll every 5s while any task is active or waiting approval.
  const hasActiveTasks = useMemo(
    () => tasks.some((t) => t.waiting || t.status === 'running' || t.status === 'queued' || t.status === 'waiting_input'),
    [tasks],
  )
  useEffect(() => {
    if (!hasActiveTasks || !client) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshAll(true)
      }
    }, 5_000)
    return () => window.clearInterval(timer)
  }, [client, hasActiveTasks, refreshAll])

  const loadTaskDetails = useCallback(async (task: XpodTaskSummary) => {
    if (!client) return
    const origin = task.origin || client.apiOrigin
    setDetailsByTask((prev) => ({
      ...prev,
      [task.id]: {
        loading: true,
        runs: prev[task.id]?.runs ?? [],
        stepsByRun: prev[task.id]?.stepsByRun ?? {},
      },
    }))
    try {
      const runs = await client.listTaskRuns(task.id, origin)
      const sortedRuns = [...runs].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
      const stepsByRun: Record<string, XpodTaskStep[]> = {}
      if (sortedRuns[0]) {
        stepsByRun[sortedRuns[0].id] = await client.listRunSteps(sortedRuns[0].id, origin).catch(() => [])
      }
      setDetailsByTask((prev) => ({
        ...prev,
        [task.id]: { loading: false, runs: sortedRuns, stepsByRun },
      }))
    } catch (error) {
      setDetailsByTask((prev) => ({
        ...prev,
        [task.id]: {
          loading: false,
          runs: [],
          stepsByRun: {},
          error: error instanceof Error ? error.message : '读取运行步骤失败。',
        },
      }))
    }
  }, [client])

  const toggleExpandTask = (task: XpodTaskSummary) => {
    if (expandedTaskId === task.id) {
      setExpandedTaskId(null)
      return
    }
    setExpandedTaskId(task.id)
    void loadTaskDetails(task)
  }

  const handleDispatch = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!client || !instruction.trim()) return
    setDispatching(true)
    setGlobalError(null)
    setNotice(null)
    try {
      const result = await client.dispatchBootstrapTask({
        instruction: instruction.trim(),
        deviceId: activeNode?.deviceId,
        runner: selectedRunner || undefined,
        workspace: workspaceInput.trim() || activeNode?.workspace,
        role: selectedRole,
      })
      setInstruction('')
      setNotice(`已派发到 ${result.deviceId}（${formatRunnerLabel(result.runner, activeNode?.runnerLabels)}），Run ${result.run.id.slice(0, 8)} 正在执行。`)
      await refreshAll(true)
      setExpandedTaskId(result.task.id)
      void loadTaskDetails(result.task)
    } catch (error) {
      setGlobalError(error instanceof Error ? error.message : '派发任务失败。')
    } finally {
      setDispatching(false)
    }
  }

  const handlePairCandidate = async (deviceId: string) => {
    if (!client) return
    setPairingDeviceId(deviceId)
    setGlobalError(null)
    try {
      await client.requestDevicePairing(deviceId)
      setNotice(`已向设备 ${deviceId} 发送绑定请求，工作站确认后即上线。`)
      await refreshAll(true)
    } catch (error) {
      setGlobalError(error instanceof Error ? error.message : '发送设备绑定请求失败。')
    } finally {
      setPairingDeviceId(null)
    }
  }

  const handleApproveRun = async (task: XpodTaskSummary, run: XpodTaskRun) => {
    if (!client) return
    setActionBusyId(run.id)
    setGlobalError(null)
    try {
      await client.resumeRun(run.id, 'approved', task.origin || client.apiOrigin)
      setConfirmApproveRunId(null)
      setNotice('已批准并恢复该任务继续执行。')
      await refreshAll(true)
      void loadTaskDetails(task)
    } catch (error) {
      setGlobalError(error instanceof Error ? error.message : '批准恢复任务失败。')
    } finally {
      setActionBusyId(null)
    }
  }

  const handleStopRun = async (task: XpodTaskSummary, run: XpodTaskRun) => {
    if (!client) return
    setActionBusyId(run.id)
    setGlobalError(null)
    try {
      await client.stopRun(run.id, task.origin || client.apiOrigin)
      setNotice('已发送停止指令。')
      await refreshAll(true)
      void loadTaskDetails(task)
    } catch (error) {
      setGlobalError(error instanceof Error ? error.message : '停止任务失败。')
    } finally {
      setActionBusyId(null)
    }
  }

  const handleRerunTask = async (task: XpodTaskSummary) => {
    if (!client) return
    setActionBusyId(task.id)
    setGlobalError(null)
    try {
      const started = await client.runTaskNow(task.id, task.origin || client.apiOrigin)
      setNotice(`已重新启动任务（Run ${started.run.id.slice(0, 8)}）。`)
      await refreshAll(true)
      setExpandedTaskId(task.id)
      void loadTaskDetails(task)
    } catch (error) {
      setGlobalError(error instanceof Error ? error.message : '重新启动任务失败。')
    } finally {
      setActionBusyId(null)
    }
  }

  const openAssistantChat = () => {
    selectChat(LINX_DEFAULT_SECRETARY.chatId)
    void navigate({ to: '/$microAppId', params: { microAppId: 'chat' } })
  }

  const startDeviceChat = async (node: DiscoveredExecutionNode) => {
    if (!node.online || !node.origin) {
      openAssistantChat()
      return
    }
    setStartingChatDeviceId(node.deviceId)
    setGlobalError(null)
    try {
      const preferredRunner = pickPreferredRunner(node.runners)
      const runnerWorkspace = preferredRunner
        ? node.executorWorkspaces?.find((item) => item.runner.toLowerCase() === preferredRunner.toLowerCase())?.workspace
        : undefined
      const created = await chatOps.createThread(
        LINX_DEFAULT_SECRETARY.chatId,
        `${node.label} 对话`,
        {
          metadata: {
            superagentRemote: {
              origin: node.origin,
              deviceId: node.deviceId,
              label: node.label,
              ...(preferredRunner ? { runner: preferredRunner } : {}),
              ...(runnerWorkspace || node.workspace ? { workspace: runnerWorkspace || node.workspace } : {}),
            },
          },
        },
      )
      selectChat(LINX_DEFAULT_SECRETARY.chatId)
      selectThread(created.id)
      void navigate({ to: '/$microAppId', params: { microAppId: 'chat' } })
    } catch (error) {
      setGlobalError(error instanceof Error ? error.message : '发起设备对话失败，请稍后重试。')
    } finally {
      setStartingChatDeviceId(null)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {/* Top Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/60 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0"
            aria-label="返回对话"
            onClick={openAssistantChat}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </Button>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold">设备与后台任务</h1>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 px-2.5 text-xs"
            onClick={() => void navigate({ to: '/device' as never })}
          >
            <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
            <span>扫码接入</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label="刷新设备与任务"
            disabled={loading}
            onClick={() => void refreshAll()}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-3 py-4 sm:px-6">
        <div className="mx-auto flex max-w-2xl flex-col gap-4 pb-8">
          {globalError ? (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-destructive">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{globalError}</span>
            </div>
          ) : null}

          {notice ? (
            <div role="status" className="flex items-start gap-2 rounded-xl border border-primary/25 bg-primary/10 px-3 py-2.5 text-xs text-foreground">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <span>{notice}</span>
            </div>
          ) : null}

          {/* Execution Workstations */}
          <section aria-label="执行设备" className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Laptop className="h-4 w-4 text-primary" aria-hidden="true" />
                <h2 className="text-sm font-semibold">执行设备</h2>
              </div>
              <span className="text-xs text-muted-foreground">
                {onlineNodes.length} 台在线 / 共 {nodes.length} 台
              </span>
            </div>

            {loading && nodes.length === 0 ? (
              <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>正在发现已配对工作站…</span>
              </div>
            ) : nodes.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-muted/30 p-3 text-xs leading-relaxed text-muted-foreground">
                还没有在线的执行工作站。在你的 Mac mini 或开发机运行{' '}
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">xpod login --device</code>
                ，然后点击右上角「扫码接入」即可在手机上远程派发代码与自举任务。
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {nodes.map((node) => (
                  <div
                    key={`${node.deviceId}-${node.origin}`}
                    className="flex flex-col gap-1.5 rounded-xl border border-border/70 bg-background/60 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={node.online
                            ? 'h-2 w-2 shrink-0 rounded-full bg-emerald-500'
                            : 'h-2 w-2 shrink-0 rounded-full bg-amber-500'}
                        />
                        <span className="truncate text-sm font-medium">{node.label}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-[11px] text-muted-foreground">
                          {node.online ? '在线' : node.confirmed ? '离线' : '待确认'}
                        </span>
                        {node.online && node.origin ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 px-2 text-xs"
                            aria-label={`与 ${node.label} 发起对话`}
                            disabled={startingChatDeviceId === node.deviceId}
                            onClick={() => void startDeviceChat(node)}
                          >
                            <MessageCircle className="h-3 w-3" aria-hidden="true" />
                            <span>{startingChatDeviceId === node.deviceId ? '连接中…' : '发起对话'}</span>
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {node.workspace ? (
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        目录：{node.workspace}
                      </div>
                    ) : null}
                    {node.runners.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {node.runners.map((runner) => (
                          <span
                            key={runner}
                            className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[11px] text-secondary-foreground"
                          >
                            <Cpu className="h-3 w-3" aria-hidden="true" />
                            {formatRunnerLabel(runner, node.runnerLabels)}
                          </span>
                        ))}
                      </div>
                    ) : node.error ? (
                      <div className="text-[11px] text-amber-700 dark:text-amber-300">{node.error}</div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}

            {candidates.length > 0 ? (
              <div className="mt-3 border-t border-border/60 pt-3">
                <p className="mb-2 text-xs font-medium text-muted-foreground">待绑定的自有设备</p>
                <div className="flex flex-col gap-2">
                  {candidates.map((candidate) => (
                    <div
                      key={candidate.deviceId}
                      className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/20 px-3 py-2 text-xs"
                    >
                      <span className="truncate font-medium">{candidate.label || candidate.deviceId}</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-xs"
                        disabled={pairingDeviceId === candidate.deviceId}
                        onClick={() => void handlePairCandidate(candidate.deviceId)}
                      >
                        {pairingDeviceId === candidate.deviceId ? '绑定中…' : '确认绑定'}
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </section>

          {/* Quick Bootstrap Task Dispatch */}
          <section aria-label="派发后台任务" className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4 text-primary" aria-hidden="true" />
                <h2 className="text-sm font-semibold">派发后台任务</h2>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-xs text-primary"
                onClick={openAssistantChat}
              >
                <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>在对话中聊</span>
              </Button>
            </div>

            <form onSubmit={handleDispatch} className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="task-instruction" className="text-xs">任务目标与验收要求</Label>
                <Textarea
                  id="task-instruction"
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder="例如：在 LinX 仓库修复某个交互问题、补齐单测并提 PR 到 staging…"
                  rows={3}
                  className="resize-none text-sm"
                />
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="task-device" className="text-xs">执行设备</Label>
                  <select
                    id="task-device"
                    value={activeNode?.deviceId ?? ''}
                    onChange={(e) => setSelectedDeviceId(e.target.value)}
                    disabled={onlineNodes.length === 0}
                    className="h-9 rounded-md border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0"
                  >
                    {onlineNodes.length === 0 ? (
                      <option value="">暂无在线设备</option>
                    ) : onlineNodes.map((node) => (
                      <option key={node.deviceId} value={node.deviceId}>{node.label}</option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <Label htmlFor="task-runner" className="text-xs">执行器</Label>
                  <select
                    id="task-runner"
                    value={selectedRunner}
                    onChange={(e) => setSelectedRunner(e.target.value)}
                    disabled={!activeNode || activeNode.runners.length === 0}
                    className="h-9 rounded-md border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0"
                  >
                    {!activeNode || activeNode.runners.length === 0 ? (
                      <option value="">无可用执行器</option>
                    ) : activeNode.runners.map((runner) => (
                      <option key={runner} value={runner}>{formatRunnerLabel(runner, activeNode.runnerLabels)}</option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <Label htmlFor="task-role" className="text-xs">协作角色</Label>
                  <select
                    id="task-role"
                    value={selectedRole}
                    onChange={(e) => setSelectedRole(e.target.value === 'worker' ? 'worker' : 'superagent')}
                    className="h-9 rounded-md border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0"
                  >
                    <option value="superagent">统筹拆解</option>
                    <option value="worker">直接执行</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <Label htmlFor="task-workspace" className="text-xs">工作区目录（可选，默认使用设备授权目录）</Label>
                <Input
                  id="task-workspace"
                  value={workspaceInput}
                  onChange={(e) => setWorkspaceInput(e.target.value)}
                  placeholder={activeNode?.workspace || '例如 /Users/gbb/develop/LinX'}
                  className="h-9 font-mono text-xs"
                />
              </div>

              <Button
                type="submit"
                disabled={dispatching || !instruction.trim() || onlineNodes.length === 0}
                className="h-10 w-full gap-2 rounded-xl"
              >
                {dispatching ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{dispatching ? '正在派发到工作站…' : '派发并立即执行'}</span>
              </Button>
            </form>
          </section>

          {/* Background Tasks & Live Steps */}
          <section aria-label="后台任务列表" className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-primary" aria-hidden="true" />
                <h2 className="text-sm font-semibold">任务与实时进度</h2>
              </div>
              <span className="text-xs text-muted-foreground">{tasks.length} 项</span>
            </div>

            {coverageWarning && <p role="status" className="py-2 text-xs text-muted-foreground">{coverageWarning}</p>}
            {tasks.length === 0 && !coverageWarning ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                暂无后台任务。你可以在上方直接派发，或在对话中让主脑助手帮你拆单执行。
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {tasks.map((task) => {
                  const statusMeta = formatTaskStatus(task.status, task.waiting)
                  const isExpanded = expandedTaskId === task.id
                  const details = detailsByTask[task.id]
                  const latestRun = details?.runs[0]
                  return (
                    <div
                      key={task.id}
                      className="rounded-xl border border-border/70 bg-background/60 p-3 transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-1 focus-within:ring-ring"
                    >
                      <button
                        type="button"
                        onClick={() => toggleExpandTask(task)}
                        className="flex w-full items-start justify-between gap-2 text-left outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusMeta.className}`}>
                              {statusMeta.label}
                            </span>
                            {task.runner ? (
                              <span className="text-[11px] text-muted-foreground">
                                {formatRunnerLabel(task.runner)}
                              </span>
                            ) : null}
                            {task.updatedAt ? (
                              <span className="text-[11px] text-muted-foreground">
                                {formatUnixTime(task.updatedAt)}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1 line-clamp-2 text-sm font-medium">
                            {task.title || task.instruction}
                          </p>
                        </div>
                        {isExpanded ? (
                          <ChevronUp className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        )}
                      </button>

                      {isExpanded ? (
                        <div className="mt-3 border-t border-border/60 pt-3 text-xs">
                          {details?.loading ? (
                            <div className="flex items-center gap-2 text-muted-foreground">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              <span>正在读取宿主执行步骤…</span>
                            </div>
                          ) : details?.error ? (
                            <p className="text-destructive">{details.error}</p>
                          ) : latestRun ? (
                            <div className="flex flex-col gap-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-mono text-[11px] text-muted-foreground">
                                  Run {latestRun.id.slice(0, 12)} · {latestRun.status}
                                </span>
                                <div className="flex items-center gap-1.5">
                                  {latestRun.status === 'waiting_input' ? (
                                    confirmApproveRunId === latestRun.id ? (
                                      <Button
                                        type="button"
                                        size="sm"
                                        className="h-7 px-2.5 text-xs"
                                        disabled={actionBusyId === latestRun.id}
                                        onClick={() => void handleApproveRun(task, latestRun)}
                                      >
                                        {actionBusyId === latestRun.id ? '批准中…' : '二次确认：批准继续'}
                                      </Button>
                                    ) : (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="h-7 border-primary/40 px-2.5 text-xs text-primary"
                                        onClick={() => setConfirmApproveRunId(latestRun.id)}
                                      >
                                        批准继续
                                      </Button>
                                    )
                                  ) : null}
                                  {(latestRun.status === 'running' || latestRun.status === 'queued' || latestRun.status === 'waiting_input') ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 gap-1 px-2 text-xs text-destructive"
                                      disabled={actionBusyId === latestRun.id}
                                      onClick={() => void handleStopRun(task, latestRun)}
                                    >
                                      <Square className="h-3 w-3" aria-hidden="true" />
                                      <span>停止</span>
                                    </Button>
                                  ) : (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 gap-1 px-2 text-xs"
                                      disabled={actionBusyId === task.id}
                                      onClick={() => void handleRerunTask(task)}
                                    >
                                      <Play className="h-3 w-3" aria-hidden="true" />
                                      <span>再次运行</span>
                                    </Button>
                                  )}
                                </div>
                              </div>

                              {latestRun.error ? (
                                <div className="rounded-lg bg-destructive/10 p-2 text-destructive">
                                  {latestRun.error}
                                </div>
                              ) : null}

                              {(details.stepsByRun[latestRun.id] ?? []).length > 0 ? (
                                <ol className="flex flex-col gap-1.5 rounded-lg bg-muted/40 p-2.5">
                                  {(details.stepsByRun[latestRun.id] ?? []).slice(-12).map((step) => (
                                    <li key={step.id} className="leading-relaxed">
                                      <span className="mr-1.5 font-mono text-[10px] uppercase text-primary">
                                        [{step.type}]
                                      </span>
                                      <span className="break-words text-foreground/90">
                                        {step.message || '（无文本输出）'}
                                      </span>
                                    </li>
                                  ))}
                                </ol>
                              ) : (
                                <p className="text-muted-foreground">宿主尚未写入新的步骤日志。</p>
                              )}
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-muted-foreground">该任务尚未运行过。</span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 gap-1 px-2.5 text-xs"
                                disabled={actionBusyId === task.id}
                                onClick={() => void handleRerunTask(task)}
                              >
                                <Play className="h-3 w-3" aria-hidden="true" />
                                <span>立即运行</span>
                              </Button>
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
