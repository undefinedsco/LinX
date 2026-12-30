import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ grants: [] as Array<Record<string, unknown>> }))

vi.mock('../../data/auto-judge', () => ({
  useGrantRows: () => ({ data: mocks.grants, all: mocks.grants, isLoading: false }),
  useGrantUseCounts: () => new Map(),
  useAutoJudgeActions: () => ({ revokeGrant: { mutate: vi.fn(), isPending: false } }),
}))
vi.mock('../../app/auto-judge-sweep', () => ({ useAutoJudgeSettingsSync: () => undefined }))

import { GrantsView } from './GrantsView'

afterEach(cleanup)

it('lists what was given to the assistant, not the kinds the person took back', () => {
  mocks.grants = [
    { id: 'g1', action: 'urn:xpod:decision-kind:install', target: 'https://alice.example/agents/__secretary__/', effect: 'deny', title: '装依赖' },
    { id: 'g2', action: 'urn:xpod:acp:permission:edit', target: 'https://alice.example/a.ttl', effect: 'allow', title: '改文件' },
  ]
  render(<GrantsView />)
  expect(screen.queryByText('装依赖')).toBeNull()
  expect(screen.getByText('改文件')).toBeTruthy()
})
