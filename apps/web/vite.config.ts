import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'

const rootPackageJson = JSON.parse(readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')) as {
  version?: string
}
const packageJson = JSON.parse(readFileSync(path.resolve(__dirname, './package.json'), 'utf8')) as {
  version?: string
}
const appVersion = String(process.env.VITE_APP_VERSION ?? rootPackageJson.version ?? packageJson.version ?? '0.0.0').replace(/^v/i, '')
const sourceSha = String(process.env.VITE_SOURCE_SHA ?? process.env.GITHUB_SHA ?? '').trim()
const releaseRepo = String(process.env.VITE_RELEASE_REPO ?? 'undefinedsco/LinX')
const assetBase = process.env.LINX_VITE_BASE ?? '/'
const outputDir = process.env.LINX_VITE_OUT_DIR ?? 'dist'
const repoRoot = path.resolve(__dirname, '../..')
const drizzleRuntime = path.resolve(
  repoRoot,
  'node_modules/@undefineds.co/drizzle-solid/dist/esm/core/execution/ldp-executor.js',
)
const modelsRuntime = path.resolve(repoRoot, 'node_modules/@undefineds.co/models/dist/ai-config/index.js')
const modelsEntryRuntime = path.resolve(repoRoot, 'node_modules/@undefineds.co/models/dist/index.js')
const modelsChatProjectRuntime = path.resolve(
  repoRoot,
  'node_modules/@undefineds.co/models/dist/chat-project.repository.js',
)
const aiConnectionsRuntime = path.resolve(repoRoot, 'vendor/ai-connections/dist/index.js')
const aiConnectionsClientRuntime = path.resolve(
  repoRoot,
  'vendor/ai-connections/dist/ai-connections-client.js',
)
const aiConnectionsMainRuntime = path.resolve(repoRoot, 'vendor/ai-connections/dist/AiConnectionsMain.js')
const aiConnectionsPanelRuntime = path.resolve(repoRoot, 'vendor/ai-connections/dist/AiConnectionsPanel.js')
const inruptAuthnBrowser = path.resolve(
  repoRoot,
  'node_modules/@inrupt/solid-client-authn-browser/dist/index.mjs',
)

function fingerprintFiles(paths: string[]): string {
  const hash = createHash('sha256')
  for (const file of paths) {
    hash.update(file)
    hash.update(existsSync(file) ? readFileSync(file) : 'missing')
  }
  return hash.digest('hex').slice(0, 12)
}

const dependencyRuntimeFingerprint = fingerprintFiles([
  drizzleRuntime,
  modelsRuntime,
  modelsEntryRuntime,
  modelsChatProjectRuntime,
  aiConnectionsRuntime,
  aiConnectionsClientRuntime,
  aiConnectionsMainRuntime,
  aiConnectionsPanelRuntime,
])

function getPackageName(id: string): string | null {
  const marker = '/node_modules/'
  const start = id.lastIndexOf(marker)
  if (start === -1) return null

  const remainder = id.slice(start + marker.length)
  const segments = remainder.split('/')
  if (segments[0]?.startsWith('@')) {
    return segments.length >= 2 ? `${segments[0]}/${segments[1]}` : segments[0]
  }
  return segments[0] ?? null
}

export function resolveVendorChunk(id: string): string | undefined {
  // Virtual helper modules (vite preload helper, CJS interop) are imported by the
  // entry chunk. Left unassigned they get hoisted into whichever manual chunk
  // uses them first (vendor-mermaid, ~2.8MB), which makes first paint download it.
  if (id.includes('vite/preload-helper') || id.includes('commonjsHelpers') || id.startsWith('\0')) {
    return 'runtime-helpers'
  }

  if (!id.includes('/node_modules/')) return undefined

  const pkg = getPackageName(id)
  if (!pkg) return undefined

  if (pkg === 'react' || pkg === 'react-dom' || pkg === 'scheduler') {
    return 'vendor-react'
  }

  if (pkg.startsWith('@tanstack/')) {
    return 'vendor-tanstack'
  }

  if (
    pkg.startsWith('@radix-ui/') ||
    pkg.startsWith('@floating-ui/') ||
    pkg === 'aria-hidden' ||
    pkg === 'lucide-react' ||
    pkg === 'class-variance-authority' ||
    pkg === 'tailwind-merge' ||
    pkg === 'clsx' ||
    pkg === 'cmdk' ||
    pkg === 'react-remove-scroll' ||
    pkg === 'react-remove-scroll-bar' ||
    pkg === 'react-style-singleton' ||
    pkg === 'use-callback-ref' ||
    pkg === 'use-sidecar'
  ) {
    return 'vendor-ui'
  }

  if (
    pkg === 'zustand' ||
    pkg === 'react-resizable-panels'
  ) {
    return 'vendor-state'
  }

  if (
    pkg === 'react-markdown' ||
    pkg === 'remark-gfm'
  ) {
    return 'vendor-markdown'
  }

  if (
    pkg === 'remark-math' ||
    pkg === 'rehype-katex' ||
    pkg === 'katex'
  ) {
    return 'vendor-math'
  }

  if (pkg.startsWith('@blocknote/') || pkg.startsWith('@mantine/')) {
    return 'vendor-blocknote'
  }

  if (pkg === 'd3' || pkg.startsWith('d3-')) {
    return 'vendor-d3'
  }

  if (pkg === 'mermaid') {
    return 'vendor-mermaid'
  }

  return undefined
}

export default defineConfig({
  base: assetBase,
  plugins: [react()],
  optimizeDeps: {
    // Workspace and normalized runtime dependencies must remain pre-bundled.
    // Include their runtime fingerprint in Vite's optimizer plugin names so
    // browsers cannot reuse an immutable bundle after local package changes.
    rolldownOptions: {
      plugins: [{ name: `linx-dependency-runtime-${dependencyRuntimeFingerprint}` }],
    },
    exclude: [
      '@linx/stores',
      '@linx/stores/login',
      '@linx/stores/pod-db',
      '@linx/stores/symphony-control',
    ],
  },
  define: {
    __LINX_APP_VERSION__: JSON.stringify(appVersion),
    __LINX_SOURCE_SHA__: JSON.stringify(sourceSha),
    __LINX_RELEASE_REPO__: JSON.stringify(releaseRepo),
  },
  resolve: {
    // Keep workspace-linked packages under this app's node_modules tree so their
    // peer dependencies resolve to the patched app-level installs.
    preserveSymlinks: true,
    // Pod schemas and collections must share one drizzle-solid runtime, and
    // drizzle-solid + models should share the single root zod package rather
    // than bundling a second nested zod copy inside dist.
    dedupe: ['@undefineds.co/drizzle-solid', '@undefineds.co/models', 'zod'],
    alias: [
      { find: '@', replacement: path.resolve(__dirname, './src') },
      {
        find: '@linx/agent-runtime/pod-resource-identity',
        replacement: path.resolve(repoRoot, 'packages/agent-runtime/src/pod-resource-identity.ts'),
      },
      { find: '@linx/agent-runtime', replacement: path.resolve(repoRoot, 'packages/agent-runtime/src') },
      { find: '@linx/stores/current-pod-base', replacement: path.resolve(repoRoot, 'packages/stores/src/current-pod-base.ts') },
      { find: '@linx/stores/exact-records', replacement: path.resolve(repoRoot, 'packages/stores/src/exact-records.ts') },
      { find: '@linx/stores/pod-db', replacement: path.resolve(repoRoot, 'packages/stores/src/pod-collection.ts') },
      { find: '@linx/stores/pod-write-guard', replacement: path.resolve(repoRoot, 'packages/stores/src/pod-write-guard.ts') },
      { find: '@linx/stores', replacement: path.resolve(__dirname, '../../packages/stores/src') },
      { find: '@inrupt/solid-client-authn-browser', replacement: inruptAuthnBrowser },
      // Force exact `zod` imports (including nested copies under drizzle-solid)
      // to resolve to root `zod` while keeping subpaths like `zod/v4` intact.
      { find: /^zod$/, replacement: path.resolve(repoRoot, 'node_modules/zod') },
    ],
    extensions: ['.ts', '.tsx', '.mjs', '.js', '.mts', '.jsx', '.json'],
  },
  build: {
    outDir: outputDir,
    chunkSizeWarningLimit: 2200,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'runtime-helpers',
              priority: 100,
              test: (id: string) => resolveVendorChunk(id) === 'runtime-helpers',
            },
            {
              name: 'vendor-react',
              priority: 90,
              test: (id: string) => resolveVendorChunk(id) === 'vendor-react',
            },
            {
              name: 'vendor-tanstack',
              priority: 80,
              test: (id: string) => resolveVendorChunk(id) === 'vendor-tanstack',
            },
            {
              name: 'vendor-ui',
              priority: 70,
              test: (id: string) => resolveVendorChunk(id) === 'vendor-ui',
            },
            {
              name: 'vendor-state',
              priority: 60,
              test: (id: string) => resolveVendorChunk(id) === 'vendor-state',
            },
            {
              name: 'vendor-markdown',
              priority: 50,
              test: (id: string) => resolveVendorChunk(id) === 'vendor-markdown',
            },
            {
              name: 'vendor-math',
              priority: 45,
              test: (id: string) => resolveVendorChunk(id) === 'vendor-math',
            },
            {
              name: 'vendor-blocknote',
              priority: 43,
              test: (id: string) => resolveVendorChunk(id) === 'vendor-blocknote',
            },
            {
              name: 'vendor-d3',
              priority: 42,
              test: (id: string) => resolveVendorChunk(id) === 'vendor-d3',
            },
            {
              name: 'vendor-mermaid',
              priority: 40,
              test: (id: string) => resolveVendorChunk(id) === 'vendor-mermaid',
            },
          ],
        },
      },
    },
  },
})
