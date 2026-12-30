import { describe, expect, it } from 'vitest'
import { WorkerAction } from '@undefineds.co/models'
import {
  buildRepositoryGrant,
  evaluateRepositoryGrant,
  isRepositoryOperationGrant,
  REPOSITORY_OPERATIONS,
  type RepositoryGrantRow,
} from './repository-grants'

const OWNER = 'https://alice.example/profile/card#me'
const REPO = 'https://alice.example/.data/repositories/repo-0123456789abcdef.ttl'
const WORKSPACE = 'https://alice.example/.data/workspaces/old.ttl'

/**
 * The runtime's own rule, restated from xpod `src/api/runs/WorkerPodGrants.ts`
 * (`matchPodGrants` / `parsePodGrantRows`). It is the fixture the rows written
 * here are checked against: if xpod changes the rule, this copy and the writer
 * must change together.
 */
const XPOD_ACTIONS = {
  read: { action: WorkerAction.READ, risk: 'low' },
  edit: { action: WorkerAction.EDIT, risk: 'medium' },
  test: { action: WorkerAction.TEST, risk: 'medium' },
} as const
const RISK_ORDER = ['low', 'medium', 'high']
function xpodAllows(rows: readonly RepositoryGrantRow[], input: { owner: string; targets: string[]; action: keyof typeof XPOD_ACTIONS }): boolean {
  const { action, risk } = XPOD_ACTIONS[input.action]
  const grantedAgent = (context: string | null | undefined) => {
    try {
      const agent = (JSON.parse(context ?? '') as { agent?: unknown } | null)?.agent
      return typeof agent === 'string' && agent.trim() ? agent.trim() : undefined
    } catch { return undefined }
  }
  const named = rows.filter((row) => !row.revokedAt && row.action === action && input.targets.includes(row.target ?? ''))
  if (named.some((row) => row.effect === 'deny')) return false
  return named.some((row) => row.effect === 'allow' && !grantedAgent(row.context) && row.decisionBy === input.owner
    && row.decisionRole === 'human'
    && (row.riskCeiling === undefined || row.riskCeiling === null || (RISK_ORDER.indexOf(row.riskCeiling) >= 0 && RISK_ORDER.indexOf(row.riskCeiling) >= RISK_ORDER.indexOf(risk))))
}

const written = (operation: (typeof REPOSITORY_OPERATIONS)[number]) => buildRepositoryGrant({
  id: 'grant-1', repositoryIri: REPO, repositoryTitle: 'xpod', operation, ownerWebId: OWNER, now: new Date('2026-12-29T00:00:00Z'),
})

describe('repository grant rows', () => {
  it.each(REPOSITORY_OPERATIONS)('writes a $key grant the runtime accepts', (operation) => {
    const row = written(operation)
    expect(row).toMatchObject({
      target: REPO,
      action: operation.action,
      effect: 'allow',
      decisionBy: OWNER,
      decisionRole: 'human',
      onBehalfOf: OWNER,
    })
    expect(row).not.toHaveProperty('revokedAt')
    expect(row).not.toHaveProperty('context')
    expect(xpodAllows([row], { owner: OWNER, targets: [REPO], action: operation.key })).toBe(true)
    // It covers exactly its own operation.
    for (const other of REPOSITORY_OPERATIONS.filter((candidate) => candidate.key !== operation.key)) {
      expect(xpodAllows([row], { owner: OWNER, targets: [REPO], action: other.key })).toBe(false)
    }
    expect(evaluateRepositoryGrant([row], { repositoryIri: REPO, operation, ownerWebId: OWNER }).status).toBe('allowed')
  })

  it('uses the shared operation words and the risk each operation carries', () => {
    expect(REPOSITORY_OPERATIONS.map((operation) => [operation.key, operation.action, operation.risk])).toEqual([
      ['read', WorkerAction.READ, 'low'],
      ['edit', WorkerAction.EDIT, 'medium'],
      ['test', WorkerAction.TEST, 'medium'],
    ])
    expect(REPOSITORY_OPERATIONS.map((operation) => written(operation).riskCeiling)).toEqual(['low', 'medium', 'medium'])
  })

  it('recognises operation grants so they stay out of the judged-by-LinX table', () => {
    expect(isRepositoryOperationGrant({ action: WorkerAction.TEST })).toBe(true)
    expect(isRepositoryOperationGrant({ action: 'urn:xpod:acp:permission:edit' })).toBe(false)
  })
})

describe('evaluateRepositoryGrant agrees with the runtime rule', () => {
  const read = REPOSITORY_OPERATIONS[0]
  const edit = REPOSITORY_OPERATIONS[1]
  const base = (): RepositoryGrantRow => ({ ...written(read), revokedAt: null })
  const cases: Array<[string, RepositoryGrantRow[], string]> = [
    ['no rows', [], 'off'],
    ['a general allow', [base()], 'allowed'],
    ['revoked', [{ ...base(), revokedAt: new Date() }], 'off'],
    ['a deny beside an allow', [base(), { ...base(), id: 'd', effect: 'deny' }], 'denied'],
    ['a revoked deny', [base(), { ...base(), id: 'd', effect: 'deny', revokedAt: new Date() }], 'allowed'],
    ['one assistant only', [{ ...base(), context: JSON.stringify({ agent: 'https://alice.example/agents/a#me' }) }], 'agent-only'],
    ['free-text context is not an assistant', [{ ...base(), context: '给 CI 用' }], 'allowed'],
    ['decided by someone else', [{ ...base(), decisionBy: 'https://bob.example/#me' }], 'unmatched'],
    ['not decided in person', [{ ...base(), decisionRole: 'agent' }], 'unmatched'],
    ['another repository', [{ ...base(), target: WORKSPACE }], 'off'],
    ['a container of the repository', [{ ...base(), target: 'https://alice.example/.data/repositories/' }], 'off'],
    ['an unknown ceiling', [{ ...base(), riskCeiling: 'extreme' }], 'unmatched'],
    ['no ceiling', [{ ...base(), riskCeiling: null }], 'allowed'],
    ['a higher ceiling', [{ ...base(), riskCeiling: 'high' }], 'allowed'],
  ]
  it.each(cases)('%s -> %s', (_name, rows, expected) => {
    const state = evaluateRepositoryGrant(rows, { repositoryIri: REPO, operation: read, ownerWebId: OWNER })
    expect(state.status).toBe(expected)
    expect(state.status === 'allowed').toBe(xpodAllows(rows, { owner: OWNER, targets: [REPO], action: 'read' }))
  })

  it('lists every accepted row, so turning off revokes all of them', () => {
    const rows = [base(), { ...base(), id: 'second' }, { ...base(), id: 'agent', context: '{"agent":"x"}' }]
    const state = evaluateRepositoryGrant(rows, { repositoryIri: REPO, operation: read, ownerWebId: OWNER })
    expect(state.active.map((row) => row.id)).toEqual(['grant-1', 'second'])
  })

  it('treats a ceiling below the operation risk as not accepted', () => {
    const rows = [{ ...written(edit), riskCeiling: 'low' }]
    const state = evaluateRepositoryGrant(rows, { repositoryIri: REPO, operation: edit, ownerWebId: OWNER })
    expect(state.status).toBe('unmatched')
    expect(xpodAllows(rows, { owner: OWNER, targets: [REPO], action: 'edit' })).toBe(false)
  })

  it('does not mix operations of the same repository', () => {
    const rows = [written(edit)]
    expect(evaluateRepositoryGrant(rows, { repositoryIri: REPO, operation: read, ownerWebId: OWNER }).status).toBe('off')
  })
})
