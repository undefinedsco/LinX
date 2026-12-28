import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  Brain,
  Check,
  ChevronLeft,
  FileText,
  Folder,
  FolderOpen,
  History,
  Loader2,
  MessageCircle,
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
  useProjectTrackMutations,
  useProjectTracks,
  type OverviewAiDecisionItem,
  type PodContainerEntry,
} from '../data/overview-collections'
import {
  readTrackChecklist,
  readTrackHistorySessions,
  readTrackStageLabels,
  type ProjectTrackRow,
  type ProjectTrackStage,
} from '../data/project-track-schema'
import {
  TRACK_STAGES,
  collectProjectTags,
  extractProjectFolderName,
  getTrackStageSpec,
  isProjectsFolderWorkspaceUri,
  projectTrackStatusSummary,
  type OverviewTaskLike,
} from '../domain/overview-model'
import { OverviewListPane } from './OverviewListPane'

export interface OverviewContentPaneProps {
  compact?: boolean
  compactNavigation?: ReactNode
  tasks?: ReadonlyArray<OverviewTaskLike>
  onOpenInFiles?: (workspaceUri: string) => void
  onOpenChat?: (sessionRef: string) => void
}

const SUB_TABS: Array<{ id: OverviewProjectSubTab; label: string }> = [
  { id: 'roadmap', label: '路线图' },
  { id: 'files', label: '文件夹' },
  { id: 'context', label: '说明与记忆' },
]

function approvalTitle(approval: ApprovalRow): string {
  return approval.toolName || approval.action || '需要你确认'
}

function isApprovalLinkedToTrack(approval: ApprovalRow, track: ProjectTrackRow): boolean {
  const trackId = track.id?.trim()
  const ownerRef = track.ownerSessionRef?.trim()
  const reviewerRef = track.reviewerSessionRef?.trim()
  if (trackId) {
    if (typeof approval.target === 'string' && approval.target.includes(trackId)) return true
    if (typeof approval.context === 'string' && approval.context.includes(trackId)) return true
  }
  if (ownerRef && (approval.session === ownerRef || (typeof approval.context === 'string' && approval.context.includes(ownerRef)))) {
    return true
  }
  if (reviewerRef && (approval.session === reviewerRef || (typeof approval.context === 'string' && approval.context.includes(reviewerRef)))) {
    return true
  }
  return false
}

function ownerHealthCopy(track: Pick<ProjectTrackRow, 'ownerSessionRef' | 'ownerSessionHealth'>): string {
  if (!track.ownerSessionRef) return '未指派'
  if (track.ownerSessionHealth === 'needs_handoff') return '需要重新交接'
  return '熟悉上下文 · 可直接续聊'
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
        if (active) setError(reason instanceof Error ? reason.message : '没能读取项目文件夹')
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
          <p className="text-sm font-medium text-foreground">项目里的文件</p>
          <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{workspaceUri}</p>
        </div>
        {onOpenInFiles ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 text-xs [@media(pointer:coarse)]:min-h-10"
            onClick={() => onOpenInFiles(workspaceUri)}
          >
            <span>在「文件」中打开</span>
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
          这个文件夹里还没有内容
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
        setError(reason instanceof Error ? reason.message : '没能读取说明与记忆')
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
      setError('当前空间还没有准备好')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const saved = await writeProjectContext({ db, previous: persisted, context })
      setContext(saved)
      setPersisted(saved)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '没能保存说明与记忆')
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
          正在读取…
        </div>
      ) : (
        <>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-foreground">项目说明</span>
            <Textarea
              value={context.instructions}
              onChange={(event) => setContext((current) => ({ ...current, instructions: event.target.value }))}
              placeholder="写下你的目标、偏好和要注意的事"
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
                让助手记住这些
              </label>
            </div>
            <div className="flex gap-2">
              <Input
                value={memoryDraft}
                onChange={(event) => setMemoryDraft(event.target.value)}
                placeholder="记下一条重要约定"
                className="h-8 text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="添加记忆"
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
                className="h-8 w-8 shrink-0 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:min-w-10"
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
                    aria-label="删除记忆"
                    onClick={() => setContext((current) => ({
                      ...current,
                      memories: current.memories.filter((entry) => entry.id !== memory.id),
                    }))}
                    className="h-6 w-6 shrink-0 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:min-w-10"
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              ))}
              {context.memories.length === 0 ? (
                <p className="py-3 text-center text-xs text-muted-foreground">还没有记下什么</p>
              ) : null}
            </div>
          </section>

          {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

          <div className="flex justify-end">
            <Button type="button" size="sm" disabled={saving} onClick={() => void save()} className="h-8 gap-1.5 text-xs [@media(pointer:coarse)]:min-h-10">
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              保存
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

function TrackDetailPanel({
  track,
  pendingDecisions,
  aiDecisions,
  onOpenChat,
  onClose,
  showBackButton,
  compactNavigation,
}: {
  track: ProjectTrackRow
  pendingDecisions: ApprovalRow[]
  aiDecisions: OverviewAiDecisionItem[]
  onOpenChat?: (sessionRef: string) => void
  onClose: () => void
  showBackButton: boolean
  compactNavigation?: ReactNode
}) {
  const { updateTrack, rotateOwnerSession, assignReviewerSession, deleteTrack } = useProjectTrackMutations()
  const { actions } = useOverviewAutonomy(track.workspace)

  const [rotateOpen, setRotateOpen] = useState(false)
  const [nextOwnerRef, setNextOwnerRef] = useState('')
  const [nextOwnerLabel, setNextOwnerLabel] = useState('')
  const [handoffDraft, setHandoffDraft] = useState('')
  const [reviewerDraftRef, setReviewerDraftRef] = useState('')
  const [reviewerDraftLabel, setReviewerDraftLabel] = useState('')
  const [checklistDraft, setChecklistDraft] = useState('')
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [grantOnApprove, setGrantOnApprove] = useState<Record<string, boolean>>({})

  const history = useMemo(() => readTrackHistorySessions(track), [track])
  const checklist = useMemo(() => readTrackChecklist(track), [track])
  const stageLabels = useMemo(() => readTrackStageLabels(track), [track])

  const handleRotate = async () => {
    setSessionError(null)
    try {
      await rotateOwnerSession.mutateAsync({
        track,
        nextSessionRef: nextOwnerRef,
        nextSessionLabel: nextOwnerLabel || undefined,
        handoffSummary: handoffDraft || undefined,
      })
      setNextOwnerRef('')
      setNextOwnerLabel('')
      setHandoffDraft('')
      setRotateOpen(false)
    } catch (error) {
      setSessionError(error instanceof Error ? error.message : '没能换到新对话')
    }
  }

  const handleAssignReviewer = async () => {
    setSessionError(null)
    try {
      await assignReviewerSession.mutateAsync({
        track,
        reviewerSessionRef: reviewerDraftRef,
        reviewerSessionLabel: reviewerDraftLabel || undefined,
      })
      setReviewerDraftRef('')
      setReviewerDraftLabel('')
    } catch (error) {
      setSessionError(error instanceof Error ? error.message : '没能设置独立把关对话')
    }
  }

  const handleToggleChecklist = (itemId: string) => {
    const metadata = track.metadata && typeof track.metadata === 'object' ? track.metadata : {}
    const nextChecklist = checklist.map((item) => (
      item.id === itemId ? { ...item, done: !item.done } : item
    ))
    updateTrack.mutate({
      track,
      patch: { metadata: { ...metadata, checklist: nextChecklist } },
    })
  }

  const handleAddChecklist = () => {
    const text = checklistDraft.trim()
    if (!text) return
    const metadata = track.metadata && typeof track.metadata === 'object' ? track.metadata : {}
    const nextChecklist = [...checklist, { id: crypto.randomUUID(), text, done: false }]
    updateTrack.mutate({
      track,
      patch: { metadata: { ...metadata, checklist: nextChecklist } },
    })
    setChecklistDraft('')
  }

  return (
    <div data-testid="overview-track-detail" className="flex h-full min-h-0 flex-1 flex-col bg-background">
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          {showBackButton ? (
            <Button type="button" size="icon" variant="ghost" aria-label="返回" onClick={onClose} className="h-8 w-8 shrink-0 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:min-w-10">
              <ChevronLeft className="h-4 w-4" />
            </Button>
          ) : null}
          <h2 className="truncate text-sm font-semibold text-foreground">{track.title}</h2>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <select
            aria-label="当前阶段"
            value={track.trackStage}
            onChange={(event) => updateTrack.mutate({
              track,
              patch: { trackStage: event.target.value as ProjectTrackStage },
            })}
            className="h-7 rounded-sm border border-input bg-background px-2 text-xs"
          >
            {TRACK_STAGES.map((stage) => (
              <option key={stage.id} value={stage.id}>
                {stageLabels[stage.id]?.trim() || stage.label}
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="删除这项进度"
            onClick={() => {
              deleteTrack.mutate(track.id)
              onClose()
            }}
            className="h-7 w-7 text-muted-foreground hover:text-destructive [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:min-w-10"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
          {compactNavigation}
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-5 p-4">
          {track.description ? (
            <p className="text-xs leading-relaxed text-muted-foreground">{track.description}</p>
          ) : null}

          {Array.isArray(track.tags) && track.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {track.tags.map((tag) => (
                <span key={tag} className="rounded-sm bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                  {tag}
                </span>
              ))}
            </div>
          ) : null}

          <section aria-label="等你拍板" className="space-y-2">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <ShieldAlert className="h-3.5 w-3.5 text-destructive" aria-hidden="true" />
              等你拍板（{pendingDecisions.length}）
            </h3>
            {pendingDecisions.length === 0 ? (
              <p className="rounded-md border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                暂时没有等你决定的事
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
                      以后这类事直接让助手判断
                    </label>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 px-2.5 text-xs [@media(pointer:coarse)]:min-h-10"
                        disabled={actions.resolveApproval.isPending}
                        onClick={() => actions.resolveApproval.mutate({
                          approval,
                          decision: 'approved',
                          ...(grantOnApprove[approval.id] ? { grant: { highImpactConfirmed: false } } : {}),
                        })}
                      >
                        同意
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-xs [@media(pointer:coarse)]:min-h-10"
                        disabled={actions.resolveApproval.isPending}
                        onClick={() => actions.resolveApproval.mutate({
                          approval,
                          decision: 'rejected',
                        })}
                      >
                        不同意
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
                暂无 AI 已代决记录
              </p>
            ) : (
              <div className="space-y-2">
                {aiDecisions.map((item) => (
                  <div key={item.id} data-testid="track-ai-decision-row" className="space-y-2 rounded-md border border-border/70 bg-muted/30 p-3">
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
                          className="h-7 gap-1 px-2 text-xs [@media(pointer:coarse)]:min-h-10"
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
                          className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive [@media(pointer:coarse)]:min-h-10"
                          disabled={actions.revokeGrant.isPending}
                          onClick={() => actions.revokeGrant.mutate(item.grant!)}
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          以后这类问我
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section aria-label="谁在跟进" className="space-y-3 rounded-md border border-border/70 p-3">
            <h3 className="text-xs font-semibold text-foreground">谁在跟进</h3>

            <div className="space-y-1.5 rounded-sm bg-muted/30 p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">当前跟进</span>
                <span className="rounded-sm bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {ownerHealthCopy(track)}
                </span>
              </div>
              <p className="truncate text-[11px] text-muted-foreground">
                {track.ownerSessionLabel || track.ownerSessionRef || '还没指定跟进对话'}
              </p>
              {track.handoffSummary ? (
                <p className="text-xs text-foreground/85">上次交接要点：{track.handoffSummary}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {track.ownerSessionRef && onOpenChat ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 px-2 text-xs [@media(pointer:coarse)]:min-h-10"
                    onClick={() => onOpenChat(track.ownerSessionRef!)}
                  >
                    <MessageCircle className="h-3 w-3" aria-hidden="true" />
                    继续聊
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2 text-xs [@media(pointer:coarse)]:min-h-10"
                  onClick={() => {
                    setRotateOpen((open) => !open)
                    setSessionError(null)
                  }}
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  换新对话
                </Button>
              </div>
            </div>

            {rotateOpen ? (
              <div className="space-y-2 rounded-sm border border-border/70 p-2.5">
                <Input
                  value={nextOwnerRef}
                  onChange={(event) => setNextOwnerRef(event.target.value)}
                  placeholder="新对话地址或编号"
                  aria-label="新跟进对话"
                  className="h-8 text-xs"
                />
                <Input
                  value={nextOwnerLabel}
                  onChange={(event) => setNextOwnerLabel(event.target.value)}
                  placeholder="给新对话起个名字（可选）"
                  aria-label="新跟进对话名称"
                  className="h-8 text-xs"
                />
                <Textarea
                  value={handoffDraft}
                  onChange={(event) => setHandoffDraft(event.target.value)}
                  placeholder="上次交接要点：已经做到哪了、接下来要做什么"
                  aria-label="上次交接要点"
                  className="min-h-16 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={!nextOwnerRef.trim() || rotateOwnerSession.isPending}
                  onClick={() => void handleRotate()}
                  className="h-7 text-xs [@media(pointer:coarse)]:min-h-10"
                >
                  确认换新对话
                </Button>
              </div>
            ) : null}

            <div className="space-y-2 rounded-sm bg-muted/30 p-2.5 text-xs">
              <span className="font-medium text-foreground">独立把关</span>
              <p className="truncate text-[11px] text-muted-foreground">
                {track.reviewerSessionLabel || track.reviewerSessionRef || '还没指派独立把关对话'}
              </p>
              <div className="flex flex-col gap-1.5 sm:flex-row">
                <Input
                  value={reviewerDraftRef}
                  onChange={(event) => setReviewerDraftRef(event.target.value)}
                  placeholder="独立把关对话地址或编号"
                  aria-label="独立把关对话"
                  className="h-8 flex-1 text-xs"
                />
                <Input
                  value={reviewerDraftLabel}
                  onChange={(event) => setReviewerDraftLabel(event.target.value)}
                  placeholder="名称（可选）"
                  aria-label="独立把关对话名称"
                  className="h-8 sm:w-28 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!reviewerDraftRef.trim() || assignReviewerSession.isPending}
                  onClick={() => void handleAssignReviewer()}
                  className="h-8 shrink-0 text-xs [@media(pointer:coarse)]:min-h-10"
                >
                  指派
                </Button>
              </div>
            </div>

            {sessionError ? <p role="alert" className="text-xs text-destructive">{sessionError}</p> : null}

            <div className="space-y-1.5">
              <h4 className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                <History className="h-3 w-3" aria-hidden="true" />
                之前跟进过（{history.length}）
              </h4>
              {history.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">暂无历史对话</p>
              ) : (
                <div className="space-y-1">
                  {history.map((entry, idx) => (
                    <div key={`${entry.sessionRef}-${entry.endedAt}-${idx}`} className="rounded-sm border border-border/50 px-2.5 py-1.5 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-foreground">
                          {entry.role === 'owner' ? '跟进' : '把关'} · {entry.sessionLabel || entry.sessionRef}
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

          <section aria-label="小清单" className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">小清单</h3>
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
                placeholder="加一条小待办"
                aria-label="加一条小待办"
                className="h-8 text-xs"
              />
              <Button type="button" size="sm" variant="outline" onClick={handleAddChecklist} className="h-8 text-xs [@media(pointer:coarse)]:min-h-10">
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
  compactNavigation,
  tasks = [],
  onOpenInFiles,
  onOpenChat,
}: OverviewContentPaneProps) {
  const selectedProjectUri = useOverviewStore((state) => state.selectedProjectUri)
  const selectedTrackId = useOverviewStore((state) => state.selectedTrackId)
  const projectSubTab = useOverviewStore((state) => state.projectSubTab)
  const roadmapFilter = useOverviewStore((state) => state.roadmapFilter)
  const compactLevel = useOverviewStore((state) => state.compactLevel)
  const selectTrack = useOverviewStore((state) => state.selectTrack)
  const setProjectSubTab = useOverviewStore((state) => state.setProjectSubTab)
  const setRoadmapFilter = useOverviewStore((state) => state.setRoadmapFilter)
  const goBackCompact = useOverviewStore((state) => state.goBackCompact)

  const { data: tracks = [] } = useProjectTracks(selectedProjectUri)
  const { createTrack } = useProjectTrackMutations()
  const { data: rawThreads = [] } = useThreadIndex()
  const autonomy = useOverviewAutonomy(selectedProjectUri)

  const [newTrackTitle, setNewTrackTitle] = useState('')
  const [newTrackStage, setNewTrackStage] = useState<ProjectTrackStage>('planned')
  const [newTrackDesc, setNewTrackDesc] = useState('')
  const [newTrackTags, setNewTrackTags] = useState('')
  const [showNewTrackForm, setShowNewTrackForm] = useState(false)
  const [createTrackError, setCreateTrackError] = useState<string | null>(null)

  const summary = useMemo(() => projectTrackStatusSummary(tracks), [tracks])
  const projectTags = useMemo(() => collectProjectTags(tracks), [tracks])
  const selectedTrack = useMemo(
    () => (selectedTrackId ? tracks.find((track) => track.id === selectedTrackId) ?? null : null),
    [selectedTrackId, tracks],
  )

  const filteredTracks = useMemo(() => {
    return tracks.filter((track) => {
      if (roadmapFilter === 'all') return true
      if (roadmapFilter === 'blocked') return track.status === 'blocked'
      if (roadmapFilter === 'pending') {
        return track.status === 'pending_decision'
          || autonomy.pendingDecisions.some((approval) => isApprovalLinkedToTrack(approval, track))
      }
      if (roadmapFilter.startsWith('tag:')) {
        const wanted = roadmapFilter.slice(4)
        return Array.isArray(track.tags) && track.tags.includes(wanted)
      }
      return track.trackStage === roadmapFilter
    })
  }, [autonomy.pendingDecisions, roadmapFilter, tracks])

  const projectName = extractProjectFolderName(selectedProjectUri) ?? '项目'

  const handleCreateTrack = async () => {
    if (!selectedProjectUri || !newTrackTitle.trim()) return
    setCreateTrackError(null)
    const parsedTags = newTrackTags
      .split(/[,，]/u)
      .map((tag) => tag.trim())
      .filter(Boolean)
    try {
      const created = await createTrack.mutateAsync({
        workspace: selectedProjectUri,
        title: newTrackTitle.trim(),
        description: newTrackDesc.trim() || undefined,
        trackStage: newTrackStage,
        tags: parsedTags.length > 0 ? parsedTags : undefined,
      })
      setNewTrackTitle('')
      setNewTrackDesc('')
      setNewTrackTags('')
      setNewTrackStage('planned')
      setShowNewTrackForm(false)
      selectTrack(created.id ?? null)
    } catch (error) {
      setCreateTrackError(error instanceof Error ? error.message : '没能添加这项进度')
    }
  }

  // Mobile 3-level drill-down.
  if (compact && compactLevel === 'projects') {
    return <OverviewListPane tasks={tasks} compactNavigation={compactNavigation} />
  }

  if (compactLevel === 'uncategorized' && !selectedProjectUri) {
    const tempThreads = rawThreads.filter((thread) => !isProjectsFolderWorkspaceUri(thread.workspace))
    const uncategorizedTasks = tasks.filter((task) => !isProjectsFolderWorkspaceUri(task.workspace))
    return (
      <div data-testid="overview-uncategorized-pane" className="flex h-full min-h-0 flex-1 flex-col bg-background">
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <div className="flex min-w-0 items-center gap-2">
            {compact ? (
              <Button type="button" size="icon" variant="ghost" aria-label="返回" onClick={goBackCompact} className="h-8 w-8 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:min-w-10">
                <ChevronLeft className="h-4 w-4" />
              </Button>
            ) : null}
            <h2 className="truncate text-sm font-semibold text-foreground">未归类（临时对话与待确认）</h2>
          </div>
          {compact ? compactNavigation : null}
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-5 p-4">
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-foreground">等你拍板（{autonomy.pendingDecisions.length}）</h3>
              {autonomy.pendingDecisions.length === 0 ? (
                <p className="text-xs text-muted-foreground">暂无全局待拍板</p>
              ) : autonomy.pendingDecisions.map((approval) => (
                <div key={approval.id} className="rounded-md border border-border/70 p-3 text-xs">
                  {approvalTitle(approval)}
                </div>
              ))}
            </section>
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-foreground">临时对话（{tempThreads.length}）</h3>
              {tempThreads.length === 0 ? (
                <p className="text-xs text-muted-foreground">暂无未归类对话</p>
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
                <h3 className="text-xs font-semibold text-foreground">未归类事项（{uncategorizedTasks.length}）</h3>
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
          <p className="text-sm font-medium text-foreground">选一个项目开始</p>
          <p className="text-xs text-muted-foreground">装修、旅行、学习、副业还是写代码，都能按「计划 → 进行中 → 待确认 → 已完成」管起来。</p>
        </div>
      </div>
    )
  }

  if (compact && compactLevel === 'track' && selectedTrack) {
    return (
      <TrackDetailPanel
        track={selectedTrack}
        pendingDecisions={autonomy.pendingDecisions}
        aiDecisions={autonomy.aiDecisions}
        onOpenChat={onOpenChat}
        onClose={goBackCompact}
        showBackButton
        compactNavigation={compactNavigation}
      />
    )
  }

  return (
    <div data-testid="overview-content-pane" className="flex h-full min-h-0 flex-1 overflow-hidden bg-background">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <div className="flex min-w-0 items-center gap-1.5">
            {compact ? (
              <Button type="button" size="icon" variant="ghost" aria-label="返回" onClick={goBackCompact} className="h-8 w-8 shrink-0 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:min-w-10">
                <ChevronLeft className="h-4 w-4" />
              </Button>
            ) : null}
            <h2 className="truncate text-sm font-semibold text-foreground">{projectName}</h2>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {!compact ? (
              <div role="tablist" aria-label="项目视图" className="flex shrink-0 items-center gap-1">
                {SUB_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={projectSubTab === tab.id}
                    onClick={() => setProjectSubTab(tab.id)}
                    className={cn(
                      'rounded-sm px-2.5 py-1 text-xs transition-colors [@media(pointer:coarse)]:min-h-10',
                      projectSubTab === tab.id
                        ? 'bg-primary/10 font-medium text-primary'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            ) : null}
            {compact ? compactNavigation : null}
          </div>
        </div>
        {compact ? (
          <div
            role="tablist"
            aria-label="项目视图"
            className="flex shrink-0 items-center gap-1 border-b border-border bg-background px-3 py-1.5"
          >
            {SUB_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={projectSubTab === tab.id}
                onClick={() => setProjectSubTab(tab.id)}
                className={cn(
                  'rounded-sm px-2.5 py-1 text-xs transition-colors [@media(pointer:coarse)]:min-h-10',
                  projectSubTab === tab.id
                    ? 'bg-primary/10 font-medium text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        ) : null}

        <ScrollArea className="min-h-0 flex-1">
          {projectSubTab === 'files' ? (
            <ProjectFilesTab workspaceUri={selectedProjectUri} onOpenInFiles={onOpenInFiles} />
          ) : projectSubTab === 'context' ? (
            <ProjectContextTab workspaceUri={selectedProjectUri} />
          ) : (
            <div data-testid="overview-roadmap-tab" className="space-y-4 p-4">
              {/* 4-cell universal stats */}
              <div className="grid grid-cols-4 gap-2">
                {[
                  { label: '已完成', value: summary.done },
                  { label: '待确认', value: summary.review },
                  { label: '进行中', value: summary.inProgress },
                  { label: '卡住了', value: summary.blocked },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
                    <p className="text-[11px] text-muted-foreground">{stat.label}</p>
                    <p className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{stat.value}</p>
                  </div>
                ))}
              </div>

              {/* Filter capsules + dynamic tags */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {([
                    { id: 'all', label: '全部' },
                    { id: 'pending', label: '等你拍板' },
                    { id: 'blocked', label: '卡住了' },
                    { id: 'in_progress', label: '进行中' },
                    { id: 'done', label: '已完成' },
                    ...projectTags.map((tag) => ({ id: `tag:${tag}` as const, label: `#${tag}` })),
                  ] as Array<{ id: OverviewRoadmapFilter; label: string }>).map((filter) => (
                    <button
                      key={filter.id}
                      type="button"
                      onClick={() => setRoadmapFilter(filter.id)}
                      className={cn(
                        'rounded-sm px-2 py-1 text-xs transition-colors [@media(pointer:coarse)]:min-h-10',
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
                  className="h-7 gap-1 px-2 text-xs [@media(pointer:coarse)]:min-h-10"
                  onClick={() => {
                    setShowNewTrackForm((open) => !open)
                    setCreateTrackError(null)
                  }}
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  记一项
                </Button>
              </div>

              {/* Pinned pending decision strip */}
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
                            className="h-6 px-2 text-[11px] [@media(pointer:coarse)]:min-h-10"
                            onClick={() => autonomy.actions.resolveApproval.mutate({ approval, decision: 'approved' })}
                          >
                            同意
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[11px] [@media(pointer:coarse)]:min-h-10"
                            onClick={() => autonomy.actions.resolveApproval.mutate({ approval, decision: 'rejected' })}
                          >
                            不同意
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Weak-highlight AI auto-decisions strip (zero red dot) */}
              {autonomy.aiDecisions.length > 0 ? (
                <div
                  data-testid="overview-ai-decisions-strip"
                  className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
                >
                  <span>AI 已代决 ({autonomy.aiDecisions.length}) · 未打扰你</span>
                  <span className="text-[11px]">点进事项可认可或改回问你</span>
                </div>
              ) : null}

              {/* New progress item inline form */}
              {showNewTrackForm ? (
                <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      value={newTrackTitle}
                      onChange={(event) => setNewTrackTitle(event.target.value)}
                      placeholder="这件事叫什么（例如：定机票 / 选瓷砖 / 写提纲）"
                      aria-label="事项标题"
                      className="h-8 flex-1 text-xs"
                    />
                    <select
                      aria-label="初始阶段"
                      value={newTrackStage}
                      onChange={(event) => setNewTrackStage(event.target.value as ProjectTrackStage)}
                      className="h-8 rounded-sm border border-input bg-background px-2 text-xs"
                    >
                      {TRACK_STAGES.map((stage) => (
                        <option key={stage.id} value={stage.id}>{stage.label}</option>
                      ))}
                    </select>
                  </div>
                  <Input
                    value={newTrackTags}
                    onChange={(event) => setNewTrackTags(event.target.value)}
                    placeholder="标签（可选，逗号分隔，例如：预算, 硬装）"
                    aria-label="标签"
                    className="h-8 text-xs"
                  />
                  <Textarea
                    value={newTrackDesc}
                    onChange={(event) => setNewTrackDesc(event.target.value)}
                    placeholder="补充说明（可选）"
                    className="min-h-16 text-xs"
                  />
                  {createTrackError ? (
                    <p role="alert" className="text-xs text-destructive">{createTrackError}</p>
                  ) : null}
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs [@media(pointer:coarse)]:min-h-10"
                      onClick={() => {
                        setShowNewTrackForm(false)
                        setCreateTrackError(null)
                      }}
                    >
                      取消
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!newTrackTitle.trim() || createTrack.isPending}
                      onClick={() => void handleCreateTrack()}
                      className="h-7 text-xs [@media(pointer:coarse)]:min-h-10"
                    >
                      添加
                    </Button>
                  </div>
                </div>
              ) : null}

              {/* 4-stage track rows */}
              <div className="space-y-2">
                {filteredTracks.length === 0 ? (
                  <div className="rounded-md border border-border/60 bg-muted/15 px-4 py-8 text-center text-xs text-muted-foreground">
                    这个筛选下暂时没有事项
                  </div>
                ) : filteredTracks.map((track) => {
                  const stageLabels = readTrackStageLabels(track)
                  const stageSpec = getTrackStageSpec(track.trackStage, stageLabels)
                  const active = selectedTrackId === track.id
                  return (
                    <button
                      key={track.id}
                      type="button"
                      data-testid="overview-track-row"
                      onClick={() => selectTrack(track.id)}
                      className={cn(
                        'w-full rounded-md border p-3 text-left transition-colors',
                        active
                          ? 'border-primary bg-primary/5'
                          : 'border-border/70 bg-background hover:bg-muted/30',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-sm font-medium text-foreground">{track.title}</span>
                        <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                          {stageSpec.label}
                        </span>
                      </div>

                      {/* 4-stage progress bar */}
                      <div className="mt-2 grid grid-cols-4 gap-1" aria-label={`进度：${stageSpec.label}`}>
                        {TRACK_STAGES.map((stage) => (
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
                          当前跟进：{track.ownerSessionLabel || track.ownerSessionRef || '未指派'}
                        </span>
                        <span className="truncate">
                          独立把关：{track.reviewerSessionLabel || track.reviewerSessionRef || '未指派'}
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

      {!compact && selectedTrack ? (
        <aside className="w-[360px] shrink-0 border-l border-border">
          <TrackDetailPanel
            track={selectedTrack}
            pendingDecisions={autonomy.pendingDecisions}
            aiDecisions={autonomy.aiDecisions}
            onOpenChat={onOpenChat}
            onClose={() => selectTrack(null)}
            showBackButton={false}
          />
        </aside>
      ) : null}
    </div>
  )
}
