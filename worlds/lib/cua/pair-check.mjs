import { clickTarget, pressKey, typeText } from '../../../evals/packages/cdp/src/input.ts'
import { waitFor } from '../../../evals/packages/behaviors/src/desktop.ts'

const nativeCloudChat = chat => `[data-remote-session-surface="cloud:${chat}"][data-cloud-native-session] `
  + `[data-cloud-native-surface] [data-session-surface-id="${chat}"]`

async function checkStreaming(page, views, selector) {
  const prompt = 'Stream the parity sample'
  const final = 'First sample arrives before the final sample.'
  const timeout = 15000
  const measurements = {
    desktop: { firstPartialMs: null, finalMs: null },
    web: { firstPartialMs: null, finalMs: null },
  }
  const failed = reason => ({ status: 'not verified', reason, measurements })
  const sendButtons = views.map(view => view.locator('[data-composer-root]').getByRole('button', { name: 'Run task', exact: true }))
  try {
    await page.bringToFront()
    await views[1].locator('[data-composer-editor]:visible').first().click({ timeout })
    await page.keyboard.insertText(prompt)
  } catch {
    return failed('Web composer unavailable')
  }

  const started = performance.now()
  const observations = views.flatMap((view, index) => {
    const timing = index === 0 ? measurements.desktop : measurements.web
    return [
      ['firstPartialMs', /^First sample$/],
      ['finalMs', /^First sample arrives before the final sample\.$/],
    ].map(async ([field, text]) => {
      try {
        await view.locator(`${selector}:visible`).filter({ hasText: text }).first().waitFor({ timeout })
        timing[field] = Math.round(performance.now() - started)
      } catch {
        // Leave the missed observation null without losing the other window's timings.
      }
    })
  })
  const [sent] = await Promise.allSettled([sendButtons[1].click({ timeout }), ...observations])
  if (sent.status === 'rejected') return failed('Web send failed')
  for (const { firstPartialMs, finalMs } of Object.values(measurements)) {
    if (finalMs === null) return failed('Final prose missing')
    if (firstPartialMs === null || firstPartialMs >= finalMs) return failed('Partial prose not seen before final prose')
  }

  try {
    await Promise.all(sendButtons.map(send => send.waitFor({ timeout })))
    const ids = await Promise.all(views.map(view => view.locator(selector).evaluateAll((nodes, text) => {
      const replies = nodes.filter(node => node.textContent.includes(text))
      if (replies.length !== 1 || replies[0].textContent.trim() !== text) return null
      return replies[0].closest('[data-message-role="assistant"][data-message-id]')?.dataset.messageId
    }, final)))
    if (!/^msg_[\w-]+$/.test(ids[0] ?? '') || ids[0] !== ids[1]) return failed('Final prose count or native ID mismatch')
  } catch {
    return failed('Final prose verification failed')
  }
  return { status: 'passed', measurements }
}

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
    await page.waitForURL(url => /^ses_[\w-]+$/.test(url.searchParams.get('chat') ?? ''), { timeout: 45000 })
    const chat = new URL(page.url()).searchParams.get('chat')
    const row = page.locator(nativeCloudChat(chat)).locator(selector).filter({ hasText: /^Echo: hi$/ })
    await row.waitFor({ timeout: 45000 })
    const id = await row.evaluate(el => el.closest('[data-message-id]')?.dataset.messageId)
    if (!id) throw new Error('Missing message identity')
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
  if (cloud !== 'passed') return { local, cloud, sync: 'not verified' }
  const { chromium } = await import('/usr/local/lib/node_modules/playwright/index.mjs')
  const electron = await chromium.connectOverCDP(desktop.handle.cdpUrl)
  try {
    const app = electron.contexts()[0].pages()[0]
    const chat = new URL(page.url()).searchParams.get('chat')
    if (!chat || !/^ses_[a-zA-Z0-9]+$/.test(chat)) throw new Error('Missing shared chat')
    const list = app.locator('[data-cloud-chats]')
    const toggle = list.getByRole('button', { name: 'Cloud chats', exact: true })
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    const row = list.locator('button[title="hi"]')
    await row.click({ timeout: 15000 })
    const views = [app, page].map(surface => surface.locator(nativeCloudChat(chat)))
    for (const view of views) await view.locator(selector).filter({ hasText: reply }).first().waitFor({ timeout: 10000 })
    const measurements = []
    for (const [index, message] of ['From Desktop', 'From Web'].entries()) {
      const sender = [app, page][index]
      const peer = views[1 - index]
      await sender.bringToFront()
      const editor = views[index].locator('[data-composer-editor]:visible').first()
      await editor.click()
      await sender.keyboard.insertText(message)
      const send = views[index].locator('[data-composer-root]').getByRole('button', { name: 'Run task', exact: true })
      const started = performance.now()
      await send.click({ timeout: 15000 })
      await peer.locator('[data-message-role="user"]').filter({ hasText: message }).first().waitFor({ timeout: 8000 })
      const userMs = Math.round(performance.now() - started)
      await peer.locator(selector).filter({ hasText: `Echo: ${message}` }).first().waitFor({ timeout: 8000 })
      const replyMs = Math.round(performance.now() - started)
      for (const role of ['user', 'assistant']) {
        const ids = await Promise.all(views.map(async view => {
          const messageRow = view.locator(`[data-message-role="${role}"][data-message-id]`).filter({ hasText: message })
          await messageRow.first().waitFor({ timeout: 5000 })
          if (await messageRow.count() !== 1) throw new Error('Duplicate paired message')
          return messageRow.getAttribute('data-message-id')
        }))
        if (!ids[0] || ids[0] !== ids[1]) throw new Error('Message identity differs between views')
      }
      measurements.push({ userMs, replyMs })
    }
    const streaming = await checkStreaming(page, views, selector)
    return { local, cloud, sync: 'passed', measurements, streaming }
  } catch (error) {
    return { local, cloud, sync: 'not verified', reason: error.name }
  } finally {
    await electron.close()
  }
}
