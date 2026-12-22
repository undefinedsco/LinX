/**
 * Browser-safe Xpod AFS (Agent File System) client for remote Solid Pods.
 *
 * Implements the same HTTP wire contract as `@undefineds.co/xpod-afs`
 * (`AgentDirectoryClient` + `PodHttpLowerFileSystem`):
 * - Metadata-only directory enumeration via `GET /-/agent-directory/list`
 *   (falls back to LDP `ldp:contains` Turtle listing on non-Xpod Solid servers)
 * - Server-side literal content search via `GET /-/agent-directory/search`
 *   (never downloads full directories or large files into browser memory)
 * - Byte-range reads via HTTP `Range` (`206 Partial Content` / `416` EOF)
 *   returning native `ETag` version tokens
 * - Conditional writes via `If-None-Match: *` (create) and `If-Match` (update)
 *
 * Local desktop workspaces remain on the real local filesystem; this adapter
 * is exclusively for remote Solid Pod storage.
 */

export const AGENT_DIRECTORY_SIDECAR = '/-/agent-directory'

export interface AfsDirectoryEntry {
  path: string
  url: string
  type: 'file' | 'container'
  size?: number
  contentType?: string
  version?: string
}

export interface AfsListResult {
  source: 'afs' | 'ldp'
  root: string
  entries: AfsDirectoryEntry[]
  truncated: boolean
  complete: boolean
  scanned: number
}

export interface AfsSearchMatch {
  path: string
  url: string
  line: number
  column: number
  text: string
}

export interface AfsSearchResult {
  supported: boolean
  root: string
  query: string
  matches: AfsSearchMatch[]
  truncated: boolean
  complete: boolean
  scannedFiles: number
  skippedUnsupported: number
  hasUnscannedScope: boolean
}

export interface AfsReadResult {
  url: string
  path: string
  contentType: string
  isBinary: boolean
  text: string
  version?: string
  offset: number
  bytesRead: number
  totalBytes?: number
  truncated: boolean
}

export class PodAfsConflictError extends Error {
  public readonly status = 412
  public constructor(message: string) {
    super(message)
    this.name = 'PodAfsConflictError'
  }
}

export class PodAfsNotFoundError extends Error {
  public readonly status = 404
  public constructor(message: string) {
    super(message)
    this.name = 'PodAfsNotFoundError'
  }
}

export class PodAfsHttpError extends Error {
  public constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'PodAfsHttpError'
  }
}

const LDP_CONTAINS_FULL = 'http://www.w3.org/ns/ldp#'
const TEXT_LIKE_MIME_RE = /^(?:text\/|application\/(?:json|ld\+json|xml|javascript|typescript|x-yaml|yaml|toml|sparql-query|xhtml\+xml))/iu

export function normalizePodRootUri(podRootUri?: string | null): string | null {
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

export function resolvePodScopedUri(
  inputPath: string | undefined,
  podRootUri: string | null | undefined,
  options: { ensureTrailingSlash?: boolean } = {},
): string | null {
  const root = normalizePodRootUri(podRootUri)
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
  resolved.search = ''
  if (options.ensureTrailingSlash && !resolved.pathname.endsWith('/')) {
    resolved.pathname = `${resolved.pathname}/`
  }
  const href = resolved.toString()
  if (!href.startsWith(root)) return null
  return href
}

export function parseLdpContainsFromTurtle(turtle: string, containerUrl: string): string[] {
  const prefixes = new Map<string, string>()
  for (const match of turtle.matchAll(/@?prefix\s+([A-Za-z0-9_-]*):\s*<([^>]+)>/giu)) {
    prefixes.set(match[1], match[2])
  }
  const ldpPrefixes: string[] = []
  for (const [alias, ns] of prefixes.entries()) {
    if (ns === LDP_CONTAINS_FULL) ldpPrefixes.push(alias)
  }
  if (!ldpPrefixes.includes('ldp')) ldpPrefixes.push('ldp')

  const fullContains = `${LDP_CONTAINS_FULL}contains`
  const predicateAlternation = [
    `<${fullContains.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}>`,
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

function isSidecarUnsupportedStatus(status: number): boolean {
  return status === 404 || status === 405 || status === 501
}

function parseContentRangeTotal(header: string | null): number | undefined {
  if (!header) return undefined
  const match = /\/(\d+)\s*$/u.exec(header.trim())
  if (!match) return undefined
  const total = Number(match[1])
  return Number.isFinite(total) ? total : undefined
}

function normalizeRelativePrefix(targetUrl: string, rootUrl: string): string {
  const rel = targetUrl.slice(rootUrl.length).replace(/^\/+/u, '')
  if (!rel) return ''
  return rel.endsWith('/') ? rel : `${rel}/`
}

function filterDirectChildren(entries: AfsDirectoryEntry[], prefix: string): AfsDirectoryEntry[] {
  const direct = new Map<string, AfsDirectoryEntry>()
  for (const entry of entries) {
    const normalizedPath = entry.path.replace(/^\/+/u, '')
    if (prefix && !normalizedPath.startsWith(prefix)) continue
    const remainder = prefix ? normalizedPath.slice(prefix.length) : normalizedPath
    const segments = remainder.split('/').filter((segment) => segment.length > 0)
    if (segments.length !== 1) continue
    const key = entry.type === 'container' ? `${segments[0]}/` : segments[0]
    direct.set(key, entry)
  }
  return [...direct.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

export class PodAfsClient {
  public readonly rootUrl: string
  private readonly authFetch: typeof fetch

  public constructor(podRootUri: string, authFetch: typeof fetch) {
    const normalized = normalizePodRootUri(podRootUri)
    if (!normalized) {
      throw new Error(`Invalid Pod root URI: ${podRootUri}`)
    }
    this.rootUrl = normalized
    this.authFetch = authFetch
  }

  private buildSidecarUrl(operation: 'list' | 'search' | 'read', params: Record<string, string>): string {
    const target = new URL(`${AGENT_DIRECTORY_SIDECAR}/${operation}`, this.rootUrl)
    for (const [key, value] of Object.entries(params)) {
      target.searchParams.set(key, value)
    }
    return target.toString()
  }

  /**
   * Lists directory metadata via Xpod AFS (`/-/agent-directory/list`) without
   * downloading file bodies. Falls back to LDP container Turtle listing only
   * when targeting a non-Xpod Solid server that does not expose the sidecar.
   */
  public async list(options: {
    path?: string
    recursive?: boolean
    limit?: number
  } = {}): Promise<AfsListResult> {
    const targetUrl = resolvePodScopedUri(options.path, this.rootUrl, { ensureTrailingSlash: true })
    if (!targetUrl) {
      throw new Error('目录路径无效或超出了当前个人空间范围。')
    }
    const pathPrefix = normalizeRelativePrefix(targetUrl, this.rootUrl)
    const limit = Math.max(1, Math.min(1000, Math.floor(options.limit ?? 200)))

    const sidecarUrl = this.buildSidecarUrl('list', {
      root: this.rootUrl,
      ...(pathPrefix ? { pathPrefix } : {}),
      limit: String(options.recursive ? limit : Math.min(1000, Math.max(limit * 4, 200))),
    })

    const sidecarResponse = await this.authFetch(sidecarUrl, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })

    if (sidecarResponse.ok) {
      const payload = await sidecarResponse.json() as {
        root?: string
        entries?: AfsDirectoryEntry[]
        truncated?: boolean
        complete?: boolean
        scanned?: number
      }
      const rawEntries = Array.isArray(payload.entries) ? payload.entries : []
      const selected = options.recursive
        ? rawEntries
        : filterDirectChildren(rawEntries, pathPrefix)
      const limited = selected.slice(0, limit)
      return {
        source: 'afs',
        root: payload.root ?? this.rootUrl,
        entries: limited,
        truncated: Boolean(payload.truncated) || selected.length > limit,
        complete: payload.complete !== false,
        scanned: typeof payload.scanned === 'number' ? payload.scanned : rawEntries.length,
      }
    }

    if (!isSidecarUnsupportedStatus(sidecarResponse.status)) {
      throw new PodAfsHttpError(sidecarResponse.status, `读取目录失败（HTTP ${sidecarResponse.status}）。`)
    }

    // Fallback for plain Solid servers without Xpod's `/-/agent-directory` sidecar.
    const ldpResponse = await this.authFetch(targetUrl, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'text/turtle' },
    })
    if (ldpResponse.status === 404) {
      throw new PodAfsNotFoundError(`目录不存在：/${targetUrl.slice(this.rootUrl.length)}`)
    }
    if (!ldpResponse.ok) {
      throw new PodAfsHttpError(ldpResponse.status, `读取目录失败（HTTP ${ldpResponse.status}）。`)
    }
    const turtle = await ldpResponse.text()
    const childUris = parseLdpContainsFromTurtle(turtle, targetUrl)
    const entries: AfsDirectoryEntry[] = childUris.map((uri) => ({
      path: uri.startsWith(this.rootUrl) ? uri.slice(this.rootUrl.length) : uri,
      url: uri,
      type: uri.endsWith('/') ? 'container' : 'file',
    }))
    return {
      source: 'ldp',
      root: this.rootUrl,
      entries: entries.slice(0, limit),
      truncated: entries.length > limit,
      complete: true,
      scanned: entries.length,
    }
  }

  /**
   * Server-side exact literal search via Xpod AFS (`/-/agent-directory/search`).
   * Only matching lines cross the wire; file bodies are never downloaded to the browser.
   */
  public async search(options: {
    query: string
    path?: string
    limit?: number
  }): Promise<AfsSearchResult> {
    const query = options.query.trim()
    if (!query) {
      throw new Error('搜索关键词不能为空。')
    }
    let pathPrefix = ''
    if (options.path && options.path.trim() && options.path.trim() !== '/' && options.path.trim() !== '.') {
      const targetUrl = resolvePodScopedUri(options.path, this.rootUrl, { ensureTrailingSlash: true })
      if (!targetUrl) {
        throw new Error('搜索目录路径无效或超出了当前个人空间范围。')
      }
      pathPrefix = normalizeRelativePrefix(targetUrl, this.rootUrl)
    }
    const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)))
    const sidecarUrl = this.buildSidecarUrl('search', {
      root: this.rootUrl,
      q: query,
      mode: 'literal',
      ...(pathPrefix ? { pathPrefix } : {}),
      limit: String(limit),
    })

    const response = await this.authFetch(sidecarUrl, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })

    if (isSidecarUnsupportedStatus(response.status)) {
      return {
        supported: false,
        root: this.rootUrl,
        query,
        matches: [],
        truncated: false,
        complete: false,
        scannedFiles: 0,
        skippedUnsupported: 0,
        hasUnscannedScope: true,
      }
    }

    if (!response.ok) {
      throw new PodAfsHttpError(response.status, `搜索文件失败（HTTP ${response.status}）。`)
    }

    const payload = await response.json() as {
      root?: string
      query?: string
      matches?: AfsSearchMatch[]
      truncated?: boolean
      complete?: boolean
      scannedFiles?: number
      skippedUnsupported?: number
      hasUnscannedScope?: boolean
    }
    return {
      supported: true,
      root: payload.root ?? this.rootUrl,
      query: payload.query ?? query,
      matches: Array.isArray(payload.matches) ? payload.matches : [],
      truncated: Boolean(payload.truncated),
      complete: payload.complete !== false,
      scannedFiles: typeof payload.scannedFiles === 'number' ? payload.scannedFiles : 0,
      skippedUnsupported: typeof payload.skippedUnsupported === 'number' ? payload.skippedUnsupported : 0,
      hasUnscannedScope: Boolean(payload.hasUnscannedScope),
    }
  }

  /**
   * Reads a text file slice using HTTP `Range` (`PodHttpLowerFileSystem.read` contract).
   * Returns native `ETag` version token and byte range metadata without pulling
   * unbounded multi-megabyte files into browser memory.
   */
  public async readRange(
    inputPath: string,
    options: { offset?: number; maxBytes?: number } = {},
  ): Promise<AfsReadResult> {
    const targetUrl = resolvePodScopedUri(inputPath, this.rootUrl)
    if (!targetUrl || targetUrl.endsWith('/')) {
      throw new Error('文件路径无效、是目录或超出了当前个人空间范围。')
    }
    const relPath = targetUrl.slice(this.rootUrl.length)
    const offset = Math.max(0, Math.floor(options.offset ?? 0))
    const maxBytes = Math.max(256, Math.min(64 * 1024, Math.floor(options.maxBytes ?? 32 * 1024)))
    const rangeHeader = `bytes=${offset}-${offset + maxBytes - 1}`

    const response = await this.authFetch(targetUrl, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'text/markdown, text/plain, application/json, text/turtle, */*;q=0.5',
        Range: rangeHeader,
      },
    })

    if (response.status === 404) {
      throw new PodAfsNotFoundError(`文件不存在：/${relPath}`)
    }
    if (response.status === 416) {
      const totalBytes = parseContentRangeTotal(response.headers.get('content-range'))
      if (totalBytes !== undefined && offset >= totalBytes) {
        return {
          url: targetUrl,
          path: relPath,
          contentType: (response.headers.get('content-type') ?? 'text/plain').split(';')[0]?.trim() || 'text/plain',
          isBinary: false,
          text: '',
          version: response.headers.get('etag') ?? undefined,
          offset,
          bytesRead: 0,
          totalBytes,
          truncated: false,
        }
      }
      throw new PodAfsHttpError(416, `读取区间超出文件范围（offset=${offset}）。`)
    }
    if (!response.ok) {
      throw new PodAfsHttpError(response.status, `读取文件失败（HTTP ${response.status}）。`)
    }

    const contentType = (response.headers.get('content-type') ?? 'text/plain').split(';')[0]?.trim() || 'text/plain'
    const version = response.headers.get('etag') ?? undefined
    const totalFromRange = parseContentRangeTotal(response.headers.get('content-range'))

    if (!TEXT_LIKE_MIME_RE.test(contentType)) {
      return {
        url: targetUrl,
        path: relPath,
        contentType,
        isBinary: true,
        text: '',
        version,
        offset,
        bytesRead: 0,
        totalBytes: totalFromRange,
        truncated: false,
      }
    }

    const rawBytes = new Uint8Array(await response.arrayBuffer())
    const rangeIgnored = response.status === 200
    const slice = rangeIgnored
      ? rawBytes.subarray(offset, offset + maxBytes)
      : rawBytes
    const totalBytes = rangeIgnored
      ? rawBytes.byteLength
      : (totalFromRange ?? (offset + slice.byteLength))
    const text = new TextDecoder('utf-8', { fatal: false }).decode(slice)
    const truncated = offset + slice.byteLength < totalBytes

    return {
      url: targetUrl,
      path: relPath,
      contentType,
      isBinary: false,
      text,
      version,
      offset,
      bytesRead: slice.byteLength,
      totalBytes,
      truncated,
    }
  }

  /** Conditional create (`If-None-Match: *`) matching `PodHttpLowerFileSystem.create`. */
  public async createConditional(
    inputPath: string,
    content: string,
    contentType = 'text/plain',
  ): Promise<{ url: string; path: string; version?: string }> {
    const targetUrl = resolvePodScopedUri(inputPath, this.rootUrl)
    if (!targetUrl || targetUrl.endsWith('/')) {
      throw new Error('文件路径无效或超出了当前个人空间范围。')
    }
    const response = await this.authFetch(targetUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
        'If-None-Match': '*',
      },
      body: content,
    })
    if (response.status === 412 || response.status === 409) {
      throw new PodAfsConflictError(`文件已存在：/${targetUrl.slice(this.rootUrl.length)}`)
    }
    if (!response.ok) {
      throw new PodAfsHttpError(response.status, `创建文件失败（HTTP ${response.status}）。`)
    }
    return {
      url: targetUrl,
      path: targetUrl.slice(this.rootUrl.length),
      version: response.headers.get('etag') ?? undefined,
    }
  }

  /** Conditional overwrite (`If-Match`) matching `PodHttpLowerFileSystem.write`. */
  public async writeConditional(
    inputPath: string,
    content: string,
    baseVersion: string,
    contentType = 'text/plain',
  ): Promise<{ url: string; path: string; version?: string }> {
    const targetUrl = resolvePodScopedUri(inputPath, this.rootUrl)
    if (!targetUrl || targetUrl.endsWith('/')) {
      throw new Error('文件路径无效或超出了当前个人空间范围。')
    }
    if (!baseVersion.trim()) {
      throw new PodAfsConflictError('缺少文件版本标识（ETag），拒绝无条件覆盖。')
    }
    const response = await this.authFetch(targetUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
        'If-Match': baseVersion,
      },
      body: content,
    })
    if (response.status === 412) {
      throw new PodAfsConflictError(`文件版本已变化（412 冲突）：/${targetUrl.slice(this.rootUrl.length)}，请重新读取后再写入。`)
    }
    if (!response.ok) {
      throw new PodAfsHttpError(response.status, `写入文件失败（HTTP ${response.status}）。`)
    }
    return {
      url: targetUrl,
      path: targetUrl.slice(this.rootUrl.length),
      version: response.headers.get('etag') ?? undefined,
    }
  }
}
