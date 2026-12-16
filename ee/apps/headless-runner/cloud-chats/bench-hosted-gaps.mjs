import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { assistantProse, button, editor, routePattern } from './bench-hosted-browser.mjs'

const fixturePrompt = 'Run the fixture connector action'
const fixtureArgs = { title: 'Local connector fixture' }
const result = 'Local issue created once'
const fakeCapability = 'mcp:emc_fixture:create_issue'
const queue = '[data-queued-item-id]'
const approval = '[data-permission-approval]'
const tracker = '[data-subagent-tracker-row][data-subagent-session-id]'

export function fixtureOptions(enabled, witness) {
  if (!enabled) return {}
  const calls = []
  return { testDenCallback: async ({ denUrl, denToken }) => {
    const origin = new URL(denUrl)
    assert.equal(origin.hostname, '127.0.0.1')
    const server = createServer(async (request, response) => {
      try {
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        const body = Buffer.concat(chunks)
        if (request.url !== '/v1/internal/cloud-chats/mcp') {
          const target = new URL(request.url, origin)
          assert.equal(target.origin, origin.origin)
          const upstream = await fetch(target, { method: request.method, headers: request.headers, ...(body.length ? { body } : {}) })
          response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' })
          return response.end(Buffer.from(await upstream.arrayBuffer()))
        }
        assert.equal(request.method, 'POST')
        assert.equal(request.headers.authorization, `Bearer ${denToken}`)
        const action = JSON.parse(body.toString('utf8'))
        calls.push(action.idempotencyKey)
        assert.equal(action.action, 'call')
        assert.equal(action.name, fakeCapability)
        assert.deepEqual(action.arguments, fixtureArgs)
        assert.equal(action.write, true)
        assert.match(action.idempotencyKey, /^[a-f0-9]{64}$/)
        assert.ok(action.approval?.requestId)
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ outcome: 'completed', text: result }))
      } catch { response.writeHead(500).end() }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    witness.connectorCalls = calls
    return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => {
      server.close(resolve)
      server.closeAllConnections()
    }) }
  } }
}

export async function runGapSteps({ run, ui, network, witness, turn, idle, mode, showApproval, visible, shown, wait, openFixtureChat, skip }) {
  const pressSend = async (text, shortcut) => {
    await ui.fill(text)
    await ui.press(shortcut)
  }
  const sessionPath = () => wait('a Cloud conversation URL', async () => {
    const path = await ui.path()
    return routePattern.test(path) && path
  })
  const proveQueue = async () => {
    await openFixtureChat('Hosted queue proof')
    await ui.send('slow 20: Hosted queue parent')
    const path = await sessionPath()
    await visible('button[aria-label="Stop"]')
    const messages = ['Hosted queue first', 'Hosted queue second', 'Hosted queue third', 'Hosted queue remove']
    const baseline = network.sends.length
    await pressSend(messages[0], 'Enter')
    const sent = await wait('the first durable queue request', () => network.sends.slice(baseline).includes('queue'), 4_000).catch(() => false)
    if (!sent && !network.readInbox(path.split('/').at(-1))) {
      const legacy = (await ui.query(queue)).some(text => text.includes(messages[0])) || (await ui.query(editor)).includes(messages[0])
      if (legacy) skip('queue and steer')
    }
    assert.ok(sent, 'The busy composer did not submit a durable queue request')
    for (const text of messages.slice(1)) await pressSend(text, 'Enter')
    const inOrder = expected => wait(`queued rows in order: ${expected.join(', ')}`, async () => {
      const entries = await ui.query(queue)
      return entries.length === expected.length && expected.every((text, i) => entries[i].includes(text))
    })
    await inOrder(messages)
    await ui.shot('11-queued-before-reload')
    await ui.reload()
    assert.equal(await ui.path(), path)
    await inOrder(messages)
    await ui.shot('11-queued-after-reload')
    const removedId = await ui.probe(selector => [...document.querySelectorAll(selector)].at(-1)?.dataset.queuedItemId, queue)
    assert.ok(removedId, 'The last queued message has no Remove action target')
    await ui.clickCss(`${queue}[data-queued-item-id=${JSON.stringify(removedId)}] button[aria-label="Remove"]`)
    const delivered = messages.slice(0, -1)
    await wait('Remove to dismiss only the fourth queued message', async () => !(await ui.query(queue)).some(row => row.includes(messages.at(-1))))
    await ui.reply(`Echo: ${delivered.at(-1)}`, 35_000)
    await idle()
    for (const text of delivered) await ui.reply(`Echo: ${text}`)
    const turns = await ui.query('[data-message-role="user"]')
    const positions = delivered.map(text => turns.findIndex(row => row.includes(text)))
    assert.ok(positions.every((index, i) => index >= 0 && (!i || index > positions[i - 1])), 'The three surviving sends did not run in FIFO order')
    assert.ok(!turns.some(row => row.includes(messages.at(-1))), 'The removed message ran')
    await ui.shot('11-queue-delivered')
  }
  const proveSteer = async () => {
    await openFixtureChat('Hosted steering proof')
    await turn('write /shared/notes.txt with Hosted queue boundary fixture', 'Guest file written.')
    const steeringStart = network.sends.length
    await ui.send('Queue proof tool boundary')
    await visible('button[aria-label="Stop"]')
    await pressSend('steer marker: Hosted steering correction', `${ui.mod}+Enter`)
    await wait('the steering request during the active turn', async () =>
      network.sends.slice(steeringStart).includes('steer') && await ui.has('button[aria-label="Stop"]'), 4_000)
    await ui.reply('Saw steer: Hosted steering correction', 35_000)
    await idle()
  }
  await run(10, async () => {
    const failures = []
    for (const [label, prove] of [['queue', proveQueue], ['steer', proveSteer]]) {
      try {
        await prove()
      } catch (error) {
        if (error.message === 'queue and steer not available') throw error
        const shot = await ui.shot(`11-${label}-failed`).catch(() => undefined)
        failures.push(`${label}: ${error.message}${shot ? ` (${shot})` : ''}`)
      }
    }
    assert.equal(failures.length, 0, failures.join('; '))
    return 'three queued turns survived reload, ran in order, and the removed fourth did not run; the active turn saw the steering correction'
  })

  await run(11, async () => {
    assert.ok(witness.offered.size, 'No model tool inventory was observed for feature detection')
    if (!witness.offered.has('subagent')) skip('delegation')
    await openFixtureChat('Hosted delegation proof')
    await ui.send('delegate: run in /shared: sleep 24; printf first-hosted-child | run in /shared: sleep 24; printf second-hosted-child')
    const parent = await sessionPath()
    const expand = async () => {
      await visible('[data-testid="subagent-tracker-toggle"]')
      if (await ui.has('[data-testid="subagent-tracker-toggle"][aria-expanded="false"]')) await ui.clickCss('[data-testid="subagent-tracker-toggle"]')
    }
    const active = `${tracker}[data-subagent-tracker-kind="working"]`
    const both = async () => {
      await expand()
      return wait('both parallel child tasks showing live progress', async () => {
        const labels = await ui.query(active)
        return [1, 2].every(index => labels.some(label => label.includes(`Delegated task ${index}`)))
      })
    }
    await both()
    await ui.shot('12-children-before-reload')
    await ui.reload()
    await both()
    await ui.shot('12-children-after-reload')
    const children = await ui.probe(selector => [...document.querySelectorAll(selector)].map(row => ({ id: row.dataset.subagentSessionId, task: row.innerText })), active)
    const first = children.find(row => row.task.includes('Delegated task 1'))
    const second = children.find(row => row.task.includes('Delegated task 2'))
    assert.ok(first?.id && second?.id && first.id !== second.id)
    const row = id => `${tracker}[data-subagent-session-id=${JSON.stringify(id)}]`
    await ui.clickCss(`${row(second.id)} [data-subagent-tracker-open]`)
    await wait('the second child conversation opens', async () => (await ui.path()).endsWith(`/session/${second.id}`))
    await ui.see('second-hosted-child')
    await ui.click(button(/^Back to /))
    await wait('Back returns to the parent conversation', async () => await ui.path() === parent)
    await expand()
    await ui.clickCss(`${row(first.id)} [data-subagent-tracker-stop]`)
    await shown(row(first.id), 'Stopped')
    assert.ok(!(await ui.query(row(second.id))).some(label => label.includes('Stopped')), 'Stopping one child also stopped its sibling')
    await ui.reply('second-hosted-child', 35_000)
    await idle()
    return 'both child rows survived reload, the second child opened and returned, and only the first child stopped'
  })

  await run(12, async () => {
    assert.ok(witness.offered.size, 'No model tool inventory was observed for feature detection')
    if (!witness.offered.has('cloud_connector_act')) skip('connector write')
    await openFixtureChat('Hosted connector proof')
    const calls = witness.connectorCalls
    assert.ok(Array.isArray(calls), 'Refusing to send a connector write without the loopback fake')
    const start = calls.length
    const ask = async () => {
      await ui.send(fixturePrompt)
      await showApproval('create issue', 'account')
      await ui.click(button('Request details'))
      await showApproval(fakeCapability, JSON.stringify(fixtureArgs))
    }
    await ask()
    await ui.shot('13-connector-approval')
    await ui.click(button('Deny'))
    await idle()
    assert.equal(calls.length, start, 'Deny called the fake connector')
    await ask()
    await ui.click(button('Allow once'))
    await ui.reply(result)
    await idle()
    assert.equal(calls.length, start + 1, 'Allow once did not produce exactly one fake connector call')
    const replyId = await ui.probe((selector, value) => [...document.querySelectorAll(selector)].findLast(node => node.innerText.includes(value))?.closest('[data-message-id]')?.dataset.messageId, assistantProse, result)
    assert.ok(replyId, 'No readable assistant result for the connector action')
    const group = `[class~="group/message-group"]:has([data-message-id=${JSON.stringify(replyId)}])`
    if (await ui.has(`${group} button[aria-expanded="false"]`)) await ui.clickCss(`${group} button[aria-expanded="false"]`)
    await wait('a readable create issue activity row', async () => (await ui.query(`${group} [data-text-step], ${group} [data-text-step-row]`)).some(text => /create[ _-]*issue|created.*issue/i.test(text)))
    return 'Deny made zero calls; Allow once made exactly one loopback write and showed its result'
  })

  await run(13, async () => {
    assert.ok(witness.offered.size, 'No model tool inventory was observed for feature detection')
    if (!witness.offered.has('run_script')) skip('Code Mode')
    await openFixtureChat('Hosted script proof')
    await turn('write /shared/script-source.txt with Hosted script input', 'Guest file written.')
    await mode('Auto', 'Ask before actions')
    const code = 'const source = await tools.read({path:"/shared/script-source.txt"}); await tools.write({path:"/shared/script-output.txt",content:source}); return "Hosted script completed";'
    try {
      await ui.send(`script: ${code}`)
      await showApproval('Run a script', code)
      await ui.click(button('Allow once'))
      await showApproval('read', '/shared/script-source.txt')
      await ui.click(button('Allow once'))
      await showApproval('Write', '/shared/script-output.txt', 'Hosted script input')
      await ui.shot('14-script-write-approval')
      await ui.click(button('Allow once'))
      await ui.reply('Hosted script completed')
      await idle()
    } finally {
      if (await ui.has('button[aria-label="Approvals: Ask before actions"]')) await mode('Ask before actions', 'Auto')
    }
    await turn('read /shared/script-output.txt', 'Hosted script input')
    await ui.send('script: try { await tools.shell({cwd:"/shared",command:"chmod -R u+w ."}); } catch { return "Hosted script action declined"; }')
    await showApproval('chmod -R u+w .', 'OpenWork paused because this can change permissions or ownership broadly')
    await ui.shot('14-script-caution')
    await ui.click(button('Deny'))
    await ui.reply('Hosted script action declined')
    await idle()
    return 'script, read, and write needed separate approvals; the risky nested command stated its caution and was denied'
  })
}
