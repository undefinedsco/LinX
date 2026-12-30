import { describe, expect, it } from 'vitest'
import {
  decisionRemainingMs,
  decisionSteps,
  describeAssistantState,
  formatDecisionCountdown,
  isAssistantHandling,
  readAssistantDecision,
  takenBackGrants,
} from './assistant-decision'

const NOW = Date.parse('2026-12-30T10:00:00Z')
const approval = (state: Record<string, unknown> | null, patch: Record<string, unknown> = {}) => ({
  status: 'pending', leaseOwner: 'linx:auto-judge', leaseExpiresAt: new Date(NOW + 8_000), decisionRole: null,
  context: state ? JSON.stringify({ text: 'x', assistantDecision: { lean: 'approved', confidence: 'high', reason: '测试需要它。', ...state } }) : 'Execute using the tool',
  ...patch,
}) as never

describe('a worker request the assistant judges', () => {
  it('is only what the computer wrote as one', () => {
    expect(readAssistantDecision(approval(null))).toBeNull()
    expect(readAssistantDecision(approval({ phase: 'surprise' }))).toBeNull()
    expect(readAssistantDecision(approval({ phase: 'counting' }))?.lean).toBe('approved')
  })

  it('is the person\'s to-do only when the assistant is not on it', () => {
    expect(['judging', 'switching', 'counting'].map((phase) => isAssistantHandling(approval({ phase })))).toEqual([true, true, true])
    expect(['asking', 'down'].map((phase) => isAssistantHandling(approval({ phase })))).toEqual([false, false])
    expect(isAssistantHandling(approval({ phase: 'counting' }, { status: 'approved' }))).toBe(false)
  })

  it('says where it stands in plain words, with the name the person chose', () => {
    expect(describeAssistantState(approval({ phase: 'counting' }), '小林', NOW)).toBe('倾向同意 · 还有 8 秒')
    expect(describeAssistantState(approval({ phase: 'counting' }), '小林', NOW + 9_000)).toBe('倾向同意 · 马上定')
    expect(describeAssistantState(approval({ phase: 'asking', lean: 'rejected' }), 'LinX', NOW)).toBe('LinX 拿不准，偏向不同意')
    expect(describeAssistantState(approval({ phase: 'asking', takenBack: true }), 'LinX', NOW)).toBe('你说过这类要问你')
    expect(describeAssistantState(approval({ phase: 'switching', lean: undefined }), 'LinX', NOW)).toContain('正在换一个')
    expect(describeAssistantState(approval({ phase: 'down', problem: 'quota' }), 'LinX', NOW)).toContain('额度用完')
    expect(describeAssistantState(approval({ phase: 'counting' }, { status: 'rejected', decisionRole: 'human' }), 'LinX', NOW)).toBe('LinX 原本倾向同意')
  })

  it('counts down in seconds, then minutes', () => {
    expect(decisionRemainingMs(approval({ phase: 'counting' }), NOW)).toBe(8_000)
    expect(decisionRemainingMs(approval({ phase: 'asking' }), NOW)).toBeNull()
    expect([1, 60_000, 600_000].map(formatDecisionCountdown)).toEqual(['1 秒', '60 秒', '10 分钟'])
  })

  it('tells the story in order', () => {
    expect(decisionSteps(approval({ phase: 'decided', how: 'waited', switched: true }, { status: 'approved', decisionRole: 'secretary' }), 'LinX')).toEqual([
      '电脑上的 AI 停下来问', '原来的模型没有回应，LinX 换了一个继续判', 'LinX 判断：同意，把握高。测试需要它。', '倒数结束，你没有插手', '电脑上的 AI 照着继续做',
    ])
    expect(decisionSteps(approval({ phase: 'counting' }, { status: 'rejected', decisionRole: 'human' }), 'LinX').slice(-2)).toEqual(['你定了：不同意', '电脑上的 AI 换别的办法'])
  })

  it('finds the kinds the person took back', () => {
    const action = 'urn:xpod:decision-kind:install'
    expect(takenBackGrants([
      { id: 'a', action, effect: 'deny' }, { id: 'b', action, effect: 'deny', revokedAt: '2026-01-01' },
      { id: 'c', action, effect: 'allow' }, { id: 'd', action: 'urn:other', effect: 'deny' },
    ]).map(({ id }) => id)).toEqual(['a'])
  })
})
