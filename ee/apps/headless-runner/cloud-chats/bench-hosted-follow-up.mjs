import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { button, editor, eventually, withChrome } from './bench-hosted-browser.mjs'
import { startLocalCloud } from './local.mjs'

assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL && !process.env.OPENWORK_CHAT_MODEL_ID)
const output = process.argv[2] ?? await mkdtemp(join(tmpdir(), 'hosted-follow-up-'))
const cloud = await startLocalCloud({ hostedWeb: true })
try {
  assert.equal(cloud.modelId, 'local-test')
  await withChrome(cloud, output, AbortSignal.timeout(150_000), async (ui, traffic) => {
    await eventually('the offline model', async () => (await ui.query('[data-composer-root]')).some(t => t.includes('local-test')), 65_000)
    if (await ui.has('input[placeholder="Search models..."]')) await ui.press('Escape')
    await ui.send('Start a packing list')
    await ui.reply('Echo: Start a packing list', 40_000)
    await ui.waitIdle()
    const user = '[data-message-role="user"]'
    const queue = '[data-queued-item-id]'
    const followUp = async (text, { busy = false, click = false, reject = false } = {}) => {
      const start = traffic.sends.length
      const selector = busy ? queue : user
      await ui.fill(text)
      await ui.probe((text, click, reject) => {
        const send = window.fetch
        const gate = new Promise(resolve => { window.releaseSend = resolve })
        const proof = window.followUp = { frames: [], requests: 0, changes: [] }
        window.fetch = async (...args) => {
          if (new URL(args[0].url ?? args[0], location.href).pathname.endsWith('/remote-sessions/send')) {
            proof.requests++
            await gate
            window.fetch = send
            if (reject) return Response.json({ error: 'binding_changed', message: 'The Computer selection changed.' }, { status: 409 })
          }
          return send(...args)
        }
        const rows = () => [...document.querySelectorAll('[data-message-role="user"], [data-queued-item-id]')].filter(node => node.getClientRects().length && node.innerText.includes(text))
        const before = rows().length
        window.addEventListener(click ? 'click' : 'keydown', () => {
          const sent = performance.now()
          const sample = () => {
            const visible = rows().slice(before)
            const time = Math.round(performance.now() - sent)
            const state = visible.map(node => node.dataset.queuedItemId ? node.ariaBusy ? 'sending' : 'queued' : 'chat').join(',') || 'missing'
            if (state !== proof.changes.at(-1)?.state) proof.changes.push({ time, state })
            if (visible.length && proof.first === undefined) proof.first = time
            proof.frames.push(visible.length)
            if (window.followUp === proof && proof.frames.length < 1500) requestAnimationFrame(sample)
          }
          requestAnimationFrame(sample)
        }, { capture: true, once: true })
      }, text, click, reject)
      if (click) await ui.click(button('Run task'))
      else await ui.press('Enter')
      await eventually('a delayed follow-up request', () => ui.probe(() => window.followUp.requests === 1 && window.followUp.frames.length >= 8))
      assert.equal(traffic.sends.length, start)
      const before = await ui.probe(() => window.followUp)
      assert.ok((await ui.query(selector)).some(row => row.includes(text)))
      console.log('Before delivery:', { busy, click, firstMs: before.first, frames: before.frames.slice(0, 8) })
      await ui.shot(busy ? 'follow-up-queued' : reject ? 'follow-up-pending' : click ? 'follow-up-click' : 'follow-up-enter')
      await ui.probe(() => { window.releaseSend() })
      assert.ok(before.frames.slice(2).every(n => n === 1), 'The follow-up was not visible while the send was held')
      if (reject) {
        await eventually('the rejected draft restored', async () => (await ui.query(editor)).some(row => row.includes(text)))
        assert.ok(!(await ui.query(user)).some(row => row.includes(text)))
        assert.equal(traffic.sends.length, start)
        await ui.shot('follow-up-restored')
        return
      }
      await eventually('a single send', () => traffic.sends.length === start + 1)
      if (busy) return
      await ui.reply(`Echo: ${text}`)
      await ui.waitIdle()
      const { frames } = await ui.probe(() => window.followUp)
      assert.ok(frames.slice(frames.indexOf(1)).every(n => n === 1), 'Message disappeared or duplicated during acknowledgement')
      assert.equal(traffic.sends.length, start + 1)
    }
    await followUp('Add a raincoat')
    await ui.reload()
    await ui.reply('Echo: Add a raincoat')
    await ui.waitIdle()
    await followUp('Add a hat', { click: true })
    await ui.send('slow 6: Check the list')
    await ui.reply('Working:')
    await followUp('Add walking shoes', { busy: true })
    await ui.reply('Echo: Add walking shoes')
    await ui.waitIdle()
    await eventually('five delivered turns and an empty queue', async () => !await ui.has(queue) && (await ui.query(user)).length === 5)
    const { frames, changes } = await ui.probe(() => window.followUp)
    console.log('Queue transitions:', JSON.stringify(changes))
    assert.ok(frames.slice(frames.indexOf(1)).every(n => n === 1), 'Queued message disappeared or duplicated')
    assert.equal(traffic.sends.length, 5)
    await ui.shot('follow-up-delivered')
    await followUp('Add a scarf', { reject: true })
    console.log('PASS hosted follow-ups: Enter, click after reload, busy queue, one send per turn, rejection restores draft')
  })
} finally {
  await cloud.close()
}
