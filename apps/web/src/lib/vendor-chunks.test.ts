import { describe, expect, it } from 'vitest'

import { resolveVendorChunk } from '../../vite.config'

describe('resolveVendorChunk', () => {
  it('keeps vite virtual helpers out of heavy lazy vendor chunks', () => {
    // The entry chunk statically imports the preload helper; if it lands in
    // vendor-mermaid the first paint downloads ~2.8MB of mermaid.
    expect(resolveVendorChunk('\0vite/preload-helper.js')).toBe('runtime-helpers')
    expect(resolveVendorChunk('\0commonjsHelpers.js')).toBe('runtime-helpers')
  })

  it('splits d3 out of vendor-mermaid and isolates blocknote/mantine into vendor-blocknote', () => {
    expect(resolveVendorChunk('/repo/node_modules/mermaid/dist/mermaid.js')).toBe('vendor-mermaid')
    expect(resolveVendorChunk('/repo/node_modules/d3/dist/d3.js')).toBe('vendor-d3')
    expect(resolveVendorChunk('/repo/node_modules/d3-scale/src/index.js')).toBe('vendor-d3')
    expect(resolveVendorChunk('/repo/node_modules/@blocknote/core/dist/index.js')).toBe('vendor-blocknote')
    expect(resolveVendorChunk('/repo/node_modules/@mantine/core/esm/index.mjs')).toBe('vendor-blocknote')
  })

  it('splits heavy math rendering (katex) out of core markdown so chat and entry stay lean', () => {
    expect(resolveVendorChunk('/repo/node_modules/react-markdown/index.js')).toBe('vendor-markdown')
    expect(resolveVendorChunk('/repo/node_modules/remark-gfm/index.js')).toBe('vendor-markdown')
    expect(resolveVendorChunk('/repo/node_modules/katex/dist/katex.mjs')).toBe('vendor-math')
    expect(resolveVendorChunk('/repo/node_modules/rehype-katex/index.js')).toBe('vendor-math')
    expect(resolveVendorChunk('/repo/node_modules/remark-math/index.js')).toBe('vendor-math')
  })
})
