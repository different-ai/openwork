import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { assistantProse, button, editor } from './bench-hosted-browser.mjs'

const long = 'Stream the hosted queue sample'
const delegated = 'Run two hosted parity tasks'
const connector = 'Create the hosted parity issue'
const script = 'Run the hosted parity script'
const first = 'Hosted parity child one'
const second = 'Hosted parity child two'
const issue = 'Local connector fixture'
const result = 'Local issue created once'
const fakeCapability = 'mcp:emc_fixture:create_issue'
const queue = '[data-queued-item-id]'
const scriptSource = 'await tools.write({path:"/shared/script-parity.txt",content:"Script parity content"}); const text = await tools.read({path:"/shared/script-parity.txt"}); await tools.shell({cwd:"/shared",command:"rm -rf /shared/parity-nonexistent"}); return text;'

export function gapCompletion({ prompt, offered, toolCall, turn, messages }) {
  if (prompt === long || prompt === first || prompt === second) {
    return { chunks: Array.from({ length: 34 }, (_, i) => i ? ` ${i}` : `${prompt} running:`), cadence: 650, finish: 'stop' }
  }
  if (messages.at(-1)?.role === 'tool') {
    if (prompt === delegated) return { delta: { content: 'Parity child tasks finished' }, finish: 'stop' }
    if (prompt === script || prompt === connector) {
      const content = messages.at(-1).content
      const text = typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n')
      return { delta: { content: text }, finish: 'stop' }
    }
  }
  if (prompt === delegated && offered('task')) {
    return { delta: { tool_calls: [first, second].map((description, index) => ({
      index, id: `call_task_${turn}_${index}`, type: 'function', function: {
        name: 'task', arguments: JSON.stringify({ description, prompt: description, agent: 'general' }),
      },
    })) }, finish: 'tool_calls' }
  }
  if (prompt === connector && offered('cloud_connector_act')) {
    return toolCall('cloud_connector_act', { name: fakeCapability, schemaDigest: `sha256:${'0'.repeat(64)}`, arguments: { title: issue } })
  }
  if (prompt === script && offered('run_script')) return toolCall('run_script', { code: scriptSource })
}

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
        assert.equal(action.action, 'call')
        assert.equal(action.name, fakeCapability)
        assert.deepEqual(action.arguments, { title: issue })
        assert.equal(action.write, true)
        calls.push(action.idempotencyKey)
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ outcome: 'completed', text: result }))
      } catch { response.writeHead(500).end() }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    witness.connectorCalls = calls
    return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) }
  } }
}

export async function runGapSteps({ run, ui, network, witness, turn, idle, mode, showApproval, visible, shown, wait, skip }) {
  await run(10, async () => {
    const count = network.sends.length
    await ui.send(long)
    await visible('button[aria-label="Stop"]')
    const names = ['hosted queue first', 'hosted queue second', 'hosted queue last', 'hosted queue remove']
    await ui.fill(names[0])
    await ui.press('Enter')
    const delivery = await wait('a server-backed queue admission or the existing wait notice', async () => {
      const text = await ui.body()
      if (network.sends.slice(count).includes('queue')) return 'queue'
      if (text.includes('Wait for this turn to finish before sending.')) return 'absent'
      return null
    }, 3500).catch(() => null)
    if (delivery !== 'queue') {
      const retainedDraft = (await ui.query(editor)).some(text => text.includes(names[0]))
      const localOnly = (await ui.query(queue)).some(text => text.includes(names[0]))
      if (localOnly) await ui.clickCss(`${queue} button[aria-label="Remove"]`)
      await ui.click(button('Stop'))
      await idle()
      if (delivery === 'absent' || retainedDraft || localOnly) skip('queue and steer')
      assert.fail('The composer lost a busy message without admitting it to the queue')
    }
    for (const name of names.slice(1)) { await ui.fill(name); await ui.press('Enter') }
    await wait('visible queued items in send order', async () => {
      const items = await ui.query(queue)
      return names.every((name, i) => items[i]?.includes(name))
    })
    await ui.reload()
    await wait('the durable queue after reload', async () => {
      const items = await ui.query(queue)
      return names.every((name, i) => items[i]?.includes(name))
    })
    const beforeRemoval = await ui.probe(selector => [...document.querySelectorAll(selector)].map(node => node.dataset.queuedItemId), queue)
    await ui.clickCss(`${queue}[data-queued-item-id=${JSON.stringify(beforeRemoval.at(-1))}] button[aria-label="Remove"]`)
    await wait('the removed item disappears', async () => !(await ui.query(queue)).some(text => text.includes(names.at(-1))))
    await ui.fill('hosted steer witness')
    await ui.press(`${ui.mod}+Enter`)
    await wait('a native steer while the turn is still active', async () => network.sends.slice(count).includes('steer') && await ui.has('button[aria-label="Stop"]'))
    await ui.reply('hosted steer witness', 35_000)
    await ui.reply(`Echo: ${names[2]}`, 35_000)
    const rows = await ui.query(assistantProse)
    const position = text => rows.findIndex(row => row.includes(text))
    assert.ok(position('hosted steer witness') >= 0 && position('hosted steer witness') < position(`Echo: ${names[0]}`))
    const delivered = names.slice(0, -1).map(name => position(`Echo: ${name}`))
    assert.ok(delivered.every((index, i) => index >= 0 && (!i || index > delivered[i - 1])))
    assert.equal(position(`Echo: ${names.at(-1)}`), -1)
  })
  await run(11, async () => {
    if (!witness.offered.has('task')) skip('delegation')
    const parent = await ui.path()
    await ui.send(delegated)
    const childRow = '[data-subagent-run][data-subagent-session-id]'
    const both = () => wait('both child progress rows', async () => {
      const rows = await ui.query(childRow)
      return [first, second].every(label => rows.some(row => row.includes(label) && /running|working|in progress/i.test(row)))
    })
    await both()
    await ui.reload()
    await both()
    await ui.click(button(`${first}. Open sub-agent chat`))
    await wait('a child conversation', async () => {
      const text = await ui.body()
      return text.includes(first) && /parent|back/i.test(text)
    })
    await ui.click(button(/parent (chat|conversation)|back/i))
    assert.equal(await ui.path(), parent)
    await ui.click(button(`${first}. Stop sub-agent`))
    await shown(childRow, 'Stopped')
    await ui.reply('Parity child tasks finished', 35_000)
  })
  await run(12, async () => {
    if (!witness.offered.has('cloud_connector_act')) skip('connector write')
    const calls = witness.connectorCalls
    assert.ok(Array.isArray(calls), 'Refusing to send a connector write without the loopback fake and its call witness')
    const start = calls.length
    const ask = async () => {
      await ui.send(connector)
      await showApproval('create issue', 'account')
      await ui.click(button('Request details'))
      await showApproval(fakeCapability, JSON.stringify({ title: issue }))
    }
    await ask()
    await ui.shot('13-connector-approval')
    await ui.click(button('Deny'))
    await idle()
    assert.equal(calls.length, start)
    await ask()
    await ui.click(button('Allow once'))
    await ui.reply(result)
    await idle()
    assert.equal(calls.length, start + 1)
    await shown('[data-message-role="assistant"]', result)
  })
  await run(13, async () => {
    if (!witness.offered.has('run_script')) skip('Code Mode')
    await mode('Auto', 'Ask before actions')
    try {
      await ui.send(script)
      await showApproval(scriptSource)
      await ui.click(button('Allow once'))
      await showApproval('Write', 'script-parity.txt', 'Script parity content')
      await ui.click(button('Allow once'))
      await showApproval('read', 'script-parity.txt')
      await ui.click(button('Allow once'))
      await showApproval('rm -rf /shared/parity-nonexistent', 'OpenWork paused because')
      const caution = (await ui.query('[data-permission-approval]')).join(' ')
      assert.match(caution, /paused because[^.]+(?:delet|remov)/i, 'Risky nested shell action must explain its caution')
      await ui.shot('14-script-caution')
      await ui.click(button('Deny'))
      await idle()
    } finally {
      await mode('Ask before actions', 'Auto')
    }
    await turn('read /shared/script-parity.txt', 'Script parity content')
  })
}
