/**
 * LinX's file-writing tools (R6-C, spec §2).
 *
 * Tool calls the runtime raises for Pod files are executed here, through the Files draft layer:
 * - an existing file of the person's: an unconfirmed draft (keep / undo); with a grant covering the
 *   file (`planAutoJudge`) it is kept at once, still undoable and logged;
 * - a file LinX created in this chat: written directly;
 * - table cell / new row: written directly with an undo marker;
 * - new column: unconfirmed, or added at once under a grant.
 *
 * The returned text goes back to the model, so it must say plainly whether the change is live.
 *
 * Tool names / arguments (all `uri`-like arguments are Pod resource URIs):
 *   files_create      { uri, content, mime_type? }
 *   files_edit        { uri, content }            (alias: files_write)
 *   files_set_cell    { document, subject, predicate, previous_values?, values, row_added? }
 *   files_add_column  { document, predicate, label, value_type? }
 */
import { ODRL } from '@undefineds.co/models'
import {
  assessAutoJudgeConfidence,
  planAutoJudge,
  type AutoJudgeGrant,
  type AutoJudgeWindows,
} from '@linx/agent-runtime/auto-judge'

/** The slice of the Files module this needs (`@/modules/files` root exports). */
export interface PodFileToolFiles {
  stageAiDraft: (db: any, input: any) => Promise<{ state: string }>
  writeAiCellChange: (db: any, input: any) => Promise<unknown>
  stageAiColumnChange: (db: any, input: any) => Promise<{ delegated?: boolean }>
  readRawTextResource: (db: any, uri: string) => Promise<{ uri: string; mimeType: string; etag?: string | null; content: string }>
  saveRawTextResource: (db: any, resource: any, content: string) => Promise<unknown>
  createRawTextResource: (db: any, resource: { uri: string; mimeType: string }, content: string) => Promise<unknown>
}

export interface PodFileToolContext {
  db: unknown
  actorWebId: string
  agentWebId?: string | null
  podRootUri?: string | null
  authFetch?: typeof fetch
  /** Grants that apply to this assistant. */
  grants: readonly AutoJudgeGrant[]
  /** Files LinX created in this chat (direct writes). */
  createdByLinx: Set<string>
  files: PodFileToolFiles
}

const FILE_TOOLS = [
  'pod_list_files',
  'pod_read_file',
  'files_create',
  'files_edit',
  'files_write',
  'files_set_cell',
  'files_add_column',
] as const

export const CLOUD_POD_DISK_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'pod_list_files',
      description: '列出用户已挂载的个人空间（Solid Pod 磁盘）中某个目录下的文件和子文件夹。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '相对于 Pod 根目录的路径（如 "/"、"notes/"）或完整 Pod 目录 URL，留空则列出根目录。',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pod_read_file',
      description: '读取用户已挂载的个人空间（Solid Pod 磁盘）中指定文本文件的内容。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '相对于 Pod 根目录的文件路径（如 "notes/todo.md"）或完整 Pod 文件 URL。',
          },
          max_chars: {
            type: 'number',
            description: '最多读取的字符数，默认 12000，上限 20000。',
          },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'files_create',
      description: '在用户的个人空间（Solid Pod 磁盘）里新建一个文本/Markdown/JSON 文件。',
      parameters: {
        type: 'object',
        properties: {
          uri: {
            type: 'string',
            description: '要创建的文件路径（相对 Pod 根目录如 "notes/summary.md" 或完整 Pod URL）。',
          },
          content: {
            type: 'string',
            description: '文件完整内容。',
          },
          mime_type: {
            type: 'string',
            description: 'MIME 类型，默认 text/markdown 或 text/plain。',
          },
        },
        required: ['uri', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'files_edit',
      description: '编辑用户个人空间（Solid Pod 磁盘）中已有的文本文件（未授权时以草稿形式提交供用户确认）。',
      parameters: {
        type: 'object',
        properties: {
          uri: {
            type: 'string',
            description: '要编辑的文件路径（相对 Pod 根目录或完整 Pod URL）。',
          },
          content: {
            type: 'string',
            description: '修改后的完整文件内容。',
          },
          summary: {
            type: 'string',
            description: '简短说明本次修改内容。',
          },
        },
        required: ['uri', 'content'],
      },
    },
  },
] as const

export function describePodFileToolProgress(name: string): string {
  switch (name) {
    case 'pod_list_files': return '正在查看个人空间目录…'
    case 'pod_read_file': return '正在读取个人空间文件…'
    case 'files_create':
    case 'files_edit':
    case 'files_write':
    case 'files_set_cell':
    case 'files_add_column':
      return '正在写入个人空间文件…'
    default:
      return '正在访问个人空间…'
  }
}

export function isPodFileTool(name: string): boolean {
  return (FILE_TOOLS as readonly string[]).includes(name)
}

function normalizePodRoot(podRootUri?: string | null): string | null {
  const trimmed = podRootUri?.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    url.hash = ''
    url.search = ''
    if (!url.pathname.endsWith('/')) url.pathname = `${url.pathname}/`
    return url.toString()
  } catch {
    return null
  }
}

export function resolveScopedPodUri(
  inputPath: string | undefined,
  podRootUri: string | null | undefined,
  options: { ensureTrailingSlash?: boolean } = {},
): string | null {
  const root = normalizePodRoot(podRootUri)
  if (!root) return null
  const raw = (inputPath ?? '').trim()
  let resolved: URL
  try {
    if (!raw || raw === '/' || raw === '.') {
      resolved = new URL(root)
    } else if (/^https?:\/\//iu.test(raw)) {
      resolved = new URL(raw)
    } else {
      resolved = new URL(raw.replace(/^\/+/u, ''), root)
    }
  } catch {
    return null
  }
  resolved.hash = ''
  if (options.ensureTrailingSlash && !resolved.pathname.endsWith('/')) {
    resolved.pathname = `${resolved.pathname}/`
  }
  const href = resolved.toString()
  if (!href.startsWith(root)) return null
  return href
}

const LDP_CONTAINS_FULL = 'http://www.w3.org/ns/ldp#contains'
const TEXT_LIKE_MIME_RE = /^(?:text\/|application\/(?:json|ld\+json|xml|javascript|typescript|x-yaml|yaml|toml|sparql-query|xhtml\+xml))/iu

export function parseLdpContainsFromTurtle(turtle: string, containerUrl: string): string[] {
  const prefixes = new Map<string, string>()
  for (const match of turtle.matchAll(/@?prefix\s+([A-Za-z0-9_-]*):\s*<([^>]+)>/giu)) {
    prefixes.set(match[1], match[2])
  }
  const ldpPrefixes: string[] = []
  for (const [alias, ns] of prefixes.entries()) {
    if (ns === 'http://www.w3.org/ns/ldp#') ldpPrefixes.push(alias)
  }
  if (!ldpPrefixes.includes('ldp')) ldpPrefixes.push('ldp')

  const predicateAlternation = [
    `<${LDP_CONTAINS_FULL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}>`,
    ...ldpPrefixes.map((p) => `${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:contains`),
  ].join('|')

  const pattern = new RegExp(`(?:${predicateAlternation})\\s+(<[^>]+>(?:\\s*,\\s*<[^>]+>)*)`, 'gu')
  const entries = new Set<string>()
  for (const match of turtle.matchAll(pattern)) {
    const objectList = match[1] ?? ''
    for (const iriMatch of objectList.matchAll(/<([^>]+)>/gu)) {
      const candidate = iriMatch[1]?.trim()
      if (!candidate) continue
      try {
        entries.add(new URL(candidate, containerUrl).toString())
      } catch {
        // Ignore malformed relative references.
      }
    }
  }
  return [...entries].sort()
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function strings(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((entry) => String(entry))
  if (value === undefined || value === null) return []
  return [String(value)]
}

/** The file a call touches; the chat shows it as a file message (with keep / undo). */
export function podFileToolTarget(name: string, args: Record<string, unknown>): string | null {
  if (!isPodFileTool(name)) return null
  return str(name === 'files_set_cell' || name === 'files_add_column' ? args.document : args.uri) ?? null
}

/**
 * Whether LinX acts under a grant for this file: an active grant of this assistant covers editing it
 * (waits do not apply: the edit is undoable, so a covered edit is kept at once).
 */
export function isDelegatedFileEdit(
  grants: readonly AutoJudgeGrant[],
  target: string,
  podRootUri?: string | null,
  now: Date = new Date(),
): boolean {
  const noWait: AutoJudgeWindows = { high: 0, medium: 0, low: null }
  for (const action of [ODRL.term('modify'), ODRL.term('use')]) {
    const request = { target, action, risk: 'medium' }
    const plan = planAutoJudge({
      request,
      grants: [...grants],
      confidence: assessAutoJudgeConfidence({ request, podBaseUrl: podRootUri }),
      now,
      windows: noWait,
    })
    if (plan.mode === 'auto') return true
  }
  return false
}

export const DRAFT_PENDING_NOTICE = '已作为未确认草稿，等用户保留。文件现在还是原样，请不要当作已生效。'

export async function executePodFileTool(
  name: string,
  args: Record<string, unknown>,
  ctx: PodFileToolContext,
): Promise<string> {
  try {
    return await run(name, args, ctx)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return `没有写成：${reason}`
  }
}

async function run(name: string, args: Record<string, unknown>, ctx: PodFileToolContext): Promise<string> {
  const { db, files } = ctx
  const common = { actorWebId: ctx.actorWebId, agentWebId: ctx.agentWebId ?? null, podRootUri: ctx.podRootUri ?? null }

  if (name === 'pod_list_files') {
    const fetchFn = ctx.authFetch
    if (!fetchFn) return '无法访问个人空间：缺少已认证请求通道。'
    const root = normalizePodRoot(ctx.podRootUri)
    const targetUrl = resolveScopedPodUri(str(args.path) ?? str(args.uri), root, { ensureTrailingSlash: true })
    if (!root || !targetUrl) return '目录路径无效或超出了当前个人空间范围。'
    const response = await fetchFn(targetUrl, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'text/turtle' },
    })
    if (response.status === 404) return `目录不存在：${targetUrl.slice(root.length) || '/'}`
    if (!response.ok) return `读取目录失败（HTTP ${response.status}）。`
    const turtle = await response.text()
    const children = parseLdpContainsFromTurtle(turtle, targetUrl)
    const relativeDir = `/${targetUrl.slice(root.length)}`
    if (children.length === 0) return `目录 ${relativeDir} 当前为空。`
    const lines = children.slice(0, 100).map((uri) => {
      const rel = uri.startsWith(root) ? `/${uri.slice(root.length)}` : uri
      return `- ${rel}${uri.endsWith('/') ? ' (目录)' : ''}`
    })
    const suffix = children.length > 100 ? `\n… 共 ${children.length} 项，仅显示前 100 项。` : ''
    return `目录 ${relativeDir} 包含 ${children.length} 项：\n${lines.join('\n')}${suffix}`
  }

  if (name === 'pod_read_file') {
    const fetchFn = ctx.authFetch
    if (!fetchFn) return '无法访问个人空间：缺少已认证请求通道。'
    const root = normalizePodRoot(ctx.podRootUri)
    const targetUrl = resolveScopedPodUri(str(args.path) ?? str(args.uri), root)
    if (!root || !targetUrl || targetUrl.endsWith('/')) return '文件路径无效、是目录或超出了当前个人空间范围。'
    const response = await fetchFn(targetUrl, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'text/markdown, text/plain, application/json, text/turtle, */*;q=0.5' },
    })
    if (response.status === 404) return `文件不存在：/${targetUrl.slice(root.length)}`
    if (!response.ok) return `读取文件失败（HTTP ${response.status}）。`
    const contentType = (response.headers.get('content-type') ?? 'text/plain').split(';')[0]?.trim() || 'text/plain'
    if (!TEXT_LIKE_MIME_RE.test(contentType)) {
      return `文件 /${targetUrl.slice(root.length)} 是二进制文件（${contentType}），暂不支持直接文本读取。`
    }
    const maxCharsRaw = typeof args.max_chars === 'number' && Number.isFinite(args.max_chars)
      ? Math.floor(args.max_chars)
      : 12_000
    const maxChars = Math.max(200, Math.min(20_000, maxCharsRaw))
    const text = await response.text()
    const rel = `/${targetUrl.slice(root.length)}`
    if (text.length > maxChars) {
      return `文件 ${rel}（${contentType}，共 ${text.length} 字符，以下为前 ${maxChars} 字符）：\n\n${text.slice(0, maxChars)}\n\n[已截断]`
    }
    return `文件 ${rel}（${contentType}）：\n\n${text}`
  }

  if (name === 'files_create') {
    const rawUri = str(args.uri) ?? str(args.path)
    const uri = ctx.podRootUri ? resolveScopedPodUri(rawUri, ctx.podRootUri) ?? rawUri : rawUri
    if (!uri || typeof args.content !== 'string') return '没有写成：缺少文件地址或内容。'
    const defaultMime = uri.endsWith('.md') ? 'text/markdown' : uri.endsWith('.json') ? 'application/json' : 'text/plain'
    await files.createRawTextResource(db, { uri, mimeType: str(args.mime_type) ?? defaultMime }, args.content)
    ctx.createdByLinx.add(uri)
    return '文件已创建并写入（这是你在本次对话里新建的文件）。'
  }

  if (name === 'files_edit' || name === 'files_write') {
    const rawUri = str(args.uri) ?? str(args.path)
    const uri = ctx.podRootUri ? resolveScopedPodUri(rawUri, ctx.podRootUri) ?? rawUri : rawUri
    if (!uri || typeof args.content !== 'string') return '没有写成：缺少文件地址或内容。'
    if (ctx.createdByLinx.has(uri)) {
      const current = await files.readRawTextResource(db, uri)
      await files.saveRawTextResource(db, current, args.content)
      return '已写入（这是你在本次对话里新建的文件，直接生效）。'
    }
    const delegated = isDelegatedFileEdit(ctx.grants, uri, ctx.podRootUri)
    const draft = await files.stageAiDraft(db, {
      ...common,
      targetResourceUri: uri,
      draftContent: args.content,
      delegated,
      summary: str(args.summary),
    })
    if (draft.state === 'kept') return '已按用户的授权直接保留；用户随时可以撤销，操作已记录。'
    return DRAFT_PENDING_NOTICE
  }

  if (name === 'files_set_cell') {
    const documentUri = str(args.document)
    const subject = str(args.subject)
    const predicate = str(args.predicate)
    if (!documentUri || !subject || !predicate) return '没有写成：缺少表格、行或列。'
    await files.writeAiCellChange(db, {
      ...common,
      documentUri,
      subject,
      predicate,
      previousValues: strings(args.previous_values),
      nextValues: strings(args.values ?? args.value),
      rowAdded: args.row_added === true,
    })
    return args.row_added === true
      ? '已加入新的一行（直接生效，带撤销标记，用户可以撤销）。'
      : '已写入单元格（直接生效，带撤销标记，用户可以撤销）。'
  }

  if (name === 'files_add_column') {
    const documentUri = str(args.document)
    const predicate = str(args.predicate)
    const label = str(args.label)
    if (!documentUri || !predicate || !label) return '没有写成：缺少表格、列或列名。'
    const delegated = isDelegatedFileEdit(ctx.grants, documentUri, ctx.podRootUri)
    await files.stageAiColumnChange(db, {
      ...common,
      documentUri,
      predicate,
      label,
      valueType: str(args.value_type),
      delegated,
    })
    return delegated
      ? '新列已按用户的授权加入；用户随时可以撤销，操作已记录。'
      : '新列已加入，标为未确认，等用户确认。请不要当作已生效。'
  }

  return `不认识的文件工具：${name}`
}
