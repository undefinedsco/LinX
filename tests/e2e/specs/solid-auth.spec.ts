import { expect, test } from '@playwright/test'
import { expectLoginDialog, fillCustomLoginProvider, getLoginDialog, openLoginMethods } from '../helpers/login-ui'

test.describe('Solid authentication entry', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await expectLoginDialog(page)
  })

  test('renders the unified PodSignIn provider dropdown and primary action', async ({ page }) => {
    const dialog = getLoginDialog(page)
    await expect(dialog.getByRole('heading', { name: '登录 LinX' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '继续' })).toBeEnabled()

    await openLoginMethods(page)
    await expect(dialog.getByRole('option', { name: /(中国站|国际站|云端空间)/ }).first()).toBeVisible()
    await expect(dialog.getByLabel('输入其他 Pod 空间地址…')).toBeVisible()
    await expect(dialog.getByRole('button', { name: '添加' })).toBeVisible()
  })

  test('adds and selects a custom Pod provider inline from the dropdown', async ({ page }) => {
    await fillCustomLoginProvider(page, 'http://localhost:5737')

    const dialog = getLoginDialog(page)
    const trigger = dialog.getByRole('button', { name: '选择空间服务' })
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toContainText('localhost:5737')
    await expect(dialog.getByRole('button', { name: '继续' })).toBeEnabled()
  })

  test('closes the provider dropdown with Escape and returns focus to the trigger', async ({ page }) => {
    const dialog = getLoginDialog(page)
    const trigger = dialog.getByRole('button', { name: '选择空间服务' })

    await openLoginMethods(page)
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await expect(dialog.getByRole('option', { name: /(中国站|国际站|云端空间)/ }).first()).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toBeFocused()
  })
})
