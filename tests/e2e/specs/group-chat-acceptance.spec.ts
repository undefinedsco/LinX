import { randomInt } from 'node:crypto'
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type Response as PlaywrightResponse,
} from '@playwright/test'
import {
  loginToSeededXpod,
  waitForSolidDbReady,
  type ProviderAccount,
} from '../helpers/seeded-auth-flow'
import {
  startSeededXpodRuntime,
  type SeededXpodRuntime,
} from '../helpers/seeded-xpod-runtime'
import { expectSecretaryInitialized } from '../helpers/secretary-bootstrap'
import { fillCustomLoginProvider, getLoginDialog } from '../helpers/login-ui'

/**
 * Track L: Real two-user group chat & Option B invite-link end-to-end acceptance.
 *
 * Runs against an ephemeral local `xpod` (seeded Alice + real second-account Bob
 * created via CSS `.account` registration on the same `xpod` instance) and the
 * real LinX web app, with zero mocks and separate Playwright BrowserContexts.
 *
 * Requires an xpod runtime exposing `/api/matrix/rooms/:roomId/invites` and
 * `/api/matrix/invites/:token` (set `LINX_XPOD_ROOT` when the bundled
 * `@undefineds.co/xpod` package predates Matrix invite routes).
 */
test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test.describe.configure({ mode: 'serial', retries: 0 })

const runId = `grp-e2e-${Date.now().toString(36)}`
const groupName = `群聊验收 ${runId}`
const aliceMessage = `${runId} M1 Alice：这条消息应该实时送达 Bob 并持久化。`
const bobReply = `${runId} M2 Bob：已收到 M1，回复验证双向持久化。`
const EXPECTED_COMPOSER_PLACEHOLDER = '随时提问，@ 可提及，/ 可执行操作'

const MATRIX_SEND_PATH = /\/_matrix\/client\/v3\/rooms\/[^/]+\/send\/m\.room\.message\/[^/]+$/

function isCurrentMessageSend(response: PlaywrightResponse, body: string): boolean {
  const request = response.request()
  if (request.method() !== 'PUT') return false
  try {
    if (!MATRIX_SEND_PATH.test(new URL(request.url()).pathname)) return false
    const { postDataJSON } = request
    const payload = postDataJSON.call(request) as { body?: unknown } | null
    return Boolean(payload && typeof payload === 'object' && payload.body === body)
  } catch {
    return false
  }
}

function registerSendAck(page: Page, body: string): Promise<PlaywrightResponse | null> {
  return page
    .waitForResponse((response) => isCurrentMessageSend(response, body), { timeout: 60_000 })
    .catch(() => null)
}

async function requireSendAck(response: PlaywrightResponse | null): Promise<void> {
  if (!response) {
    throw new Error('group-chat-acceptance: no Matrix room send response observed')
  }
  const status = response.status()
  let payload: { event_id?: unknown; errcode?: unknown } = {}
  try {
    payload = await response.json() as { event_id?: unknown; errcode?: unknown }
  } catch {
    // Report only status & presence flags.
  }
  const eventId = typeof payload.event_id === 'string' ? payload.event_id : ''
  if (status !== 200 || !eventId) {
    const errcode = typeof payload.errcode === 'string' ? payload.errcode : 'none'
    throw new Error(`group-chat-acceptance: Matrix send failed (status ${status}, errcode ${errcode}, event_id=${Boolean(eventId)})`)
  }
}

function chatRow(page: Page, name: string) {
  return page.getByRole('listbox', { name: '聊天' }).getByRole('option').filter({ hasText: name })
}

async function completeNativeMatrixGrantIfShown(page: Page, baseUrl: string): Promise<void> {
  const panel = page.getByRole('group', { name: '群聊授权', exact: true })
  if (!await panel.isVisible().catch(() => false)) return

  let native: Page | undefined
  try {
    const [accountPage] = await Promise.all([
      page.context().waitForEvent('page'),
      panel.getByRole('button', { name: '打开账号页', exact: true }).click(),
    ])
    native = accountPage
    const origin = new URL(baseUrl).origin
    await native.waitForURL((url) => url.origin === origin, { timeout: 30_000 })
    await native.getByRole('button', { name: /^(新建凭据|New Credential)$/ }).click()
    await native.locator('#account-credential-name').fill(`LinX E2E ${runId}`)
    const [response] = await Promise.all([
      native.waitForResponse((result) => result.request().method() === 'POST'
        && new URL(result.url()).origin === origin
        && new URL(result.url()).pathname.includes('/client-credentials/')),
      native.locator('form').filter({ has: native.locator('#account-credential-name') })
        .getByRole('button', { name: /^(创建|Create)$/ }).click(),
    ])
    const credential = await response.json() as { id?: unknown; secret?: unknown }
    if (!response.ok() || typeof credential.id !== 'string' || typeof credential.secret !== 'string') {
      throw new Error('native credential creation failed')
    }
    await panel.getByRole('button', { name: '改用 ID / Secret', exact: true }).click()
    await panel.getByLabel('Client ID', { exact: true }).fill(credential.id)
    await panel.getByLabel('Client Secret', { exact: true }).fill(credential.secret)
    await panel.getByRole('button', { name: '使用这个凭据', exact: true }).click()
  } catch {
    throw new Error('group-chat-acceptance: native Pod-interface authorization failed (credentials suppressed)')
  } finally {
    await native?.close().catch(() => undefined)
  }
}

/**
 * Registers a real second Solid account (Bob) on the same local xpod runtime
 * via the provider's `.account` API and creates his Pod, then verifies login.
 * Keeping password handling strictly in memory with zero logging.
 */
async function provisionSecondAccountViaAccountApi(runtime: SeededXpodRuntime): Promise<ProviderAccount> {
  const suffix = `${Date.now()}${randomInt(10_000)}`.slice(-8)
  const podName = `bob${suffix}`
  const email = `bob-${suffix}@example.com`
  const password = `BobE2e!${suffix}aA`
  const base = runtime.baseUrl.replace(/\/?$/, '/')

  // 1. Discover account creation controls from CSS `.account/`.
  const initRes = await fetch(new URL('.account/', base), {
    headers: { Accept: 'application/json' },
  })
  if (!initRes.ok) {
    throw new Error(`Bob account root discovery failed: HTTP ${initRes.status}`)
  }
  const initJson = await initRes.json() as {
    controls?: {
      account?: { create?: string }
      password?: { create?: string; register?: string }
    }
  }

  let token: string | undefined
  if (initJson.controls?.password?.register) {
    const regRes = await fetch(initJson.controls.password.register, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, confirmPassword: password, name: podName }),
    })
    if (!regRes.ok) {
      throw new Error(`Bob account registration failed: HTTP ${regRes.status}`)
    }
    const regPayload = await regRes.json() as { authorization?: string }
    token = regPayload.authorization
  } else {
    const createAccountUrl = initJson.controls?.account?.create ?? new URL('.account/account/', base).href
    const createRes = await fetch(createAccountUrl, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    if (!createRes.ok) {
      throw new Error(`Bob empty account creation failed: HTTP ${createRes.status}`)
    }
    const createPayload = await createRes.json() as { authorization?: string }
    token = createPayload.authorization
    if (!token) {
      throw new Error('Bob account creation did not return an authorization token')
    }
    const controlsRes = await fetch(new URL('.account/', base), {
      headers: { Accept: 'application/json', Authorization: `CSS-Account-Token ${token}` },
    })
    const controlsJson = await controlsRes.json().catch(() => ({})) as {
      controls?: { password?: { create?: string } }
    }
    const passwordCreateUrl = controlsJson.controls?.password?.create
      ?? new URL('.account/login/password/create/', base).href
    const pwRes = await fetch(passwordCreateUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `CSS-Account-Token ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password, confirmPassword: password }),
    })
    if (!pwRes.ok) {
      throw new Error(`Bob password login creation failed: HTTP ${pwRes.status}`)
    }
  }
  if (!token) {
    const loginRes = await fetch(new URL('.account/login/password/', base), {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    if (!loginRes.ok) {
      throw new Error(`Bob account login after register failed: HTTP ${loginRes.status}`)
    }
    token = ((await loginRes.json()) as { authorization?: string }).authorization
  }
  if (!token) {
    throw new Error('Bob account API did not return an authorization token')
  }

  // 2. Discover pod endpoint and create Bob's Pod.
  const accountRes = await fetch(new URL('.account/', base), {
    headers: { Accept: 'application/json', Authorization: `CSS-Account-Token ${token}` },
  })
  if (!accountRes.ok) {
    throw new Error(`Bob account discovery failed: HTTP ${accountRes.status}`)
  }
  const accountJson = await accountRes.json() as {
    controls?: { account?: { pod?: string } }
    pods?: Record<string, string>
  }
  const podEndpoint = accountJson.controls?.account?.pod ?? new URL('.account/account/pod/', base).href
  const podRes = await fetch(podEndpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `CSS-Account-Token ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name: podName }),
  })
  if (!podRes.ok && podRes.status !== 409) {
    throw new Error(`Bob pod creation failed: HTTP ${podRes.status}`)
  }

  return {
    baseUrl: runtime.baseUrl,
    email,
    password,
    podName,
  }
}

async function signInOnProviderAndAuthorize(page: Page, who: ProviderAccount): Promise<void> {
  const signInGate = page.getByRole('button', { name: /Go to Sign in/i })
  if (await signInGate.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await signInGate.click()
  }

  const emailInput = page.getByPlaceholder(/Email(?: address)?/i).or(page.getByLabel(/^(邮箱|Email)$/i)).first()
  const passwordInput = page.getByPlaceholder(/^Password$/i).or(page.getByLabel(/^(密码|Password)$/i)).first()
  await emailInput.waitFor({ state: 'visible', timeout: 20_000 })
  await emailInput.fill(who.email)
  await passwordInput.fill(who.password)
  await page.getByRole('button', { name: /^(Sign in|登录)$/i }).first().click()

  const providerOrigin = new URL(who.baseUrl).origin
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (new URL(page.url()).origin !== providerOrigin) return
    const authorizeButton = page.getByRole('button', { name: /^(Authorize|允许访问|允许)$/i }).first()
    if (await authorizeButton.isVisible({ timeout: 500 }).catch(() => false)) {
      if (new URL(page.url()).pathname.includes('/oidc/consent')) {
        await expect(authorizeButton).toBeEnabled({ timeout: 20_000 })
        await authorizeButton.click({ timeout: 5_000 }).catch(() => undefined)
        const left = await page.waitForURL((url) => url.origin !== providerOrigin, { timeout: 20_000 })
          .then(() => true, () => false)
        if (left) return
      }
    }
    const continueButton = page.getByRole('button', { name: /^(Continue|继续)$/i }).first()
    if (await continueButton.isVisible({ timeout: 500 }).catch(() => false)) {
      await continueButton.click().catch(() => undefined)
    }
    await page.waitForTimeout(400)
  }
  throw new Error('group-chat-acceptance: timed out completing OIDC consent for Bob')
}

async function sendMessageWithAck(page: Page, body: string): Promise<void> {
  const input = page.getByRole('textbox', { name: '消息' })
  await expect(input).toBeVisible({ timeout: 30_000 })
  await input.fill(body)
  const firstAttempt = registerSendAck(page, body)
  await input.press('Enter')

  const reauthorize = page.getByRole('button', { name: '授权并继续', exact: true })
  const needsAuth = await reauthorize.waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false)
  if (needsAuth) {
    await reauthorize.click()
    await page.getByRole('group', { name: '群聊授权', exact: true })
      .waitFor({ state: 'visible', timeout: 8_000 }).catch(() => undefined)
    await expect(reauthorize).toHaveCount(0, { timeout: 30_000 })
    await input.fill(body)
    const resendAck = registerSendAck(page, body)
    await input.press('Enter')
    await requireSendAck(await resendAck)
    void firstAttempt
  } else {
    await requireSendAck(await firstAttempt)
  }
  await expect(page.locator('[data-role="user"]').filter({ hasText: body })).toBeVisible({ timeout: 60_000 })
}

async function ensureInviteDialogOpen(page: Page): Promise<void> {
  const toggleInfo = page.getByRole('button', { name: /展开聊天信息/ })
  if (await toggleInfo.isVisible({ timeout: 3_000 }).catch(() => false)) {
    await toggleInfo.click()
  }
  const inviteRow = page.getByRole('button', { name: /邀请链接/ })
  await expect(inviteRow).toBeVisible({ timeout: 15_000 })
  await inviteRow.click()
  await expect(page.getByRole('dialog').filter({ hasText: '群聊邀请链接' })).toBeVisible({ timeout: 10_000 })
}

async function fetchPublicPreview(issuerOrigin: string, token: string): Promise<{
  status: number
  body: Record<string, unknown> | null
}> {
  const res = await fetch(`${issuerOrigin}/api/matrix/invites/${encodeURIComponent(token)}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  })
  const body = await res.json().catch(() => null) as Record<string, unknown> | null
  return { status: res.status, body }
}

function extractTokenFromInviteUrl(inviteUrl: string): string {
  const parsed = new URL(inviteUrl)
  const match = parsed.pathname.match(/^\/invite\/([^/]+)$/)
  if (!match) throw new Error(`unexpected invite URL path: ${parsed.pathname}`)
  return decodeURIComponent(match[1])
}

async function openChatAndExpectGroup(page: Page): Promise<void> {
  await expect(page.getByTestId('chat-list-header')).toBeVisible({ timeout: 30_000 })
  await expect(chatRow(page, groupName)).toBeVisible({ timeout: 30_000 })
}

test.describe('Track L: Group chat & Option B invite-link acceptance (real local xpod)', () => {
  let runtime: SeededXpodRuntime
  let bobAccount: ProviderAccount

  test.beforeAll(async ({}, testInfo) => {
    testInfo.setTimeout(180_000)
    runtime = await startSeededXpodRuntime()
    // Fail fast with a clear message if the xpod binary lacks Matrix invite routes.
    const probe = await fetch(new URL('/api/matrix/invites/probe-nonexistent-token', runtime.baseUrl))
    const probeBody = await probe.text().catch(() => '')
    if (probe.status === 404 && !probeBody.includes('M_NOT_FOUND')) {
      throw new Error(
        `xpod runtime at ${runtime.baseUrl} does not appear to expose /api/matrix/invites/* `
        + '(set LINX_XPOD_ROOT to an xpod build containing MatrixInviteHandler).',
      )
    }
    bobAccount = await provisionSecondAccountViaAccountApi(runtime)
  })

  test.afterAll(async () => {
    await runtime?.stop()
  })

  test('executes all 8 group-chat & invite acceptance stages with Alice and Bob', async ({ browser }: { browser: Browser }) => {
    test.setTimeout(300_000)

    const aliceContext: BrowserContext = await browser.newContext()
    const bobContext: BrowserContext = await browser.newContext()
    const guestContext: BrowserContext = await browser.newContext()

    try {
      // ── Stage 1: Group creation ─────────────────────────────────────────────
      const alice = await aliceContext.newPage()
      await loginToSeededXpod(alice, runtime)
      await expectSecretaryInitialized(alice, 60_000)

      await alice.getByRole('button', { name: '新建聊天' }).click()
      await alice.getByRole('menuitem', { name: '发起群聊' }).click()
      const createDialog = alice.getByRole('dialog').filter({ hasText: '创建群组' })
      await expect(createDialog).toBeVisible({ timeout: 10_000 })
      await createDialog.getByPlaceholder('输入群组名称').fill(groupName)
      await createDialog.getByRole('button', { name: '创建群组' }).click()

      const authorizeAndCreate = createDialog.getByRole('button', { name: '授权并创建' })
      if (await authorizeAndCreate.isVisible({ timeout: 5_000 }).catch(() => false)) {
        await authorizeAndCreate.click()
      }
      await alice.getByRole('group', { name: '群聊授权', exact: true })
        .waitFor({ state: 'visible', timeout: 8_000 }).catch(() => undefined)
      await completeNativeMatrixGrantIfShown(alice, runtime.baseUrl)

      // Must NOT hang on "创建中...".
      await expect(createDialog).toHaveCount(0, { timeout: 60_000 })
      await expect(chatRow(alice, groupName)).toBeVisible({ timeout: 30_000 })
      await chatRow(alice, groupName).click()
      await expect(alice.getByRole('textbox', { name: '消息' })).toBeVisible({ timeout: 30_000 })

      // ── Stage 2: Chat list stability (reload + tab switch) ──────────────────
      await alice.reload({ waitUntil: 'domcontentloaded' })
      await waitForSolidDbReady(alice, 60_000)
      await openChatAndExpectGroup(alice)

      await alice.getByRole('button', { name: '文件', exact: true }).click()
      await expect(alice).toHaveURL(/\/files/, { timeout: 15_000 })
      await alice.getByRole('button', { name: '聊天', exact: true }).click()
      await expect(alice).toHaveURL(/\/chat/, { timeout: 15_000 })
      for (let sample = 0; sample < 4; sample += 1) {
        await expect(chatRow(alice, groupName)).toBeVisible({ timeout: 10_000 })
        await alice.waitForTimeout(400)
      }

      // ── Stage 3: Invite link creation ───────────────────────────────────────
      await chatRow(alice, groupName).click()
      await ensureInviteDialogOpen(alice)
      const inviteDialog = alice.getByRole('dialog').filter({ hasText: '群聊邀请链接' })
      // If page reload cleared in-memory Matrix credential, authorize once.
      const authBtn = inviteDialog.getByRole('button', { name: '立即授权' })
      if (await authBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await authBtn.click()
        await expect(authBtn).toHaveCount(0, { timeout: 20_000 })
      }
      await inviteDialog.getByRole('button', { name: '生成邀请链接' }).click()
      const inviteUrlInput = inviteDialog.getByLabel('邀请链接地址')
      await expect(inviteUrlInput).toBeVisible({ timeout: 20_000 })
      const inviteUrl = await inviteUrlInput.inputValue()
      const token = extractTokenFromInviteUrl(inviteUrl)
      const issuerOrigin = new URL(runtime.baseUrl).origin

      // Verify compact badges rendered on the active invite row.
      const firstRow = inviteDialog.locator('[data-testid^="invite-row-"]').first()
      await expect(firstRow).toBeVisible({ timeout: 10_000 })
      await expect(firstRow.getByLabel('免审批直入')).toBeVisible()
      await expect(firstRow.getByLabel('允许携带 AI 助手')).toBeVisible()
      await expect(firstRow).toContainText(/(7天|永久有效)/)

      // ── Stage 4: Owner self-visit guard (memberCount must NOT inflate) ──────
      const initialPreview = await fetchPublicPreview(issuerOrigin, token)
      expect(initialPreview.status).toBe(200)
      const initialMemberCount = Number(initialPreview.body?.memberCount ?? 0)
      expect(initialMemberCount).toBe(1)

      const ownerCheckPage = await aliceContext.newPage()
      const previewResponses: Array<{ status: number; url: string }> = []
      const navTrace: string[] = []
      ownerCheckPage.on('framenavigated', (frame) => {
        if (frame === ownerCheckPage.mainFrame()) {
          navTrace.push(frame.url())
        }
      })
      ownerCheckPage.on('response', (res) => {
        if (res.url().includes('/api/matrix/invites/')) {
          previewResponses.push({ status: res.status(), url: res.url() })
        }
      })
      await ownerCheckPage.goto(inviteUrl, { waitUntil: 'domcontentloaded' })
      try {
        await expect(ownerCheckPage.getByText('1 位成员')).toBeVisible({ timeout: 15_000 })
      } catch (err) {
        const bodyText = await ownerCheckPage.locator('body').innerText().catch(() => '[unreadable]')
        throw new Error(
          `Stage 4 failed inviteUrl=${inviteUrl} url=${ownerCheckPage.url()} navTrace=${JSON.stringify(navTrace)} previewResponses=${JSON.stringify(previewResponses)} body=${bodyText.slice(0, 400)}`,
          { cause: err },
        )
      }
      await ownerCheckPage.close()

      const afterSelfVisitPreview = await fetchPublicPreview(issuerOrigin, token)
      expect(afterSelfVisitPreview.status).toBe(200)
      expect(Number(afterSelfVisitPreview.body?.memberCount ?? 0)).toBe(initialMemberCount)

      // ── Stage 5: Bob joins via /invite/:token (bringSuperAgent: false) ──────
      const bob = await bobContext.newPage()
      let observedRedeemStatus: number | null = null
      let observedRedeemBody: { status?: unknown } | null = null
      let observedBringSuperAgent: unknown = undefined

      bob.on('response', async (response) => {
        if (response.request().method() !== 'POST') return
        if (!new URL(response.url()).pathname.endsWith(`/api/matrix/invites/${encodeURIComponent(token)}/redeem`)) return
        observedRedeemStatus = response.status()
        try {
          const { postDataJSON } = response.request()
          const reqPayload = postDataJSON.call(response.request()) as Record<string, unknown> | null
          if (reqPayload && 'bringSuperAgent' in reqPayload) {
            observedBringSuperAgent = reqPayload.bringSuperAgent
          }
        } catch {
          // Ignore malformed request body.
        }
        observedRedeemBody = await response.json().catch(() => null) as { status?: unknown } | null
      })

      await bob.goto(inviteUrl, { waitUntil: 'domcontentloaded' })
      await expect(bob.getByRole('heading', { name: groupName })).toBeVisible({ timeout: 20_000 })
      await expect(bob.getByText('1 位成员')).toBeVisible({ timeout: 10_000 })
      await expect(bob.getByRole('link', { name: '没有账号？创建账号并直接进群' })).toBeVisible()
      await expect(bob.getByRole('button', { name: '已有账号，登录并加入' })).toBeVisible()

      // Sign in as Bob via real OIDC (first open LinX login if needed? Click invite login button).
      const loginJoinButton = bob.getByRole('button', { name: '已有账号，登录并加入' })
      await loginJoinButton.click()
      const providerOrigin = new URL(runtime.baseUrl).origin
      await bob.waitForURL((url) => url.origin === providerOrigin, { timeout: 30_000 })
      await signInOnProviderAndAuthorize(bob, bobAccount)
      await bob.waitForURL((url) => url.origin !== providerOrigin, { timeout: 30_000 })

      // Bob may either auto-redeem (via pendingAutoJoinToken) or click 立即加入群聊.
      await expect.poll(async () => {
        if (observedRedeemStatus !== null) return 'redeemed'
        const joinBtn = bob.getByRole('button', { name: '立即加入群聊' })
        if (await joinBtn.isVisible().catch(() => false)) {
          // Ensure AI assistant checkbox stays unchecked (bringSuperAgent: false).
          const checkbox = bob.getByRole('checkbox')
          if (await checkbox.isVisible().catch(() => false) && await checkbox.isChecked().catch(() => false)) {
            await checkbox.uncheck()
          }
          if (await joinBtn.isEnabled().catch(() => false)) {
            await joinBtn.click()
          }
        }
        return observedRedeemStatus !== null ? 'redeemed' : 'waiting'
      }, { timeout: 60_000, intervals: [500, 1000] }).toBe('redeemed')

      expect(observedRedeemStatus, 'invite redeem must NOT return 400 or fail').toBe(200)
      expect(observedBringSuperAgent, 'bringSuperAgent must be omitted when unchecked, never boolean false').toBeUndefined()
      expect(observedRedeemBody?.status, 'auto_grant invite redeem should return joined (not pending_acl)').toBe('joined')

      // Bob lands directly in the group conversation.
      await expect(bob).toHaveURL(/\/chat/, { timeout: 30_000 })
      await expect(bob.getByRole('textbox', { name: '消息' })).toBeVisible({ timeout: 30_000 })

      // ── Stage 6: Bidirectional messaging + persistence ──────────────────────
      // Close Alice's invite dialog so she can send M1.
      await inviteDialog.getByRole('button', { name: 'Close' }).click()
      await expect(inviteDialog).toHaveCount(0, { timeout: 10_000 })
      await sendMessageWithAck(alice, aliceMessage)
      // Raw Matrix state events (m.room.create / m.room.member / m.room.name) must never render in Alice's timeline.
      const aliceBodyBeforeReply = await alice.locator('[data-testid="conversation-surface-host"]').innerText()
      expect(aliceBodyBeforeReply).not.toContain('"room_version"')
      expect(aliceBodyBeforeReply).not.toContain('"membership"')

      await expect(bob.locator('[data-role="user"]').filter({ hasText: aliceMessage })).toBeVisible({ timeout: 60_000 })
      await bob.reload({ waitUntil: 'domcontentloaded' })
      await waitForSolidDbReady(bob, 60_000)
      await openChatAndExpectGroup(bob)
      await chatRow(bob, groupName).click()
      await expect(bob.locator('[data-role="user"]').filter({ hasText: aliceMessage })).toBeVisible({ timeout: 60_000 })

      await sendMessageWithAck(bob, bobReply)
      await expect(alice.locator('[data-role="user"]').filter({ hasText: bobReply })).toBeVisible({ timeout: 60_000 })
      await alice.reload({ waitUntil: 'domcontentloaded' })
      await waitForSolidDbReady(alice, 60_000)
      await openChatAndExpectGroup(alice)
      await chatRow(alice, groupName).click()
      await expect(alice.locator('[data-role="user"]').filter({ hasText: bobReply })).toBeVisible({ timeout: 60_000 })
      const aliceBodyAfterReload = await alice.locator('[data-testid="conversation-surface-host"]').innerText()
      expect(aliceBodyAfterReload).not.toContain('"room_version"')
      expect(aliceBodyAfterReload).not.toContain('"membership"')

      // ── Stage 7: Invite revoke ──────────────────────────────────────────────
      await ensureInviteDialogOpen(alice)
      const revokeDialog = alice.getByRole('dialog').filter({ hasText: '群聊邀请链接' })
      const revokeAuthBtn = revokeDialog.getByRole('button', { name: '立即授权' })
      if (await revokeAuthBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await revokeAuthBtn.click()
        await expect(revokeAuthBtn).toHaveCount(0, { timeout: 20_000 })
      }
      const revokeBtn = revokeDialog.getByRole('button', { name: '撤销邀请' }).first()
      await expect(revokeBtn).toBeVisible({ timeout: 15_000 })
      await revokeBtn.click()
      await expect(alice.getByText('暂无有效邀请链接')).toBeVisible({ timeout: 15_000 })

      const guest = await guestContext.newPage()
      await guest.goto(inviteUrl, { waitUntil: 'domcontentloaded' })
      await expect(
        guest.getByText(/(已撤销|找不到该邀请链接|不可用)/).first(),
      ).toBeVisible({ timeout: 15_000 })

      // ── Stage 8: Mobile 390x844 layout check ────────────────────────────────
      await alice.getByRole('dialog').filter({ hasText: '群聊邀请链接' })
        .getByRole('button', { name: 'Close' }).click()
      await expect(alice.getByRole('dialog').filter({ hasText: '群聊邀请链接' })).toHaveCount(0, { timeout: 10_000 })
      await alice.setViewportSize({ width: 390, height: 844 })
      await alice.waitForTimeout(300)
      await expect(alice.getByRole('textbox', { name: '消息' })).toHaveAttribute('placeholder', EXPECTED_COMPOSER_PLACEHOLDER)
      await expect(alice.locator('[data-role="user"]').filter({ hasText: bobReply })).toBeVisible({ timeout: 15_000 })
      const overflow = await alice.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }))
      expect(overflow.scrollWidth, `mobile horizontal overflow: ${overflow.scrollWidth} > ${overflow.clientWidth}`)
        .toBeLessThanOrEqual(overflow.clientWidth + 1)
    } finally {
      await Promise.allSettled([
        aliceContext.close(),
        bobContext.close(),
        guestContext.close(),
      ])
    }
  })
})
