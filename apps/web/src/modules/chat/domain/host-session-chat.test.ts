import { describe, expect, it } from 'vitest'
import {
  extractFolderBasename,
  filterHostSessionThreads,
  formatHostSessionRelativeTime,
  isMultiSessionWorkerChat,
  listHostSessionThreads,
  parseHostSessionThreadMeta,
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
      canContinueWhileActive: false,
      updatedAt: Date.parse('2026-12-28T06:30:00.000Z'),
      messageCount: 14,
      lastMessagePreview: '需要确认回调地址配置',
      starred: false,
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
      canContinueWhileActive: false,
      updatedAt: 1_700_000_000_000,
      messageCount: 3,
      lastMessagePreview: '正在跑测试',
      starred: false,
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
    expect(emptyFallback.canContinueWhileActive).toBe(false)
    expect(extractFolderBasename('/')).toBeNull()
    expect(extractFolderBasename('')).toBeNull()
  })

  it('parses canContinueWhileActive from structured metadata and defaults to false', () => {
    expect(parseHostSessionThreadMeta({
      id: 'hs_nc_1',
      metadata: { protocols: { hostHarness: { status: 'active', canContinueWhileActive: true } } },
    }).canContinueWhileActive).toBe(true)

    expect(parseHostSessionThreadMeta({
      id: 'hs_nc_2',
      metadata: JSON.stringify({ hostHarness: { status: 'active', canContinueWhileActive: 'true' } }),
    }).canContinueWhileActive).toBe(true)

    // Nested hostHarness explicit false overrides top-level true.
    expect(parseHostSessionThreadMeta({
      id: 'hs_nc_3',
      metadata: { canContinueWhileActive: true, hostHarness: { status: 'active', canContinueWhileActive: false } },
    }).canContinueWhileActive).toBe(false)

    expect(parseHostSessionThreadMeta({
      id: 'hs_nc_4',
      metadata: { status: 'active', canContinueWhileActive: true },
    }).canContinueWhileActive).toBe(true)

    expect(parseHostSessionThreadMeta({
      id: 'hs_nc_5',
      metadata: { protocols: { hostHarness: { status: 'active' } } },
    }).canContinueWhileActive).toBe(false)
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

  it('pins starred sessions first and matches 收藏 in search', () => {
    const sorted = listHostSessionThreads([
      { id: 'newest', title: 'Latest regular', updatedAt: '2026-12-29T09:00:00.000Z', starred: false, metadata: {} },
      { id: 'older-star', title: 'Pinned favorite', updatedAt: '2026-12-20T09:00:00.000Z', starred: true, metadata: {} },
      { id: 'string-star', title: 'String favorite', updatedAt: '2026-12-19T09:00:00.000Z', starred: 'true', metadata: {} },
    ])
    expect(sorted.map((item) => item.id)).toEqual(['older-star', 'string-star', 'newest'])
    expect(sorted[0].starred).toBe(true)
    expect(sorted[1].starred).toBe(true)
    expect(sorted[2].starred).toBe(false)
    expect(filterHostSessionThreads(sorted, '收藏').map((item) => item.id)).toEqual(['older-star', 'string-star'])
  })
  it('keeps same-title same-time sessions separate, including a starred row', () => {
    const timestamp = '2027-01-01T00:00:00Z'
    const rows = listHostSessionThreads([
      {id:'device-a/one',title:'same name',updatedAt:timestamp,starred:false,metadata:{}},
      {id:'device-b/two',title:'same name',updatedAt:timestamp,starred:true,metadata:{}},
    ])
    expect(filterHostSessionThreads(rows, 'same name').map(row => row.id)).toEqual(['device-b/two','device-a/one'])
  })

})
