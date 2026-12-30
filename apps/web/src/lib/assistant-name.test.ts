import { describe, expect, it } from 'vitest'
import { assistantShortName, withAssistantName } from './assistant-name'

describe('assistant name in a sentence', () => {
  it('is LinX until the person renames it', () => {
    expect(assistantShortName('LinX 主理人')).toBe('LinX')
    expect(assistantShortName(null)).toBe('LinX')
    expect(assistantShortName('小林')).toBe('小林')
  })

  it('is spaced from Chinese only when it is Latin', () => {
    expect(withAssistantName('让{名}定', 'LinX')).toBe('让 LinX 定')
    expect(withAssistantName('让{名}定', '小林')).toBe('让小林定')
    expect(withAssistantName('{名}拿不准，等你定', 'LinX')).toBe('LinX 拿不准，等你定')
    expect(withAssistantName('这类只问你，{名}不再替你定', 'LinX')).toBe('这类只问你，LinX 不再替你定')
  })
})
