import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eventually, withChrome } from './bench-hosted-browser.mjs'
import { startLocalCloud } from './local.mjs'

assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL && !process.env.OPENWORK_CHAT_MODEL_ID)
const output = process.argv[2] ?? await mkdtemp(join(tmpdir(), 'hosted-handoff-'))
const cloud = await startLocalCloud({ hostedWeb: true })
try {
  const token = await cloud.den.mintMcpToken(cloud.owner, cloud.orgId)
  const remote = async (action, body) => {
    const result = await cloud.den.callMcpTool(token, 'execute_capability', { name: `remote-session:${action}`, body })
    assert.equal(result.isError, false, `Remote ${action} failed: ${result.body?.error}`)
    return result.body
  }
  await withChrome(cloud, output, AbortSignal.timeout(140_000), async (ui, traffic) => {
    await eventually('the offline model', async () => (await ui.query('[data-composer-root]')).some(t => t.includes('local-test')), 65_000)
    if (await ui.has('input[placeholder="Search models..."]')) await ui.press('Escape')
    await ui.shot('before')
    const { sessionId, cloudChat } = await remote('create', { title: 'Review project checklist', prompt: 'Check the project timeline' })
    assert.equal(cloudChat, true)
    const row = `[data-sidebar-session-id="${sessionId}"]`
    await eventually('new Cloud chat without a reload', () => ui.has(row), 16_000)
    const directory = await cloud.request('GET', '/v1/cloud/chats')
    assert.ok(directory.body.chats.some(chat => chat.sessionId === sessionId))
    assert.equal(traffic.counts.instance, 0)
    assert.equal(traffic.counts.resolve, 0)
    await ui.clickCss(row)
    try {
      await ui.reply('Echo: Check the project timeline')
    } catch (error) {
      await ui.shot('failed-handoff')
      const snapshot = await remote('read', { sessionId })
      assert.match(snapshot.finalAssistantText, /Check the project timeline/, `Cloud status: ${snapshot.status}`)
      throw error
    }
    await ui.waitIdle()
    await ui.shot('handoff')
    await ui.send('Check the next milestone')
    await ui.reply('Echo: Check the next milestone')
    await ui.waitIdle()
    assert.match((await remote('read', { sessionId })).finalAssistantText, /Check the next milestone/)
    await ui.shot('followup')
    console.log('Verified Cloud handoff, live sidebar and shared transcript. Screenshots:', output)
  })
} finally {
  await cloud.close()
  await rm(cloud.root, { recursive: true, force: true })
}
