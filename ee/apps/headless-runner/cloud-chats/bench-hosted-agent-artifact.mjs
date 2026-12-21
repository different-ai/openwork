import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { button, editor, eventually, menuItem, routePattern, withChrome } from './bench-hosted-browser.mjs'
import { startLocalCloud } from './local.mjs'
import { testModelPrompt } from './test-model.mjs'

const original = 'To-do tracker'
const renamed = 'Team tracker'
const deniedTitle = 'Denied tracker'
const allowedTitle = 'Approved tracker'
const todo = 'Review the sample'
const createPrompt = 'Make me a to-do tracker I can add rows to.'
const renamePrompt = 'Rename it to Team tracker.'
const planPrompt = 'Make another artifact called Plan tracker.'
const denyPrompt = `Make another artifact called ${deniedTitle}.`
const allowPrompt = `Make another artifact called ${allowedTitle}.`
const planRefusal = 'Plan is read-only. Switch to Build to make changes'
const created = 'Your tracker is ready; use Add row to save a to-do.'
const updated = 'I renamed it to Team tracker and kept its saved rows.'
const denied = 'The artifact was not created.'
const planned = 'The artifact was not created in Plan mode.'
const allowed = 'I created Approved tracker.'
const description = 'See saved to-dos and add a row.'
const storage = { collections: [{ name: 'todos', scope: 'personal', fields: [{ name: 'title', type: 'text', required: true }] }] }
const reactSource = `export default function Tracker({ app, result }) {
  const [rows, setRows] = React.useState(null)
  const [error, setError] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  React.useEffect(() => {
    if (result === undefined) return
    if (!app.getHostCapabilities()?.serverTools || result?._meta?.['openwork/storage']?.available === false) {
      setError('Saved data is unavailable. Try again later.'); return
    }
    app.callServerTool({ name: 'storage_read', arguments: { collection: 'todos' } })
      .then(answer => {
        if (!answer.structuredContent?.rows) throw new Error('Read failed')
        setRows(answer.structuredContent.rows)
      }).catch(() => setError('Could not load saved rows.'))
  }, [result])
  async function add() {
    setSaving(true)
    try {
      const answer = await app.callServerTool({ name: 'storage_write',
        arguments: { collection: 'todos', action: 'insert', values: { title: ${JSON.stringify(todo)} } } })
      if (!answer.structuredContent?.row) throw new Error('Save failed')
      setRows(previous => [...previous, answer.structuredContent.row])
    } catch { setError('Could not save the row.') }
    finally { setSaving(false) }
  }
  return <main>
    <p>{rows === null ? 'Loading saved rows' : rows.length + ' saved'}</p>
    {error && <p role="alert">{error}</p>}
    <ul>{rows?.map(row => <li key={row.id}>{row.values.title}</li>)}</ul>
    <button type="button" style={{ width: '100%', height: 80 }} disabled={rows === null || saving} onClick={add}>Add row</button>
  </main>
}`
const creationArgs = title => ({ title, reactSource, textFallback: description, storage })
const states = new Map([createPrompt, renamePrompt, planPrompt, denyPrompt, allowPrompt].map(prompt => [prompt, { requests: 0, calls: [] }]))
const counts = { passed: 0, failed: 0 }
let agentCalls = 0
async function observeDenCallbacks({ denUrl }) {
  const origin = new URL(denUrl)
  assert.equal(origin.hostname, '127.0.0.1')
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, origin)
      if (url.origin !== origin.origin || !url.pathname.startsWith('/v1/internal/cloud-chats/')) {
        response.writeHead(404).end()
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/internal/cloud-chats/agent/call') agentCalls++
      const headers = new Headers(request.headers)
      for (const name of ['host', 'connection', 'transfer-encoding']) headers.delete(name)
      const upstream = await fetch(url, {
        method: request.method, headers, redirect: 'error', signal: AbortSignal.timeout(50_000),
        ...(request.method === 'POST' ? { body: request, duplex: 'half' } : {}),
      })
      const body = Buffer.from(await upstream.arrayBuffer())
      response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' }).end(body)
    } catch {
      response.writeHead(502).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }) }
}
const stop = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop.abort(new Error(`Interrupted by ${signal}`)))

function contents(value) {
  if (Array.isArray(value)) return value.map(contents).join('\n')
  if (typeof value === 'string') return value
  return value?.text ?? ''
}
const sharedTools = new Set(['search_capabilities', 'prepare_app', 'create_app', 'read_app', 'update_app', 'execute_capability'])
const measurements = {}
const isSummaryRequest = prompt => /^(?:You MUST summarize the conversation above|Update the existing checkpoint|The previous response did not fill in the required summary template)/.test(prompt)
const isCheckpoint = prompt => prompt.trimStart().startsWith('<conversation-checkpoint>')
let activePrompt
function onModelRequest({ messages, tools }) {
  const prompt = testModelPrompt(messages.findLast(message => message.role === 'user')?.content)
  if (states.has(prompt)) activePrompt = prompt
  const state = states.get(activePrompt)
  if (state && (prompt === activePrompt || isCheckpoint(prompt) || isSummaryRequest(prompt))) {
    state.requests++
    for (const message of messages) {
      const call = state.pending?.get(message.tool_call_id)
      if (message.role === 'tool' && call) {
        state.results ??= new Map()
        state.results.set(call, toolResult(message.content))
      }
    }
  }
  if (prompt === createPrompt && measurements.sharedToolChars === undefined) {
    const definitions = (tools ?? []).map(tool => tool.function).filter(tool => sharedTools.has(tool?.name))
    measurements.sharedToolCount = definitions.length
    measurements.sharedToolChars = JSON.stringify(definitions.map(({ name, description, parameters }) => ({ name, description, parameters }))).length
  }
  if (measurements.preparationChars === undefined) {
    const calls = messages.flatMap(message => message.tool_calls ?? []).filter(call => call.function?.name === 'prepare_app')
    const preparation = messages.find(message => message.role === 'tool' && calls.some(call => call.id === message.tool_call_id))
    if (preparation) measurements.preparationChars = contents(preparation.content).length
  }
  if (isSummaryRequest(prompt)) measurements.summarized = true
}

// The chat engine can wrap the MCP result as JSON text in an OpenAI tool message.
function toolResult(value) {
  if (typeof value === 'string') {
    try { return toolResult(JSON.parse(value)) } catch { return value }
  }
  if (Array.isArray(value)) return toolResult(contents(value))
  if (value?.structuredContent) return value.structuredContent
  if (value?.app || value?.preparationId) return value
  if (value?.metadata?.['openwork/mcpApp']) return value
  if (value?.content) return toolResult(value.content)
  return value
}
function appId(value) {
  return value?.app?.appId ?? value?.metadata?.['openwork/mcpApp']?.connectionId ??
    /\/mcp\/agent\/connections\/([a-z0-9_]+)/i.exec(contents(value?.content ?? value))?.[1]
}
function missingResult(name, value, expected) {
  const text = typeof value === 'string' ? value : contents(value?.content)
  const code = value?.error ?? value?.code ?? /"error"\s*:\s*"([a-z][a-z0-9_]+)"/i.exec(text)?.[1]
  if (typeof code === 'string' && /^[a-z][a-z0-9_]{1,63}$/.test(code)) return `${name} was refused (${code})`
  const message = /OpenWork tools are temporarily unavailable|Could not confirm whether OpenWork made this change|That OpenWork tool is not available|Invalid OpenWork tool arguments|You do not have access to this OpenWork action/.exec(text)?.[0]
  return `${name} did not return ${expected}${message ? `: ${message}` : ''}`
}

function modelCompletion({ prompt, offered, toolCall }) {
  const answer = content => ({ delta: { content }, finish: 'stop' })
  if (isSummaryRequest(prompt) && activePrompt) {
    const completed = [...(states.get(activePrompt).results?.keys() ?? [])]
    return answer(`## Objective\n- ${activePrompt}\n\n## Work State\n- Tool results received: ${completed.join(', ') || 'none'}.`)
  }
  if (isCheckpoint(prompt)) prompt = activePrompt
  const state = states.get(prompt)
  if (!state) return
  const outputs = state.calls.filter(name => state.results?.has(name)).map(name => state.results.get(name))
  const fail = reason => { state.failure = reason; return answer('I could not complete the artifact request.') }
  const call = (name, args) => {
    if (!offered(name)) return fail(`Cloud engine did not offer ${name} to the offline model`)
    if (state.calls.includes(name)) return fail(`No ${name} result reached the offline model before continuation`)
    const completion = toolCall(name, args)
    state.pending ??= new Map()
    state.pending.set(completion.delta.tool_calls[0].id, name)
    state.calls.push(name)
    return completion
  }
  if (prompt === createPrompt) {
    if (!outputs.length) return call('prepare_app', { title: original, description, storage })
    const preparationId = outputs[0]?.preparationId
    if (!preparationId) return fail(missingResult('prepare_app', outputs[0], 'a preparation ID to the model'))
    if (outputs.length === 1) return call('create_app', { ...creationArgs(original), preparationId })
    state.appId = appId(outputs[1])
    if (!state.appId) return fail(missingResult('create_app', outputs[1], 'an artifact ID or launch to the model'))
    return answer(created)
  }
  if (prompt === renamePrompt) {
    const id = states.get(createPrompt).appId
    if (!id) return fail('The first create_app response did not identify an artifact to read')
    if (!outputs.length) return call('read_app', { appId: id })
    const { app, reactSource: source } = outputs[0] ?? {}
    if (app?.appId !== id || !app?.revisionId || typeof source !== 'string') return fail(missingResult('read_app', outputs[0], 'the same artifact, its revision, and source'))
    if (outputs.length === 1) return call('update_app', { appId: id, expectedRevisionId: app.revisionId, title: renamed, reactSource: source, textFallback: description })
    if (appId(outputs[1]) && appId(outputs[1]) !== id) return fail('update_app returned a different artifact')
    if (!appId(outputs[1]) && !contents(outputs[1]).includes(`Updated ${renamed}`)) return fail(missingResult('update_app', outputs[1], 'confirmation of the rename'))
    return answer(updated)
  }
  const title = prompt === planPrompt ? 'Plan tracker' : prompt === denyPrompt ? deniedTitle : allowedTitle
  if (!outputs.length) return call('create_app', creationArgs(title))
  const saved = Boolean(appId(outputs[0]))
  if (prompt === allowPrompt) return saved ? answer(allowed) : fail('create_app did not confirm publication after Allow once')
  if (saved) return fail('create_app published an artifact even though permission was withheld')
  return answer(prompt === planPrompt ? planned : denied)
}

async function beat(ui, name, action, prerequisite) {
  let passed = true
  let detail
  try {
    stop.signal.throwIfAborted()
    if (prerequisite) throw new Error(`Blocked by ${prerequisite}`)
    detail = await action()
  } catch (error) { passed = false; detail = error.message }
  try {
    const path = await ui.shot(`${name}${passed ? '' : '-failed'}`)
    if (path) detail += `; screenshot: ${path}`
  } catch (error) { passed = false; detail += `; screenshot: ${error.message}` }
  counts[passed ? 'passed' : 'failed']++
  console.log(`HOSTED_AGENT_ARTIFACT ${name} ${passed ? 'PASS' : 'FAIL'}: ${detail}`)
  return passed
}

async function run(ui, traffic, cloud) {
  const model = '[data-composer-root] button[aria-label="Change model"][title="local-test"]'
  const approval = '[data-permission-approval]'
  const planMode = label => `[data-composer-root] button[title=${JSON.stringify(label)}]`
  const section = title => `[data-built-app-preview][aria-label=${JSON.stringify(`${title} preview`)}]`
  const frame = title => `${section(title)} iframe[src*="/mcp-apps/sandbox.html"]`
  const history = '[data-built-app-result] button[aria-label="Open preview"]:not(:disabled)'
  const ready = (selector, label, timeout = 12_000) => eventually(label, () => ui.has(selector), timeout)
  const knownArtifact = () => ready('[data-app-builder-step][data-app-creation-stage="ready"]', 'completed artifact activity in the chat')
  const chooseAgent = async (from, to) => {
    if (await ui.has(planMode(from))) {
      await ui.clickCss(planMode(from))
      await ui.click(menuItem(to))
    } else {
      await ui.click(button('Add files, skills, connectors, and more'))
      const search = '[data-composer-plus-menu] input'
      await ready(search, 'the composer Add menu')
      await ui.clickCss(search)
      await ui.type(to)
      await ui.click({ role: 'option', label: new RegExp(`^${to}(?:\\s|$)`) })
    }
    await ready(planMode(to), `${to} selected in the composer`)
  }
  const appReady = async (title, rows) => {
    await ready(section(title), `${title} auto-opened beside the chat`)
    await eventually(`${rows} saved rows in ${title}`, async () => {
      const url = await ui.probe(css => document.querySelector(css)?.src, frame(title))
      if (!url) return false
      const { targetInfos } = await ui.client.send('Target.getTargets')
      const target = targetInfos.find(info => info.type === 'iframe' && info.url === url)
      if (!target) return false
      const { sessionId } = await ui.client.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
      try {
        const { documents, strings } = await ui.client.send('DOMSnapshot.captureSnapshot', { computedStyles: [] }, { sessionId })
        return documents.some(({ layout }) => {
          const text = layout.text.map(index => strings[index])
          return text.includes(`${rows} saved`) && text.includes('Add row') && (rows === 0 || text.includes(todo))
        })
      } finally { await ui.client.send('Target.detachFromTarget', { sessionId }) }
    }, 20_000)
  }
  const listed = async () => {
    const peer = await ui.peer(`${cloud.web.url}/dashboard`)
    try {
      const list = '[data-artifacts-workspace] section[aria-label="Artifacts"]'
      const entry = `${list} button[aria-label^="Open "]`
      const { names } = await eventually('the current Artifacts list', async () => {
        if (!await peer.has(list) || await peer.has('[aria-label="Loading artifacts"]')) return false
        const body = await peer.body()
        assert.ok(!body.includes('Some artifacts could not be loaded.'), 'The Artifacts list reported a load error')
        const names = (await peer.query(entry)).sort()
        return names.length || body.includes('No artifacts yet.') ? { names } : false
      }, 35_000)
      return names
    } finally { await peer.close() }
  }
  const waitForCall = async (prompt, name) => {
    const state = states.get(prompt)
    await eventually(`offline model request for ${name}`, () => state.failure || state.calls.includes(name), 40_000)
    if (state.failure) throw new Error(state.failure)
  }
  const approvalFor = async (prompt, name, action, title) => {
    await waitForCall(prompt, name)
    const state = states.get(prompt)
    const toolsDetail = name === 'create_app' ? /It (?:uses no connected tools|can use:)/ : /It (?:keeps its current tools|uses no connected tools|can use:)/
    await eventually(`the ${action} approval card for ${title}`, async () => state.failure ||
      (await ui.query(approval)).some(text => text.includes(`${action}:`) && text.includes(title) && toolsDetail.test(text) && text.includes('Allow once') && text.includes('Deny')), 20_000)
    if (state.failure) throw new Error(`No approval card: ${state.failure}`)
  }
  const finalAnswer = async (prompt, reply, calls) => {
    const state = states.get(prompt)
    await eventually(`the scripted ${calls.at(-1)} result`, async () =>
      state.failure || (state.requests > calls.length && (await ui.body()).includes(reply)), 40_000)
    if (state.failure) throw new Error(state.failure)
    await ui.reply(reply)
    await ui.waitIdle()
    assert.deepEqual(state.calls, calls)
    return state
  }

  const modelClick = '[data-testid="model-option-openwork-local-test"]'
  const catalogEmpty = 'button[aria-label="No models available"]'
  const waitForModel = async () => {
    const state = await eventually('the selected offline model or its catalog status', async () => {
      if (await ui.has(model)) return 'selected'
      if (await ui.has(modelClick)) return 'offered'
      return await ui.has(catalogEmpty) && 'empty'
    }, 30_000)
    if (state === 'offered') await ui.clickCss(modelClick)
    if (state === 'empty') {
      const path = '/v1/cloud/chats/engine/opencode2/api/model'
      const { chatCellEngineRequest } = await import('../../den-api/src/remote-sessions/chat-cell.ts')
      const [den, cell] = await Promise.all([
        cloud.request('GET', path),
        chatCellEngineRequest({ organizationId: cloud.orgId, userId: cloud.owner.userId }, { method: 'GET', path: '/api/model' })
          .then(async response => ({ status: response.status, body: await response.json() })),
      ])
      const summarize = ({ status, body }) => ({ status, models: Array.isArray(body?.data) ? body.data.length : null })
      const evidence = { den: summarize(den), cell: summarize(cell) }
      console.log('HOSTED_AGENT_ARTIFACT MODEL_CATALOG', JSON.stringify(evidence))
      assert.ok(evidence.den.status === 200 && evidence.den.models > 0,
        `The hosted composer showed No models available: Den HTTP ${evidence.den.status}, ${evidence.den.models} models; cell HTTP ${evidence.cell.status}, ${evidence.cell.models} models`)
      if (!await ui.has('[data-testid="model-catalog-empty"]')) await ui.clickCss(catalogEmpty)
      await ui.clickCss('[data-testid="model-catalog-empty"] button')
      await eventually('the offline model after Check again', async () => await ui.has(model) || await ui.has(modelClick), 20_000)
      if (!await ui.has(model)) await ui.clickCss(modelClick)
    }
    await ready(model, 'the selected offline model')
  }
  let timeOrigin
  let chatPath
  const built = await beat(ui, '01-signed-in-and-built', async () => {
    await ready(editor, 'the hosted Cloud composer', 65_000)
    await waitForModel()
    if (await ui.has('input[placeholder="Search models..."]')) await ui.press('Escape')
    const catalog = await cloud.request('GET', '/v1/cloud/chats/engine/opencode2/api/model')
    assert.equal(catalog.status, 200)
    measurements.contextTokens = catalog.body?.data?.find(item => item.id === cloud.modelId)?.limit?.context ?? null
    timeOrigin = await ui.probe(() => performance.timeOrigin)
    await ui.send(createPrompt)
    await approvalFor(createPrompt, 'create_app', 'Create an artifact', original)
    assert.ok(!await ui.has(section(original)), 'The artifact appeared before approval')
    await ui.shot('01-create-approval')
    await ui.click(button('Allow once'))
    const state = await finalAnswer(createPrompt, created, ['prepare_app', 'create_app'])
    assert.equal(agentCalls, 2, 'Did not observe exactly one preparation and one approved creation at Den')
    chatPath = await eventually('the saved chat route', async () => {
      const path = await ui.path()
      return routePattern.test(path) && path
    })
    return `${state.requests} inference requests; prepare_app, one-time approval, and create_app completed; assistant confirmed creation`
  })
  const opened = await beat(ui, '02-completed-and-auto-opened', async () => {
    await knownArtifact()
    await ui.clickCss('[data-app-builder-step][data-app-creation-stage="ready"] > div > button[aria-expanded="false"]')
    await eventually('the completed preparation and creation steps', async () => {
      const done = await ui.query('[data-app-builder-checklist] [data-checklist-state="done"]')
      return done.includes('No tools needed') && done.includes('Built and verified')
    })
    await appReady(original, 0)
    assert.equal(await ui.probe(() => performance.timeOrigin), timeOrigin, 'The artifact did not open in the original document')
    return 'both tool steps completed in the chat; titled artifact opened with zero rows and no reload'
  }, !built && '01-signed-in-and-built')
  const persisted = await beat(ui, '03-added-and-persisted', async () => {
    const bounds = await ui.probe(css => {
      const node = document.querySelector(css)
      if (!node) return null
      node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      const { left, width, bottom } = node.getBoundingClientRect()
      return { x: left + width / 2, y: bottom - 40 }
    }, frame(original))
    assert.ok(bounds, 'The Add row artifact frame was not present')
    for (const type of ['mousePressed', 'mouseReleased']) {
      await ui.client.send('Input.dispatchMouseEvent', { type, ...bounds, button: 'left', clickCount: 1 })
    }
    await appReady(original, 1)
    await ui.reload()
    await ui.reply(created)
    assert.ok((await ui.path()) === chatPath, 'Reload did not restore the original conversation')
    await ready(history, 'the artifact offered in reloaded chat history')
    await ui.clickCss(history)
    await appReady(original, 1)
    return 'one row saved by Add row; the original chat reopened it with the same row after reload'
  }, !opened && '02-completed-and-auto-opened')
  const edited = await beat(ui, '04-renamed-with-row', async () => {
    await ui.send(renamePrompt)
    await approvalFor(renamePrompt, 'update_app', 'Update an artifact', renamed)
    assert.ok(!await ui.has(section(renamed)), 'The new title appeared before approval')
    await ui.shot('04-update-approval')
    await ui.click(button('Allow once'))
    const state = await finalAnswer(renamePrompt, updated, ['read_app', 'update_app'])
    await appReady(renamed, 1)
    return `${state.requests} inference requests; update used the revision and source read from the same artifact; one row retained`
  }, !persisted && '03-added-and-persisted')
  await beat(ui, '05-plan-refuses-creation', async () => {
    const before = await listed()
    assert.ok(before.includes(edited ? renamed : original), 'The existing tracker was missing from the baseline Artifacts list')
    await chooseAgent('Build', 'Plan')
    const beforeCalls = agentCalls
    let sawApproval = false
    await ui.send(planPrompt)
    await eventually('the Plan tracker activity reports the read-only refusal', async () => {
      sawApproval ||= await ui.has(approval)
      return (await ui.query('[data-app-builder-step]')).some(text => text.includes('Plan tracker') && text.includes(planRefusal))
    })
    assert.ok(!sawApproval && !await ui.has(approval), 'Plan displayed an approval card')
    assert.equal(agentCalls, beforeCalls, 'Plan dispatched an agent call to Den')
    assert.deepEqual(await listed(), before, 'Plan changed the Artifacts list')
    const state = await finalAnswer(planPrompt, planned, ['create_app'])
    return `${state.requests} inference requests; read-only refusal shown, no approval card or Den agent call; ${before.length} artifact(s) before and after`
  }, !built && '01-signed-in-and-built')
  await beat(ui, '06-default-mode-deny-and-allow-once', async () => {
    if (await ui.has(planMode('Plan'))) await chooseAgent('Plan', 'Build')
    const before = await listed()
    const ask = async (prompt, title) => {
      await ui.send(prompt)
      await approvalFor(prompt, 'create_app', 'Create an artifact', title)
    }
    await ask(denyPrompt, deniedTitle)
    await ui.shot('06-approval-card')
    assert.deepEqual(await listed(), before, 'The pending approval published an artifact')
    await ui.click(button('Deny'))
    await ui.waitIdle()
    const deniedState = states.get(denyPrompt)
    assert.ok(!deniedState.failure, deniedState.failure)
    assert.deepEqual(deniedState.calls, ['create_app'])
    assert.deepEqual(await listed(), before, 'Deny changed the Artifacts list')
    await ask(allowPrompt, allowedTitle)
    await ui.click(button('Allow once'))
    const allowedState = await finalAnswer(allowPrompt, allowed, ['create_app'])
    assert.deepEqual(await listed(), [...before, allowedTitle].sort(), 'Allow once did not add exactly one artifact')
    return `approval named the action and title; Deny added zero, Allow once added one (${deniedState.requests + allowedState.requests} inference requests)`
  }, !built && '01-signed-in-and-built')
  assert.equal(traffic.counts.instance + traffic.counts.resolve, 0, 'The hosted chat unexpectedly used Web VM endpoints')
}

assert.ok(process.cwd().endsWith('/apps/server'), 'Run from apps/server')
assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL && !process.env.OPENWORK_CHAT_MODEL_ID, 'Unset external model overrides')
const output = await mkdtemp(join(tmpdir(), 'hosted-agent-artifact-evidence-'))
const root = await mkdtemp(join(tmpdir(), 'hosted-agent-artifact-profile-'))
console.log(`Screenshots: ${output}`)
let cloud
try {
  cloud = await startLocalCloud({ root, hostedWeb: true, cloudChats: true, managedSandbox: true, onModelRequest, modelCompletion, testDenCallback: observeDenCallbacks })
  await withChrome(cloud, output, AbortSignal.any([stop.signal, AbortSignal.timeout(360_000)]), (ui, traffic) => run(ui, traffic, cloud))
} catch (error) {
  counts.failed++
  console.error('HOSTED_AGENT_ARTIFACT setup/run FAIL:', [error.message, error.cause?.message, error.cause?.cause?.message].filter(Boolean).join(': '))
} finally {
  try { await cloud?.close() } finally { await rm(root, { recursive: true, force: true }) }
}
console.log('HOSTED_AGENT_ARTIFACT_MODEL_SIZE', JSON.stringify(measurements))
console.log('HOSTED_AGENT_ARTIFACT_RESULT', JSON.stringify({ ...counts, modelRequests: [...states.values()].map(state => state.requests) }))
process.exitCode = counts.failed ? 1 : 0
