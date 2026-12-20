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
    await expect(page.getByRole('heading', { name: '批准无头设备接入你的 Pod' })).toBeVisible({ timeout: 15_000 })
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

    // 1. Mobile 3-tab bottom bar on Chat List (Level 1): 对话 / 文件 / 收件箱
    const nav = page.getByRole('navigation', { name: '主导航' })
    await expect(nav).toBeVisible({ timeout: 20_000 })
    const tabLabels = await nav.getByRole('button').allTextContents()
    expect(tabLabels.map((s) => s.trim())).toEqual(['对话', '文件', '收件箱'])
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
    await expect(page.getByRole('button', { name: '切换对话' })).toBeVisible()
    // Verify current model pill is visible in Composer and opens the model switcher dialog
    const modelButton = page.getByRole('button', { name: /切换模型，当前/ })
    await expect(modelButton).toBeVisible({ timeout: 15_000 })
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '03-mobile-chat-conversation.png')

    await modelButton.click()
    await expect(page.getByRole('dialog', { name: '执行条件' })).toBeVisible({ timeout: 10_000 })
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

    // Open POA switcher popover — verify single POA entry & no "新建话题"
    await page.getByRole('button', { name: '切换对话' }).click()
    await expect(page.getByText('唯一主入口')).toBeVisible()
    await expect(page.getByText('新建话题')).toHaveCount(0)
    await page.keyboard.press('Escape')

    // Return to Chat List via `<` back button -> 3-tab bottom bar reappears
    await page.getByRole('button', { name: '返回聊天列表' }).click()
    await expect(chatList).toBeVisible({ timeout: 15_000 })
    await expect(nav).toBeVisible({ timeout: 15_000 })

    // 3. Open ⋯ utility menu -> PWA guide dialog
    await page.getByRole('button', { name: '更多功能与设备' }).click()
    await expect(page.getByRole('menuitem', { name: '无头设备扫码批准' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: '添加到主屏幕与通知' })).toBeVisible()
    await page.waitForTimeout(250)
    await maybeShot(page, '04-mobile-more-menu.png')

    await page.getByRole('menuitem', { name: '添加到主屏幕与通知' }).click()
    await expect(page.getByRole('heading', { name: '添加到主屏幕与锁屏通知' })).toBeVisible()
    await page.waitForTimeout(250)
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '05-mobile-pwa-guide.png')
    await page.keyboard.press('Escape')

    // 4. Switch to 收件箱 tab and wait for InboxList to finish loading
    await nav.getByRole('button', { name: /收件箱/ }).click()
    await expect(page.getByRole('group', { name: '收件箱视图' })).toBeVisible({ timeout: 20_000 })
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '06-mobile-inbox.png')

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
    await expectNoHorizontalOverflow(page)

    // Tap section chip -> floating dispatch bar -> 交给 POA 推进这段 -> returns to /chat with citation
    await page.getByRole('button', { name: '1. 移动端 PWA 验收' }).click()
    await expect(page.getByTestId('markdown-dispatch-bar')).toBeVisible()
    await maybeShot(page, '08-mobile-files-markdown-dispatch.png')

    await page.getByRole('button', { name: '交给 POA 推进这段' }).click()
    await expect(page).toHaveURL(/\/chat/, { timeout: 15_000 })
    await expect(page.getByTestId('composer-citation')).toBeVisible({ timeout: 15_000 })
    await expect(nav).toHaveCount(0)
    await maybeShot(page, '09-mobile-chat-with-citation.png')

    // 6. Verify secondary mobile surfaces via ⋯ menu: Settings (single header + runtime), Model Services (list <-> detail), Profile
    await page.getByRole('button', { name: '更多功能与设备' }).click()
    await page.getByRole('menuitem', { name: '设置' }).click()
    await expect(page).toHaveURL(/\/settings/, { timeout: 15_000 })
    await expect(page.getByTestId('micro-app-content-head')).toHaveCount(0)
    await expect(page.getByText('主屏幕与锁屏通知')).toBeVisible({ timeout: 15_000 })
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '10-mobile-settings-general.png')

    await page.getByRole('button', { name: '设置' }).first().click()
    await page.getByRole('button', { name: /本机服务/ }).click()
    await expect(page.getByText('无头设备配对')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByRole('button', { name: '扫码批准' })).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '11-mobile-settings-runtime.png')

    await page.getByRole('button', { name: '更多功能与设备' }).click()
    await page.getByRole('menuitem', { name: '模型连接' }).click()
    await expect(page).toHaveURL(/\/model-services/, { timeout: 15_000 })
    await expect(page.getByTestId('model-services-mobile-list')).toBeVisible({ timeout: 15_000 })
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '12-mobile-model-services-list.png')

    await page.getByRole('button', { name: '详情' }).click()
    await expect(page.getByTestId('model-services-mobile-detail')).toBeVisible({ timeout: 15_000 })
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '13-mobile-model-services-detail.png')

    await page.getByRole('button', { name: '返回模型提供商列表' }).click()
    await expect(page.getByTestId('model-services-mobile-list')).toBeVisible({ timeout: 10_000 })

    // 7. Navigate to /device?code=XK92-M4P1 while logged in and verify approval UI
    await page.goto('/device?code=XK92-M4P1')
    await expect(page.getByRole('heading', { name: '批准无头设备接入你的 Pod' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByLabel(/核对 8 位配对码/)).toHaveValue('XK92-M4P1')
    await expect(page.getByRole('button', { name: '批准接入' })).toBeEnabled()
    await expectNoHorizontalOverflow(page)
    await maybeShot(page, '14-mobile-device-approve.png')

    expect(pageErrors).toEqual([])
  })
})
