import { clickTarget, pressKey, typeText } from '../../../evals/packages/cdp/src/input.ts'
import { waitFor } from '../../../evals/packages/behaviors/src/desktop.ts'

export async function checkPair(desktop, page) {
  const prompt = 'hi'
  const reply = 'Echo: hi'
  const selector = '[data-message-role="assistant"] [data-assistant-reply-prose]'
  const desktopCheck = async () => {
    await desktop.client.send('Page.bringToFront')
    await waitFor(desktop, () => Boolean(document.querySelector('[data-session-header-computer-slot] [data-testid="composer-computer-picker"]')?.getClientRects().length)
      && !document.querySelector('[data-composer-root] [data-testid="composer-computer-picker"]'),
    { timeoutMs: 15000, label: 'Local Computer picker in the top bar' })
    await clickTarget(desktop, 'composer')
    await typeText(desktop, prompt)
    await pressKey(desktop, 'Enter')
    await waitFor(desktop, () => [...document.querySelectorAll('[data-message-role="assistant"] [data-assistant-reply-prose]')]
      .some(node => node.getClientRects().length && node.textContent.includes('Echo: hi')),
    { timeoutMs: 45000, label: 'Local assistant fixture reply' })
    return 'passed'
  }
  const webCheck = async () => {
    await page.bringToFront()
    const picker = page.locator('header [data-session-header-computer-slot] [data-testid="composer-computer-picker"]')
    await picker.waitFor({ timeout: 15000 })
    const composer = page.locator('[data-cloud-start-composer] [data-composer-editor]').first()
    await composer.click()
    await page.keyboard.insertText(prompt)
    await page.getByRole('button', { name: 'Run task', exact: true }).click({ timeout: 15000 })
    const row = page.locator(selector).filter({ hasText: reply }).first()
    await row.waitFor({ timeout: 45000 })
    const id = await row.evaluate(el => el.closest('[data-message-id]')?.dataset.messageId)
    const chat = new URL(page.url()).searchParams.get('chat')
    if (!id || !chat) throw new Error('Missing chat identity')
    await page.reload()
    await row.waitFor({ timeout: 45000 })
    await picker.waitFor({ timeout: 15000 })
    if (await page.locator('[data-testid="composer-computer-picker"]').count() !== 1) throw new Error('Duplicate computer controls')
    if (new URL(page.url()).searchParams.get('chat') !== chat || await row.evaluate(el => el.closest('[data-message-id]')?.dataset.messageId) !== id)
      throw new Error('Reload lost chat identity')
    return 'passed'
  }
  const local = await desktopCheck().catch(() => 'not verified')
  const cloud = await webCheck().catch(() => 'not verified')
  return { local, cloud }
}
