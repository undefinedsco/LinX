import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkerAction } from '@undefineds.co/models'

const mocks = vi.hoisted(() => ({ grants: [] as Array<Record<string, unknown>> }))

vi.mock('../../data/auto-judge', () => ({
  useGrantRows: () => ({ data: mocks.grants, all: mocks.grants, isLoading: false }),
  useGrantUseCounts: () => new Map(),
  useAutoJudgeActions: () => ({ revokeGrant: { mutate: vi.fn(), isPending: false } }),
}))
vi.mock('../../app/auto-judge-sweep', () => ({ useAutoJudgeSettingsSync: () => undefined }))
vi.mock('./RepositoryGrantsSection', () => ({ RepositoryGrantsSection: () => <div data-testid="repository-grants" /> }))

import { GrantsView } from './GrantsView'

afterEach(cleanup)

describe('GrantsView repository section', () => {
  it('shows repositories in the general view only', () => {
    const view = render(<GrantsView />)
    expect(screen.getByTestId('repository-grants')).toBeTruthy()
    view.rerender(<GrantsView agentId="agent-1" />)
    expect(screen.queryByTestId('repository-grants')).toBeNull()
  })

  it('keeps repository grants out of the table of judged requests', () => {
    mocks.grants = [
      { id: 'g1', action: WorkerAction.READ, target: 'https://alice.example/.data/repositories/r.ttl', effect: 'allow', title: '读取 · xpod' },
      { id: 'g2', action: 'urn:xpod:acp:permission:edit', target: 'https://alice.example/a.ttl', effect: 'allow', title: '改文件' },
    ]
    render(<GrantsView />)
    expect(screen.queryByText('读取 · xpod')).toBeNull()
    expect(screen.getByText('改文件')).toBeTruthy()
  })
})
