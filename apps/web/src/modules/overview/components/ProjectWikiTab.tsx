import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Brain,
  FileText,
  LayoutGrid,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { MarkdownRenderer } from '@/modules/chat/components/Markdown'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import {
  WHITEBOARD_PROJECT_FILE_NAME,
  createEmptyWhiteboardCanvas,
  legacyWhiteboardCanvasResourceUri,
  parseWhiteboardCanvas,
  serializeWhiteboardCanvas,
} from '@/modules/files/domain/structured/structured-whiteboard-canvas'
import {
  readWhiteboardCanvasResource,
  writeWhiteboardCanvasResource,
} from '@/modules/files/data/whiteboard/whiteboard-canvas-resource'
import {
  emptyProjectContext,
  readProjectContext,
  writeProjectContext,
  type ChatProjectContext,
} from '@/modules/chat/services/project-context'
import {
  listProjectWikiDocs,
  readPodTextFile,
  writePodMarkdownFile,
  type ProjectWikiDocEntry,
} from '../data/overview-collections'
import { normalizeContainerUri, sanitizeProjectSlug } from '../domain/overview-model'

export interface ProjectWikiTabProps {
  workspaceUri: string
  onOpenInFiles?: (workspaceUri: string) => void
}

const StandaloneWhiteboardFilePreview = lazy(() =>
  import('@/modules/files/features/structured/whiteboard/StandaloneWhiteboardFilePreview').then((mod) => ({
    default: mod.StandaloneWhiteboardFilePreview,
  })),
)

interface ProjectWhiteboardSummary {
  canonicalUri: string
  state: 'exists' | 'legacy' | 'missing'
  nodeCount: number
  edgeCount: number
}

function ProjectWhiteboardCard({
  workspaceUri,
  onOpenInFiles,
  onCanvasCreated,
}: {
  workspaceUri: string
  onOpenInFiles?: (uri: string) => void
  onCanvasCreated?: (canvasUri: string) => void
}) {
  const { db } = useSolidDatabase()
  const [summary, setSummary] = useState<ProjectWhiteboardSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const canonicalUri = `${normalizeContainerUri(workspaceUri)}${WHITEBOARD_PROJECT_FILE_NAME}`
  const podBaseUrl = db ? resolveCurrentPodBaseUrl(db) : null

  const loadSummary = useCallback(async () => {
    if (!db || !workspaceUri) {
      setSummary(null)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const canonical = await readWhiteboardCanvasResource(db, canonicalUri)
      if (canonical.state === 'exists') {
        const parsed = parseWhiteboardCanvas(canonical.content)
        setSummary({
          canonicalUri,
          state: 'exists',
          nodeCount: parsed?.canvas.nodes.length ?? 0,
          edgeCount: parsed?.canvas.edges.length ?? 0,
        })
        return
      }
      if (podBaseUrl) {
        const legacyUri = legacyWhiteboardCanvasResourceUri(podBaseUrl, normalizeContainerUri(workspaceUri))
        if (legacyUri !== canonicalUri) {
          const legacyResource = await readWhiteboardCanvasResource(db, legacyUri)
          if (legacyResource.state === 'exists') {
            const parsed = parseWhiteboardCanvas(legacyResource.content)
            setSummary({
              canonicalUri,
              state: 'legacy',
              nodeCount: parsed?.canvas.nodes.length ?? 0,
              edgeCount: parsed?.canvas.edges.length ?? 0,
            })
            return
          }
        }
      }
      setSummary({ canonicalUri, state: 'missing', nodeCount: 0, edgeCount: 0 })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '没能读取项目白板')
      setSummary({ canonicalUri, state: 'missing', nodeCount: 0, edgeCount: 0 })
    } finally {
      setLoading(false)
    }
  }, [canonicalUri, db, podBaseUrl, workspaceUri])

  useEffect(() => {
    void loadSummary()
  }, [loadSummary])

  const handleCreate = async () => {
    if (!db || creating) return
    setCreating(true)
    setError(null)
    try {
      await writeWhiteboardCanvasResource(db, {
        uri: canonicalUri,
        content: serializeWhiteboardCanvas(createEmptyWhiteboardCanvas(), {
          viewOf: normalizeContainerUri(workspaceUri),
        }),
        expect: { kind: 'absent' },
      })
      setSummary({ canonicalUri, state: 'exists', nodeCount: 0, edgeCount: 0 })
      setEditorOpen(true)
      onCanvasCreated?.(canonicalUri)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '没能创建项目白板')
    } finally {
      setCreating(false)
    }
  }

  return (
    <section
      data-testid="project-whiteboard-section"
      aria-label="项目白板"
      className="space-y-3 rounded-md border border-border/70 bg-background p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <LayoutGrid className="h-4 w-4 text-primary" aria-hidden="true" />
            项目白板
            <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[10px] font-normal text-muted-foreground">
              {WHITEBOARD_PROJECT_FILE_NAME}
            </span>
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {loading
              ? '正在检查白板状态…'
              : summary?.state === 'exists'
                ? `${summary.nodeCount} 个节点 · ${summary.edgeCount} 条连线`
                : summary?.state === 'legacy'
                  ? `旧版白板待迁移（${summary.nodeCount} 个节点 · ${summary.edgeCount} 条连线），编辑保存后写入项目目录`
                  : '尚未创建项目白板，创建后可直接拖拽卡片与文档整理思路'}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {summary?.state === 'missing' ? (
            <Button
              type="button"
              size="sm"
              disabled={creating || loading || !db}
              onClick={() => void handleCreate()}
              className="h-7 gap-1 px-2.5 text-xs max-md:min-h-11"
            >
              {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Plus className="h-3 w-3" aria-hidden="true" />}
              创建白板
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant={editorOpen ? 'outline' : 'default'}
              disabled={loading || !db}
              onClick={() => setEditorOpen((open) => !open)}
              className="h-7 gap-1 px-2.5 text-xs max-md:min-h-11"
            >
              {editorOpen ? '收起白板' : '打开白板'}
            </Button>
          )}
          {onOpenInFiles && summary?.state !== 'missing' ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onOpenInFiles(canonicalUri)}
              className="h-7 gap-1 px-2 text-xs max-md:min-h-11"
            >
              <span>在文件中查看</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>

      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

      {editorOpen ? (
        <div className="h-[480px] overflow-hidden rounded-md border border-border/60 bg-muted/10">
          <Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-muted-foreground">正在加载白板编辑器…</div>}>
            <StandaloneWhiteboardFilePreview uri={canonicalUri} />
          </Suspense>
        </div>
      ) : null}
    </section>
  )
}

function ProjectContextSection({ workspaceUri }: { workspaceUri: string }) {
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
    <section
      data-testid="overview-context-section"
      aria-label="项目说明与记忆"
      className="space-y-4 rounded-md border border-border/70 bg-background p-4"
    >
      <div>
        <h3 className="text-sm font-semibold text-foreground">项目说明与记忆</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">写下项目背景、偏好和重要约定，助手在相关对话里会优先参考。</p>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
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

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Brain className="h-3.5 w-3.5" aria-hidden="true" />
                共享记忆
              </h4>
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
                <p className="py-2 text-center text-xs text-muted-foreground">还没有记下什么</p>
              ) : null}
            </div>
          </div>

          {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

          <div className="flex justify-end">
            <Button type="button" size="sm" disabled={saving} onClick={() => void save()} className="h-8 gap-1.5 text-xs [@media(pointer:coarse)]:min-h-10">
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              保存
            </Button>
          </div>
        </>
      )}
    </section>
  )
}

/**
 * Project Knowledge Wiki tab ("知识百科"):
 * - Lists `.md`, `.canvas`, and `.ttl` documents in `/projects/<slug>/` and `/projects/<slug>/wiki/`.
 * - Inline readable preview with Markdown rendering for `.md`.
 * - `+ 新建百科` creates `/projects/<slug>/wiki/<slug>.md` in the Pod.
 * - Includes the editable project instructions & shared memories section.
 */
export function ProjectWikiTab({ workspaceUri, onOpenInFiles }: ProjectWikiTabProps) {
  const { session } = useSession()
  const [docs, setDocs] = useState<ProjectWikiDocEntry[]>([])
  const [docsLoading, setDocsLoading] = useState(false)
  const [docsError, setDocsError] = useState<string | null>(null)
  const [selectedDocUrl, setSelectedDocUrl] = useState<string | null>(null)
  const [previewContent, setPreviewContent] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)

  const [creating, setCreating] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [newContent, setNewContent] = useState('')
  const [savingNew, setSavingNew] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  const loadDocs = useCallback(async () => {
    if (!session.fetch || !workspaceUri) {
      setDocs([])
      return
    }
    setDocsLoading(true)
    setDocsError(null)
    try {
      const next = await listProjectWikiDocs({ workspaceUri, authFetch: session.fetch })
      setDocs(next)
      setSelectedDocUrl((current) => {
        if (current && next.some((doc) => doc.url === current)) return current
        return next[0]?.url ?? null
      })
    } catch (reason) {
      setDocsError(reason instanceof Error ? reason.message : '没能读取知识百科文档')
    } finally {
      setDocsLoading(false)
    }
  }, [session.fetch, workspaceUri])

  useEffect(() => {
    void loadDocs()
  }, [loadDocs])

  const selectedDoc = docs.find((doc) => doc.url === selectedDocUrl) ?? null

  useEffect(() => {
    let active = true
    if (!session.fetch || !selectedDoc) {
      setPreviewContent(null)
      setPreviewError(null)
      return undefined
    }
    setPreviewLoading(true)
    setPreviewError(null)
    void readPodTextFile({ url: selectedDoc.url, authFetch: session.fetch })
      .then((text) => {
        if (active) setPreviewContent(text ?? '')
      })
      .catch((reason) => {
        if (active) {
          setPreviewError(reason instanceof Error ? reason.message : '没能读取这篇文档')
          setPreviewContent(null)
        }
      })
      .finally(() => {
        if (active) setPreviewLoading(false)
      })
    return () => { active = false }
  }, [selectedDoc, session.fetch])

  const handleCreateDoc = async () => {
    const trimmedTitle = newTitle.trim()
    if (!trimmedTitle || !session.fetch || !workspaceUri) return
    const slug = sanitizeProjectSlug(trimmedTitle)
    if (!slug) {
      setCreateError('请输入有效的文档标题')
      return
    }
    setSavingNew(true)
    setCreateError(null)
    const rootUri = normalizeContainerUri(workspaceUri)
    const wikiContainerUri = `${rootUri}wiki/`
    const docUrl = `${wikiContainerUri}${encodeURIComponent(slug)}.md`
    const body = newContent.trim().length > 0 ? newContent : `# ${trimmedTitle}\n\n`
    try {
      await writePodMarkdownFile({
        url: docUrl,
        content: body,
        authFetch: session.fetch,
        parentContainerUri: wikiContainerUri,
      })
      setNewTitle('')
      setNewContent('')
      setCreating(false)
      await loadDocs()
      setSelectedDocUrl(docUrl)
    } catch (reason) {
      setCreateError(reason instanceof Error ? reason.message : '没能创建百科文档')
    } finally {
      setSavingNew(false)
    }
  }

  return (
    <div data-testid="overview-wiki-tab" className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4">
      <ProjectWhiteboardCard
        workspaceUri={workspaceUri}
        onOpenInFiles={onOpenInFiles}
        onCanvasCreated={(uri) => {
          void loadDocs().then(() => setSelectedDocUrl(uri))
        }}
      />

      <section aria-label="百科文档" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <BookOpen className="h-4 w-4 text-primary" aria-hidden="true" />
              知识百科（{docs.length}）
            </h2>
            <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{workspaceUri}</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2 text-xs [@media(pointer:coarse)]:min-h-10"
              onClick={() => {
                setCreateError(null)
                setCreating((open) => !open)
              }}
            >
              {creating ? <X className="h-3 w-3" aria-hidden="true" /> : <Plus className="h-3 w-3" aria-hidden="true" />}
              {creating ? '取消' : '新建百科'}
            </Button>
            {onOpenInFiles ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1 px-2 text-xs [@media(pointer:coarse)]:min-h-10"
                onClick={() => onOpenInFiles(workspaceUri)}
              >
                <span>在「文件」中打开</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </div>

        {creating ? (
          <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-3">
            <Input
              value={newTitle}
              onChange={(event) => setNewTitle(event.target.value)}
              placeholder="百科标题（将保存至 wiki/ 下）"
              aria-label="百科标题"
              className="h-8 text-xs"
            />
            <Textarea
              value={newContent}
              onChange={(event) => setNewContent(event.target.value)}
              placeholder="写入 Markdown 内容（可选，留空会自动生成标题）"
              aria-label="百科内容"
              className="min-h-24 text-xs"
            />
            {createError ? <p role="alert" className="text-xs text-destructive">{createError}</p> : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 text-xs [@media(pointer:coarse)]:min-h-10"
                onClick={() => setCreating(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!newTitle.trim() || savingNew}
                onClick={() => void handleCreateDoc()}
                className="h-7 gap-1 px-3 text-xs [@media(pointer:coarse)]:min-h-10"
              >
                {savingNew ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                保存百科
              </Button>
            </div>
          </div>
        ) : null}

        {docsLoading ? (
          <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在扫描知识文档…
          </div>
        ) : docsError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            <span>{docsError}</span>
            <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => void loadDocs()}>
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              重试
            </Button>
          </div>
        ) : docs.length === 0 ? (
          <div className="rounded-md border border-border/70 bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground">
            还没有 `.md` / `.canvas` / `.ttl` 知识文档，点右上角「新建百科」开始积累吧。
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-[220px_minmax(0,1fr)]">
            <div className="divide-y divide-border/50 overflow-hidden rounded-md border border-border/70 bg-background">
              {docs.map((doc) => {
                const active = selectedDoc?.url === doc.url
                return (
                  <button
                    key={doc.url}
                    type="button"
                    data-testid="wiki-doc-row"
                    onClick={() => setSelectedDocUrl(doc.url)}
                    className={cn(
                      'flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors',
                      active
                        ? 'bg-primary/10 font-medium text-primary'
                        : 'text-foreground hover:bg-muted/50',
                    )}
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{doc.relativePath}</span>
                  </button>
                )
              })}
            </div>

            <div className="min-w-0 overflow-hidden rounded-md border border-border/70 bg-background">
              <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3 py-2">
                <span className="truncate font-mono text-xs font-medium text-foreground">
                  {selectedDoc?.relativePath ?? '选择一篇文档'}
                </span>
                <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {selectedDoc?.extension}
                </span>
              </div>
              <div className="max-h-96 overflow-y-auto p-4 text-sm">
                {previewLoading ? (
                  <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    正在读取…
                  </div>
                ) : previewError ? (
                  <p role="alert" className="text-xs text-destructive">{previewError}</p>
                ) : previewContent === null ? (
                  <p className="text-xs text-muted-foreground">请选择左侧文档查看内容</p>
                ) : selectedDoc?.extension === '.md' ? (
                  <MarkdownRenderer content={previewContent || '*（空文档）*'} />
                ) : selectedDoc?.extension === '.canvas' ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs">
                      <span className="text-muted-foreground">这是 JSON Canvas 白板文件</span>
                      {onOpenInFiles ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 gap-1 px-2 text-xs max-md:min-h-11"
                          onClick={() => onOpenInFiles(selectedDoc.url)}
                        >
                          <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>打开白板</span>
                        </Button>
                      ) : null}
                    </div>
                    <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-muted/40 p-3 font-mono text-xs text-foreground">
                      {previewContent || '（空文档）'}
                    </pre>
                  </div>
                ) : (
                  <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-muted/40 p-3 font-mono text-xs text-foreground">
                    {previewContent || '（空文档）'}
                  </pre>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      <ProjectContextSection workspaceUri={workspaceUri} />
    </div>
  )
}
