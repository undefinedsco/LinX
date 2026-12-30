import { FileText, Pencil, SquareArrowOutUpRight } from 'lucide-react'
import { useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { useCardDialog } from '@/lib/card-dialog'

import {
  getFilesEntryOpenMode,
} from '../../domain/resource/resource-semantics'
import type { FilesDetail } from '../../domain/resource/resource-model'
import { LockedVocabTablePreview } from '../structured/LockedVocabTablePreview'
import { StructuredResourcePreview } from '../structured/StructuredTablePreview'
import { StandaloneWhiteboardFilePreview } from '../structured/whiteboard/StandaloneWhiteboardFilePreview'
import { DocumentEditorModal } from '../editor/DocumentEditorModal'
import { FileEditorSurface, type FileEditorSurfaceHandle } from '../editor/FileEditorSurface'
import { SourceLinkedCardPreview } from './FileDetailSourceLinkedCardPreview'
import { MarkdownDispatchSurface } from './MarkdownDispatchSurface'
import { MarkdownPreview, ModeCard, RawTextBlock } from '../../ui/FileDetailPreviewPrimitives'
import { FolderDetailPreview } from '../folder/FolderDetailPreview'
import { useEditableFilePreviewController } from './useEditableFilePreviewController'
import { useAuthenticatedImagePreviewController } from './useAuthenticatedImagePreviewController'
import {
  projectAuthenticatedImagePreviewRenderState,
  projectEditableFilePreviewModel,
  projectFileDetailLineageModel,
  projectFileDetailSidecarPreviewModel,
  projectReadonlyFilePreviewModel,
  type MediaFilePreviewModel,
} from './file-detail-preview-model'

/** A Pod link inside a document (e.g. 来源：会议纪要 · 第 5 行) opens as a card at that spot. */
function openPodLinkAsCard(href: string): boolean {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.origin === window.location.origin) return false
  const line = /^#line=(\d+)$/.exec(url.hash)
  const base = `${url.origin}${url.pathname}`
  useCardDialog.getState().open({ uri: line ? base : href, locator: line ? { line: Number(line[1]) } : undefined })
  return true
}

function EditableFilePreview({
  file,
  onOpenSheet,
}: {
  file: FilesDetail
  onOpenSheet?: () => void
}) {
  const surfaceRef = useRef<FileEditorSurfaceHandle>(null)
  const {
    editing,
    handlePreviewKeyDown,
    openModal,
    setEditing,
    setSheetOpen,
    sheetOpen,
    startInlineEdit,
  } = useEditableFilePreviewController({
    fileUri: file.uri,
    onOpenSheet,
  })
  const editablePreview = projectEditableFilePreviewModel(file)
  const [detailsOpen, setDetailsOpen] = useState(false)

  if (editing) {
    return (
      <div className="flex min-h-full flex-col" aria-label="可编辑文件预览">
        <div className="flex h-11 shrink-0 items-center justify-end gap-1 border-b border-border/30 px-4">
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => surfaceRef.current?.requestClose()}>
            完成编辑
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-7 p-0"
            aria-label="在新窗口中编辑"
            title="在新窗口中编辑（⌘/Ctrl + 单击文件）"
            onClick={openModal}
          >
            <SquareArrowOutUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
        <FileEditorSurface
          ref={surfaceRef}
          file={file}
          open
          variant="inline"
          onExited={() => setEditing(false)}
        />
        <DocumentEditorModal
          file={file}
          open={sheetOpen}
          onOpenChange={setSheetOpen}
        />
      </div>
    )
  }

  return (
    <div
      aria-label="可编辑文件预览"
      className="flex min-h-full items-start justify-center px-4 py-5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40 focus-visible:ring-offset-0 sm:px-6 sm:py-8"
      tabIndex={0}
      onDoubleClick={startInlineEdit}
      onKeyDown={handlePreviewKeyDown}
    >
      <section className="w-full max-w-xl">
        <div className="hidden sm:flex items-start gap-3 border-b border-border/35 pb-4">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted/60 text-muted-foreground">
            <FileText className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold text-foreground" title={editablePreview.title}>{editablePreview.title}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              {editablePreview.facts.map((fact, index) => (
                <span key={fact} className="inline-flex items-center gap-2">
                  {index > 0 ? <span className="text-muted-foreground/50" aria-hidden="true">·</span> : null}
                  <span>{fact}</span>
                </span>
              ))}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button size="sm" className="h-7 text-xs" onClick={startInlineEdit}>
              <Pencil className="mr-1 h-3 w-3" aria-hidden="true" />
              {editablePreview.openLabel}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 w-7 p-0"
              aria-label="在新窗口中编辑"
              title="在新窗口中编辑（⌘/Ctrl + 单击文件）"
              onClick={openModal}
            >
              <SquareArrowOutUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div className="flex sm:hidden items-center justify-between gap-2 pb-2 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">{editablePreview.facts.slice(0, 2).join(' · ')}</span>
          <Button size="sm" className="h-7 shrink-0 text-xs" onClick={startInlineEdit}>
            <Pencil className="mr-1 h-3 w-3" aria-hidden="true" />
            编辑
          </Button>
        </div>
        <div className="mt-4 space-y-3">
          {editablePreview.renderMarkdown ? (
            <MarkdownDispatchSurface
              fileUri={file.uri}
              fileName={editablePreview.title}
              markdownText={file.previewText}
            >
              <MarkdownPreview text={file.previewText} onOpenLink={openPodLinkAsCard} />
            </MarkdownDispatchSurface>
          ) : <RawTextBlock text={file.previewText} />}
          {!file.previewText ? (
            <ModeCard title="正文暂不可用" description="可以打开文件详情继续编辑，或稍后重试读取。" />
          ) : null}
          <div className="border-t border-border/30 pt-2">
            <button
              type="button"
              aria-expanded={detailsOpen}
              className="text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {detailsOpen ? '收起详细信息' : '详细信息'}
            </button>
            {detailsOpen ? (
              <dl className="mt-2 grid gap-2 text-xs">
                {editablePreview.technicalRows.map((row) => (
                  <div key={row.label} className="grid grid-cols-[64px_minmax(0,1fr)] gap-3">
                    <dt className="text-muted-foreground">{row.label}</dt>
                    <dd
                      className={row.kind === 'uri' ? 'break-all text-foreground/80' : 'text-foreground/80'}
                    >
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        </div>
        <DocumentEditorModal
          file={file}
          open={sheetOpen}
          onOpenChange={setSheetOpen}
        />
      </section>
    </div>
  )
}

function SidecarPreview({ file }: { file: FilesDetail }) {
  const sidecarPreview = projectFileDetailSidecarPreviewModel(file)
  return (
    <div className="p-4 space-y-3">
      <ModeCard
        title={sidecarPreview.title}
        description={sidecarPreview.description}
      >
        {sidecarPreview.showRows ? (
          <div className="space-y-1 text-[11px]">
            {sidecarPreview.rows.map((row) => (
              <p key={row.label}>
                <span className="text-muted-foreground">{row.label}</span>{' '}
                <span className={row.kind === 'provider' ? 'uppercase text-foreground/80' : 'break-all text-foreground/80'}>{row.value}</span>
              </p>
            ))}
          </div>
        ) : null}
        {sidecarPreview.accessNotice ? (
          <div className="mt-3 flex items-center gap-2 rounded-md border border-border/40 bg-background/70 px-3 py-2">
            <span className="min-w-0 flex-1 text-[11px] text-muted-foreground">{sidecarPreview.accessNotice}</span>
          </div>
        ) : null}
      </ModeCard>
      <RawTextBlock text={sidecarPreview.rawText} />
    </div>
  )
}

function ReadonlyPreview({ file }: { file: FilesDetail }) {
  const readonlyPreview = projectReadonlyFilePreviewModel(file)

  if (readonlyPreview.kind === 'raw-text') {
    return (
      <div className="p-4">
        <RawTextBlock text={readonlyPreview.rawText} />
      </div>
    )
  }

  if (readonlyPreview.kind !== 'unsupported') {
    return <AuthenticatedMediaPreview preview={readonlyPreview} />
  }

  return (
    <div className="p-6 text-center text-sm text-muted-foreground">
      <FileText className="w-8 h-8 mx-auto mb-2 text-muted-foreground/40" />
      <p>{readonlyPreview.reason}</p>
      <p className="text-xs mt-1 text-muted-foreground/60">{readonlyPreview.mimeTypeLabel}</p>
    </div>
  )
}

function AuthenticatedMediaPreview({ preview }: { preview: MediaFilePreviewModel }) {
  const imagePreview = useAuthenticatedImagePreviewController({
    enabled: true,
    uri: preview.uri,
  })
  const renderState = projectAuthenticatedImagePreviewRenderState(preview, imagePreview)

  if (renderState.kind === 'loading') {
    return (
      <div className="flex h-full min-h-[320px] items-center justify-center bg-muted/15 p-4 text-sm text-muted-foreground">
        {renderState.message}
      </div>
    )
  }

  if (renderState.kind === 'unavailable') {
    return (
      <div className="p-6 text-center text-sm text-muted-foreground">
        <FileText className="w-8 h-8 mx-auto mb-2 text-muted-foreground/40" />
        <p>{renderState.reason}</p>
        <p className="text-xs mt-1 text-muted-foreground/60">{renderState.mimeTypeLabel}</p>
      </div>
    )
  }

  if (preview.kind === 'image') return (
    <div className="flex h-full min-h-[320px] items-center justify-center bg-muted/15 p-4">
      <img
        src={renderState.objectUrl}
        alt={renderState.alt}
        className="max-h-[70vh] max-w-full rounded-md border border-border/30 bg-background object-contain shadow-sm"
      />
    </div>
  )

  if (preview.kind === 'document') return (
    <iframe
      aria-label={`${preview.alt} 预览`}
      className="h-full min-h-[70vh] w-full border-0 bg-background"
      src={renderState.objectUrl}
      title={preview.alt}
    />
  )

  if (preview.kind === 'audio') return (
    <div className="flex h-full min-h-[240px] items-center justify-center bg-muted/15 p-6">
      <audio aria-label={`${preview.alt} 预览`} className="w-full max-w-xl" controls src={renderState.objectUrl} />
    </div>
  )

  return (
    <div className="flex h-full min-h-[320px] items-center justify-center bg-black/95 p-4">
      <video aria-label={`${preview.alt} 预览`} className="max-h-[75vh] max-w-full" controls src={renderState.objectUrl} />
    </div>
  )
}

export function FileDetailPreview({
  file,
  onOpenEditableFileSheet,
}: {
  file: FilesDetail
  onOpenEditableFileSheet?: () => void
}) {
  const openMode = getFilesEntryOpenMode(file)

  switch (openMode) {
    case 'whiteboard-canvas':
      return <StandaloneWhiteboardFilePreview uri={file.uri} />
    case 'structured-data-table':
      return <StructuredResourcePreview file={file} />
    case 'locked-vocab-table':
      return <LockedVocabTablePreview file={file} />
    case 'source-linked-card-preview':
      return <SourceLinkedCardPreview file={file} />
    case 'editable-file-sheet':
      return <EditableFilePreview file={file} onOpenSheet={onOpenEditableFileSheet} />
    case 'sidecar-detail':
      return <SidecarPreview file={file} />
    case 'readonly-preview':
      return <ReadonlyPreview file={file} />
    case 'browse-container':
      return <FolderDetailPreview file={file} />
  }
}

export function FileDetailLineage({ file }: { file: FilesDetail }) {
  const lineage = projectFileDetailLineageModel(file)

  return (
    <div className="p-4 space-y-4">
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground font-medium">{lineage.semanticSection.label}</p>
        <span className="text-[10px] px-2 py-0.5 rounded font-medium bg-muted text-muted-foreground">
          {lineage.semanticSection.value}
        </span>
      </div>
      {lineage.rows.map((row) => (
        <div key={row.label} className="space-y-2">
          <p className="text-xs text-muted-foreground font-medium">{row.label}</p>
          <p className={row.kind === 'policy' ? 'text-xs text-foreground/80 leading-relaxed' : 'text-xs text-foreground/80 break-all'}>{row.value}</p>
        </div>
      ))}
    </div>
  )
}
