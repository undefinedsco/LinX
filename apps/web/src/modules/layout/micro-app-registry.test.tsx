import { describe, expect, it } from 'vitest'
import { isValidMicroAppId, microAppIds, microAppRegistry } from './micro-app-registry'

describe('microAppRegistry', () => {
  it('lets Files configure only the shared list panel width while keeping detail inside the workspace', () => {
    expect(microAppRegistry.files.LayoutConfigBridge).toBeDefined()
  })

  it('keeps the primary Files header scoped to Pod resources rather than chat files', () => {
    expect(microAppRegistry.files.header.moduleTitle).toBe('文件')
    expect(microAppRegistry.files.header.moduleTitle).not.toContain('话题')
  })

  it('registers the 3rd primary entry as projects (项目) and drops legacy overview id', () => {
    expect(microAppIds).toContain('projects')
    expect(microAppIds).not.toContain('overview')
    expect(isValidMicroAppId('projects')).toBe(true)
    expect(isValidMicroAppId('overview')).toBe(false)
    expect(microAppRegistry.projects.id).toBe('projects')
    expect(microAppRegistry.projects.label).toBe('项目')
    expect(microAppRegistry.projects.header.moduleTitle).toBe('项目')
  })

  it('has no 我的 AI page: rail, registry and routes drop it (R6)', () => {
    expect(microAppIds).not.toContain('my-ai')
    expect(isValidMicroAppId('my-ai')).toBe(false)
    expect(Object.values(microAppRegistry).map((app) => app.label)).not.toContain('我的 AI')
  })

  it('gives 我 a two-pane layout with self-owned headers and keeps 个人资料 standalone', () => {
    expect(microAppRegistry.me.ListPane).toBeDefined()
    expect(microAppRegistry.me.ContentPane).toBeDefined()
    expect(microAppRegistry.me.hideContentHeader).toBe(true)
    expect(microAppRegistry.me.hideContentHeaderOnCompact).toBeUndefined()
    expect(microAppRegistry.profile.ListPane).toBeUndefined()
    expect(microAppRegistry.profile.hideContentHeader).toBe(true)
  })
})
