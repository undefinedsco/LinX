import { expect, it } from 'vitest'
import { latestDecisionReview, readDecisionMaterial } from './decision-material'

it('reads what the computer kept, and nothing it does not know', () => {
  expect(readDecisionMaterial({
    v: 1, claim: '测试缺它', redacted: true, scope: {},
    request: { command: { line: 'npm i' }, files: [{ path: 'a.ts' }], changes: [{ path: 'a.ts', diff: '+x', truncated: { totalLines: 9 } }, {}] },
  })).toEqual({ command: 'npm i', files: ['a.ts'], changes: [{ path: 'a.ts', text: '+x' }], claim: '测试缺它', redacted: true, truncated: true })
  expect(readDecisionMaterial({ v: 2 })).toBeNull()
  expect(readDecisionMaterial(null)).toBeNull()
})

it('takes the last review, and no other evidence about the request', () => {
  const at = (minute: number) => new Date(2026, 11, 31, 1, minute)
  expect(latestDecisionReview([
    { evidenceKind: 'user_validation', outcome: 'overturned', summary: '太大了', createdAt: at(2) },
    { evidenceKind: 'user_validation', outcome: 'upheld', createdAt: at(1) },
    { evidenceKind: 'decision_material', outcome: 'upheld', createdAt: at(3) },
  ], 'user_validation')).toEqual({ outcome: 'overturned', why: '太大了' })
  expect(latestDecisionReview([], 'user_validation')).toBeNull()
})
