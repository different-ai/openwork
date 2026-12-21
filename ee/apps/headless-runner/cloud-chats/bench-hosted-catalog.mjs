import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startLocalCloud } from './local.mjs'
import { button, editor, eventually, routePattern, withChrome } from './bench-hosted-browser.mjs'

const stop = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop.abort(new Error(`Interrupted by ${signal}`)))
const modelPath = '/v1/cloud/chats/engine/opencode2/api/model'
const outage = { error: 'cloud_catalog_unavailable', message: 'Couldn’t load the Cloud chat models. Try again.', retryable: true }
const empty = { data: [] }
const prompt = 'Stream the parity sample'
const answer = 'First sample arrives before the final sample.'
const counts = { passed: 0, failed: 0 }

async function intercept(ui, mode) {
  const socket = new WebSocket(ui.client.webSocketDebuggerUrl)
  let next = 0
  const pending = new Map()
  const hits = []
  let failure
  const cmd = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 5000)
    pending.set(id, (error) => { clearTimeout(timer); error ? reject(new Error(error.message)) : resolve() })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const close = () => socket.close()
  socket.addEventListener('message', event => {
    const { id, method, error, params } = JSON.parse(String(event.data))
    if (id) { pending.get(id)?.(error); pending.delete(id); return }
    if (method !== 'Fetch.requestPaused') return
    const { request, requestId } = params
    if (request.method !== 'GET' || !new URL(request.url).pathname.endsWith(modelPath) || mode.value === 'healthy') {
      if (request.method === 'GET' && new URL(request.url).pathname.endsWith(modelPath)) hits.push('forwarded')
      void cmd('Fetch.continueRequest', { requestId }).catch(error => { failure ??= error })
      return
    }
    const status = mode.value === 'outage' ? 503 : 200
    const body = status === 503 ? outage : empty
    hits.push(status)
    void cmd('Fetch.fulfillRequest', { requestId, responseCode: status,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'cache-control', value: 'no-store' }],
      body: Buffer.from(JSON.stringify(body)).toString('base64'),
    }).catch(error => { failure ??= error })
  })
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Could not open catalog interceptor CDP socket')), 5000)
      socket.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Catalog interceptor CDP connection failed')) }, { once: true })
    })
    await cmd('Fetch.enable', { patterns: [{ urlPattern: `*${modelPath}*`, requestStage: 'Request' }] })
    return { hits, assertHealthy: () => assert.ifError(failure), async close() { try { await cmd('Fetch.disable') } finally { close() } } }
  } catch (error) { close(); throw error }
}

async function beat(ui, name, action) {
  let passed = true
  let detail
  try { stop.signal.throwIfAborted(); detail = await action() } catch (error) { passed = false; detail = error.message }
  try { const path = await ui.shot(`${name}${passed ? '' : '-failed'}`); if (path) detail += `; screenshot: ${path}` }
  catch (error) { passed = false; detail += `; screenshot: ${error.message}` }
  counts[passed ? 'passed' : 'failed']++
  console.log(`HOSTED_CATALOG ${name} ${passed ? 'PASS' : 'FAIL'}: ${detail}`)
  return passed
}

async function run(ui, traffic, cloud, inference) {
  const mode = { value: 'outage' }
  const fault = await intercept(ui, mode)
  const computer = '[data-testid="composer-computer-picker"]'
  const model = label => `button[aria-label=${JSON.stringify(label)}]`
  const draft = () => ui.query(editor)
  const modelOption = '[data-testid="model-option-openwork-local-test"]'
  const selected = 'button[aria-label="Change model"][title="local-test"]'
  const catalogRetry = '[data-testid="model-catalog-error"] button:not(:disabled)'
  const plain = /Couldn’t load (?:the (?:Cloud chat )?)?models(?: for Cloud chats)?\. Try again(?: shortly)?\./
  const generic = 'This model isn’t available in Cloud. Choose another model before sending.'
  const visible = (selector, label, timeout = 12000) => eventually(label, () => ui.has(selector), timeout)
  try {
    await ui.reload()
    await beat(ui, 'outage-chat-and-computer', async () => {
      await visible(editor, 'usable Cloud composer', 65000)
      await eventually('the intercepted catalog 503', () => fault.hits.includes(503))
      await visible(model('Models unavailable'), 'terminal Models unavailable control', 20000)
      const modelPopover = '[data-testid="composer-model-picker"], input[placeholder="Search models..."]'
      if (await ui.has(modelPopover)) await ui.press('Escape')
      await eventually('the model picker to close', async () => !await ui.has(modelPopover))
      assert.match(decodeURIComponent(await ui.path()), /^\/(?:session|workspace\/cloud:[^/]+\/session)$/)
      await ui.clickCss(computer)
      const row = `[data-computer-id=${JSON.stringify(cloud.registered.id)}]`
      await visible(row, 'registered test Computer in the picker')
      assert.ok((await ui.query(row)).some(text => text.includes(cloud.registered.label)))
      return `HTTP 503 witnessed; normal session route lists “${cloud.registered.label}”`
    })
    await ui.press('Escape')
    await beat(ui, 'outage-models-unavailable', async () => {
      await visible(model('Models unavailable'), 'Models unavailable control', 20000)
      await ui.click(button('Models unavailable'))
      await eventually('plain catalog error', async () => plain.test(await ui.body()))
      await eventually('visible Retry in the model picker', async () =>
        (await ui.query('[data-testid="model-catalog-error"] button')).includes('Retry'))
      return '“Models unavailable” opens a plain-language error and Retry'
    })
    await ui.press('Escape')
    await beat(ui, 'outage-send-blocked', async () => {
      const prior = { sends: traffic.sends.length, inference: inference.count }
      await ui.fill(prompt)
      await ui.press('Enter')
      await eventually('a model-specific send message', async () => {
        const text = await ui.body()
        return plain.test(text) || text.includes(generic)
      })
      assert.ok((await draft()).some(text => text.includes(prompt)), 'The blocked draft was not retained')
      assert.ok(!(await ui.query('[data-message-role="user"]')).some(text => text.includes(prompt)), 'The blocked draft appeared as sent')
      assert.equal(inference.count, prior.inference, 'Inference ran during the outage')
      assert.ok(plain.test(await ui.body()), `Draft stayed unsent and inference did not run, but the send message was “${generic}” instead of the catalog error`)
      return `Enter kept the draft and showed the catalog error; no inference ran (${traffic.sends.length - prior.sends} send requests)`
    })
    await ui.press('Escape')
    await beat(ui, 'retry-restores-model', async () => {
      await ui.click(button('Models unavailable'))
      await visible(catalogRetry, 'enabled model picker Retry')
      const path = await ui.path()
      const initial = fault.hits.length
      mode.value = 'healthy'
      await ui.clickCss(catalogRetry)
      await visible(modelOption, 'the picker offers local-test again', 20000)
      assert.ok(fault.hits.slice(initial).includes('forwarded'), 'Retry did not request the healthy catalog')
      assert.equal(await ui.path(), path)
      return 'Retry reached the real catalog and restored the local-test option without a reload'
    })
    await beat(ui, 'recovered-send-and-answer', async () => {
      const previous = inference.matches
      const alreadySelected = await ui.has(selected)
      if (alreadySelected) await ui.press('Escape')
      else await ui.clickCss(modelOption)
      await visible(selected, 'selected local-test model')
      assert.ok((await draft()).some(text => text.includes(prompt)), 'The recovered composer lost the held draft')
      await ui.click(button('Run task'))
      await eventually('the saved chat route', async () => routePattern.test(await ui.path()), 30000)
      await ui.reply(answer, 30000)
      assert.equal(inference.matches, previous + 1)
      return `${alreadySelected ? 'The model was already selected' : 'The member selected local-test'}. The offline model received the draft once and answered “${answer}”`
    })
    mode.value = 'empty'
    const beforeEmpty = fault.hits.length
    await ui.go(new URL('/session', cloud.web.url).href)
    await beat(ui, 'empty-no-models-available', async () => {
      await eventually('the intercepted empty catalog', () => fault.hits.slice(beforeEmpty).includes(200), 25000)
      await visible(model('No models available'), 'No models available control', 20000)
      await ui.click(button('No models available'))
      await visible('[data-testid="model-catalog-empty"]', 'empty catalog explanation')
      assert.ok((await ui.query('[data-testid="model-catalog-empty"] button')).includes('Check again'))
      assert.ok(!await ui.has('[data-testid="model-catalog-error"]'))
      return 'HTTP 200 with zero models shows “No models available” and Check again, not the outage notice'
    })
    fault.assertHealthy()
  } finally { await fault.close() }
}

assert.ok(process.cwd().endsWith('/apps/server'), 'Run from apps/server')
assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL && !process.env.OPENWORK_CHAT_MODEL_ID, 'Unset external model overrides')
const output = await mkdtemp(join(tmpdir(), 'hosted-catalog-evidence-'))
const root = await mkdtemp(join(tmpdir(), 'hosted-catalog-profile-'))
const inference = { count: 0, matches: 0 }
console.log(`Screenshots: ${output}`)
let cloud
try {
  cloud = await startLocalCloud({ root, hostedWeb: true, cloudChats: true, registeredTestComputer: true, managedSandbox: true,
    onModelRequest({ messages }) {
      inference.count++
      if (JSON.stringify(messages.findLast(message => message.role === 'user')?.content)?.includes(prompt)) inference.matches++
    },
  })
  await withChrome(cloud, output, AbortSignal.any([stop.signal, AbortSignal.timeout(210000)]), (ui, traffic) => run(ui, traffic, cloud, inference))
} catch (error) {
  counts.failed++
  console.error('HOSTED_CATALOG setup/run FAIL:', [error.message, error.cause?.message, error.cause?.cause?.message].filter(Boolean).join(': '))
} finally {
  try { await cloud?.close() } finally { await rm(root, { recursive: true, force: true }) }
}
console.log('HOSTED_CATALOG_RESULT', JSON.stringify(counts))
process.exitCode = counts.failed ? 1 : 0
