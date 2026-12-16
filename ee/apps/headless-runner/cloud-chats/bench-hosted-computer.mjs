import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { button, eventually, routePattern, withChrome } from './bench-hosted-browser.mjs'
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
    await eventually('the default sandbox in the draft', () => selected('managed'))
    await ui.clickCss(picker)
    const row = `[data-computer-id="${cloud.registered.id}"]`
    await eventually('the registered Computer', () => ui.has(row))
    await ui.shot('choices')
    await ui.clickCss(row)
    await eventually('the draft selection', () => selected(cloud.registered.id))
    assert.equal(traffic.sends.length, 0)
    assert.ok(!routePattern.test(await ui.path()))
    await ui.shot('selected')
    await ui.click(button('Run task'))
    await ui.reply(registeredTestNote, 40_000)
    await ui.waitIdle()
    assert.ok(await selected(cloud.registered.id))
    const path = await ui.path()
    assert.match(path, routePattern)
    await ui.shot('reply')
    await ui.reload()
    await ui.reply(registeredTestNote)
    await eventually('the saved selection', () => selected(cloud.registered.id))
    assert.equal(await ui.path(), path)
    assert.equal(traffic.sends.length, 1)
    console.log('HOSTED_COMPUTER first read on the chosen Computer and reload passed')
  })
} finally {
  await cloud.close()
}
