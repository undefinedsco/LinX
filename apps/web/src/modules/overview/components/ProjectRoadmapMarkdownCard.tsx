import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, FileText, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { MarkdownRenderer } from '@/modules/chat/components/Markdown'
import { useSession } from '@/providers/solid-session-context'
import { readPodTextFile } from '../data/overview-collections'
import { normalizeContainerUri } from '../domain/overview-model'

export interface ProjectRoadmapMarkdownCardProps {
  workspaceUri: string
  onOpenInFiles?: (workspaceUri: string) => void
}

/**
 * Fetches `<workspaceUri>ROADMAP.md` when present and renders a readable preview
 * right inside the Roadmap tab so Markdown roadmaps are visible immediately even
 * when structured ProjectTrack items are empty or minimal.
 */
export function ProjectRoadmapMarkdownCard({
  workspaceUri,
  onOpenInFiles,
}: ProjectRoadmapMarkdownCardProps) {
  const { session } = useSession()
  const [content, setContent] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const roadmapUrl = workspaceUri ? `${normalizeContainerUri(workspaceUri)}ROADMAP.md` : ''

  const load = useCallback(async () => {
    if (!session.fetch || !roadmapUrl) {
      setContent(null)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const text = await readPodTextFile({ url: roadmapUrl, authFetch: session.fetch })
      setContent(text && text.trim().length > 0 ? text : null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '没能读取 ROADMAP.md')
      setContent(null)
    } finally {
      setLoading(false)
    }
  }, [roadmapUrl, session.fetch])

  useEffect(() => {
    let active = true
    if (!session.fetch || !roadmapUrl) {
      setContent(null)
      return undefined
    }
    setLoading(true)
    setError(null)
    void readPodTextFile({ url: roadmapUrl, authFetch: session.fetch })
      .then((text) => {
        if (active) setContent(text && text.trim().length > 0 ? text : null)
      })
      .catch((reason) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : '没能读取 ROADMAP.md')
          setContent(null)
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [roadmapUrl, session.fetch])

  if (loading && !content) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        正在读取 ROADMAP.md…
      </div>
    )
  }

  if (error) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
      >
        <span>没能读取 ROADMAP.md：{error}</span>
        <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => void load()}>
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          重试
        </Button>
      </div>
    )
  }

  if (!content) return null

  return (
    <section
      data-testid="overview-roadmap-markdown-card"
      aria-label="ROADMAP.md 预览"
      className="overflow-hidden rounded-md border border-border/70 bg-background"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
          <FileText className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span className="truncate font-mono">ROADMAP.md</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="刷新 ROADMAP.md"
            className="h-7 w-7 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:min-w-10"
            onClick={() => void load()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          {onOpenInFiles ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 gap-1 px-2 text-xs [@media(pointer:coarse)]:min-h-10"
              onClick={() => onOpenInFiles(workspaceUri)}
            >
              <span>在「文件」中打开</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>
      <div className="max-h-96 overflow-y-auto px-4 py-3 text-sm">
        <MarkdownRenderer content={content} />
      </div>
    </section>
  )
}
