import { describe, expect, it } from 'vitest'
import {
  extractFolderBasename,
  filterHostSessionThreads,
  formatHostSessionRelativeTime,
  isMultiSessionWorkerChat,
  isSuperAgentThreadMetadata,
  listHostSessionThreads,
  parseHostSessionThreadMeta,
  withThreadSuperAgentMetadata,
} from './host-session-chat'

describe('host-session-chat domain helpers', () => {
  it('detects multi-session worker chats purely from structured metadata', () => {
    // chat.metadata.protocols.hostHarness.source === 'host-harness'
    expect(isMultiSessionWorkerChat({
      metadata: { protocols: { hostHarness: { source: 'host-harness' } } },
    })).toBe(true)

    // top-level metadata.hostHarness.source === 'host-harness' as JSON string
    expect(isMultiSessionWorkerChat({
      metadata: JSON.stringify({ hostHarness: { source: 'host-harness' } }),
    })).toBe(true)

    // surfaceRole === 'worker' (top-level or nested JSON string)
    expect(isMultiSessionWorkerChat({
      metadata: JSON.stringify({ surfaceRole: 'worker' }),
    })).toBe(true)
    expect(isMultiSessionWorkerChat({
      metadata: { protocols: JSON.stringify({ hostHarness: JSON.stringify({ surfaceRole: 'worker' }) }) },
    })).toBe(true)

    // Detected from threads carrying hostHarness metadata even if chat marker is absent
    expect(isMultiSessionWorkerChat(
      { id: 'c-generic', metadata: {} },
      [{ id: 't-1', metadata: JSON.stringify({ protocols: { hostHarness: { cwd: '/repo/app' } } }) }],
    )).toBe(true)

    // Non-worker / continuous chats stay false (never infer from IDs or names)
    expect(isMultiSessionWorkerChat(
      { id: 'worker-chat-1', title: 'Harness Runner', metadata: {} },
      [{ id: 'thread-1', title: '默认话题', metadata: { active_branch_by_parent: { u1: 'a1' } } }],
    )).toBe(false)
    expect(isMultiSessionWorkerChat(
      { id: 'c-empty-marker', metadata: {} },
      [{ id: 'thread-1', metadata: { hostHarness: {} } }],
    )).toBe(false)
    expect(isMultiSessionWorkerChat({ metadata: '{invalid-json' }, [])).toBe(false)
    expect(isMultiSessionWorkerChat(null, undefined)).toBe(false)
  })

  it('parses session thread metadata from both objects and JSON strings', () => {
    const objectMeta = parseHostSessionThreadMeta({
      id: 'hs_1',
      title: 'Fix login redirect',
      metadata: {
        protocols: {
          hostHarness: {
            source: 'host-harness',
            sessionStatus: 'waiting_input',
            cwd: '/Users/dev/workspace/my-project/',
            gitBranch: 'feat/auth',
            resumable: true,
            updatedAt: '2026-12-28T06:30:00.000Z',
            messageCount: 14,
            lastMessagePreview: '需要确认回调地址配置',
          },
        },
      },
    })
    expect(objectMeta).toEqual({
      id: 'hs_1',
      title: 'Fix login redirect',
      status: 'waiting_input',
      cwd: '/Users/dev/workspace/my-project/',
      folderName: 'my-project',
      gitBranch: 'feat/auth',
      resumable: true,
      updatedAt: Date.parse('2026-12-28T06:30:00.000Z'),
      messageCount: 14,
      lastMessagePreview: '需要确认回调地址配置',
      isSuperAgent: false,
    })

    const stringMeta = parseHostSessionThreadMeta({
      id: 'hs_2',
      title: null,
      updatedAt: 1_700_000_000,
      metadata: JSON.stringify({
        hostHarness: {
          status: 'active',
          cwd: 'C:\\code\\web-app\\',
          gitBranch: 'main',
          resumable: false,
          messageCount: '3',
          lastMessagePreview: '正在跑测试',
        },
      }),
    })
    expect(stringMeta).toEqual({
      id: 'hs_2',
      title: 'web-app',
      status: 'active',
      cwd: 'C:\\code\\web-app\\',
      folderName: 'web-app',
      gitBranch: 'main',
      resumable: false,
      updatedAt: 1_700_000_000_000,
      messageCount: 3,
      lastMessagePreview: '正在跑测试',
      isSuperAgent: false,
    })
  })

  it('handles missing fields and title fallbacks cleanly', () => {
    const snippetFallback = parseHostSessionThreadMeta({
      id: 'hs_3',
      metadata: { hostHarness: { lastMessagePreview: '整理本周发布说明与回归清单' } },
    })
    expect(snippetFallback.title).toBe('整理本周发布说明与回归清单')
    expect(snippetFallback.status).toBe('completed')
    expect(snippetFallback.cwd).toBeNull()
    expect(snippetFallback.folderName).toBeNull()
    expect(snippetFallback.gitBranch).toBeNull()
    expect(snippetFallback.resumable).toBe(false)
    expect(snippetFallback.messageCount).toBeNull()
    expect(snippetFallback.updatedAt).toBe(0)

    const emptyFallback = parseHostSessionThreadMeta({ id: 'hs_4', metadata: 'not-json' })
    expect(emptyFallback.title).toBe('未命名会话')
    expect(extractFolderBasename('/')).toBeNull()
    expect(extractFolderBasename('')).toBeNull()
  })

  it('sorts sessions newest first, filters by metadata, and formats relative times', () => {
    const sessions = listHostSessionThreads([
      { id: 'old', title: 'Old task', updatedAt: '2026-12-27T01:00:00.000Z', metadata: { cwd: '/a/alpha' } },
      { id: 'new', title: 'New task', updatedAt: '2026-12-28T05:00:00.000Z', metadata: { cwd: '/a/beta', gitBranch: 'feat/list' } },
      { id: '', title: 'Ignored empty id' },
      { title: 'Ignored missing id' },
    ])
    expect(sessions.map((item) => item.id)).toEqual(['new', 'old'])
    expect(filterHostSessionThreads(sessions, 'feat/list').map((item) => item.id)).toEqual(['new'])
    expect(filterHostSessionThreads(sessions, 'alpha').map((item) => item.id)).toEqual(['old'])

    const now = Date.parse('2026-12-28T07:00:00.000Z')
    expect(formatHostSessionRelativeTime(now - 10_000, now)).toBe('刚刚')
    expect(formatHostSessionRelativeTime(now - 15 * 60_000, now)).toBe('15分钟前')
    expect(formatHostSessionRelativeTime(now - 3 * 3_600_000, now)).toBe('3小时前')
    expect(formatHostSessionRelativeTime(0, now)).toBe('')
  })

  it('reads, updates, pins, and searches SuperAgent marks without clobbering host metadata', () => {
    const existing = {
      protocols: { hostHarness: { source: 'host-harness', cwd: '/repo/xpod', gitBranch: 'staging' } },
      linx: { customFlag: true },
    }
    const marked = withThreadSuperAgentMetadata(existing, true)
    expect(marked).toEqual({
      protocols: { hostHarness: { source: 'host-harness', cwd: '/repo/xpod', gitBranch: 'staging' } },
      linx: { customFlag: true, role: 'superagent' },
    })
    expect(isSuperAgentThreadMetadata(marked)).toBe(true)

    // Supports JSON string metadata and legacy isSuperAgent boolean fallback.
    expect(isSuperAgentThreadMetadata(JSON.stringify({ linx: JSON.stringify({ isSuperAgent: true }) }))).toBe(true)

    // Unmarking removes role/isSuperAgent while preserving unrelated linx keys and protocols.hostHarness.
    const unmarked = withThreadSuperAgentMetadata({
      ...marked,
      linx: { customFlag: true, role: 'superagent', isSuperAgent: true },
    }, false)
    expect(unmarked).toEqual({
      protocols: { hostHarness: { source: 'host-harness', cwd: '/repo/xpod', gitBranch: 'staging' } },
      linx: { customFlag: true },
    })
    expect(isSuperAgentThreadMetadata(unmarked)).toBe(false)

    // Removes empty linx object completely after unmarking.
    const cleared = withThreadSuperAgentMetadata({ linx: { role: 'superagent' } }, false)
    expect(cleared).toEqual({})

    // Preserves unrelated non-superagent role.
    const otherRole = withThreadSuperAgentMetadata({ linx: { role: 'secretary', isSuperAgent: true } }, false)
    expect(otherRole).toEqual({ linx: { role: 'secretary' } })

    // Pinned SuperAgent session sorts above newer unmarked sessions and matches "superagent" query.
    const sorted = listHostSessionThreads([
      { id: 'newest', title: 'Latest regular', updatedAt: '2026-12-29T09:00:00.000Z', metadata: {} },
      { id: 'older-sa', title: 'Pinned agent', updatedAt: '2026-12-20T09:00:00.000Z', metadata: marked },
    ])
    expect(sorted.map((item) => item.id)).toEqual(['older-sa', 'newest'])
    expect(filterHostSessionThreads(sorted, 'superagent').map((item) => item.id)).toEqual(['older-sa'])
  })
})
