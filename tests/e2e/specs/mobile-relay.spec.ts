import { expect, test, type Page } from '@playwright/test'
import { loginToSeededXpod } from '../helpers/seeded-auth-flow'
import { startSeededXpodRuntime } from '../helpers/seeded-xpod-runtime'

test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true })

// Write on the Pod without touching LinX's store. This reproduces a separate
// process replying to a command after the local ChatKit run has finished.
async function replyOnPod(page: Page, doc: string, question: string, answer: string) {
  await page.evaluate(async ({ doc, question, answer }) => {
    const authFetch: typeof fetch = (window as any).__SOLID_DB__.getDialect().getAuthenticatedFetch()
    const response = await authFetch(doc, { headers: { Accept: 'application/ld+json' }, cache: 'no-store' })
    const etag = response.headers.get('etag')
    if (!response.ok || !etag) throw new Error('Could not read the seeded message document')
    const data = await response.json()
    const nodes = [data['@graph'] ?? data].flat()
    const sioc = 'http://rdfs.org/sioc/ns#'
    const source = nodes.find(n => [n[sioc + 'content']].flat().some(v => v?.['@value'] === question))?.['@id']
    const thread = nodes.find(n => [n[sioc + 'has_member']].flat().some(v => v?.['@id'] === source))?.['@id']
    if (!source?.startsWith(doc + '#') || !thread?.includes('/__secretary__/index.ttl#')) {
      throw new Error('Command missing from the seeded secretary thread')
    }
    const reply = doc + '#' + crypto.randomUUID()
    const chat = thread.split('#')[0] + '#this'
    const body = `@prefix solid: <http://www.w3.org/ns/solid/terms#>.
      @prefix sioc: <http://rdfs.org/sioc/ns#>.
      @prefix u: <https://undefineds.co/ns#>.
      _:patch a solid:InsertDeletePatch; solid:inserts {
        <${chat}> <http://www.w3.org/2005/01/wf/flow-1.0#message> <${reply}>.
        <${thread}> sioc:has_member <${reply}>.
        <${reply}> a <http://www.w3.org/ns/pim/meeting#Message>;
          sioc:has_parent <${chat}>; u:replyTo <${source}>;
          u:messageType "assistant"; u:messageStatus "completed";
          sioc:content ${JSON.stringify(answer)};
          <http://purl.org/dc/terms/created> "${new Date().toISOString()}"^^<http://www.w3.org/2001/XMLSchema#dateTime>.
      }.`
    const patch = await authFetch(doc, {
      method: 'PATCH', headers: { 'Content-Type': 'text/n3', 'If-Match': etag }, body,
    })
    if (!patch.ok) throw new Error(`External reply failed (${patch.status})`)
  }, { doc, question, answer })
}

test('mobile secretary receives out-of-order Pod replies across a reload without duplicates', async ({ page }) => {
  test.setTimeout(120_000)
  const runtime = await startSeededXpodRuntime()
  try {
    await loginToSeededXpod(page, runtime)
    const assistant = page.getByRole('listbox', { name: '聊天' }).getByText('LinX 助手').first()
    await assistant.click()
    const input = page.getByRole('textbox', { name: '消息' })
    const send = page.getByRole('button', { name: '发送', exact: true })
    const moreActions = page.getByTestId('conversation-surface').getByRole('button', { name: '更多功能', exact: true })
    const commands = ['/codex 对话 第一问', '/codex 对话 第二问']
    const docs: string[] = []
    for (const command of commands) {
      await input.fill(command)
      await expect(send).toBeVisible({ timeout: 15_000 })
      const saved = page.waitForResponse(r => r.request().method() === 'PATCH' && r.ok()
        && new URL(r.url()).pathname.endsWith('/messages.ttl'))
      await send.click()
      docs.push((await saved).url())
      // Under the WeChat mobile composer, clearing the input and returning to idle restores `+` (更多功能).
      await expect(moreActions).toBeVisible({ timeout: 15_000 })
      await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0)
    }
    await expect(page.getByText('对话已保存到当前空间，等待中继回复。', { exact: true }).first()).toBeVisible()
    const answers = ['第一问的回复', '第二问的回复']
    for (const i of [1, 0]) {
      await replyOnPod(page, docs[i], commands[i], answers[i])
      await expect(page.getByText(answers[i], { exact: true })).toBeVisible({ timeout: 15_000 })
      await page.reload()
      await assistant.click()
      await expect(page.getByText(answers[i], { exact: true })).toBeVisible({ timeout: 15_000 })
    }
    for (const answer of answers) await expect(page.getByText(answer, { exact: true })).toHaveCount(1)
    for (const command of commands) {
      await expect(page.locator('[data-role="user"]').filter({ hasText: command })).toHaveCount(1)
    }
  } finally {
    await runtime.stop()
  }
})
