import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export async function checkSidebar({ surface, chats, probe, input, waitFor, dispatch, requireThat, evidenceDir }) {
  const { client } = surface
  const button = async name => {
    await ready(name, `button[aria-label="${name}"]:enabled`)
    await click(`button[aria-label="${name}"]:enabled`)
  }
  const visible = selector => probe(css => Boolean(document.querySelector(css)?.getClientRects().length), selector)
  const ready = (label, selector) => waitFor(label, () => visible(selector), 5000)
  const click = async (selector, mouse = 'left') => {
    const point = await waitFor(selector, () => probe(css => {
      const node = document.querySelector(css)
      const rect = node?.getBoundingClientRect()
      return rect?.width ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null
    }, selector), 5000)
    await dispatch('mouseMoved', point)
    await dispatch('mousePressed', point, { button: mouse, buttons: mouse === 'left' ? 1 : 2, clickCount: 1 })
    await dispatch('mouseReleased', point, { button: mouse, buttons: 0, clickCount: 1 })
  }
  const capture = async name => {
    if (!evidenceDir) return
    requireThat(isAbsolute(evidenceDir), 'Expected an absolute evidence directory.')
    await mkdir(evidenceDir, { recursive: true, mode: 0o700 })
    await delay(240)
    const { data } = await client.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(evidenceDir, `${name}.png`), Buffer.from(data, 'base64'), { mode: 0o600 })
  }
  const [a, b] = chats
  const row = chat => `[data-cloud-chats] button[data-session-row-layout][title="${chat.title}"]`
  const reading = chat => waitFor('chosen native chat and its assistant reply', () => probe(chat => {
    if (new URLSearchParams(location.search).get('chat') !== chat.sessionId) return false
    const id = CSS.escape(chat.sessionId)
    const root = document.querySelector(`[data-remote-session-surface="cloud:${id}"][data-cloud-native-session] [data-cloud-native-surface] [data-session-surface-id="${id}"]`)
    const prose = root?.querySelector(`[data-message-role="assistant"][data-message-id="${CSS.escape(chat.assistantId)}"] [data-assistant-reply-prose]`)
    return prose?.checkVisibility({ visibilityProperty: true }) && prose.innerText.trim() === chat.marker
  }, chat), 5000)
  await ready('shared title bar', '[data-sidebar-titlebar]')
  await click(row(a)); await reading(a)
  await click(row(b)); await reading(b)
  await capture('sidebar')
  await button('Back in conversation history'); await reading(a)
  await button('Forward in conversation history'); await reading(b)
  await capture('sidebar')
  await click(`[data-testid="session-actions-${a.sessionId}"]`)
  await ready('session menu', '[role="menu"]')
  await capture('row-menu')
  await input.clickTarget(surface, { text: /^Pin session$/ })
  await waitFor('pinned chat above the selected chat', () => probe(title => document.querySelector('[data-cloud-chats] button[data-session-row-layout]')?.title === title, a.title), 5000)
  await click(row(a), 'right')
  await ready('context menu', '[role="menu"]')
  requireThat(await probe(() => document.querySelector('[role="menu"]').innerText.includes('Unpin session')), 'The two menus disagree about pinning.')
  await input.pressKey(surface, 'Escape')
  await button('Search sessions')
  await ready('session search', '[role="dialog"] input')
  await input.typeText(surface, a.title)
  await capture('search')
  await input.pressKey(surface, 'Enter'); await reading(a)
  await button('Account menu')
  await ready('account menu', '[role="menu"]')
  await capture('account')
  await waitFor('account actions', () => probe(() => [...document.querySelectorAll('[role="menu"]')].some(menu =>
    menu.innerText.includes('Log out') && menu.innerText.includes('My Computers'))), 4000)
  await input.pressKey(surface, 'Escape')
  await click('[data-sidebar-new-chat]'); await ready('new chat', '[data-cloud-start-composer] [data-composer-editor]')
  console.log('BENCH_SIDEBAR history, pin, context menu, search, account and new chat passed')
}
