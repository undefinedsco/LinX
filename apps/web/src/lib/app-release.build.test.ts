// @vitest-environment node
import { readFileSync } from 'node:fs'
import { transform } from 'esbuild'
import { describe, expect, it } from 'vitest'

describe('app-release build', () => {
  it('inlines build-time version and release repo identifiers', async () => {
    const source = readFileSync(new URL('./app-release.ts', import.meta.url), 'utf8')
    const result = await transform(source, {
      loader: 'ts',
      format: 'esm',
      define: {
        __LINX_APP_VERSION__: '"1.2.3"',
        __LINX_RELEASE_REPO__: '"acme/app"',
      },
    })

    expect(result.code).toContain('1.2.3')
    expect(result.code).toContain('acme/app')
    expect(result.code).not.toContain('__LINX_APP_VERSION__')
    expect(result.code).not.toContain('__LINX_RELEASE_REPO__')
  })
})
