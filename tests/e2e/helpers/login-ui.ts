import { expect, type Page } from '@playwright/test'

const LOGIN_DIALOG_NAME = '登录 LinX'

export function getLoginDialog(page: Page) {
  return page.getByRole('dialog', { name: LOGIN_DIALOG_NAME })
}

export async function expectLoginDialog(page: Page): Promise<void> {
  await expect(getLoginDialog(page)).toBeVisible({ timeout: 15_000 })
}

export async function expectLoginComplete(page: Page): Promise<void> {
  await expect(getLoginDialog(page)).toHaveCount(0)
}

export async function openLoginMethods(page: Page): Promise<void> {
  const dialog = getLoginDialog(page)
  await expect(dialog).toBeVisible({ timeout: 15_000 })
  const trigger = dialog.getByRole('button', { name: '选择空间服务' })
  if (await trigger.getAttribute('aria-expanded') !== 'true') {
    await trigger.click()
  }
}

const CLOUD_PROVIDER_PATTERN = /(中国站|国际站|云端空间)/

export async function selectLoginSpace(
  page: Page,
  space: 'cloud' | 'local',
  preferredUrl?: string,
): Promise<void> {
  const dialog = getLoginDialog(page)
  await expect(dialog).toBeVisible({ timeout: 15_000 })
  const trigger = dialog.getByRole('button', { name: '选择空间服务' })

  if (space === 'cloud') {
    if (preferredUrl) {
      const host = new URL(preferredUrl).host
      await openLoginMethods(page)
      const byHost = dialog.getByRole('option', { name: host })
      if ((await byHost.count()) > 0) {
        await byHost.first().click()
      } else {
        await dialog.getByRole('option', { name: CLOUD_PROVIDER_PATTERN }).first().click()
      }
      await dialog.getByRole('button', { name: '继续' }).click()
      return
    }
    const currentText = (await trigger.textContent()) ?? ''
    if (CLOUD_PROVIDER_PATTERN.test(currentText)) {
      await dialog.getByRole('button', { name: '继续' }).click()
      return
    }
    await openLoginMethods(page)
    await dialog.getByRole('option', { name: CLOUD_PROVIDER_PATTERN }).first().click()
    await dialog.getByRole('button', { name: '继续' }).click()
    return
  }

  await openLoginMethods(page)
  await dialog.getByRole('option', { name: /本机空间/ }).first().click()
  await dialog.getByRole('button', { name: '继续' }).click()
}

export async function fillCustomLoginProvider(page: Page, providerUrl: string): Promise<void> {
  await openLoginMethods(page)
  const dialog = getLoginDialog(page)
  await dialog.getByLabel('输入其他 Pod 空间地址…').fill(providerUrl)
  await dialog.getByRole('button', { name: '添加' }).click()
}
