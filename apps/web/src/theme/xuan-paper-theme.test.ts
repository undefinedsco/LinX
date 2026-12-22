// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const indexCssPath = fileURLToPath(new URL('../index.css', import.meta.url))
const indexHtmlPath = fileURLToPath(new URL('../../index.html', import.meta.url))

function extractBlock(css: string, selector: string): string {
  const index = css.indexOf(selector)
  expect(index, `missing ${selector} selector`).toBeGreaterThanOrEqual(0)
  const start = css.indexOf('{', index)
  const end = css.indexOf('\n  }', start)
  return css.slice(start, end)
}

describe('LinX Xuan-paper theme tokens', () => {
  it('uses warm Xuan-paper tokens in both light and dark modes without legacy cold black/neon purple', () => {
    const css = readFileSync(indexCssPath, 'utf8')
    const light = extractBlock(css, ':root,\n  .light')
    const dark = extractBlock(css, '.dark {')

    expect(light).toContain('color-scheme: light;')
    expect(light).toContain('--background: 42 38% 95%;')
    expect(light).toContain('--primary: 261 36% 38%;')

    expect(dark).toContain('color-scheme: dark;')
    expect(dark).toContain('--background: 30 13.8% 11.4%;')
    expect(dark).toContain('--card: 30 13.2% 14.9%;')
    expect(dark).toContain('--foreground: 42 38.5% 94.9%;')
    expect(dark).toContain('--primary: 270 16.7% 71.8%;')
    expect(dark).toContain('--border: 30 12.3% 25.5%;')
    expect(dark).not.toContain('--background: 0 0% 8%;')
    expect(dark).not.toContain('--primary: 252 48% 65%;')

    const html = readFileSync(indexHtmlPath, 'utf8')
    expect(html).toContain('content="#F7F4ED"')
    expect(html).toContain('content="#211D19"')
  })
})
