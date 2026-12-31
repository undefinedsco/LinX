import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { NewHostSessionDialog } from './NewHostSessionDialog'
import { useDraftHostSessionStore } from '../features/host-sessions/draft-host-session'
import type { HostHarnessCapability, HostSessionCatalogEntry } from '../data/host-session-api'

const mockCatalog = vi.hoisted(() => ({
  entries: [] as HostSessionCatalogEntry[],
  harnesses: undefined as HostHarnessCapability[] | undefined,
}))

vi.mock('../features/host-sessions/host-harness-catalog', () => ({
  useHostSessionsCatalog: () => ({
    entries: mockCatalog.entries,
    ...(mockCatalog.harnesses !== undefined ? { harnesses: mockCatalog.harnesses } : {}),
    isLoading: false,
    isError: false,
    isFetching: false,
    hasResolved: true,
    refetch: vi.fn(),
  }),
}))

function makeEntry(overrides: Partial<HostSessionCatalogEntry> = {}): HostSessionCatalogEntry {
  return {
    sessionKey: 'codex:dev-1:s1',
    harnessId: 'codex',
    harnessName: 'Codex',
    nativeSessionId: 's1',
    title: 'Session',
    deviceId: 'dev-1',
    hostName: 'MacBook Pro',
    cwd: '/Users/dev/repos/linx',
    status: 'completed',
    resumable: true,
    updatedAt: '2026-12-30T10:00:00.000Z',
    deviceOnline: true,
    ...overrides,
  }
}

describe('NewHostSessionDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useDraftHostSessionStore.getState().clearAll()
    mockCatalog.harnesses = [
      { harnessId: 'codex', harnessName: 'Codex', supportsCreate: true },
      { harnessId: 'claude-code', harnessName: 'Claude Code', supportsCreate: true },
      { harnessId: 'antigravity', harnessName: 'Antigravity', supportsCreate: false },
    ]
    mockCatalog.entries = [
      makeEntry({ sessionKey: 's1', deviceId: 'dev-1', hostName: 'MacBook Pro', deviceOnline: true, cwd: '/Users/dev/repos/linx', updatedAt: '2026-12-30T10:00:00.000Z' }),
      makeEntry({ sessionKey: 's2', deviceId: 'dev-1', hostName: 'MacBook Pro', deviceOnline: true, cwd: '/Users/dev/repos/linx', updatedAt: '2026-12-30T11:00:00.000Z' }),
      makeEntry({ sessionKey: 's3', deviceId: 'dev-1', hostName: 'MacBook Pro', deviceOnline: true, cwd: '/Users/dev/repos/xpod', updatedAt: '2026-12-30T09:00:00.000Z' }),
      makeEntry({ sessionKey: 's4', deviceId: 'dev-2', hostName: 'Linux Box', deviceOnline: false, cwd: '/srv/other', updatedAt: '2026-12-29T09:00:00.000Z' }),
    ]
  })

  it('pre-selects the active harness, disables unsupported harnesses declaratively, auto-selects the online device, deduplicates repos, and creates a client-only draft', () => {
    const onCreated = vi.fn()
    const onOpenChange = vi.fn()

    render(
      <NewHostSessionDialog
        open
        onOpenChange={onOpenChange}
        defaultHarnessId="claude-code"
        onCreated={onCreated}
      />,
    )

    expect(screen.getByTestId('harness-option-claude-code')).toHaveAttribute('aria-checked', 'true')
    const unsupported = screen.getByTestId('harness-option-antigravity')
    expect(unsupported).toBeDisabled()
    expect(unsupported).toHaveTextContent('该工具暂不支持从远端新建会话')

    // Auto-selects the single online device (dev-1).
    expect(screen.getByTestId('device-option-dev-1')).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByTestId('selected-device-offline-warning')).not.toBeInTheDocument()

    // Deduplicates recent cwds for dev-1 (linx appears twice in catalog -> 1 option).
    const repoOptions = screen.getAllByTestId('repo-option')
    expect(repoOptions).toHaveLength(2)
    expect(repoOptions[0]).toHaveTextContent('linx')
    expect(repoOptions[0]).toHaveTextContent('/Users/dev/repos/linx')
    expect(repoOptions[1]).toHaveTextContent('xpod')

    // Search filters repositories.
    fireEvent.change(screen.getByLabelText('搜索仓库或路径'), { target: { value: 'xpod' } })
    expect(screen.getAllByTestId('repo-option')).toHaveLength(1)
    fireEvent.click(screen.getByTestId('repo-option'))

    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onCreated).toHaveBeenCalledTimes(1)
    const draft = onCreated.mock.calls[0][0]
    expect(draft.draftId).toMatch(/^draft-host-session:/)
    expect(draft.chatId).toBe('host-harness:claude-code')
    expect(draft.harnessId).toBe('claude-code')
    expect(draft.deviceId).toBe('dev-1')
    expect(draft.cwd).toBe('/Users/dev/repos/xpod')
    expect(useDraftHostSessionStore.getState().drafts[draft.draftId]).toEqual(draft)
  })

  it('warns when the selected device is offline and supports manual absolute path entry', () => {
    const onCreated = vi.fn()
    render(
      <NewHostSessionDialog
        open
        onOpenChange={vi.fn()}
        defaultHarnessId="codex"
        onCreated={onCreated}
      />,
    )

    fireEvent.click(screen.getByTestId('device-option-dev-2'))
    expect(screen.getByTestId('selected-device-offline-warning')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '手动输入目录路径' }))
    fireEvent.change(screen.getByLabelText('手动输入目录路径'), { target: { value: '/srv/brand-new-repo' } })
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: 'dev-2',
      cwd: '/srv/brand-new-repo',
    }))
  })

  it('shows a clear notice and disables creation when server omits harnesses capabilities', () => {
    mockCatalog.harnesses = undefined
    render(
      <NewHostSessionDialog
        open
        onOpenChange={vi.fn()}
        defaultHarnessId="codex"
        onCreated={vi.fn()}
      />,
    )

    expect(screen.getByTestId('harness-capabilities-missing-notice')).toBeInTheDocument()
    expect(screen.getByTestId('harness-option-codex')).toBeDisabled()
    expect(screen.getByRole('button', { name: '开始对话' })).toBeDisabled()
  })
})
