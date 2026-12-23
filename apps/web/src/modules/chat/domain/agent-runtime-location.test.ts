import { describe, expect, it } from 'vitest'
import {
  describeAgentReasoningEffort,
  normalizeAgentReasoningEffort,
  readAgentReasoningEffort,
  resolveWireReasoningEffort,
  writeAgentReasoningEffortMetadata,
} from './agent-runtime-location'

describe('agent-runtime-location reasoning effort helpers', () => {
  it('omits wire reasoning_effort when set to auto, including for linx-lite', () => {
    expect(resolveWireReasoningEffort('auto', 'linx-lite')).toBeUndefined()
    expect(resolveWireReasoningEffort('auto', 'undefineds/linx-lite')).toBeUndefined()
    expect(resolveWireReasoningEffort(undefined, 'linx-lite')).toBeUndefined()
    expect(resolveWireReasoningEffort(null, 'linx')).toBeUndefined()
    expect(resolveWireReasoningEffort('auto', 'openai/gpt-4o-mini')).toBeUndefined()
  })

  it('forwards explicit reasoning effort values onto the wire', () => {
    expect(resolveWireReasoningEffort('none', 'linx-lite')).toBe('none')
    expect(resolveWireReasoningEffort('off', 'linx-lite')).toBe('none')
    expect(resolveWireReasoningEffort('low', 'linx')).toBe('low')
    expect(resolveWireReasoningEffort('medium', 'linx')).toBe('medium')
    expect(resolveWireReasoningEffort('high', 'linx')).toBe('high')
  })

  it('normalizes and persists reasoning effort metadata cleanly', () => {
    expect(normalizeAgentReasoningEffort('off')).toBe('none')
    expect(normalizeAgentReasoningEffort('unknown')).toBe('auto')
    const metadata = writeAgentReasoningEffortMetadata({ existing: true }, 'high')
    expect(readAgentReasoningEffort(metadata)).toBe('high')
    expect(readAgentReasoningEffort(null)).toBe('auto')
  })

  it('describes auto reasoning effort neutrally for all models', () => {
    expect(describeAgentReasoningEffort('auto')).toBe('由所选模型按默认策略决定是否思考。')
  })
})
