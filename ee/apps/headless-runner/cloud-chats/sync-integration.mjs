import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { startLocalCloud } from './local.mjs'

const id = prefix => `${prefix}_${randomUUID().replaceAll('-', '')}`

test('an idle second viewer receives the accepted message and completed reply without a refresh', { timeout: 60000 }, async t => {
  assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL && !process.env.OPENWORK_CHAT_MODEL_ID)
  const cloud = await startLocalCloud({ web: false })
  t.after(() => cloud.close())
  const sessionId = id('ses')
  const reference = { sessionId, cloudChat: true }
  const request = async (path, input) => {
    const result = await cloud.request('POST', `/v1/${path}`, input)
    assert.equal(result.status, 200, path)
    return result.body
  }
  const watch = async version => {
    const body = await request('remote-sessions/status', { cloudChat: true, threads: [{ sessionId, version }], waitMs: version ? 5000 : 0 })
    const thread = body.threads[0]
    assert.equal(thread.ref, sessionId)
    return thread
  }
  const read = async () => (await request('remote-sessions/read', { ...reference, from: 'end', limit: 30 })).messages
  await request('cloud/chats', { sessionId, title: 'Paired conversation' })
  let current = await watch()
  assert.equal(current.state, 'idle')
  for (const prompt of ['From Desktop', 'From Web']) {
    const idle = watch(current.version)
    await delay(300)
    const messageId = id('msg')
    const started = performance.now()
    await request('remote-sessions/send', { ...reference, messageId, prompt, expectedBindingRevision: null })
    current = await idle
    t.diagnostic(`Send to peer wake: ${Math.round(performance.now() - started)} ms`)
    assert.equal(current.state, 'running')
    assert.equal(current.changed, true)
    assert.equal((await read()).filter(row => row.id === messageId && row.role === 'user' && row.text === prompt).length, 1)
    for (let attempt = 0; attempt < 4 && current.state !== 'idle'; attempt++) {
      current = await watch(current.version)
      if (!current.changed) break
    }
    const elapsed = Math.round(performance.now() - started)
    t.diagnostic(`Send to completion wake: ${elapsed} ms including 1200 ms of model time`)
    assert.equal(current.state, 'idle')
    assert.ok(elapsed < 4000, 'A completion must wake the peer before the periodic check')
    assert.equal((await read()).filter(row => row.role === 'assistant' && row.text === `Echo: ${prompt}`).length, 1)
  }
})
