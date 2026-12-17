// From apps/server with the local fixture dependencies described in docs/features/cloud-chats:
// node --conditions=development --import tsx ../../ee/apps/headless-runner/cloud-chats/bench-open.mjs
// One BENCH_OPEN JSON line reports results; the 50 ms target is not an exit-code gate.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { constants } from 'node:fs'
import { mkdir, open, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const file = fileURLToPath(import.meta.url)
const warmCount = 20
const timeoutForOpen = 12_000
const defaultChrome = process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  : '/usr/bin/google-chrome'
const id = (prefix) => `${prefix}_${randomUUID().replaceAll('-', '')}`
let stage = 'validate invocation'

class BenchError extends Error {}
function requireThat(ok, message) {
  if (!ok) throw new BenchError(message)
}

async function waitFor(label, probe, timeout = 45_000) {
  const end = performance.now() + timeout
  while (performance.now() < end) {
    const value = await probe()
    if (value) return value
    await delay(100)
  }
  throw new BenchError(`Timed out waiting for ${label}.`)
}

function body(result, action) {
  requireThat(result.status === 200, `${action}: HTTP ${result.status}.`)
  return result.body
}

async function seedChat({ request }, label) {
  const title = process.argv.includes('--sidebar') ? (label === 'A' ? 'Quarterly planning' : 'Customer interview notes') : `Timing chat ${label}`
  const sessionId = id('ses')
  const messageId = id('msg')
  const marker = `BenchReply${label}${randomUUID().replaceAll('-', '').slice(0, 12)}`
  const reference = { cloudChat: true, sessionId }
  const listed = body(await request('POST', '/v1/cloud/chats', { sessionId, title }), 'Create fixture chat')
  requireThat(listed.sessionId === sessionId && listed.title === title, 'Fixture chat create returned a different chat.')
  const binding = body(await request('GET', `/v1/cloud/chats/${sessionId}/computer`), 'Check fixture Computer binding')
  requireThat(binding.computerId === null && binding.revision === null, 'Fixture chat is not unbound.')
  const accepted = body(await request('POST', '/v1/remote-sessions/send', {
    ...reference, messageId, expectedBindingRevision: binding.revision, prompt: `Echo exactly this marker: ${marker}`,
  }), 'Submit fixture turn')
  requireThat(accepted.target === 'cloud' && accepted.sessionId === sessionId && accepted.messageId === messageId
    && accepted.alreadyPresent === false, 'Fixture turn was not newly accepted by the Cloud runtime.')
  await waitFor('the fixture run to complete', async () => {
    const { runs } = body(await request('GET', `/v1/cloud/chats/${sessionId}/runs`), 'Read fixture run history')
    const run = runs.find((item) => item.messageId === messageId)
    requireThat(!run || !['failed', 'cancelled', 'waiting'].includes(run.status), 'Fixture run did not complete cleanly.')
    return run?.status === 'completed'
  })
  const snapshot = body(await request('POST', '/v1/remote-sessions/read', { ...reference, from: 'end', limit: 30 }), 'Verify persisted fixture transcript')
  const assistant = snapshot.messages.filter((message) => message.role === 'assistant' && message.text?.trim() === marker)
  requireThat(snapshot.target === 'cloud' && snapshot.sessionId === sessionId && snapshot.status === 'idle'
    && snapshot.messages.some((message) => message.id === messageId && message.role === 'user')
    && assistant.length === 1 && /^msg_[\w-]+$/.test(assistant[0].id), 'Expected one persisted assistant marker in an idle fixture chat.')
  return { label, title, sessionId, assistantId: assistant[0].id, marker }
}

function fixtureOrigin(href) {
  const url = new URL(href)
  requireThat(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port
    && href === url.origin, 'Expected the local fixture Web origin.')
  return url.origin
}

async function readFixtureReceipt(runDirectory, webOrigin) {
  const handle = await open(join(runDirectory, 'signin.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    requireThat(stat.isFile() && (stat.mode & 0o777) === 0o600 && stat.uid === process.getuid() && stat.size <= 4096,
      'Expected a small owned 0600 disposable sign-in receipt.')
    const { email, password, webUrl, signInUrl } = JSON.parse(await handle.readFile('utf8'))
    const form = new URL('/local-cloud-sign-in', webOrigin).href
    requireThat(webUrl === webOrigin && signInUrl === form && /^cloud-chat-[a-f0-9]+@example\.test$/.test(email)
      && typeof password === 'string' && password.startsWith('Local!2'), 'Invalid disposable fixture sign-in receipt.')
    return { email, password, form, web: new URL('/cloud-chats', webOrigin).href }
  } finally {
    await handle.close()
  }
}

async function runFixture() {
  requireThat((process.argv.length === 2 || (process.argv.length === 3 && ['--computers', '--sidebar'].includes(process.argv[2]))) && process.cwd().endsWith('/apps/server'), 'Run the fixture launcher from the checkout’s apps/server directory.')
  requireThat(!process.env.OPENWORK_CHAT_MODEL_URL?.trim() && !process.env.OPENWORK_CHAT_MODEL_ID?.trim(),
    'Unset external model overrides to use the offline test model.')
  const repo = resolve(process.cwd(), '../..')
  const chrome = process.env.CHROME_BIN || defaultChrome
  requireThat(chrome.startsWith('/'), 'CHROME_BIN must be an absolute executable path.')
  stage = 'boot isolated fixture'
  const { startLocalCloud } = await import(join(repo, 'ee/apps/headless-runner/cloud-chats/local.mjs'))
  const production = process.env.BENCH_PRODUCTION !== '0'
  const evidenceDir = process.env.OPENWORK_COMPUTER_EVIDENCE_DIR
  const cloud = await startLocalCloud({ web: production ? 'production' : true })
  await using runners = new AsyncDisposableStack()
  runners.defer(() => cloud.close())
  const computers = []
  {
    requireThat(cloud.modelId === 'local-test', 'Expected the bundled offline test model.')
    if (process.argv.includes('--computers')) {
      stage = 'register two disposable computers'
      const { startRegisteredTestComputer } = await import('./local-registered.mjs')
      for (const name of ['Test notebook', 'Test workstation']) {
        const note = `receipt-${randomUUID()}`
        const runner = await startRegisteredTestComputer({ ...cloud, root: cloud.runDirectory, consent: true, name, note })
        runners.defer(() => runner.close())
        computers.push({ id: runner.id, label: runner.label, note })
      }
    }
    const webOrigin = fixtureOrigin(cloud.web.url)
    stage = 'seed two assistant replies through local Den'
    const chats = []
    for (const label of ['A', 'B']) chats.push(await seedChat(cloud, label))
    stage = 'run the plain Node Chrome/CDP child'
    // Only the fresh run directory and synthetic chat selectors cross the pipe;
    // the disposable password never travels in argv, env, or output.
    const child = spawn(process.execPath, ['--conditions=development', '--experimental-transform-types', file, '--cdp-child', ...process.argv.slice(2)], {
      stdio: ['pipe', 'inherit', 'inherit'],
      env: Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL']
        .filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]])),
    })
    const exit = once(child, 'exit')
    const sent = new Promise((done, reject) => {
      child.stdin.once('error', reject)
      child.stdin.end(JSON.stringify({ repo, chrome, runDirectory: cloud.runDirectory, webOrigin, chats, production, computers, evidenceDir }), done)
    })
    const stop = () => child.kill('SIGTERM')
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    try {
      const [[code]] = await Promise.all([exit, sent])
      requireThat(code === 0, 'Chrome/CDP child failed; no complete benchmark.')
    } finally {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
    }
  }
}

// Executed in the actual Chrome document. The window capture listener sees the
// trusted click before React; all timing stays in the page's monotonic clock.
function armMeasurement(chat, maxWait) {
  const rowSelector = `[data-cloud-chats] button[title="${CSS.escape(chat.title)}"]`
  const id = CSS.escape(chat.sessionId)
  const replySelector = `[data-remote-session-surface="cloud:${id}"][data-cloud-native-session] `
    + `[data-cloud-native-surface] [data-session-surface-id="${id}"] `
    + `[data-message-role="assistant"][data-message-id="${CSS.escape(chat.assistantId)}"] [data-assistant-reply-prose]`
  const selected = () => new URLSearchParams(location.search).get('chat')
  const readable = () => {
    if (selected() !== chat.sessionId || document.visibilityState !== 'visible') return false
    const prose = document.querySelector(replySelector)
    if (!prose || !prose.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false
    const text = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT)
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      if (node.textContent.trim() !== chat.marker) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const rects = [...range.getClientRects()]
      return rects.length > 0 && rects.every(({ left, right, top, bottom, width, height }) => {
        if (!width || !height || left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) return false
        return node.parentElement.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
      })
    }
    return false
  }
  const button = document.querySelector(rowSelector)
  if (!button || button.matches(':disabled, [aria-disabled="true"]') || selected() === chat.sessionId) return null
  const rect = button.getBoundingClientRect()
  const point = { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
  if (!button.contains(document.elementFromPoint(point.x, point.y))) return null
  window.__benchOpenResult = new Promise((done) => {
    let frame = 0
    let clickAt = null
    let visibleAt = null
    let insertedAt
    const observer = new MutationObserver(() => {
      if (clickAt === null || insertedAt !== undefined) return
      const row = document.querySelector(replySelector)
      if (row?.textContent.includes(chat.marker)) insertedAt = performance.now() - clickAt
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    const finish = (result) => {
      observer.disconnect()
      result.domMs = insertedAt
      window.removeEventListener('click', onClick, true)
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      done(result)
    }
    const onFrame = () => {
      if (readable()) {
        const now = performance.now()
        // Two consecutive readable rAFs leave a rendering opportunity between
        // them. This bounds page paint; it is not a physical display timestamp.
        if (visibleAt !== null) return finish({ visibleMs: visibleAt - clickAt, paintOpportunityMs: now - clickAt })
        visibleAt = now
      } else {
        visibleAt = null
      }
      frame = requestAnimationFrame(onFrame)
    }
    const onClick = (event) => {
      if (!event.isTrusted || event.button !== 0 || !event.composedPath().includes(button)) return
      if (selected() === chat.sessionId) return finish({ error: 'The target was already selected before the trusted click.' })
      clickAt = event.timeStamp
      window.removeEventListener('click', onClick, true)
      frame = requestAnimationFrame(onFrame)
    }
    const timer = setTimeout(() => finish({ error: clickAt === null
      ? 'No trusted click reached the requested sidebar row.'
      : 'The selected assistant line did not become readable across two consecutive frames.' }), maxWait)
    window.addEventListener('click', onClick, true)
  })
  return point
}

function stats(samples, key) {
  const sorted = samples.map((sample) => sample[key]).sort((a, b) => a - b)
  const round = (ms) => Number(ms.toFixed(2))
  const p = (fraction) => round(sorted[Math.ceil(fraction * sorted.length) - 1])
  return { n: sorted.length, p50: p(0.5), p95: p(0.95), max: p(1) }
}

async function runBrowser() {
  stage = 'receive disposable fixture setup'
  let input = ''
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    input += chunk
    requireThat(input.length < 4096, 'Fixture setup is larger than expected.')
  }
  const { repo, chrome, runDirectory, webOrigin, chats, production, computers, evidenceDir } = JSON.parse(input)
  const signIn = await readFixtureReceipt(runDirectory, fixtureOrigin(webOrigin))
  const cdp = join(repo, 'evals/packages/cdp/src')
  const [{ browserScript }, { evaluate }, { clickTarget, typeText }, { attachSurface }] = await Promise.all([
    import(join(cdp, 'browser-script.ts')), import(join(cdp, 'cdp.ts')),
    import(join(cdp, 'input.ts')), import(join(cdp, 'surface.ts')),
  ])
  stage = 'launch fresh local Chrome'
  const profile = join(runDirectory, 'bench-chrome')
  await mkdir(profile, { mode: 0o700 })
  const proc = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-quic', '--use-mock-keychain', '--password-store=basic',
    '--proxy-server=http://127.0.0.1:1', `--proxy-bypass-list=<-loopback>;${new URL(webOrigin).host}`,
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--window-size=1440,1000', '--lang=en-US', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' })
  const exit = once(proc, 'exit').catch(() => undefined)
  const stop = () => proc.kill('SIGTERM')
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  let surface
  try {
    await once(proc, 'spawn')
    const port = await waitFor('the fresh Chrome debugger', async () => {
      requireThat(proc.exitCode === null && proc.signalCode === null, 'Chrome exited before opening the debugger.')
      const text = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error
        return ''
      })
      const [first] = text.split('\n')
      return /^\d{1,5}$/.test(first) && Number(first) > 0 && Number(first) < 65536 && first
    }, 15_000)
    surface = await attachSurface({ name: 'cloud-open-timing', kind: 'chrome', hostKind: 'local', cdpUrl: `http://127.0.0.1:${port}` })
    const { client } = surface
    const probe = (fn, ...args) => evaluate(client, browserScript(fn, args))
    const dispatch = (type, point, details = {}) => client.send('Input.dispatchMouseEvent', { type, ...point, ...details })
    await client.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await client.send('Page.bringToFront')

    stage = 'sign in to the local fixture in Chrome'
    const navigation = await client.send('Page.navigate', { url: signIn.form })
    requireThat(!navigation.errorText, 'Chrome could not navigate to the local sign-in form.')
    // Navigation may discard the first evaluation's execution context.
    await waitFor('the local sign-in form', () => probe((form) => location.href === form
      && Boolean(document.querySelector('form button[value="web"]:enabled')), signIn.form).catch(() => false))
    for (const [label, name, value] of [['Email', 'email', signIn.email], ['Password', 'password', signIn.password]]) {
      await clickTarget(surface, { role: 'textbox', label: new RegExp(`^${label}$`) })
      requireThat(await probe((form, name) => location.href === form && document.activeElement?.getAttribute('name') === name,
        signIn.form, name), 'The expected local sign-in field did not receive focus.')
      await typeText(surface, value)
    }
    await clickTarget(surface, { role: 'button', label: /^Open Cloud chats$/ })
    await waitFor('the two signed-in sidebar rows without a selected chat', () => probe((url, titles) => {
      if (location.href !== url || document.querySelector('[data-remote-session-surface]')) return false
      return titles.every((title) => [...document.querySelectorAll('[data-cloud-chats] button[title]')]
        .some((button) => button.title === title && button.getClientRects().length > 0))
    }, signIn.web, chats.map((chat) => chat.title)).catch(() => false))
    const chromeVersion = (await client.send('Browser.getVersion')).product
    if (process.argv.includes('--sidebar')) {
      stage = 'verify shared session sidebar'
      const { checkSidebar } = await import('./bench-sidebar.mjs')
      const input = await import(join(cdp, 'input.ts'))
      await checkSidebar({ surface, chats, probe, input, waitFor, dispatch, requireThat, evidenceDir })
      return
    }
    if (computers.length) {
      stage = 'verify selected machines from the top bar'
      const { checkComputers } = await import('./bench-computers.mjs')
      const input = await import(join(cdp, 'input.ts'))
      await checkComputers({ surface, computers, probe, input, waitFor, dispatch, requireThat, evidenceDir })
      return
    }

    const sample = async (chat) => {
      // No intentional hover dwell: first visit starts from outside the sidebar,
      // and warm visits reuse only what the real app retained from earlier clicks.
      await dispatch('mouseMoved', { x: 700, y: 30 }, { button: 'none' })
      const point = await probe(armMeasurement, chat, timeoutForOpen)
      requireThat(point, 'Could not arm a visible, unselected sidebar row.')
      await dispatch('mouseMoved', point, { button: 'none' })
      await dispatch('mousePressed', point, { button: 'left', buttons: 1, clickCount: 1 })
      await dispatch('mouseReleased', point, { button: 'left', buttons: 0, clickCount: 1 })
      const result = await evaluate(client, () => window.__benchOpenResult, { timeoutMs: timeoutForOpen + 2_000 })
      requireThat(!result.error, result.error)
      requireThat(Number.isFinite(result.visibleMs) && result.visibleMs >= 0
        && Number.isFinite(result.paintOpportunityMs) && result.paintOpportunityMs >= result.visibleMs, 'Invalid browser timing sample.')
      return { chat: chat.label, ...result }
    }

    const cold = []
    const warm = []
    for (const chat of chats) {
      stage = `first transcript open: ${chat.label}`
      cold.push(await sample(chat))
    }
    for (let i = 0; i < warmCount; i++) {
      stage = `warm alternating transcript open ${i + 1}/${warmCount}`
      warm.push(await sample(chats[i % chats.length]))
    }
    const thresholdMs = 50
    const summarize = (samples) => ({
      dom: samples.every(sample => Number.isFinite(sample.domMs)) ? stats(samples, 'domMs') : null,
      visibleFrame: stats(samples, 'visibleMs'),
      afterPaintOpportunity: stats(samples, 'paintOpportunityMs'),
    })
    const report = {
      chrome: chromeVersion,
      environment: `Chrome headless; signed-in Web Vite ${production?'production':'dev'} renderer; loopback Den/workerd and offline model`,
      coldDefinition: 'First sidebar visit per transcript in a fresh signed-in page; seed and sign-in excluded',
      warmDefinition: 'Twenty alternating same-page revisits, no intentional pointer dwell',
      metric: 'Trusted sidebar click event.timeStamp to matching in-viewport assistant prose on rAF, then one intervening render opportunity',
      unit: 'ms', percentile: 'nearest rank', thresholdMs,
      warmUnderTarget: warm.filter((entry) => entry.paintOpportunityMs < thresholdMs).length,
      cold: summarize(cold), warm: summarize(warm),
    }
    process.stdout.write(`BENCH_OPEN ${JSON.stringify(report)}\n`)
  } catch (error) {
    if (surface && typeof evidenceDir === 'string' && isAbsolute(evidenceDir)) {
      const { client } = surface
      try {
        const signedIn = await evaluate(client, browserScript(origin => location.origin === origin && location.pathname === '/cloud-chats'
          && !document.querySelector('input[type="password"], a#desktop[href^="openwork:"]'), [webOrigin]))
        if (signedIn) {
          await mkdir(evidenceDir, { recursive: true, mode: 0o700 })
          const { data } = await client.send('Page.captureScreenshot', { format: 'png' })
          await writeFile(join(evidenceDir, `failed-${process.argv[3]?.slice(2) ?? 'open'}.png`), Buffer.from(data, 'base64'), { mode: 0o600 })
        }
      } catch {
        process.stderr.write('BENCH_OPEN failed to capture the signed-in failure screen.\n')
      }
    }
    throw error
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    try {
      await surface?.stop()
    } finally {
      if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
        stop()
        if (!(await Promise.race([exit.then(() => true), delay(3000, false, { ref: false })]))) proc.kill('SIGKILL')
        await exit
      }
    }
  }
}

try {
  if (process.argv[2] === '--cdp-child') await runBrowser()
  else await runFixture()
} catch (error) {
  // Unexpected exceptions can include HTTP bodies, URLs, or CDP arguments.
  process.stderr.write(`BENCH_OPEN failed (${stage}): ${error instanceof BenchError ? error.message : error.name}\n`)
  process.exitCode = 1
}
