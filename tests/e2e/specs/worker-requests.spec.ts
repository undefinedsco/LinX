import { expect, test, type Page } from '@playwright/test'
import { startSeededXpodRuntime, type SeededXpodRuntime } from '../helpers/seeded-xpod-runtime'
import { loginToSeededXpod } from '../helpers/seeded-auth-flow'
import { expectSecretaryInitialized } from '../helpers/secretary-bootstrap'

/**
 * What a worker on the person's computer stopped to ask, on a phone: the page
 * reads what the computer wrote and writes only what the computer acts on. The
 * computer's half is covered by xpod `WorkerAssistantDecision.integration.test.ts`.
 */
test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

let runtime: SeededXpodRuntime

test.beforeAll(async () => {
  runtime = await startSeededXpodRuntime()
})

test.afterAll(async () => {
  await runtime?.stop?.()
})

const DAY = '2026/12/30'

/** Puts one request in the Pod the way the computer leaves it. */
async function writeRequest(page: Page, key: string, state: Record<string, unknown>, decided = false) {
  const status = await page.evaluate(async ({ key, day, context, decided }) => {
    const w = window as any
    const base = String(w.__SOLID_DB_POD_URL__).replace(/\/?$/, '/')
    const owner = `${base}profile/card#me`
    const now = new Date().toISOString()
    const date = (value: string) => `"${value}"^^<http://www.w3.org/2001/XMLSchema#dateTime>`
    const body = [
      '@prefix udfs: <https://undefineds.co/ns#> .',
      '@prefix odrl: <http://www.w3.org/ns/odrl/2/> .',
      '@prefix dct: <http://purl.org/dc/terms/> .',
      `<#${key}> a udfs:ApprovalRequest ;`,
      `  udfs:session <${base}.data/sessions/s.ttl> ; udfs:toolCallId "${key}" ; udfs:toolName "request_approval" ;`,
      `  odrl:target <${base}.data/run.ttl> ; odrl:action <urn:xpod:acp:permission:execute> ; udfs:risk "high" ;`,
      `  udfs:status "${decided ? 'approved' : 'pending'}" ; udfs:assignedTo <${owner}> ; dct:created ${date(now)} ;`,
      decided ? `  udfs:decisionBy <${base}agents/__secretary__/> ; udfs:decisionRole "secretary" ; udfs:resolvedAt ${date(now)} ;` : '',
      `  udfs:context ${JSON.stringify(context)} .`,
    ].join('\n')
    const response = await w.__SOLID_DB__.getDialect().getAuthenticatedFetch()(`${base}.data/approvals/${day}/${key}.ttl`, {
      method: 'PUT', headers: { 'Content-Type': 'text/turtle' }, body,
    })
    return response.status
  }, {
    key, day: DAY, decided,
    context: JSON.stringify({ text: 'x', assistantDecision: {
      v: 1, why: '不装的话，测试跑不起来。', action: '只写进这份副本。', kind: 'install', kindLabel: '装依赖',
      lean: 'approved', confidence: 'low', reason: '测试需要它。', ...state,
    } }),
  })
  expect(status).toBeLessThan(300)
}

/** What the request was decided on, kept next to it by the computer. */
async function writeMaterial(page: Page, key: string) {
  const status = await page.evaluate(async ({ key, day }) => {
    const w = window as any
    const base = String(w.__SOLID_DB_POD_URL__).replace(/\/?$/, '/')
    const put = (path: string, type: string, body: string) => w.__SOLID_DB__.getDialect().getAuthenticatedFetch()(base + path, {
      method: 'PUT', headers: { 'Content-Type': type }, body,
    })
    const source = `.data/evidence/${day}/material_${key}.json`
    const body = await put(source, 'application/json', JSON.stringify({
      v: 1, request: { operation: {}, command: { line: 'curl https://docs.example' }, files: [], changes: [] }, claim: '要查接口', scope: {},
    }))
    const row = await put(`.data/evidence/${day}.ttl`, 'text/turtle', [
      '@prefix udfs: <https://undefineds.co/ns#> .',
      '@prefix dct: <http://purl.org/dc/terms/> .',
      `<#material_${key}> a udfs:Evidence ; udfs:evidenceKind "decision_material" ;`,
      `  <http://schema.org/about> <${base}.data/approvals/${day}/${key}.ttl#${key}> ; dct:source <${base}${source}> ;`,
      `  dct:created "${new Date().toISOString()}"^^<http://www.w3.org/2001/XMLSchema#dateTime> .`,
    ].join('\n'))
    return [body.status, row.status]
  }, { key, day: DAY })
  expect(Math.max(...status)).toBeLessThan(300)
}

async function read(page: Page, path: string): Promise<string> {
  return page.evaluate(async (path) => {
    const w = window as any
    const base = String(w.__SOLID_DB_POD_URL__).replace(/\/?$/, '/')
    return (await w.__SOLID_DB__.getDialect().getAuthenticatedFetch()(base + path, { headers: { Accept: 'text/turtle' } })).text()
  }, path)
}

test('answers, hands over and takes back on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await loginToSeededXpod(page, runtime)
  await expectSecretaryInitialized(page)
  await writeRequest(page, 'mine', { phase: 'asking', question: '要装依赖吗？' })
  await writeRequest(page, 'over', { phase: 'asking', question: '要删旧接口吗？' })
  await writeRequest(page, 'done', { phase: 'decided', how: 'waited', question: '要看公开文档吗？' }, true)
  await writeMaterial(page, 'done')
  const tab = (name: RegExp) => page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name }).click()
  const searchBox = async () => {
    const box = await page.getByRole('textbox', { name: /搜索/ }).first().boundingBox()
    return box && [box.x, box.y, box.width, box.height].map(Math.round)
  }
  await tab(/文件/)
  await expect(page.getByRole('textbox', { name: /搜索/ }).first()).toBeVisible({ timeout: 30_000 })
  const elsewhere = await searchBox()
  await tab(/收件箱/)

  await expect(page.getByRole('option', { name: /要装依赖吗/ })).toBeVisible({ timeout: 60_000 })
  // The same header as every other list: one search box and one ⋯, which also holds the inbox's own entries.
  await expect(page.getByRole('button', { name: '更多操作' })).toHaveCount(0)
  expect((await searchBox())?.slice(1, 2).concat((await searchBox())?.slice(3) ?? []), 'the search box sits where it does in 文件').toEqual([elsewhere?.[1], elsewhere?.[3]])
  await page.getByRole('button', { name: '更多功能与设备' }).click()
  await expect(page.getByRole('menuitem', { name: '刷新收件箱' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('textbox', { name: '搜索收件箱' }).fill('公开文档')
  await expect(page.getByRole('option')).toHaveCount(1)
  await page.getByRole('button', { name: '清除搜索' }).click()

  await page.getByRole('option', { name: /要装依赖吗/ }).click({ timeout: 60_000 })
  await page.getByRole('button', { name: '不同意' }).click()
  await expect(page.getByRole('img', { name: '我定的：不同意' })).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => read(page, `.data/approvals/${DAY}/mine.ttl`), { timeout: 30_000 }).toMatch(/status[^.;]*rejected/)
  // It leaned the other way, so the page asks why, and does not insist.
  await page.getByRole('textbox', { name: '理由' }).fill('先别加依赖')
  await page.getByRole('button', { name: '记下' }).click()
  await expect(page.getByText('你的理由：先别加依赖')).toBeVisible({ timeout: 30_000 })
  expect(await read(page, `.data/approvals/${DAY}/mine.ttl`)).toContain('先别加依赖')
  await page.getByRole('button', { name: '返回收件箱' }).click()

  await page.getByRole('option', { name: /要删旧接口吗/ }).click()
  await page.getByRole('button', { name: '让 LinX 定' }).click()
  // The computer takes the reassignment as "decide it now".
  await expect.poll(() => read(page, `.data/approvals/${DAY}/over.ttl`), { timeout: 30_000 }).toMatch(/assignedTo[^;.]*__secretary__/)
  await page.getByRole('button', { name: '返回收件箱' }).click()

  await page.getByRole('button', { name: '已处理' }).click()
  await page.getByRole('option', { name: /要看公开文档吗/ }).click()
  await expect(page.getByRole('img', { name: 'LinX 定的：同意' })).toBeVisible()
  await page.getByRole('button', { name: '看原始的命令和改动' }).click({ timeout: 30_000 })
  await expect(page.getByText('curl https://docs.example')).toBeVisible()
  await page.getByRole('button', { name: '不该这么定' }).click()
  await expect(page.getByText(/你说不该这么定/)).toBeVisible({ timeout: 30_000 })
  const today = new Date().toISOString().slice(0, 10).replaceAll('-', '/')
  expect(await read(page, `.data/evidence/${today}.ttl`)).toMatch(/overturned/)
  await page.getByRole('button', { name: '以后这类问我' }).click()
  await expect(page.getByRole('button', { name: '交还给 LinX' })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: '返回收件箱' }).click()
  await page.getByRole('button', { name: '把“装依赖”交还给 LinX' }).click()
  await expect(page.getByText('只问你的')).toBeHidden({ timeout: 30_000 })
})

test('has no 授权 page in 设置', async ({ page }) => {
  await loginToSeededXpod(page, runtime)
  await expectSecretaryInitialized(page)
  await page.getByRole('button', { name: /设置与更多/ }).click()
  await page.getByRole('menuitem', { name: '设置' }).click()
  const nav = page.getByRole('navigation', { name: '设置分类' })
  await expect(nav.getByRole('button', { name: '模型连接' })).toBeVisible({ timeout: 20_000 })
  await expect(nav.getByRole('button', { name: '授权' })).toHaveCount(0)
})
