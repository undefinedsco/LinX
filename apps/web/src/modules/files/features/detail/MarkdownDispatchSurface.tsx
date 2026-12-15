import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'
import { MessageSquarePlus, Sparkles, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ask as askLinx } from '@/lib/ask-linx'

export interface MarkdownDispatchSurfaceProps {
  fileUri: string
  fileName: string
  markdownText?: string | null
  children: ReactNode
}

export interface MarkdownSectionChoice {
  heading: string
  excerpt: string
}

/** Extracts top-level Markdown headings + short excerpts so mobile users can pick a section with 1 tap. */
export function extractMarkdownSections(markdown: string | null | undefined): MarkdownSectionChoice[] {
  if (!markdown) return []
  const lines = markdown.split(/\r?\n/)
  const sections: MarkdownSectionChoice[] = []
  let currentHeading: string | null = null
  let buffer: string[] = []

  const flush = () => {
    if (!currentHeading) return
    const body = buffer.join(' ').replace(/\s+/g, ' ').trim()
    sections.push({
      heading: currentHeading,
      excerpt: body ? `${currentHeading}\n${body.slice(0, 180)}` : currentHeading,
    })
  }

  for (const rawLine of lines) {
    const match = /^#{1,3}\s+(.+?)\s*$/.exec(rawLine)
    if (match) {
      flush()
      currentHeading = match[1].trim()
      buffer = []
      continue
    }
    if (currentHeading && rawLine.trim()) {
      buffer.push(rawLine.trim())
    }
  }
  flush()
  return sections.slice(0, 8)
}

/**
 * Wraps any Pod Markdown preview with universal "highlight / pick section →
 * 交给 POA 推进这段 / 问 POA" dispatch, reusing the existing `@/lib/ask-linx`
 * citation channel (`uri + locator.quote`) with zero extra RDF schema.
 */
export function MarkdownDispatchSurface({
  fileUri,
  fileName,
  markdownText,
  children,
}: MarkdownDispatchSurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const router = useRouter({ warn: false })
  const [selectedQuote, setSelectedQuote] = useState<string | null>(null)
  const [pickedSection, setPickedSection] = useState<MarkdownSectionChoice | null>(null)
  const sections = useMemo(() => extractMarkdownSections(markdownText), [markdownText])

  const readSelectionInsideContainer = useCallback(() => {
    if (typeof window === 'undefined') return
    const container = containerRef.current
    const selection = window.getSelection()
    if (!container || !selection || selection.isCollapsed) {
      setSelectedQuote(null)
      return
    }
    const text = selection.toString().replace(/\s+/g, ' ').trim()
    if (text.length < 2) {
      setSelectedQuote(null)
      return
    }
    const anchorInContainer = selection.anchorNode ? container.contains(selection.anchorNode) : false
    const focusInContainer = selection.focusNode ? container.contains(selection.focusNode) : false
    if (!anchorInContainer || !focusInContainer) {
      setSelectedQuote(null)
      return
    }
    setSelectedQuote(text.slice(0, 320))
    setPickedSection(null)
  }, [])

  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const handleSelectionChange = () => readSelectionInsideContainer()
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => document.removeEventListener('selectionchange', handleSelectionChange)
  }, [readSelectionInsideContainer])

  const activeQuote = selectedQuote ?? pickedSection?.excerpt ?? null
  const activeLabel = selectedQuote
    ? `已选片段（${selectedQuote.length} 字）`
    : pickedSection
      ? `已选段落：${pickedSection.heading}`
      : null

  const dispatchToPoa = (mode: 'advance' | 'ask') => {
    const quote = activeQuote
    const prompt = mode === 'advance'
      ? quote
        ? `请基于《${fileName}》这段内容推进执行，先给我简短计划再动工：\n> ${quote}`
        : `请阅读《${fileName}》并帮我拆解下一步推进计划。`
      : quote
        ? `关于《${fileName}》这段内容，帮我解答或分析一下：\n> ${quote}`
        : `关于《${fileName}》，帮我总结重点并指出需要注意的问题。`

    askLinx({
      text: prompt,
      sourceUri: fileUri,
      title: fileName,
      locator: quote ? { quote } : undefined,
    })

    if (typeof window !== 'undefined') {
      window.getSelection()?.removeAllRanges()
    }
    setSelectedQuote(null)
    setPickedSection(null)
    if (router && typeof router.navigate === 'function') {
      void router.navigate({ to: '/$microAppId', params: { microAppId: 'chat' } })
    }
  }

  return (
    <div className="space-y-3">
      {/* Mobile-friendly section picker so touch users can highlight a blueprint/doc section in 1 tap */}
      {sections.length > 0 ? (
        <div
          data-testid="markdown-section-chips"
          className="flex items-center gap-1.5 overflow-x-auto pb-1"
          aria-label="文档段落快速定位"
        >
          <span className="shrink-0 text-[11px] text-muted-foreground">选段派活：</span>
          {sections.map((section) => {
            const active = pickedSection?.heading === section.heading && !selectedQuote
            return (
              <button
                key={section.heading}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setSelectedQuote(null)
                  setPickedSection(active ? null : section)
                }}
                className={active
                  ? 'shrink-0 rounded-full border border-primary bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary'
                  : 'shrink-0 rounded-full border border-border/70 bg-card px-2.5 py-1 text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground'}
              >
                {section.heading}
              </button>
            )
          })}
        </div>
      ) : null}

      {/* Floating / sticky action bar whenever a passage or section is selected */}
      {activeQuote ? (
        <div
          role="region"
          aria-label="选中内容操作条"
          data-testid="markdown-dispatch-bar"
          className="sticky top-2 z-20 flex flex-col gap-2 rounded-xl border border-primary/30 bg-card/95 px-3 py-2.5 shadow-sm backdrop-blur-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-primary">{activeLabel}</p>
              <p className="truncate text-[11px] text-muted-foreground">{activeQuote}</p>
            </div>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7 shrink-0 text-muted-foreground sm:hidden"
              aria-label="取消选中"
              onClick={() => {
                setSelectedQuote(null)
                setPickedSection(null)
              }}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" className="h-8 flex-1 gap-1 px-2.5 text-xs sm:h-7 sm:flex-none" onClick={() => dispatchToPoa('advance')}>
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              交给 POA 推进这段
            </Button>
            <Button size="sm" variant="outline" className="h-8 flex-1 gap-1 px-2.5 text-xs sm:h-7 sm:flex-none" onClick={() => dispatchToPoa('ask')}>
              <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
              问 POA
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="hidden h-7 w-7 text-muted-foreground sm:inline-flex"
              aria-label="取消选中"
              onClick={() => {
                setSelectedQuote(null)
                setPickedSection(null)
              }}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : null}

      <div
        ref={containerRef}
        onMouseUp={readSelectionInsideContainer}
        onTouchEnd={readSelectionInsideContainer}
      >
        {children}
      </div>
    </div>
  )
}
