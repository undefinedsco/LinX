import type { SolidDatabase } from '@undefineds.co/models'
import symphonySkillMarkdown from '../../../../../skills/symphony/SKILL.md?raw'
import captureSkillMarkdown from '../../../../../skills/capture/SKILL.md?raw'
import wikiSkillMarkdown from '../../../../../skills/wiki/SKILL.md?raw'
import xpodCliSkillMarkdown from '../../../../../skills/xpod-cli/SKILL.md?raw'
import { resolveCurrentPodBaseUrl } from './current-pod-base'
import { agentHomePathFromResourceId, agentResourceId } from './resource-identity'

export const DEFAULT_SECRETARY_AGENT_KEY = '__secretary__'
export const SECRETARY_SYSTEM_SKILLS_MANIFEST_PATH = 'skills/.system-managed.json'
export const SECRETARY_SYSTEM_MANAGED_OWNER = 'linx-system'

export interface BuiltinSecretarySkill {
  readonly name: string
  readonly description: string
  readonly relativePath: string
  readonly content: string
  readonly checksum: string
}

export interface ManagedSkillManifestEntry {
  name: string
  description: string
  path: string
  checksum: string
  managedBy: typeof SECRETARY_SYSTEM_MANAGED_OWNER
  updatedAt: string
}

export interface ManagedSkillsManifest {
  version: number
  managedBy: typeof SECRETARY_SYSTEM_MANAGED_OWNER
  skills: Record<string, ManagedSkillManifestEntry>
}

export interface SyncSecretarySkillsResult {
  written: string[]
  skippedUnchanged: string[]
  skippedUserModified: string[]
  manifestUpdated: boolean
}

export interface SyncSecretarySkillsParams {
  podBaseUrl: string
  fetchFn: typeof fetch
  agentHomePath?: string
  skills?: readonly BuiltinSecretarySkill[]
  now?: Date
}

function unquoteYamlValue(value: string): string {
  const trimmed = value.trim()
  if (
    trimmed.length >= 2
    && ((trimmed.startsWith('"') && trimmed.endsWith('"'))
      || (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/gu, '"').replace(/\\'/gu, "'")
  }
  return trimmed
}

/** Parses `name` and `description` from a SKILL.md YAML frontmatter block. */
export function parseSkillFrontmatter(markdown: string): { name: string; description: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(markdown)
  if (!match) {
    throw new Error('SKILL.md is missing YAML frontmatter.')
  }
  let name = ''
  let description = ''
  for (const line of match[1].split(/\r?\n/u)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    const rawValue = line.slice(colon + 1)
    if (key === 'name') name = unquoteYamlValue(rawValue)
    else if (key === 'description') description = unquoteYamlValue(rawValue)
  }
  if (!name || !description) {
    throw new Error('SKILL.md frontmatter must declare both name and description.')
  }
  return { name, description }
}

/** Deterministic synchronous content checksum (dual FNV-1a 32-bit hex). */
export function computeSkillChecksum(content: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < content.length; i += 1) {
    const code = content.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code ^ (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `fnv1a-${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

export function defineBuiltinSecretarySkill(content: string): BuiltinSecretarySkill {
  const { name, description } = parseSkillFrontmatter(content)
  return Object.freeze({
    name,
    description,
    relativePath: `skills/${name}/SKILL.md`,
    content,
    checksum: computeSkillChecksum(content),
  })
}

/**
 * Single source of truth for user-facing built-in Secretary product skills,
 * loaded directly from repo `skills/<skill>/SKILL.md`.
 * Developer implementation skills (drizzle-solid, solid-modeling, xpod-componentsjs)
 * are deliberately excluded per docs/secretary/capability-contract.md.
 */
export const BUILTIN_SECRETARY_SKILLS: readonly BuiltinSecretarySkill[] = Object.freeze([
  defineBuiltinSecretarySkill(symphonySkillMarkdown),
  defineBuiltinSecretarySkill(xpodCliSkillMarkdown),
  defineBuiltinSecretarySkill(captureSkillMarkdown),
  defineBuiltinSecretarySkill(wikiSkillMarkdown),
])

export function isDefaultSecretaryAgentId(agentId: string | null | undefined): boolean {
  if (!agentId) return false
  const normalized = agentId.trim().replace(/\/+$/u, '')
  return normalized === DEFAULT_SECRETARY_AGENT_KEY
    || normalized === `agents/${DEFAULT_SECRETARY_AGENT_KEY}`
    || normalized.endsWith(`/agents/${DEFAULT_SECRETARY_AGENT_KEY}`)
}

export function isDefaultSecretaryChatId(chatId: string | null | undefined): boolean {
  if (!chatId) return false
  const normalized = chatId.trim()
  if (
    normalized === DEFAULT_SECRETARY_AGENT_KEY
    || normalized === `${DEFAULT_SECRETARY_AGENT_KEY}/`
    || normalized === `${DEFAULT_SECRETARY_AGENT_KEY}/index.ttl#this`
  ) {
    return true
  }
  return /(?:^|\/)\.data\/chat\/__secretary__(?:\/index\.ttl#this|\/)?$/u.test(normalized)
}

function getAuthenticatedFetch(db: SolidDatabase): typeof fetch | null {
  const candidate = (
    (db as any).getDialect?.()?.getAuthenticatedFetch?.()
    ?? (db as any).getSession?.()?.fetch
    ?? (db as any).session?.fetch
  )
  return typeof candidate === 'function' ? candidate.bind((db as any).session) as typeof fetch : null
}

function normalizePodRoot(podBaseUrl: string): string {
  return `${podBaseUrl.replace(/\/+$/u, '')}/`
}

async function readTextResourceIfPresent(
  fetchFn: typeof fetch,
  url: string,
): Promise<string | null> {
  const response = await fetchFn(url, { method: 'GET', headers: { Accept: 'text/plain, text/markdown, application/json' } })
  if (response.status === 404) return null
  if (!response.ok) {
    throw new Error(`Failed to read Pod resource ${url}: HTTP ${response.status}`)
  }
  return response.text()
}

async function putTextResource(
  fetchFn: typeof fetch,
  url: string,
  body: string,
  contentType: string,
): Promise<void> {
  const response = await fetchFn(url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body,
  })
  if (!response.ok) {
    throw new Error(`Failed to write Pod resource ${url}: HTTP ${response.status}`)
  }
}

function parseManifest(raw: string | null): ManagedSkillsManifest {
  if (!raw) {
    return {
      version: 1,
      managedBy: SECRETARY_SYSTEM_MANAGED_OWNER,
      skills: {},
    }
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ManagedSkillsManifest>
    const skills = parsed?.skills && typeof parsed.skills === 'object' && !Array.isArray(parsed.skills)
      ? parsed.skills
      : {}
    return {
      version: typeof parsed?.version === 'number' ? parsed.version : 1,
      managedBy: SECRETARY_SYSTEM_MANAGED_OWNER,
      skills: { ...skills },
    }
  } catch {
    return {
      version: 1,
      managedBy: SECRETARY_SYSTEM_MANAGED_OWNER,
      skills: {},
    }
  }
}

/**
 * Idempotently provisions/upgrades system-managed built-in product skills under
 * `/agents/__secretary__/skills/<skill>/SKILL.md`.
 *
 * Safety invariants:
 * - Never touches `AGENTS.md`, `skills/README.md`, or custom user skill folders.
 * - Never overwrites a file whose checksum differs from the recorded system-managed
 *   manifest entry (or an existing unmanaged file with no manifest entry).
 * - Performs zero PUT writes when everything is already up to date.
 */
export async function syncSecretaryBuiltinSkills(
  params: SyncSecretarySkillsParams,
): Promise<SyncSecretarySkillsResult> {
  const podRoot = normalizePodRoot(params.podBaseUrl)
  const homePath = (params.agentHomePath ?? agentHomePathFromResourceId(agentResourceId(DEFAULT_SECRETARY_AGENT_KEY))).replace(/^\/+/u, '')
  const normalizedHomePath = homePath.endsWith('/') ? homePath : `${homePath}/`
  const skills = params.skills ?? BUILTIN_SECRETARY_SKILLS
  const manifestUrl = new URL(`${normalizedHomePath}${SECRETARY_SYSTEM_SKILLS_MANIFEST_PATH}`, podRoot).toString()
  const timestamp = (params.now ?? new Date()).toISOString()

  const manifest = parseManifest(await readTextResourceIfPresent(params.fetchFn, manifestUrl))
  const written: string[] = []
  const skippedUnchanged: string[] = []
  const skippedUserModified: string[] = []
  let manifestChanged = false

  for (const skill of skills) {
    const skillUrl = new URL(`${normalizedHomePath}${skill.relativePath}`, podRoot).toString()
    const existingContent = await readTextResourceIfPresent(params.fetchFn, skillUrl)
    const previousEntry = manifest.skills[skill.name]

    if (existingContent === null) {
      await putTextResource(params.fetchFn, skillUrl, skill.content, 'text/markdown; charset=utf-8')
      manifest.skills[skill.name] = {
        name: skill.name,
        description: skill.description,
        path: `/${normalizedHomePath}${skill.relativePath}`,
        checksum: skill.checksum,
        managedBy: SECRETARY_SYSTEM_MANAGED_OWNER,
        updatedAt: timestamp,
      }
      written.push(skill.name)
      manifestChanged = true
      continue
    }

    const existingChecksum = computeSkillChecksum(existingContent)
    if (existingChecksum === skill.checksum) {
      skippedUnchanged.push(skill.name)
      if (
        !previousEntry
        || previousEntry.checksum !== skill.checksum
        || previousEntry.description !== skill.description
        || previousEntry.path !== `/${normalizedHomePath}${skill.relativePath}`
      ) {
        manifest.skills[skill.name] = {
          name: skill.name,
          description: skill.description,
          path: `/${normalizedHomePath}${skill.relativePath}`,
          checksum: skill.checksum,
          managedBy: SECRETARY_SYSTEM_MANAGED_OWNER,
          updatedAt: timestamp,
        }
        manifestChanged = true
      }
      continue
    }

    // Existing content differs from the bundled version. Only upgrade in place
    // when it matches the previously installed system-managed checksum verbatim.
    if (previousEntry && previousEntry.managedBy === SECRETARY_SYSTEM_MANAGED_OWNER && previousEntry.checksum === existingChecksum) {
      await putTextResource(params.fetchFn, skillUrl, skill.content, 'text/markdown; charset=utf-8')
      manifest.skills[skill.name] = {
        name: skill.name,
        description: skill.description,
        path: `/${normalizedHomePath}${skill.relativePath}`,
        checksum: skill.checksum,
        managedBy: SECRETARY_SYSTEM_MANAGED_OWNER,
        updatedAt: timestamp,
      }
      written.push(skill.name)
      manifestChanged = true
      continue
    }

    skippedUserModified.push(skill.name)
  }

  if (manifestChanged) {
    await putTextResource(
      params.fetchFn,
      manifestUrl,
      `${JSON.stringify(manifest, null, 2)}\n`,
      'application/json; charset=utf-8',
    )
  }

  return {
    written,
    skippedUnchanged,
    skippedUserModified,
    manifestUpdated: manifestChanged,
  }
}

export async function ensureSecretaryBuiltinSkills(
  db: SolidDatabase,
  options: { skills?: readonly BuiltinSecretarySkill[] } = {},
): Promise<SyncSecretarySkillsResult | null> {
  const podBaseUrl = resolveCurrentPodBaseUrl(db)
  const fetchFn = getAuthenticatedFetch(db)
  if (!podBaseUrl || !fetchFn) return null
  return syncSecretaryBuiltinSkills({
    podBaseUrl,
    fetchFn,
    ...(options.skills ? { skills: options.skills } : {}),
  })
}

/**
 * Formats a concise progressive-disclosure skill index for the default Secretary
 * system prompt. Full `SKILL.md` contents stay in Pod files and are loaded on
 * demand using the runtime's Pod tool surface (`pod_read_file` for Pi,
 * `xpod` CLI for host CLI harnesses).
 */
export function formatSecretarySkillsPromptSection(params: {
  podBaseUrl?: string | null
  skills?: readonly BuiltinSecretarySkill[]
  runtimeSurface?: 'pi' | 'host-cli'
} = {}): string {
  const skills = params.skills ?? BUILTIN_SECRETARY_SKILLS
  const podRoot = params.podBaseUrl ? normalizePodRoot(params.podBaseUrl) : null
  const lines = skills.map((skill) => {
    const location = podRoot
      ? new URL(`agents/${DEFAULT_SECRETARY_AGENT_KEY}/${skill.relativePath}`, podRoot).toString()
      : `/agents/${DEFAULT_SECRETARY_AGENT_KEY}/${skill.relativePath}`
    return `- **${skill.name}**: ${skill.description}\n  路径：\`${location}\``
  })

  const loaderInstruction = params.runtimeSurface === 'host-cli'
    ? '以下是你已安装的内置产品技能摘要。当用户意图匹配某项技能时（例如 `$symphony`、`/symphony`、系统演进与控制记录，或通过 `xpod` CLI 检查/操作 Pod 资源），请先用 `xpod get <url>` 读取对应 `SKILL.md` 的完整说明，写回时使用 `xpod put <url> --from <file> --if-match <etag>`；普通问答无需预先读取全文：'
    : '以下是你已安装的内置产品技能摘要。当用户意图匹配某项技能时（例如 `$symphony`、`/symphony`、系统演进与控制记录，或通过 `xpod` CLI 检查/操作 Pod 资源），请先调用 `pod_read_file` 读取对应 `SKILL.md` 的完整说明，再按说明执行；普通问答无需预先读取全文：'

  // capture and wiki are about every conversation, so waiting for a matching request would never load them.
  const memoryInstruction = [
    '',
    '### 记住用户的事（每次对话都适用）',
    '- 你记得的东西都在 wiki 里：个人的在 `wiki/`，目录是 `wiki/index.md`；项目的在 `projects/<项目>/wiki/`。',
    '- 需要用户的背景时，先查 wiki 再回答，不要先问用户，也不要凭印象说。',
    '- 用户说了以后还用得着的事（决定、偏好、纠正、承诺、日期、重要的人、计划等，包括用反问说出来的），先读 capture 和 wiki 两项技能，在这一轮就写进 wiki，不用先问，也不要让用户自己去记。',
    '- 写成了才能说记住了。打招呼、一次性的指令和普通问答不用记。',
  ]

  return [
    '## 内置技能（按需渐进加载）',
    loaderInstruction,
    ...lines,
    ...memoryInstruction,
  ].join('\n')
}
