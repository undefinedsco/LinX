import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { ApprovalRow } from '@undefineds.co/models'
import { readAssistantDecision } from '../domain/assistant-decision'
import { AssistantDecisionCard, AssistantDecisionDetail, type AssistantDecisionControls } from './AssistantDecision'

const decide = vi.fn<AssistantDecisionControls['decide']>(async () => undefined)
const handOver = vi.fn(async () => undefined)
const toggleKind = vi.fn(async () => undefined)
const controls = (approval: ApprovalRow, patch: Partial<AssistantDecisionControls> = {}): AssistantDecisionControls => ({
  state: readAssistantDecision(approval), name: '小林', busy: null, error: null, decide, handOver, toggleKind, kindTakenBack: false, ...patch,
})
const Card = ({ approval }: { approval: ApprovalRow }) => <AssistantDecisionCard approval={approval} decision={controls(approval)} title="电脑请求运行命令" />

afterEach(() => { cleanup(); vi.clearAllMocks() })

const approval = (state: Record<string, unknown>, patch: Record<string, unknown> = {}) => ({
  id: 'one', status: 'pending', leaseOwner: 'linx:auto-judge', leaseExpiresAt: new Date(Date.now() + 8_500),
  context: JSON.stringify({ assistantDecision: {
    question: '要装依赖吗？', why: '测试缺它。', action: '只装在副本里。', kind: 'install', kindLabel: '装依赖',
    lean: 'approved', confidence: 'high', reason: '测试需要它。', ...state,
  } }), ...patch,
}) as unknown as ApprovalRow

it('offers the three answers and counts down on the third', () => {
  render(<Card approval={approval({ phase: 'counting' })} />)
  expect(screen.getByText('要装依赖吗？')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '同意' }))
  fireEvent.click(screen.getByRole('button', { name: '不同意' }))
  expect(decide.mock.calls).toEqual([['approved'], ['rejected']])
  fireEvent.click(screen.getByRole('button', { name: /^让小林定 · [89] 秒$/ }))
  expect(handOver).toHaveBeenCalledOnce()
})

it('leaves only the person while no model answers, and for a kind taken back', () => {
  const view = render(<Card approval={approval({ phase: 'down', problem: 'quota', lean: undefined })} />)
  expect(screen.getByRole('status')).toHaveTextContent('额度用完')
  expect(screen.queryByRole('button', { name: /让小林定/ })).toBeNull()
  view.rerender(<Card approval={approval({ phase: 'asking', takenBack: true })} />)
  expect(screen.getByRole('status')).toHaveTextContent('你说过这类要问你')
  expect(screen.queryByRole('button', { name: /让小林定/ })).toBeNull()
})

it('seals with the name only when the assistant decided', () => {
  const view = render(<Card approval={approval({ phase: 'decided', how: 'waited' }, { status: 'approved', decisionRole: 'secretary' })} />)
  expect(screen.getByRole('img', { name: '小林定的：同意' })).toHaveTextContent('同意小林')
  view.rerender(<Card approval={approval({ phase: 'counting' }, { status: 'rejected', decisionRole: 'human' })} />)
  expect(screen.getByRole('img', { name: '我定的：不同意' }).textContent).toBe('不同意')
})

it('lets the person take the kind back in the detail of what the assistant decided, and give it back', () => {
  const decided = approval({ phase: 'decided', how: 'waited' }, { status: 'approved', decisionRole: 'secretary' })
  const view = render(<AssistantDecisionDetail approval={decided} decision={controls(decided)} title="x" />)
  expect(screen.getByText('只装在副本里。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '以后这类问我' }))
  expect(toggleKind).toHaveBeenCalledOnce()
  view.rerender(<AssistantDecisionDetail approval={decided} decision={controls(decided, { kindTakenBack: true })} title="x" />)
  expect(screen.getByRole('button', { name: '交还给小林' })).toBeInTheDocument()
})
