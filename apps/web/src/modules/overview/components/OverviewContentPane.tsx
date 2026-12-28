import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  Brain,
  Check,
  ChevronLeft,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  History,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import type { ApprovalRow } from '@undefineds.co/models'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { useThreadIndex } from '@/modules/chat'
import {
  emptyProjectContext,
  readProjectContext,
  writeProjectContext,
  type ChatProjectContext,
} from '@/modules/chat/services/project-context'
import {
  useOverviewStore,
  type OverviewProjectSubTab,
  type OverviewRoadmapFilter,
} from '../app/store'
import {
  listPodFolderContents,
  useOverviewAutonomy,
  useProjectFeatureMutations,
  useProjectFeatures,
  type OverviewAiDecisionItem,
  type PodContainerEntry,
} from '../data/overview-collections'
import {
  readFeatureChecklist,
  readFeatureHistorySessions,
  type ProjectFeatureRow,
  type ProjectFeatureStage,
} from '../data/project-feature-schema'
import {
  ROADMAP_STAGES,
  extractProjectFolderName,
  getRoadmapStageSpec,
  isProjectsFolderWorkspaceUri,
  projectFeatureStatusSummary,
  type OverviewTaskLike,
} from '../domain/overview-model'
import { OverviewListPane } from './OverviewListPane'

export interface OverviewContentPaneProps {
  compact?: boolean
  tasks?: ReadonlyArray<OverviewTaskLike>
  onOpenInFiles?: (workspaceUri: string) => void
  onOpenChat?: (sessionRef: string) => void
}

const SUB_TABS: Array<{ id: OverviewProjectSubTab; label: string }> = [
  { id: 'roadmap', label: 'Roadmap' },
  { id: 'files', label: '文件夹' },
  { id: 'context', label: '说明与记忆' },
]

function approvalTitle(approval: ApprovalRow): string {
  return approval.toolName || approval.action || '待确认操作'
}

function ProjectFilesTab({
  workspaceUri,
  onOpenInFiles,
}: {
  workspaceUri: string
  onOpenInFiles?: (workspaceUri: string) => void
}) {
  const { session } = useSession()
  const [entries, setEntries] = useState<PodContainerEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    if (!session.fetch || !workspaceUri) {
      setEntries([])
      return undefined
    }
    setLoading(true)
    setError(null)
    void listPodFolderContents({ containerUri: workspaceUri, authFetch: session.fetch })
      .then((next) => {
        if (active) setEntries(next)
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : '读取项目文件夹失败')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [session.fetch, workspaceUri])

  return (
    <div data-testid="overview-files-tab" className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">项目文件夹内容</p>
          <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{workspaceUri}</p>
        </div>
        {onOpenInFiles ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 text-xs"
            onClick={() => onOpenInFiles(workspaceUri)}
          >
            <span>在「文件」Tab 中打开</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          正在读取文件夹…
        </div>
      ) : error ? (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      ) : entries.length === 0 ? (
        <div className="rounded-md border border-border/70 bg-muted/20 px-4 py-8 text-center text-xs text-muted-foreground">
          <FolderOpen className="mx-auto mb-2 h-8 w-8 text-muted-foreground/40" aria-hidden="true" />
          这个项目文件夹暂时为空
        </div>
      ) : (
        <div className="divide-y divide-border/50 rounded-md border border-border/70">
          {entries.map((item) => (
            <div key={item.url} data-testid="overview-file-entry" className="flex items-center gap-2.5 px-3 py-2.5 text-sm">
              {item.isContainer ? (
                <Folder className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              ) : (
                <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              )}
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function ProjectContextTab({ workspaceUri }: { workspaceUri: string }) {
  const { db } = useSolidDatabase()
  const requestRef = useRef(0)
  const [context, setContext] = useState<ChatProjectContext>(() => emptyProjectContext(workspaceUri))
  const [persisted, setPersisted] = useState<ChatProjectContext>(() => emptyProjectContext(workspaceUri))
  const [memoryDraft, setMemoryDraft] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!db || !workspaceUri) return
    const id = requestRef.current + 1
    requestRef.current = id
    setLoading(true)
    setError(null)
    try {
      const next = await readProjectContext({ db, workspaceUri })
      if (requestRef.current === id) {
        setContext(next)
        setPersisted(next)
      }
    } catch (reason) {
      if (requestRef.current === id) {
        setError(reason instanceof Error ? reason.message : '读取项目说明与记忆失败')
      }
    } finally {
      if (requestRef.current === id) setLoading(false)
    }
  }, [db, workspaceUri])

  useEffect(() => {
    void load()
    return () => { requestRef.current += 1 }
  }, [load])

  const save = async () => {
    if (!db) {
      setError('当前空间尚未就绪')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const saved = await writeProjectContext({ db, previous: persisted, context })
      setContext(saved)
      setPersisted(saved)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存项目说明与记忆失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div data-testid="overview-context-tab" className="space-y-4 p-4">
      <div>
        <p className="text-sm font-medium text-foreground">项目说明与记忆</p>
        <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{workspaceUri}</p>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          正在读取上下文…
        </div>
      ) : (
        <>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-foreground">项目说明</span>
            <Textarea
              value={context.instructions}
              onChange={(event) => setContext((current) => ({ ...current, instructions: event.target.value }))}
              placeholder="写下本项目目标、规范和验收标准"
              className="min-h-24 text-sm"
            />
          </label>

          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Brain className="h-3.5 w-3.5" aria-hidden="true" />
                共享记忆
              </h3>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={context.memoryEnabled}
                  onChange={(event) => setContext((current) => ({ ...current, memoryEnabled: event.target.checked }))}
                />
                启用项目记忆
              </label>
            </div>
            <div className="flex gap-2">
              <Input
                value={memoryDraft}
                onChange={(event) => setMemoryDraft(event.target.value)}
                placeholder="添加一条项目记忆"
                className="h-8 text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="添加项目记忆"
                disabled={!memoryDraft.trim()}
                onClick={() => {
                  const text = memoryDraft.trim()
                  if (!text) return
                  setContext((current) => ({
                    ...current,
                    memories: [...current.memories, { id: crypto.randomUUID(), text, createdAt: new Date().toISOString() }],
                  }))
                  setMemoryDraft('')
                }}
                className="h-8 w-8 shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            </div>
            <div className="space-y-1.5">
              {context.memories.map((memory) => (
                <div key={memory.id} className="flex items-start gap-2 rounded-md border border-border/70 px-3 py-2 text-xs">
                  <span className="min-w-0 flex-1 whitespace-pre-wrap">{memory.text}</span>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="删除项目记忆"
                    onClick={() => setContext((current) => ({
                      ...current,
                      memories: current.memories.filter((entry) => entry.id !== memory.id),
                    }))}
                    className="h-6 w-6 shrink-0"
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              ))}
              {context.memories.length === 0 ? (
                <p className="py-3 text-center text-xs text-muted-foreground">尚未保存项目记忆</p>
              ) : null}
            </div>
          </section>

          {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

          <div className="flex justify-end">
            <Button type="button" size="sm" disabled={saving} onClick={() => void save()} className="h-8 gap-1.5 text-xs">
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              保存上下文
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

function FeatureDetailPanel({
  feature,
  pendingDecisions,
  aiDecisions,
  onOpenChat,
  onClose,
  showBackButton,
}: {
  feature: ProjectFeatureRow
  pendingDecisions: ApprovalRow[]
  aiDecisions: OverviewAiDecisionItem[]
  onOpenChat?: (sessionRef: string) => void
  onClose: () => void
  showBackButton: boolean
}) {
  const { updateFeature, rotateDevSession, assignVerifierSession, deleteFeature } = useProjectFeatureMutations()
  const { actions } = useOverviewAutonomy(feature.workspace)

  const [rotateOpen, setRotateOpen] = useState(false)
  const [nextDevRef, setNextDevRef] = useState('')
  const [nextDevLabel, setNextDevLabel] = useState('')
  const [handoffDraft, setHandoffDraft] = useState('')
  const [verifierDraftRef, setVerifierDraftRef] = useState('')
  const [verifierDraftLabel, setVerifierDraftLabel] = useState('')
  const [checklistDraft, setChecklistDraft] = useState('')
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [grantOnApprove, setGrantOnApprove] = useState<Record<string, boolean>>({})

  const history = useMemo(() => readFeatureHistorySessions(feature), [feature])
  const checklist = useMemo(() => readFeatureChecklist(feature), [feature])

  const handleRotate = async () => {
    setSessionError(null)
    try {
      await rotateDevSession.mutateAsync({
        feature,
        nextSessionRef: nextDevRef,
        nextSessionLabel: nextDevLabel || undefined,
        handoffSummary: handoffDraft || undefined,
      })
      setNextDevRef('')
      setNextDevLabel('')
      setHandoffDraft('')
      setRotateOpen(false)
    } catch (error) {
      setSessionError(error instanceof Error ? error.message : '交接换新会话失败')
    }
  }

  const handleAssignVerifier = async () => {
    setSessionError(null)
    try {
      await assignVerifierSession.mutateAsync({
        feature,
        verifierSessionRef: verifierDraftRef,
        verifierSessionLabel: verifierDraftLabel || undefined,
      })
      setVerifierDraftRef('')
      setVerifierDraftLabel('')
    } catch (error) {
      setSessionError(error instanceof Error ? error.message : '设置验收会话失败')
    }
  }

  const handleToggleChecklist = (itemId: string) => {
    const metadata = feature.metadata && typeof feature.metadata === 'object' ? feature.metadata : {}
    const nextChecklist = checklist.map((item) => (
      item.id === itemId ? { ...item, done: !item.done } : item
    ))
    updateFeature.mutate({
      feature,
      patch: { metadata: { ...metadata, checklist: nextChecklist } },
    })
  }

  const handleAddChecklist = () => {
    const text = checklistDraft.trim()
    if (!text) return
    const metadata = feature.metadata && typeof feature.metadata === 'object' ? feature.metadata : {}
    const nextChecklist = [...checklist, { id: crypto.randomUUID(), text, done: false }]
    updateFeature.mutate({
      feature,
      patch: { metadata: { ...metadata, checklist: nextChecklist } },
    })
    setChecklistDraft('')
  }

  return (
    <div data-testid="overview-feature-detail" className="flex h-full min-h-0 flex-1 flex-col bg-background">
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          {showBackButton ? (
            <Button type="button" size="icon" variant="ghost" aria-label="返回" onClick={onClose} className="h-8 w-8 shrink-0">
              <ChevronLeft className="h-4 w-4" />
            </Button>
          ) : null}
          <h2 className="truncate text-sm font-semibold text-foreground">{feature.title}</h2>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <select
            aria-label="特性阶段"
            value={feature.roadmapStage}
            onChange={(event) => updateFeature.mutate({
              feature,
              patch: { roadmapStage: event.target.value as ProjectFeatureStage },
            })}
            className="h-7 rounded-sm border border-input bg-background px-2 text-xs"
          >
            {ROADMAP_STAGES.map((stage) => (
              <option key={stage.id} value={stage.id}>{stage.label}</option>
            ))}
          </select>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="删除特性"
            onClick={() => {
              deleteFeature.mutate(feature.id)
              onClose()
            }}
            className="h-7 w-7 text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-5 p-4">
          {feature.description ? (
            <p className="text-xs leading-relaxed text-muted-foreground">{feature.description}</p>
          ) : null}

          <section aria-label="等你拍板" className="space-y-2">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <ShieldAlert className="h-3.5 w-3.5 text-destructive" aria-hidden="true" />
              等你拍板（{pendingDecisions.length}）
            </h3>
            {pendingDecisions.length === 0 ? (
              <p className="rounded-md border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                暂无待拍板事项
              </p>
            ) : (
              <div className="space-y-2">
                {pendingDecisions.map((approval) => (
                  <div key={approval.id} className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-3">
                    <div className="text-xs font-medium text-foreground">{approvalTitle(approval)}</div>
                    <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={Boolean(grantOnApprove[approval.id])}
                        onChange={(event) => setGrantOnApprove((current) => ({
                          ...current,
                          [approval.id]: event.target.checked,
                        }))}
                      />
                      以后这类交给 LinX 判断（放权）
                    </label>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 px-2.5 text-xs"
                        disabled={actions.resolveApproval.isPending}
                        onClick={() => actions.resolveApproval.mutate({
                          approval,
                          decision: 'approved',
                          ...(grantOnApprove[approval.id] ? { grant: { highImpactConfirmed: false } } : {}),
                        })}
                      >
                        批准
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-xs"
                        disabled={actions.resolveApproval.isPending}
                        onClick={() => actions.resolveApproval.mutate({
                          approval,
                          decision: 'rejected',
                        })}
                      >
                        驳回
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section aria-label="AI 已代决" className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">AI 已代决（{aiDecisions.length}）</h3>
            {aiDecisions.length === 0 ? (
              <p className="rounded-md border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                暂无 AI 代决记录
              </p>
            ) : (
              <div className="space-y-2">
                {aiDecisions.map((item) => (
                  <div key={item.id} data-testid="feature-ai-decision-row" className="space-y-2 rounded-md border border-border/70 bg-muted/30 p-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-medium text-foreground">{item.title}</span>
                      <span className="rounded-sm bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        风险 {item.risk}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">{item.reason}</p>
                    <div className="flex flex-wrap items-center gap-2">
                      {!item.reviewed ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 gap-1 px-2 text-xs"
                          disabled={actions.markReviewed.isPending}
                          onClick={() => actions.markReviewed.mutate(item.approval)}
                        >
                          <Check className="h-3 w-3" aria-hidden="true" />
                          认可
                        </Button>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">已认可</span>
                      )}
                      {item.grant ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive"
                          disabled={actions.revokeGrant.isPending}
                          onClick={() => actions.revokeGrant.mutate(item.grant!)}
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          以后这类问我（收权）
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section aria-label="SuperAgent 会话归属与复用台账" className="space-y-3 rounded-md border border-border/70 p-3">
            <h3 className="text-xs font-semibold text-foreground">SuperAgent 会话归属与复用台账</h3>

            <div className="space-y-1.5 rounded-sm bg-muted/30 p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">Dev 热会话指针</span>
                {feature.devSessionHealth ? (
                  <span className="rounded-sm bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {feature.devSessionHealth}
                  </span>
                ) : null}
              </div>
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {feature.devSessionLabel || feature.devSessionRef || '未绑定'}
              </p>
              {feature.handoffSummary ? (
                <p className="text-xs text-foreground/85">{feature.handoffSummary}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {feature.devSessionRef && onOpenChat ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 px-2 text-xs"
                    onClick={() => onOpenChat(feature.devSessionRef!)}
                  >
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    直达续聊
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2 text-xs"
                  onClick={() => {
                    setRotateOpen((open) => !open)
                    setSessionError(null)
                  }}
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  交接换新会话
                </Button>
              </div>
            </div>

            {rotateOpen ? (
              <div className="space-y-2 rounded-sm border border-border/70 p-2.5">
                <Input
                  value={nextDevRef}
                  onChange={(event) => setNextDevRef(event.target.value)}
                  placeholder="新 Dev 会话引用 / IRI"
                  aria-label="新 Dev 会话引用"
                  className="h-8 text-xs"
                />
                <Input
                  value={nextDevLabel}
                  onChange={(event) => setNextDevLabel(event.target.value)}
                  placeholder="新 Dev 会话名称（可选）"
                  aria-label="新 Dev 会话名称"
                  className="h-8 text-xs"
                />
                <Textarea
                  value={handoffDraft}
                  onChange={(event) => setHandoffDraft(event.target.value)}
                  placeholder="交接摘要（上一会话进展、待办与注意事项）"
                  aria-label="交接摘要"
                  className="min-h-16 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={!nextDevRef.trim() || rotateDevSession.isPending}
                  onClick={() => void handleRotate()}
                  className="h-7 text-xs"
                >
                  确认交接
                </Button>
              </div>
            ) : null}

            <div className="space-y-2 rounded-sm bg-muted/30 p-2.5 text-xs">
              <span className="font-medium text-foreground">独立验收指针（Dev ≠ Verifier）</span>
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {feature.verifierSessionLabel || feature.verifierSessionRef || '未指派独立验收会话'}
              </p>
              <div className="flex flex-col gap-1.5 sm:flex-row">
                <Input
                  value={verifierDraftRef}
                  onChange={(event) => setVerifierDraftRef(event.target.value)}
                  placeholder="独立验收会话引用"
                  aria-label="独立验收会话引用"
                  className="h-8 flex-1 text-xs"
                />
                <Input
                  value={verifierDraftLabel}
                  onChange={(event) => setVerifierDraftLabel(event.target.value)}
                  placeholder="标签（可选）"
                  aria-label="独立验收会话标签"
                  className="h-8 sm:w-28 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!verifierDraftRef.trim() || assignVerifierSession.isPending}
                  onClick={() => void handleAssignVerifier()}
                  className="h-8 shrink-0 text-xs"
                >
                  指派
                </Button>
              </div>
            </div>

            {sessionError ? <p role="alert" className="text-xs text-destructive">{sessionError}</p> : null}

            <div className="space-y-1.5">
              <h4 className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                <History className="h-3 w-3" aria-hidden="true" />
                历史跟进会话（{history.length}）
              </h4>
              {history.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">暂无历史会话归档</p>
              ) : (
                <div className="space-y-1">
                  {history.map((entry, idx) => (
                    <div key={`${entry.sessionRef}-${entry.endedAt}-${idx}`} className="rounded-sm border border-border/50 px-2.5 py-1.5 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-foreground">
                          [{entry.role}] {entry.sessionLabel || entry.sessionRef}
                        </span>
                        <span className="shrink-0 text-muted-foreground">{entry.endedAt.slice(0, 10)}</span>
                      </div>
                      {entry.handoffSummary ? (
                        <p className="mt-0.5 text-muted-foreground">{entry.handoffSummary}</p>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section aria-label="现状清单" className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">现状清单</h3>
            <div className="space-y-1.5">
              {checklist.map((item) => (
                <label key={item.id} className="flex items-center gap-2 rounded-sm border border-border/60 px-2.5 py-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={() => handleToggleChecklist(item.id)}
                  />
                  <span className={cn(item.done && 'line-through text-muted-foreground')}>{item.text}</span>
                </label>
              ))}
            </div>
            <div className="flex gap-2">
              <Input
                value={checklistDraft}
                onChange={(event) => setChecklistDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    handleAddChecklist()
                  }
                }}
                placeholder="新增清单项"
                aria-label="新增清单项"
                className="h-8 text-xs"
              />
              <Button type="button" size="sm" variant="outline" onClick={handleAddChecklist} className="h-8 text-xs">
                添加
              </Button>
            </div>
          </section>
        </div>
      </ScrollArea>
    </div>
  )
}

export function OverviewContentPane({
  compact = false,
  tasks = [],
  onOpenInFiles,
  onOpenChat,
}: OverviewContentPaneProps) {
  const selectedProjectUri = useOverviewStore((state) => state.selectedProjectUri)
  const selectedFeatureId = useOverviewStore((state) => state.selectedFeatureId)
  const projectSubTab = useOverviewStore((state) => state.projectSubTab)
  const roadmapFilter = useOverviewStore((state) => state.roadmapFilter)
  const compactLevel = useOverviewStore((state) => state.compactLevel)
  const selectFeature = useOverviewStore((state) => state.selectFeature)
  const setProjectSubTab = useOverviewStore((state) => state.setProjectSubTab)
  const setRoadmapFilter = useOverviewStore((state) => state.setRoadmapFilter)
  const goBackCompact = useOverviewStore((state) => state.goBackCompact)

  const { data: features = [] } = useProjectFeatures(selectedProjectUri)
  const { createFeature } = useProjectFeatureMutations()
  const { data: rawThreads = [] } = useThreadIndex()
  const autonomy = useOverviewAutonomy(selectedProjectUri)

  const [newFeatureTitle, setNewFeatureTitle] = useState('')
  const [newFeatureStage, setNewFeatureStage] = useState<ProjectFeatureStage>('design')
  const [newFeatureDesc, setNewFeatureDesc] = useState('')
  const [showNewFeatureForm, setShowNewFeatureForm] = useState(false)

  const summary = useMemo(() => projectFeatureStatusSummary(features), [features])
  const selectedFeature = useMemo(
    () => (selectedFeatureId ? features.find((feature) => feature.id === selectedFeatureId) ?? null : null),
    [features, selectedFeatureId],
  )

  const filteredFeatures = useMemo(() => {
    return features.filter((feature) => {
      if (roadmapFilter === 'all') return true
      if (roadmapFilter === 'blocked') return feature.status === 'blocked'
      if (roadmapFilter === 'pending') return autonomy.pendingDecisions.length > 0
      return feature.roadmapStage === roadmapFilter
    })
  }, [autonomy.pendingDecisions.length, features, roadmapFilter])

  const projectName = extractProjectFolderName(selectedProjectUri) ?? '项目'

  const handleCreateFeature = async () => {
    if (!selectedProjectUri || !newFeatureTitle.trim()) return
    const created = await createFeature.mutateAsync({
      workspace: selectedProjectUri,
      title: newFeatureTitle.trim(),
      description: newFeatureDesc.trim() || undefined,
      roadmapStage: newFeatureStage,
    })
    setNewFeatureTitle('')
    setNewFeatureDesc('')
    setNewFeatureStage('design')
    setShowNewFeatureForm(false)
    selectFeature(created.id ?? null)
  }

  // Mobile 3-level drill-down.
  if (compact && compactLevel === 'projects') {
    return <OverviewListPane tasks={tasks} />
  }

  if (compactLevel === 'uncategorized' && !selectedProjectUri) {
    const tempThreads = rawThreads.filter((thread) => !isProjectsFolderWorkspaceUri(thread.workspace))
    const uncategorizedTasks = tasks.filter((task) => !isProjectsFolderWorkspaceUri(task.workspace))
    return (
      <div data-testid="overview-uncategorized-pane" className="flex h-full min-h-0 flex-1 flex-col bg-background">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
          {compact ? (
            <Button type="button" size="icon" variant="ghost" aria-label="返回" onClick={goBackCompact} className="h-8 w-8">
              <ChevronLeft className="h-4 w-4" />
            </Button>
          ) : null}
          <h2 className="text-sm font-semibold text-foreground">未归类（临时会话 &amp; 全局审批）</h2>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-5 p-4">
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-foreground">全局待拍板（{autonomy.pendingDecisions.length}）</h3>
              {autonomy.pendingDecisions.length === 0 ? (
                <p className="text-xs text-muted-foreground">暂无全局待拍板</p>
              ) : autonomy.pendingDecisions.map((approval) => (
                <div key={approval.id} className="rounded-md border border-border/70 p-3 text-xs">
                  {approvalTitle(approval)}
                </div>
              ))}
            </section>
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-foreground">临时会话（{tempThreads.length}）</h3>
              {tempThreads.length === 0 ? (
                <p className="text-xs text-muted-foreground">暂无未归类会话</p>
              ) : tempThreads.map((thread) => (
                <div key={thread.id} className="flex items-center justify-between gap-2 rounded-md border border-border/70 px-3 py-2 text-xs">
                  <span className="truncate">{thread.title || thread.id}</span>
                  {onOpenChat ? (
                    <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => onOpenChat(thread.id)}>
                      打开
                    </Button>
                  ) : null}
                </div>
              ))}
            </section>
            {uncategorizedTasks.length > 0 ? (
              <section className="space-y-2">
                <h3 className="text-xs font-semibold text-foreground">未归类任务（{uncategorizedTasks.length}）</h3>
                {uncategorizedTasks.map((task) => (
                  <div key={task.id} className="rounded-md border border-border/70 px-3 py-2 text-xs">
                    {task.title || task.id}
                  </div>
                ))}
              </section>
            ) : null}
          </div>
        </ScrollArea>
      </div>
    )
  }

  if (!selectedProjectUri) {
    return (
      <div className="flex h-full flex-1 items-center justify-center bg-muted/20 p-6 text-center">
        <div className="max-w-sm space-y-1.5">
          <p className="text-sm font-medium text-foreground">选择一个项目文件夹</p>
          <p className="text-xs text-muted-foreground">查看 /projects/ 下的 5 阶段 Roadmap、文件、说明与记忆及 AI 代决记录。</p>
        </div>
      </div>
    )
  }

  if (compact && compactLevel === 'feature' && selectedFeature) {
    return (
      <FeatureDetailPanel
        feature={selectedFeature}
        pendingDecisions={autonomy.pendingDecisions}
        aiDecisions={autonomy.aiDecisions}
        onOpenChat={onOpenChat}
        onClose={goBackCompact}
        showBackButton
      />
    )
  }

  return (
    <div data-testid="overview-content-pane" className="flex h-full min-h-0 flex-1 overflow-hidden bg-background">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <div className="flex min-w-0 items-center gap-1.5">
            {compact ? (
              <Button type="button" size="icon" variant="ghost" aria-label="返回" onClick={goBackCompact} className="h-8 w-8 shrink-0">
                <ChevronLeft className="h-4 w-4" />
              </Button>
            ) : null}
            <h2 className="truncate text-sm font-semibold text-foreground">{projectName}</h2>
          </div>

          <div role="tablist" aria-label="项目视图" className="flex shrink-0 items-center gap-1">
            {SUB_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={projectSubTab === tab.id}
                onClick={() => setProjectSubTab(tab.id)}
                className={cn(
                  'rounded-sm px-2.5 py-1 text-xs transition-colors',
                  projectSubTab === tab.id
                    ? 'bg-primary/10 font-medium text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <ScrollArea className="min-h-0 flex-1">
          {projectSubTab === 'files' ? (
            <ProjectFilesTab workspaceUri={selectedProjectUri} onOpenInFiles={onOpenInFiles} />
          ) : projectSubTab === 'context' ? (
            <ProjectContextTab workspaceUri={selectedProjectUri} />
          ) : (
            <div data-testid="overview-roadmap-tab" className="space-y-4 p-4">
              {/* 4-cell stage stats */}
              <div className="grid grid-cols-4 gap-2">
                {[
                  { label: '特性总数', value: summary.total },
                  { label: '开发中', value: summary.dev },
                  { label: '验收 / staging', value: summary.verify + summary.staging },
                  { label: '已上线', value: summary.live },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
                    <p className="text-[11px] text-muted-foreground">{stat.label}</p>
                    <p className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{stat.value}</p>
                  </div>
                ))}
              </div>

              {/* Filter bar + new feature toggle */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {([
                    { id: 'all', label: '全部' },
                    { id: 'pending', label: '待拍板' },
                    { id: 'blocked', label: '受阻' },
                    ...ROADMAP_STAGES.map((stage) => ({ id: stage.id, label: stage.label })),
                  ] as Array<{ id: OverviewRoadmapFilter; label: string }>).map((filter) => (
                    <button
                      key={filter.id}
                      type="button"
                      onClick={() => setRoadmapFilter(filter.id)}
                      className={cn(
                        'rounded-sm px-2 py-1 text-xs transition-colors',
                        roadmapFilter === filter.id
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground',
                      )}
                    >
                      {filter.label}
                    </button>
                  ))}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2 text-xs"
                  onClick={() => setShowNewFeatureForm((open) => !open)}
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  新建特性
                </Button>
              </div>

              {/* Pinned pending approval strip */}
              {autonomy.pendingDecisions.length > 0 ? (
                <div data-testid="overview-pending-strip" className="space-y-1.5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2.5">
                  <p className="text-xs font-medium text-destructive">
                    等你拍板（{autonomy.pendingDecisions.length}）
                  </p>
                  <div className="space-y-1">
                    {autonomy.pendingDecisions.slice(0, 3).map((approval) => (
                      <div key={approval.id} className="flex items-center justify-between gap-2 text-xs">
                        <span className="min-w-0 truncate text-foreground">{approvalTitle(approval)}</span>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            size="sm"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => autonomy.actions.resolveApproval.mutate({ approval, decision: 'approved' })}
                          >
                            批准
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => autonomy.actions.resolveApproval.mutate({ approval, decision: 'rejected' })}
                          >
                            驳回
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Subtle AI auto-decisions audit strip (no red dot) */}
              {autonomy.aiDecisions.length > 0 ? (
                <div
                  data-testid="overview-ai-decisions-strip"
                  className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
                >
                  <span>AI 已代决 ({autonomy.aiDecisions.length}) · 未打扰你</span>
                  <span className="text-[11px]">可在特性详情中认可或收权</span>
                </div>
              ) : null}

              {/* New feature inline form */}
              {showNewFeatureForm ? (
                <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      value={newFeatureTitle}
                      onChange={(event) => setNewFeatureTitle(event.target.value)}
                      placeholder="特性标题"
                      aria-label="特性标题"
                      className="h-8 flex-1 text-xs"
                    />
                    <select
                      aria-label="初始阶段"
                      value={newFeatureStage}
                      onChange={(event) => setNewFeatureStage(event.target.value as ProjectFeatureStage)}
                      className="h-8 rounded-sm border border-input bg-background px-2 text-xs"
                    >
                      {ROADMAP_STAGES.map((stage) => (
                        <option key={stage.id} value={stage.id}>{stage.label}</option>
                      ))}
                    </select>
                  </div>
                  <Textarea
                    value={newFeatureDesc}
                    onChange={(event) => setNewFeatureDesc(event.target.value)}
                    placeholder="简要描述目标与验收标准（可选）"
                    className="min-h-16 text-xs"
                  />
                  <div className="flex justify-end gap-2">
                    <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setShowNewFeatureForm(false)}>
                      取消
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!newFeatureTitle.trim() || createFeature.isPending}
                      onClick={() => void handleCreateFeature()}
                      className="h-7 text-xs"
                    >
                      创建特性
                    </Button>
                  </div>
                </div>
              ) : null}

              {/* 5-stage feature rows */}
              <div className="space-y-2">
                {filteredFeatures.length === 0 ? (
                  <div className="rounded-md border border-border/60 bg-muted/15 px-4 py-8 text-center text-xs text-muted-foreground">
                    当前筛选下暂无特性
                  </div>
                ) : filteredFeatures.map((feature) => {
                  const stageSpec = getRoadmapStageSpec(feature.roadmapStage)
                  const active = selectedFeatureId === feature.id
                  return (
                    <button
                      key={feature.id}
                      type="button"
                      data-testid="overview-feature-row"
                      onClick={() => selectFeature(feature.id)}
                      className={cn(
                        'w-full rounded-md border p-3 text-left transition-colors',
                        active
                          ? 'border-primary bg-primary/5'
                          : 'border-border/70 bg-background hover:bg-muted/30',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-sm font-medium text-foreground">{feature.title}</span>
                        <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                          {stageSpec.label}
                        </span>
                      </div>

                      {/* 5-stage progress bar */}
                      <div className="mt-2 grid grid-cols-5 gap-1" aria-label={`进度：${stageSpec.label}`}>
                        {ROADMAP_STAGES.map((stage) => (
                          <div
                            key={stage.id}
                            className={cn(
                              'h-1.5 rounded-full',
                              stage.order <= stageSpec.order ? 'bg-primary' : 'bg-muted',
                            )}
                          />
                        ))}
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                        <span className="truncate">
                          Dev 热会话：{feature.devSessionLabel || feature.devSessionRef || '未绑定'}
                        </span>
                        <span className="truncate">
                          独立验收：{feature.verifierSessionLabel || feature.verifierSessionRef || '未指派'}
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </ScrollArea>
      </div>

      {!compact && selectedFeature ? (
        <aside className="w-[360px] shrink-0 border-l border-border">
          <FeatureDetailPanel
            feature={selectedFeature}
            pendingDecisions={autonomy.pendingDecisions}
            aiDecisions={autonomy.aiDecisions}
            onOpenChat={onOpenChat}
            onClose={() => selectFeature(null)}
            showBackButton={false}
          />
        </aside>
      ) : null}
    </div>
  )
}
