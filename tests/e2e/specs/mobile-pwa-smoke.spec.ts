import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { loginToSeededXpod } from '../helpers/seeded-auth-flow'
import { startSeededXpodRuntime, type SeededXpodRuntime } from '../helpers/seeded-xpod-runtime'

const SCREENSHOT_DIR = process.env.LINX_MOBILE_QA_SCREENSHOT_DIR ?? ''

async function maybeShot(page: import('@playwright/test').Page, filename: string) {
  if (!SCREENSHOT_DIR) return
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, filename), fullPage: false })
}

async function expectNoHorizontalOverflow(page: import('@playwright/test').Page) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(metrics.scrollWidth, `horizontal overflow: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`)
    .toBeLessThanOrEqual(metrics.innerWidth + 1)
}

test.describe.configure({ mode: 'serial' })

test.describe('Mobile PWA & 390x844 end-to-end verification', () => {
  let runtime: SeededXpodRuntime

  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  })

  test.beforeAll(async ({}, testInfo) => {
    testInfo.setTimeout(120_000)
    runtime = await startSeededXpodRuntime()
  })

  test.afterAll(async () => {
    await runtime?.stop()
  })

  test('serves valid PWA manifest, icons, viewport-fit=cover, SW, and /device pre-login return path', async ({ page }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    await page.goto('/device?code=xk92m4p1')

    await expect(page).toHaveTitle('LinX')
    await expect(page.getByRole('heading', { name: '批准新设备接入你的空间' })).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => {
      return page.evaluate(() => window.sessionStorage.getItem('linx-post-login-path'))
    }, { timeout: 15_000 }).toBe('/device?code=XK92-M4P1')

    const meta = await page.evaluate(() => ({
      viewport: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? '',
      manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? '',
      appleIcon: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') ?? '',
    }))

    expect(meta.viewport).toContain('viewport-fit=cover')
    expect(meta.manifest).toContain('manifest.webmanifest')
    expect(meta.appleIcon).toContain('apple-touch-icon.png')

    const manifestRes = await page.request.get('/manifest.webmanifest')
    expect(manifestRes.status()).toBe(200)
    const manifestJson = await manifestRes.json()
    expect(manifestJson.display).toBe('standalone')
    expect(manifestJson.background_color).toBe('#F7F4ED')

    const swRes = await page.request.get('/sw.js')
    expect(swRes.status()).toBe(200)

    await expect.poll(async () => {
      return page.evaluate(async () => {
        if (!('serviceWorker' in navigator)) return -1
        const regs = await navigator.serviceWorker.getRegistrations()
        return regs.length
      })
    }, { timeout: 10_000 }).toBeGreaterThan(0)

    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '01-device-unauthenticated.png')
    expect(pageErrors).toEqual([])
  })

  test('renders mobile 3-tab shell, WeChat 2-level chat list & conversation, ⋯ menu, PWA guide, /device, Files Markdown dispatch, and Inbox on real Pod', async ({ page }) => {
    test.setTimeout(120_000)
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    await loginToSeededXpod(page, runtime)

    // 1. Mobile 4-tab bottom bar on Chat List (Level 1): 对话 / 文件 / 收件箱 / 我
    const nav = page.getByRole('navigation', { name: '主导航' })
    await expect(nav).toBeVisible({ timeout: 20_000 })
    const tabLabels = await nav.getByRole('button').allTextContents()
    expect(tabLabels.map((s) => s.trim())).toEqual(['对话', '文件', '收件箱', '我'])
    await expectNoHorizontalOverflow(page)

    // 2. WeChat 2-level Chat: lands on Chat List -> tap LinX 助手 -> enters full-screen Conversation (bottom 3-tab bar hidden)
    const chatList = page.getByRole('listbox', { name: '聊天' })
    await expect(chatList).toBeVisible({ timeout: 20_000 })
    const assistantRow = chatList.getByText('LinX 助手').first()
    await expect(assistantRow).toBeVisible({ timeout: 20_000 })
    await maybeShot(page, '02-mobile-chat-list.png')

    await assistantRow.click()
    await expect(page.getByRole('button', { name: '返回聊天列表' })).toBeVisible({ timeout: 15_000 })
    await expect(nav).toHaveCount(0)
    await expect(page.getByRole('button', { name: '切换对话' })).toHaveCount(0)
    // Verify current model switcher is reachable inside the mobile WeChat `+` drawer
    await page.getByTestId('conversation-surface').getByRole('button', { name: '更多功能', exact: true }).click()
    const modelButton = page.getByTestId('composer-plus-panel').getByRole('button', { name: /切换模型，当前/ })
    await expect(modelButton).toBeVisible({ timeout: 15_000 })
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '03-mobile-chat-conversation.png')

    await modelButton.click()
    await expect(page.getByRole('dialog', { name: '模型与偏好' })).toBeVisible({ timeout: 10_000 })
    await expect(page.getByLabel('在哪里运行')).toHaveCount(0)
    await page.waitForTimeout(250)
    await maybeShot(page, '03b-mobile-model-switcher.png')
    await page.keyboard.press('Escape')

    // Send a real message in the Composer and verify it renders immediately in the timeline
    const composerInput = page.getByRole('textbox', { name: '消息' })
    await composerInput.fill('你好，请简短回复收到')
    await page.getByRole('button', { name: '发送' }).click()
    await expect(page.getByText('你好，请简短回复收到')).toBeVisible({ timeout: 15_000 })
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '03c-mobile-chat-sent.png')

    // Return to Chat List via `<` back button -> 3-tab bottom bar reappears
    await page.getByRole('button', { name: '返回聊天列表' }).click()
    await expect(chatList).toBeVisible({ timeout: 15_000 })
    await expect(nav).toBeVisible({ timeout: 15_000 })

    // 3. Open ⋯ utility menu -> PWA guide dialog
    await page.getByRole('button', { name: '更多功能与设备' }).click()
    await expect(page.getByRole('menuitem', { name: '设备扫码接入' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: '助手习惯与指令' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: '添加到主屏幕与通知' })).toBeVisible()
    await page.waitForTimeout(250)
    await maybeShot(page, '04-mobile-more-menu.png')

    await page.getByRole('menuitem', { name: '添加到主屏幕与通知' }).click()
    await expect(page.getByRole('heading', { name: '添加到主屏幕与锁屏通知' })).toBeVisible()
    await page.waitForTimeout(250)
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '05-mobile-pwa-guide.png')
    await page.keyboard.press('Escape')

    // 4. Seed a real high-risk approval in the live Pod, open 收件箱, verify Slide-to-Approve on mobile
    await page.evaluate(async () => {
      const db = (window as any).__SOLID_DB__
      const podUrl = (window as any).__SOLID_DB_POD_URL__ as string
      const authFetch = db?.getDialect?.()?.getAuthenticatedFetch?.() as typeof fetch
      const base = podUrl.replace(/\/?$/, '/')
      const now = new Date()
      const yyyy = String(now.getUTCFullYear())
      const mm = String(now.getUTCMonth() + 1).padStart(2, '0')
      const dd = String(now.getUTCDate()).padStart(2, '0')
      const docUrl = `${base}.data/approvals/${yyyy}/${mm}/${dd}.ttl`
      const ttl = [
        '@prefix udfs: <https://undefineds.co/ns#> .',
        '@prefix odrl: <http://www.w3.org/ns/odrl/2/> .',
        '@prefix dcterms: <http://purl.org/dc/terms/> .',
        '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .',
        '',
        `<#mobile-high-risk-demo> a udfs:ApprovalRequest ;`,
        `  udfs:session <${base}sessions/demo> ;`,
        `  udfs:toolCallId "call-mobile-demo-1" ;`,
        `  udfs:toolName "git_push" ;`,
        `  odrl:target <${base}releases/linx-v0.3.54> ;`,
        `  odrl:action odrl:delete ;`,
        `  udfs:risk "high" ;`,
        `  udfs:status "pending" ;`,
        `  udfs:reason "推送并发布移动端新版本" ;`,
        `  dcterms:created "${now.toISOString()}"^^xsd:dateTime .`,
        '',
      ].join('\n')
      const res = await authFetch(docUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/turtle; charset=utf-8' },
        body: ttl,
      })
      if (!res.ok) throw new Error(`PUT high-risk approval failed: ${res.status}`)
      try {
        const { queryClient } = await import('/src/providers/query-provider.tsx')
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['inbox'] }),
          queryClient.invalidateQueries({ queryKey: ['inbox', 'approvals'] }),
        ])
      } catch {
        // production build bundle without /src Vite import
      }
    })

    await page.getByRole('button', { name: /收件箱/ }).click()
    await expect(page.getByRole('group', { name: '收件箱视图' })).toBeVisible({ timeout: 20_000 })
    const approvalCard = page.getByRole('listbox', { name: '收件箱' }).getByRole('option').first()
    await expect(approvalCard).toBeVisible({ timeout: 20_000 })
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '06-mobile-inbox.png')

    await approvalCard.click()
    await expect(page.getByTestId('slide-to-approve')).toBeVisible({ timeout: 15_000 })
    await expect(nav).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '06b-mobile-inbox-high-risk-slide.png')

    // Confirm high-risk approval via keyboard accessibility on SlideToApprove
    await page.getByTestId('slide-to-approve').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('slide-to-approve')).toHaveCount(0, { timeout: 15_000 })
    await page.getByRole('button', { name: '返回收件箱' }).click()
    await expect(nav).toBeVisible({ timeout: 15_000 })

    // 5. Seed a real Markdown file in the live Pod and verify Files + Markdown highlight-to-dispatch
    const seededFileUri = await page.evaluate(async () => {
      const db = (window as any).__SOLID_DB__
      const podUrl = (window as any).__SOLID_DB_POD_URL__ as string
      const authFetch = db?.getDialect?.()?.getAuthenticatedFetch?.() as typeof fetch
      const targetUrl = `${podUrl.replace(/\/?$/, '/')}product-blueprint.md`
      const md = [
        '# 跨项目活蓝图',
        '',
        '## 1. 移动端 PWA 验收',
        '在 390px 手机视口下验证 3-Tab 底栏、右滑审批与划词派活。',
        '',
        '| 设备 | 角色 | 状态 | 说明 |',
        '| --- | --- | --- | --- |',
        '| iPhone / 鸿蒙 | observer | ready | PWA 独立全屏模式与长表格横向滚动测试 |',
        '',
        '```bash',
        'xpod login --device --endpoint https://id.undefineds.co/device/very-long-command-line-for-mobile-overflow-check',
        '```',
        '',
        '## 2. 无头设备配对',
        '支持手机扫码直达 /device 完成核对码批准。',
      ].join('\n')
      const res = await authFetch(targetUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
        body: md,
      })
      if (!res.ok) throw new Error(`PUT blueprint failed: ${res.status}`)
      return targetUrl
    })
    expect(seededFileUri).toContain('product-blueprint.md')

    await nav.getByRole('button', { name: '文件' }).click()
    await expectNoHorizontalOverflow(page)
    const blueprintRow = page.getByText(/^product-blueprint(\.md)?$/).first()
    await expect(blueprintRow).toBeVisible({ timeout: 20_000 })
    await maybeShot(page, '07-mobile-files-list.png')

    await blueprintRow.click()
    await expect(page.getByTestId('markdown-section-chips')).toBeVisible({ timeout: 15_000 })
    await expect(nav).toHaveCount(0)
    await expect(page.locator('[aria-label="文件详情 head"]')).toHaveCount(0)
    await expectNoHorizontalOverflow(page)

    // Tap section chip -> floating dispatch bar -> 交给助手推进这段 -> returns to /chat with citation
    await page.getByRole('button', { name: '1. 移动端 PWA 验收' }).click()
    await expect(page.getByTestId('markdown-dispatch-bar')).toBeVisible()
    await maybeShot(page, '08-mobile-files-markdown-dispatch.png')

    await page.getByRole('button', { name: '交给助手推进这段' }).click()
    await expect(page).toHaveURL(/\/chat/, { timeout: 15_000 })
    await expect(page.getByTestId('composer-citation')).toBeVisible({ timeout: 15_000 })
    await expect(nav).toHaveCount(0)
    await maybeShot(page, '09-mobile-chat-with-citation.png')

    // 6. Verify secondary mobile surfaces via ⋯ menu (after backing out of detail views where global nav/⋯ is hidden):
    //    Settings (list -> general -> runtime), Model Services (list <-> detail)
    await page.getByRole('button', { name: '返回聊天列表' }).click()
    await expect(nav).toBeVisible({ timeout: 15_000 })
    await page.getByRole('button', { name: '更多功能与设备' }).click()
    await page.getByRole('menuitem', { name: '设置' }).click()
    await expect(page).toHaveURL(/\/settings/, { timeout: 15_000 })
    await expect(page.getByTestId('micro-app-content-head')).toHaveCount(0)
    await expect(nav).toBeVisible({ timeout: 10_000 })
    await page.getByRole('button', { name: /通用/ }).click()
    await expect(nav).toHaveCount(0)
    await expect(page.getByText('主屏幕与锁屏通知')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('Enter（Shift + Enter 换行）')).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '10-mobile-settings-general.png')

    await page.getByRole('button', { name: '设置' }).first().click()
    await expect(nav).toBeVisible({ timeout: 10_000 })
    await page.getByRole('button', { name: /设备与后台/ }).click()
    await expect(nav).toHaveCount(0)
    await expect(page.getByText('设备扫码配对')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByRole('button', { name: '扫码批准' })).toBeVisible()
    await expect(page.getByText('管理本机服务')).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '11-mobile-settings-runtime.png')

    await page.getByRole('button', { name: '设置' }).first().click()
    await expect(nav).toBeVisible({ timeout: 10_000 })
    await page.getByRole('button', { name: '更多功能与设备' }).click()
    await page.getByRole('menuitem', { name: '模型连接' }).click()
    await expect(page).toHaveURL(/\/model-services/, { timeout: 15_000 })
    await expect(page.getByTestId('model-services-mobile-list')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: '详情', exact: true })).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '12-mobile-model-services-list.png')

    // Tap first provider item in the list to enter detail view
    await page.getByRole('listbox', { name: 'AI 服务' }).getByRole('option').first().click()
    await expect(page.getByTestId('model-services-mobile-detail')).toBeVisible({ timeout: 15_000 })
    await expect(nav).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '13-mobile-model-services-detail.png')

    await page.getByRole('button', { name: '返回模型提供商列表' }).click()
    await expect(page.getByTestId('model-services-mobile-list')).toBeVisible({ timeout: 10_000 })
    await expect(nav).toBeVisible({ timeout: 10_000 })

    // 7. Navigate to /device?code=XK92-M4P1 while logged in and verify approval UI
    await page.goto('/device?code=XK92-M4P1')
    await expect(page.getByRole('heading', { name: '批准新设备接入你的空间' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByLabel(/核对 8 位配对码/)).toHaveValue('XK92-M4P1')
    await expect(page.getByRole('button', { name: '批准接入' })).toBeEnabled()
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '14-mobile-device-approve.png')

    expect(pageErrors).toEqual([])
  })
})
