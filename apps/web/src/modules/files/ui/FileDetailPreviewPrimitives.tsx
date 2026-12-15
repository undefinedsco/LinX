import type { ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

export function ModeCard({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children?: ReactNode
}) {
  return (
    <div className="rounded-lg border border-border/50 bg-muted/20 p-4">
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
      {children ? <div className="mt-3">{children}</div> : null}
    </div>
  )
}

export function RawTextBlock({ text }: { text: string | null }) {
  if (!text) return null
  return (
    <pre className="font-mono text-xs leading-relaxed text-foreground/80 whitespace-pre-wrap break-words bg-muted/20 rounded-lg p-4 border border-border/30">
      {text}
    </pre>
  )
}

export function DetailRows({ rows }: { rows: [string, string][] }) {
  return (
    <div className="space-y-1">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-start justify-between gap-3 border-b border-border/20 py-1.5 text-xs last:border-0">
          <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
          <span className="break-all text-right text-foreground/80">{value}</span>
        </div>
      ))}
    </div>
  )
}

const MARKDOWN_PROSE = 'min-w-0 break-words text-sm leading-6 text-foreground/90 [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-foreground/70 [&_code]:break-words [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:ml-5 [&_li]:list-disc [&_p]:my-1.5 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted/40 [&_pre]:p-3 [&_table]:my-2 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_td]:border [&_td]:px-2 [&_th]:border [&_th]:px-2 [&_a]:break-all [&_a]:text-primary [&_a]:underline-offset-2 hover:[&_a]:underline'

/** A markdown document, rendered. Links go through `onOpenLink` so Pod links open as cards. */
export function MarkdownPreview({
  text,
  onOpenLink,
  className,
}: {
  text: string | null
  onOpenLink?: (href: string) => boolean
  className?: string
}) {
  if (!text) return null
  return (
    <div className={className ?? MARKDOWN_PROSE} data-markdown-preview="true">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => {
                if (href && onOpenLink?.(href)) event.preventDefault()
              }}
            >
              {children}
            </a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}
