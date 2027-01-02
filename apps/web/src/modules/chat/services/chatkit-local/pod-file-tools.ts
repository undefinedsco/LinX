/**
 * LinX's file-writing tools (R6-C, spec §2).
 *
 * Tool calls the runtime raises for Pod files are executed here, through the Files draft layer:
 * - an existing file of the person's: an unconfirmed draft (keep / undo); with a grant covering the
 *   file (`planAutoJudge`) it is kept at once, still undoable and logged;
 * - a wiki page: kept at once as well, because the wiki is LinX's own memory of the person;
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
import {
  normalizePodRootUri,
  parseLdpContainsFromTurtle,
  PodAfsClient,
  PodAfsNotFoundError,
  resolvePodScopedUri,
} from './pod-afs-client'

import { isPodFileTool, podFileToolTarget } from './pod-file-tool-meta'

export { isPodFileTool, parseLdpContainsFromTurtle, podFileToolTarget }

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

export const CLOUD_POD_DISK_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'pod_list_files',
      description: '通过远程 AFS 列出用户个人空间（Solid Pod 磁盘）中某个目录下的文件和子文件夹元数据（不下载文件内容）。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '相对于 Pod 根目录的路径（如 "/"、"notes/"）或完整 Pod 目录 URL，留空则列出根目录。',
          },
          recursive: {
            type: 'boolean',
            description: '是否递归列出子目录中的全部文件元数据，默认 false（仅列直接子项）。',
          },
          limit: {
            type: 'number',
            description: '最多返回的条目数，默认 100，上限 500。',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pod_search_files',
      description: '通过远程 AFS 在用户个人空间（Solid Pod 磁盘）的文本文件中执行服务端精确关键词搜索，返回匹配路径、行号和上下文。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '要搜索的精确关键词或短语（区分大小写）。',
          },
          path: {
            type: 'string',
            description: '可选，限定搜索的相对目录路径（如 "notes/"），留空则搜索整个 Pod。',
          },
          limit: {
            type: 'number',
            description: '最多返回匹配条数，默认 30，上限 100。',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pod_read_file',
      description: '通过远程 AFS 按需分片读取（HTTP Range）用户个人空间（Solid Pod 磁盘）中指定文本文件的内容和版本标识。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '相对于 Pod 根目录的文件路径（如 "notes/todo.md"）或完整 Pod 文件 URL。',
          },
          offset: {
            type: 'number',
            description: '可选，起始字节偏移量，默认 0（用于翻页读取大文件）。',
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
    case 'pod_search_files': return '正在搜索个人空间文件…'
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

export const resolveScopedPodUri = resolvePodScopedUri

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function strings(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((entry) => String(entry))
  if (value === undefined || value === null) return []
  return [String(value)]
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

/** The person's wiki (`wiki/`) and the wiki of a project (`projects/<project>/wiki/`): see skills/wiki. */
export function isWikiPage(uri: string, podRootUri?: string | null): boolean {
  const root = normalizePodRootUri(podRootUri)
  if (!root || !uri.startsWith(root)) return false
  const path = uri.slice(root.length)
  return !/%2f|%5c/iu.test(path) && /^(?:projects\/[^/]+\/)?wiki\/[^?#]+\.md$/u.test(path)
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
    const root = normalizePodRootUri(ctx.podRootUri)
    const rawPath = str(args.path) ?? str(args.uri)
    const targetUrl = resolveScopedPodUri(rawPath, root, { ensureTrailingSlash: true })
    if (!root || !targetUrl) return '目录路径无效或超出了当前个人空间范围。'
    const limit = typeof args.limit === 'number' && Number.isFinite(args.limit)
      ? Math.max(1, Math.min(500, Math.floor(args.limit)))
      : 100
    const afs = new PodAfsClient(root, fetchFn)
    try {
      const listed = await afs.list({
        path: rawPath,
        recursive: args.recursive === true,
        limit,
      })
      const relativeDir = `/${targetUrl.slice(root.length)}`
      if (listed.entries.length === 0) return `目录 ${relativeDir} 当前为空。`
      const lines = listed.entries.map((entry) => {
        const rel = entry.path.startsWith('/') ? entry.path : `/${entry.path}`
        if (entry.type === 'container') {
          return `- ${rel.endsWith('/') ? rel : `${rel}/`} (目录)`
        }
        const meta: string[] = []
        if (typeof entry.size === 'number') meta.push(`${entry.size} B`)
        if (entry.contentType) meta.push(entry.contentType)
        return meta.length > 0 ? `- ${rel} (${meta.join(', ')})` : `- ${rel}`
      })
      const suffix = listed.truncated ? `\n… 结果已截断（当前显示 ${listed.entries.length} 项），可缩小目录或增大 limit。` : ''
      return `目录 ${relativeDir}（${listed.source === 'afs' ? 'AFS' : 'LDP'}）包含 ${listed.entries.length} 项：\n${lines.join('\n')}${suffix}`
    } catch (error) {
      if (error instanceof PodAfsNotFoundError) return error.message
      return error instanceof Error ? error.message : String(error)
    }
  }

  if (name === 'pod_search_files') {
    const fetchFn = ctx.authFetch
    if (!fetchFn) return '无法访问个人空间：缺少已认证请求通道。'
    const root = normalizePodRootUri(ctx.podRootUri)
    if (!root) return '未挂载有效的个人空间根目录。'
    const query = str(args.query) ?? str(args.q)
    if (!query) return '缺少搜索关键词 query。'
    const limit = typeof args.limit === 'number' && Number.isFinite(args.limit)
      ? Math.max(1, Math.min(100, Math.floor(args.limit)))
      : 30
    const afs = new PodAfsClient(root, fetchFn)
    const result = await afs.search({
      query,
      path: str(args.path) ?? str(args.uri),
      limit,
    })
    if (!result.supported) {
      return '当前存储服务未启用 AFS 服务端搜索接口，请改用 pod_list_files 和 pod_read_file 查找。'
    }
    if (result.matches.length === 0) {
      return `在个人空间（已扫描 ${result.scannedFiles} 个文本文件）中未找到包含「${query}」的内容。`
    }
    const lines = result.matches.map((match) => {
      const rel = match.path.startsWith('/') ? match.path : `/${match.path}`
      return `- ${rel}:${match.line}:${match.column} | ${match.text}`
    })
    const suffix = result.truncated ? `\n… 匹配结果已截断（仅显示前 ${result.matches.length} 条）。` : ''
    return `在个人空间中找到 ${result.matches.length} 处「${query}」匹配（扫描 ${result.scannedFiles} 个文件）：\n${lines.join('\n')}${suffix}`
  }

  if (name === 'pod_read_file') {
    const fetchFn = ctx.authFetch
    if (!fetchFn) return '无法访问个人空间：缺少已认证请求通道。'
    const root = normalizePodRootUri(ctx.podRootUri)
    const rawPath = str(args.path) ?? str(args.uri)
    const targetUrl = resolveScopedPodUri(rawPath, root)
    if (!root || !targetUrl || targetUrl.endsWith('/')) return '文件路径无效、是目录或超出了当前个人空间范围。'
    const offset = typeof args.offset === 'number' && Number.isFinite(args.offset)
      ? Math.max(0, Math.floor(args.offset))
      : 0
    const maxCharsRaw = typeof args.max_chars === 'number' && Number.isFinite(args.max_chars)
      ? Math.floor(args.max_chars)
      : 12_000
    const maxChars = Math.max(200, Math.min(20_000, maxCharsRaw))
    // UTF-8 CJK text takes up to 3 bytes/char; cap wire read at 64 KiB.
    const maxBytes = Math.min(64 * 1024, Math.max(2048, maxChars * 3))
    const afs = new PodAfsClient(root, fetchFn)
    try {
      const read = await afs.readRange(rawPath!, { offset, maxBytes })
      const rel = `/${read.path}`
      if (read.isBinary) {
        return `文件 ${rel} 是二进制文件（${read.contentType}），暂不支持直接文本读取。`
      }
      const metaParts = [read.contentType]
      if (typeof read.totalBytes === 'number') metaParts.push(`${read.totalBytes} B`)
      if (read.version) metaParts.push(`ETag ${read.version}`)
      if (read.offset > 0) metaParts.push(`offset=${read.offset}`)
      const header = `文件 ${rel}（${metaParts.join('，')}）`
      if (read.text.length > maxChars) {
        return `${header}，以下为前 ${maxChars} 字符：\n\n${read.text.slice(0, maxChars)}\n\n[已截断]`
      }
      if (read.truncated) {
        return `${header}，当前分段 ${read.bytesRead} B：\n\n${read.text}\n\n[后续内容可通过 offset=${read.offset + read.bytesRead} 继续读取]`
      }
      return `${header}：\n\n${read.text}`
    } catch (error) {
      if (error instanceof PodAfsNotFoundError) return error.message
      return error instanceof Error ? error.message : String(error)
    }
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
    const wikiPage = isWikiPage(uri, ctx.podRootUri)
    const delegated = wikiPage || isDelegatedFileEdit(ctx.grants, uri, ctx.podRootUri)
    const draft = await files.stageAiDraft(db, {
      ...common,
      targetResourceUri: uri,
      draftContent: args.content,
      delegated,
      summary: str(args.summary),
    })
    if (draft.state === 'kept' && wikiPage) return 'wiki 已更新，直接生效；用户随时可以撤销，操作已记录。'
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
