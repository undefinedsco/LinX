import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { startSeededXpodRuntime, type SeededXpodRuntime } from '../helpers/seeded-xpod-runtime'
import { loginToSeededXpod } from '../helpers/seeded-auth-flow'
import { expectSecretaryInitialized } from '../helpers/secretary-bootstrap'

/**
 * 设置 › 授权: the same 授权 view as Files › 助手 › 授权, reachable from 设置 at
 * 手机 (390) and 桌面 (1280). Walks home → 设置 → 授权 → 电脑上的仓库 → 读取 → back
 * against a seeded throwaway xpod. Run with LINX_E2E_BROWSER_CHANNEL=chrome when
 * the bundled Chromium is missing; LINX_GRANTS_ENTRY_SHOTS=<dir> keeps screenshots.
 */
test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

const SHOT_DIR = process.env.LINX_GRANTS_ENTRY_SHOTS ?? ''
const REPOSITORY_TURTLE = [
  '@prefix dct: <http://purl.org/dc/terms/> .',
  '@prefix udfs: <https://undefineds.co/ns#> .',
  '<> a udfs:Repository ;',
  '  dct:title "demo-repo" ;',
  '  udfs:defaultBranch "main" ;',
  '  dct:created "2026-12-30T00:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> ;',
  '  dct:modified "2026-12-30T00:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .',
  '',
].join('\n')

let runtime: SeededXpodRuntime

async function shot(page: Page, name: string) {
  if (!SHOT_DIR) return
  mkdirSync(SHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) })
}

async function registerRepository(page: Page) {
  const status = await page.evaluate(async (body) => {
    const w = window as any
    const authFetch = w.__SOLID_DB__.getDialect().getAuthenticatedFetch()
    const base = String(w.__SOLID_DB_POD_URL__).replace(/\/?$/, '/')
    const response = await authFetch(`${base}.data/repositories/demo-repo.ttl`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/turtle' },
      body,
    })
    return response.status
  }, REPOSITORY_TURTLE)
  expect(status).toBeLessThan(300)
}

test.beforeAll(async () => {
  runtime = await startSeededXpodRuntime()
})

test.afterAll(async () => {
  await runtime?.stop?.()
})

for (const viewport of [{ name: 'mobile', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 800 }]) {
  test(`opens 授权 from 设置 at ${viewport.width}px and returns`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await loginToSeededXpod(page, runtime)
    await expectSecretaryInitialized(page)
    await registerRepository(page)
    const mobile = viewport.name === 'mobile'
    await shot(page, `${viewport.name}-1-home`)

    if (mobile) {
      await page.getByRole('button', { name: '更多功能与设备' }).click()
      await page.getByRole('menuitem', { name: '设置' }).click()
    } else {
      await page.getByRole('button', { name: /设置与更多/ }).click()
      await page.getByRole('menuitem', { name: '设置' }).click()
    }
    const nav = page.getByRole('navigation', { name: '设置分类' })
    await expect(nav.getByRole('button', { name: '授权' })).toBeVisible({ timeout: 20_000 })
    await shot(page, `${viewport.name}-2-settings`)

    await nav.getByRole('button', { name: '授权' }).click()
    const repositories = page.getByRole('region', { name: '电脑上的仓库' })
    await expect(repositories).toBeVisible({ timeout: 20_000 })
    const repository = repositories.getByRole('group', { name: 'demo-repo' })
    await expect(repository).toBeVisible({ timeout: 30_000 })
    await shot(page, `${viewport.name}-3-grants`)

    const read = repository.getByRole('switch', { name: '读取 demo-repo' })
    await expect(read).not.toBeChecked()
    await read.click()
    await expect(read).toBeChecked({ timeout: 20_000 })
    await shot(page, `${viewport.name}-4-read-on`)
    // Leave the shared seeded pod as found: the two viewports run against one pod.
    await read.click()
    await expect(read).not.toBeChecked({ timeout: 20_000 })

    if (mobile) {
      await page.getByRole('button', { name: '设置', exact: true }).click()
      await expect(nav.getByRole('button', { name: '授权' })).toBeVisible()
    } else {
      await nav.getByRole('button', { name: '通用' }).click()
      await expect(page.getByRole('radiogroup', { name: '外观' })).toBeVisible()
    }
    await shot(page, `${viewport.name}-5-back`)
  })
}
