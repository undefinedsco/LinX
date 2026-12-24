import { expect, test } from '@playwright/test'
import { fillCustomLoginProvider, getLoginDialog } from '../helpers/login-ui'
import { PRODUCTION_ORIGIN, PRODUCTION_ORIGIN_ARGS, serveAtProductionOrigin } from '../helpers/production-origin'
import { expectSecretaryVisible } from '../helpers/secretary-bootstrap'
import { authorizeSeededRuntime, signInToSeededRuntime, waitForSolidDbReady, type ProviderAccount } from '../helpers/seeded-auth-flow'

// A standalone xpod recent enough to know LinX as a first-party client; see standalone_e2e in candidate.yml.
const baseUrl = process.env.LINX_E2E_CLOUD_IDENTITY_URL?.trim().replace(/\/?$/, '/') ?? ''
const account: ProviderAccount = {
  email: process.env.LINX_E2E_ACCOUNT_EMAIL?.trim() ?? '',
  password: process.env.LINX_E2E_ACCOUNT_PASSWORD ?? '',
  podName: process.env.LINX_E2E_ACCOUNT_POD?.trim() || 'acceptance',
  baseUrl,
}
let origin: { stop: () => Promise<void> } | null = null

test.use({
  baseURL: PRODUCTION_ORIGIN,
  ignoreHTTPSErrors: true,
  launchOptions: { args: PRODUCTION_ORIGIN_ARGS },
  // Login carries credentials; do not retain browser traces.
  trace: 'off', screenshot: 'off', video: 'off',
})
test.setTimeout(240_000)
test.skip(!baseUrl || !account.email || !account.password || process.env.LINX_E2E_LOGIN_VIA !== 'custom',
  'needs the standalone xpod and its account')

test.beforeAll(async ({}, testInfo) => {
  origin = await serveAtProductionOrigin(String(testInfo.project.use.baseURL))
})

test.afterAll(async () => {
  await origin?.stop()
})

/**
 * Closing a phone browser drops the provider's session cookie unless the user asked to be
 * remembered, so a reopened LinX has to renew with the refresh token it stored itself.
 */
test('stays signed in when reopened without the provider cookie', async ({ page, context }) => {
  const providerOrigin = new URL(baseUrl).origin
  await page.goto('/')
  await fillCustomLoginProvider(page, baseUrl)
  await getLoginDialog(page).getByRole('button', { name: '继续' }).click()
  await page.waitForURL((url) => url.origin === providerOrigin, { timeout: 60_000 })
  await signInToSeededRuntime(page, account)
  await authorizeSeededRuntime(page, account)
  await expectSecretaryVisible(page, 90_000)

  await context.clearCookies()
  const leftForProvider: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (request.isNavigationRequest() && url.origin === providerOrigin) leftForProvider.push(url.pathname)
  })
  await page.reload()
  await expectSecretaryVisible(page, 60_000)
  await waitForSolidDbReady(page)
  const written = await page.evaluate(async () => {
    const w = window as any
    const url = `${String(w.__SOLID_DB_POD_URL__).replace(/\/?$/, '/')}reopened.md`
    const authFetch = w.__SOLID_DB__.getDialect().getAuthenticatedFetch()
    const { ok } = await authFetch(url, { method: 'PUT', headers: { 'Content-Type': 'text/markdown' }, body: 'reopened' })
    await authFetch(url, { method: 'DELETE' })
    return ok
  })
  expect(written, 'the renewed session must be able to write to the Pod').toBe(true)
  expect(leftForProvider, 'reopening must not go through the provider').toEqual([])
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }))
  expect(stored, 'the refresh token must not be readable from localStorage').not.toContain('refreshToken')

  await page.getByRole('button', { name: /设置与更多/ }).click()
  await page.getByRole('menuitem', { name: '退出登录' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '退出登录' }).click()
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name)),
    { message: 'signing out must delete the stored sign-in' }).not.toContain('linx-solid-refresh')
})
