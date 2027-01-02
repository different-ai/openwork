import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { button, eventually, menuItem, routePattern, withChrome } from './bench-hosted-browser.mjs'
import { registeredTestNote } from './local-registered.mjs'
import { startLocalCloud } from './local.mjs'

assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL && !process.env.OPENWORK_CHAT_MODEL_ID, 'Unset model overrides for this offline proof')
const output = await mkdtemp(join(tmpdir(), 'hosted-computer-'))
console.log('Screenshots:', output)
const cloud = await startLocalCloud({ hostedWeb: true, registeredTestComputer: true, managedSandbox: true })
try {
  assert.equal(cloud.modelId, 'local-test')
  await withChrome(cloud, output, AbortSignal.timeout(165_000), async (ui, traffic) => {
    const picker = '[data-testid="composer-computer-picker"]'
    const selected = id => ui.has(`${picker}[data-computer-selected="${id}"]`)
    await eventually('the offline model', async () => (await ui.query('[data-composer-root]')).some(t => t.includes('local-test')), 65_000)
    if (await ui.has('input[placeholder="Search models..."]')) await ui.press('Escape')
    await ui.fill('Read /shared/notes.txt')
    await ui.shot('draft')
    await eventually('no computer selected in the draft', () => selected(''))
    await ui.clickCss(picker)
    await eventually('the optional Cloud sandbox', () => ui.has('[data-computer-id="managed"]'))
    const row = `[data-computer-id="${cloud.registered.id}"]`
    await eventually('the registered Computer', () => ui.has(row))
    await ui.shot('choices')
    await ui.clickCss(row)
    await eventually('the draft selection', () => selected(cloud.registered.id))
    assert.equal(traffic.sends.length, 0)
    assert.ok(!routePattern.test(await ui.path()))
    await ui.shot('selected')
    await ui.probe(() => {
      const request = window.fetch
      window.fetch = async (...args) => {
        const url = new URL(args[0].url ?? args[0], location.href)
        if (url.pathname.endsWith('/remote-sessions/send')) await new Promise(resolve => setTimeout(resolve, 500))
        return request(...args)
      }
      const frames = window.firstTurnFrames = []
      const sample = () => {
        const users = document.querySelectorAll('[data-message-role="user"]')
        const bubble = users[0]?.querySelector('.bg-muted')?.getBoundingClientRect()
        const composer = document.querySelector('[data-composer-root]')?.getBoundingClientRect()
        frames.push({
          users: users.length, x: bubble?.x, y: bubble?.y, composer: composer?.y,
          canvas: !!document.querySelector('canvas'), computer: document.querySelector('[data-computer-selected]')?.dataset.computerSelected,
        })
        if (frames.length < 1600) requestAnimationFrame(sample)
      }
      window.addEventListener('keydown', event => {
        if (event.key === 'Enter') requestAnimationFrame(sample)
      }, { capture: true, once: true })
    })
    await ui.click('composer')
    await ui.press('Enter')
    await eventually('the optimistic question before delivery', () => ui.has('[data-message-role="user"]'))
    assert.equal(traffic.sends.length, 0)
    await ui.shot('first-send')
    await ui.reply(registeredTestNote, 40_000)
    await ui.waitIdle()
    const frames = await ui.probe(() => window.firstTurnFrames)
    assert.ok(frames.length > 1 && frames[0].y > 0 && frames[0].composer > frames[0].y)
    for (const frame of frames) assert.deepEqual(frame, { ...frames[0], users: 1, canvas: false, computer: cloud.registered.id })
    assert.ok(await selected(cloud.registered.id))
    const path = await ui.path()
    assert.match(path, routePattern)
    await ui.shot('reply')
    await ui.reload()
    await ui.reply(registeredTestNote)
    await eventually('the saved selection', () => selected(cloud.registered.id))
    assert.equal(await ui.path(), path)
    assert.equal(traffic.sends.length, 1)
    const newChat = async id => {
      await ui.click(button('New session'))
      await eventually('the new draft target', async () => !routePattern.test(await ui.path()) && await selected(id))
    }
    await newChat(cloud.registered.id)
    await ui.shot('remembered')
    await ui.send('Read /shared/notes.txt')
    await ui.reply(registeredTestNote, 40_000)
    await ui.waitIdle()
    assert.notEqual(await ui.path(), path)
    const secondId = (await ui.path()).split('/').at(-1)
    assert.equal(traffic.sends.length, 2)
    await ui.clickCss(picker)
    await ui.clickCss('[data-computer-id="studio"]')
    await eventually('the updated binding', () => selected('studio'))
    await cloud.bridge.setOnline('studio', false)
    await newChat('')
    await ui.clickCss(picker)
    await eventually('available alternatives for the offline preference', () => ui.has('[data-computer-id="managed"]'))
    assert.ok(await selected(''))
    await ui.shot('no-computer')
    await ui.press('Escape')
    await cloud.bridge.setOnline('studio', true)
    await ui.reload()
    await eventually('the restored preference after reload', () => selected('studio'))
    const secondRow = `[data-sidebar-session-id="${secondId}"]`
    await eventually('the second chat', () => ui.has(secondRow))
    await ui.hover(secondRow)
    await ui.clickCss(`[data-testid="session-actions-${secondId}"]`)
    await ui.click(menuItem('Delete session'))
    await ui.see('Delete session?')
    await ui.click(button('Delete'))
    await eventually('the deleted chat to leave the sidebar', async () => !await ui.has(secondRow))
    await ui.reload()
    await eventually('the preferred Computer after deleting a chat', () => selected('studio'))
    await ui.clickCss(`[data-sidebar-session-id="${path.split('/').at(-1)}"] button[data-session-row-layout]`)
    await ui.reply(registeredTestNote)
    assert.equal(await ui.path(), path)
    assert.ok(!await ui.has(secondRow))
    assert.equal(traffic.sends.length, 2)
    console.log('HOSTED_COMPUTER stable first send, saved selection, second read, no automatic substitution, delete and reload passed')
  })
} finally {
  await cloud.close()
}
