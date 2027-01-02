import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BUILTIN_SECRETARY_SKILLS,
  SECRETARY_SYSTEM_SKILLS_MANIFEST_PATH,
  computeSkillChecksum,
  defineBuiltinSecretarySkill,
  formatSecretarySkillsPromptSection,
  isDefaultSecretaryAgentId,
  isDefaultSecretaryChatId,
  syncSecretaryBuiltinSkills,
} from './secretary-skills'

function createInMemoryPod() {
  const files = new Map<string, { body: string; contentType: string }>()
  const calls: Array<{ method: string; url: string }> = []

  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    calls.push({ method, url })

    if (method === 'GET') {
      const entry = files.get(url)
      if (!entry) return new Response('', { status: 404 })
      return new Response(entry.body, {
        status: 200,
        headers: { 'Content-Type': entry.contentType },
      })
    }

    if (method === 'PUT') {
      const headers = new Headers(init?.headers)
      files.set(url, {
        body: String(init?.body ?? ''),
        contentType: headers.get('Content-Type') ?? 'text/plain; charset=utf-8',
      })
      return new Response('', { status: 201 })
    }

    return new Response('', { status: 405 })
  }

  return { files, calls, fetchFn }
}

const POD = 'https://alice.example/'

describe('secretary-skills', () => {
  it('loads the built-in skills directly from repo skills/*/SKILL.md and excludes developer skills', () => {
    const repoRoot = path.resolve(__dirname, '../../../../../')
    const symphonyDisk = readFileSync(path.join(repoRoot, 'skills/symphony/SKILL.md'), 'utf8')
    const xpodCliDisk = readFileSync(path.join(repoRoot, 'skills/xpod-cli/SKILL.md'), 'utf8')

    expect(BUILTIN_SECRETARY_SKILLS.map((skill) => skill.name)).toEqual(['symphony', 'xpod-cli', 'capture', 'wiki'])
    expect(BUILTIN_SECRETARY_SKILLS[0].content).toBe(symphonyDisk)
    expect(BUILTIN_SECRETARY_SKILLS[1].content).toBe(xpodCliDisk)
    expect(BUILTIN_SECRETARY_SKILLS[0].description).toContain('LinX Symphony control-plane skill')
    expect(BUILTIN_SECRETARY_SKILLS[1].description).toContain('xpod command line')
  })

  it('recognizes default Secretary agent and chat identifiers strictly', () => {
    expect(isDefaultSecretaryAgentId('__secretary__')).toBe(true)
    expect(isDefaultSecretaryAgentId('__secretary__/')).toBe(true)
    expect(isDefaultSecretaryAgentId('agents/__secretary__/')).toBe(true)
    expect(isDefaultSecretaryAgentId('https://alice.example/agents/__secretary__/')).toBe(true)
    expect(isDefaultSecretaryAgentId('custom-assistant/')).toBe(false)

    expect(isDefaultSecretaryChatId('__secretary__')).toBe(true)
    expect(isDefaultSecretaryChatId('__secretary__/index.ttl#this')).toBe(true)
    expect(isDefaultSecretaryChatId('https://alice.example/.data/chat/__secretary__/index.ttl#this')).toBe(true)
    expect(isDefaultSecretaryChatId('my-__secretary__-notes')).toBe(false)
    expect(isDefaultSecretaryChatId('custom-chat/index.ttl#this')).toBe(false)
  })

  it('provisions system-managed skills idempotently without touching AGENTS.md or custom skills', async () => {
    const pod = createInMemoryPod()
    const agentsMdUrl = `${POD}agents/__secretary__/AGENTS.md`
    const customSkillUrl = `${POD}agents/__secretary__/skills/my-custom/SKILL.md`
    pod.files.set(agentsMdUrl, { body: '# My Custom Secretary Rules\n', contentType: 'text/markdown' })
    pod.files.set(customSkillUrl, { body: '---\nname: my-custom\ndescription: user skill\n---\n', contentType: 'text/markdown' })

    const first = await syncSecretaryBuiltinSkills({
      podBaseUrl: POD,
      fetchFn: pod.fetchFn,
      now: new Date('2026-12-30T00:00:00.000Z'),
    })
    expect(first).toEqual({
      written: ['symphony', 'xpod-cli', 'capture', 'wiki'],
      skippedUnchanged: [],
      skippedUserModified: [],
      manifestUpdated: true,
    })

    const manifestUrl = `${POD}agents/__secretary__/${SECRETARY_SYSTEM_SKILLS_MANIFEST_PATH}`
    const manifest = JSON.parse(pod.files.get(manifestUrl)!.body)
    expect(Object.keys(manifest.skills).sort()).toEqual(['capture', 'symphony', 'wiki', 'xpod-cli'])
    expect(pod.files.get(agentsMdUrl)?.body).toBe('# My Custom Secretary Rules\n')
    expect(pod.files.get(customSkillUrl)?.body).toContain('name: my-custom')

    // Re-running performs ZERO PUT writes (strict idempotency).
    pod.calls.length = 0
    const second = await syncSecretaryBuiltinSkills({
      podBaseUrl: POD,
      fetchFn: pod.fetchFn,
    })
    expect(second).toEqual({
      written: [],
      skippedUnchanged: ['symphony', 'xpod-cli', 'capture', 'wiki'],
      skippedUserModified: [],
      manifestUpdated: false,
    })
    expect(pod.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
  })

  it('upgrades unmodified system-managed skills and preserves user-modified or unmanaged skills', async () => {
    const pod = createInMemoryPod()
    const v1Symphony = defineBuiltinSecretarySkill('---\nname: symphony\ndescription: v1 desc\n---\n# v1\n')
    const v2Symphony = defineBuiltinSecretarySkill('---\nname: symphony\ndescription: v2 desc\n---\n# v2\n')
    const v1Xpod = defineBuiltinSecretarySkill('---\nname: xpod-cli\ndescription: xpod v1\n---\n# xpod v1\n')
    const v2Xpod = defineBuiltinSecretarySkill('---\nname: xpod-cli\ndescription: xpod v2\n---\n# xpod v2\n')

    await syncSecretaryBuiltinSkills({
      podBaseUrl: POD,
      fetchFn: pod.fetchFn,
      skills: [v1Symphony, v1Xpod],
    })

    // User customizes xpod-cli locally in their Pod.
    const userModifiedXpod = '---\nname: xpod-cli\ndescription: my fork\n---\n# custom user edit\n'
    pod.files.set(`${POD}agents/__secretary__/skills/xpod-cli/SKILL.md`, {
      body: userModifiedXpod,
      contentType: 'text/markdown',
    })

    const upgraded = await syncSecretaryBuiltinSkills({
      podBaseUrl: POD,
      fetchFn: pod.fetchFn,
      skills: [v2Symphony, v2Xpod],
    })
    expect(upgraded).toEqual({
      written: ['symphony'],
      skippedUnchanged: [],
      skippedUserModified: ['xpod-cli'],
      manifestUpdated: true,
    })
    expect(pod.files.get(`${POD}agents/__secretary__/skills/symphony/SKILL.md`)?.body).toBe(v2Symphony.content)
    expect(pod.files.get(`${POD}agents/__secretary__/skills/xpod-cli/SKILL.md`)?.body).toBe(userModifiedXpod)

    // Pre-existing unmanaged file with no manifest entry must never be overwritten.
    const freshPod = createInMemoryPod()
    const unmanagedUrl = `${POD}agents/__secretary__/skills/symphony/SKILL.md`
    freshPod.files.set(unmanagedUrl, { body: '# user unmanaged symphony\n', contentType: 'text/markdown' })
    const result = await syncSecretaryBuiltinSkills({
      podBaseUrl: POD,
      fetchFn: freshPod.fetchFn,
      skills: [v2Symphony],
    })
    expect(result.skippedUserModified).toEqual(['symphony'])
    expect(freshPod.files.get(unmanagedUrl)?.body).toBe('# user unmanaged symphony\n')
    expect(computeSkillChecksum(freshPod.files.get(unmanagedUrl)!.body)).not.toBe(v2Symphony.checksum)
  })

  it('fails safely without overwriting when Pod read returns a non-404 error', async () => {
    const fetchFn: typeof fetch = async () => new Response('boom', { status: 500 })
    await expect(syncSecretaryBuiltinSkills({ podBaseUrl: POD, fetchFn })).rejects.toThrow('HTTP 500')
  })

  it('renders a concise progressive-disclosure prompt section without developer skills or full bodies', () => {
    const section = formatSecretarySkillsPromptSection({ podBaseUrl: POD })
    expect(section).toContain('symphony')
    expect(section).toContain('xpod-cli')
    expect(section).toContain(`${POD}agents/__secretary__/skills/symphony/SKILL.md`)
    expect(section).toContain(`${POD}agents/__secretary__/skills/xpod-cli/SKILL.md`)
    expect(section).toContain('pod_read_file')
    // Must stay progressive-disclosure (no 40KB body inlined).
    expect(section.length).toBeLessThan(3000)
    expect(section).not.toContain('## Core Loop')
    // Developer skills stay out of the Secretary prompt.
    expect(section).not.toContain('drizzle-solid')
    expect(section).not.toContain('solid-modeling')
    expect(section).not.toContain('xpod-componentsjs')
  })

  it('tells the assistant to keep and look up what matters in every conversation', () => {
    const section = formatSecretarySkillsPromptSection({ podBaseUrl: POD })
    expect(section).toContain(`${POD}agents/__secretary__/skills/capture/SKILL.md`)
    expect(section).toContain(`${POD}agents/__secretary__/skills/wiki/SKILL.md`)
    expect(section).toContain('每次对话都适用')
    expect(section).toContain('wiki/index.md')
  })

  it('uses xpod CLI instructions when runtimeSurface is host-cli', () => {
    const section = formatSecretarySkillsPromptSection({ podBaseUrl: POD, runtimeSurface: 'host-cli' })
    expect(section).toContain('xpod get <url>')
    expect(section).toContain('xpod put <url> --from <file> --if-match <etag>')
    expect(section).not.toContain('pod_read_file')
  })
})
