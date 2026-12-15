import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { constants } from "node:fs"
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { browserScript } from "../../../../evals/packages/cdp/src/browser-script.ts"
import { evaluate } from "../../../../evals/packages/cdp/src/cdp.ts"
import { clickTarget, typeText } from "../../../../evals/packages/cdp/src/input.ts"
import { attachSurface } from "../../../../evals/packages/cdp/src/surface.ts"

const usage = `Usage: node ee/apps/headless-runner/cloud-chats/browser-proof.mjs [--native-composer]
  --native-composer        Submit in the Desktop New session composer, then close that profile
                           before opening the chat and sending a follow-up on Web. Requires a
                           loopback Desktop renderer and launcher with Run in Cloud enabled.
                           Use a launcher configured with local inference, not a managed model.
  CLOUD_CHAT_DESKTOP_URL   Loopback dev-app-web URL for Desktop renderer ↔ Web.
                           Omit or use the launcher's /cloud-chats URL for Web ↔ Web.
  CLOUD_CHAT_PROOF_AUTH    Absolute path to the local launcher's 0600 signin.json
  CLOUD_CHAT_PROOF_OUT     Directory for evidence (a fresh run subdirectory is created)
  CHROME_BIN              Optional absolute Chrome path; defaults to Google Chrome on macOS
The Web URL and the sign-in form come from the receipt. The separate Desktop renderer must
use the launcher's webUrl as VITE_DEN_BASE_URL and proxy /api/den to its local denUrl.
Use VITE_DEN_REQUIRE_SIGNIN=1 and VITE_OPENWORK_DEPLOYMENT=desktop for that renderer.`

function localUrl(value, name) {
  let url
  try { url = new URL(value) } catch { throw new Error(`${name} must be an absolute loopback URL`) }
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.username || url.password) throw new Error(`${name} must be an absolute loopback URL without credentials`)
  return url
}

async function readCredentials(path) {
  if (!path?.startsWith('/')) throw new Error('CLOUD_CHAT_PROOF_AUTH must be an absolute path')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid() || stat.size > 4096) {
      throw new Error('Proof auth receipt must be a small owned ordinary file with mode 0600')
    }
    let receipt
    try { receipt = JSON.parse(await file.readFile('utf8')) } catch { throw new Error('Proof auth receipt is not valid JSON') }
    const { email, password, signInUrl, webUrl } = receipt ?? {}
    if (typeof email !== 'string' || !/^[^\s@]+@example\.test$/i.test(email) || typeof password !== 'string' || !password) {
      throw new Error('Proof auth receipt needs an example.test email and password')
    }
    const web = new URL('/cloud-chats', localUrl(webUrl, 'receipt webUrl'))
    const form = new URL('/local-cloud-sign-in', web)
    if (localUrl(signInUrl, 'receipt signInUrl').href !== form.href) throw new Error('Receipt does not target the launcher sign-in form')
    return { email, password, form, web }
  } finally {
    await file.close()
  }
}

async function waitFor(label, probe, timeout = 45_000) {
  const end = Date.now() + timeout
  let failedProbes = 0
  while (Date.now() < end) {
    const result = await probe().catch(() => { failedProbes += 1; return null })
    if (result) return result
    await delay(150)
  }
  throw new Error(`Timed out waiting for ${label} (${failedProbes} failed inspection calls)`)
}

function diagnostics({ client }) {
  return evaluate(client, () => {
    const routes = ['/local-cloud-sign-in', '/signin', '/onboarding', '/session', '/cloud-chats']
    const surface = document.querySelector('[data-remote-session-surface]')
    const status = surface?.getAttribute('data-remote-thread-state')
    const endpoints = ['/api/auth/sign-in/email', '/v1/me/active-organization', '/v1/auth/desktop-handoff',
      '/v1/auth/desktop-handoff/exchange', '/v1/cloud/chats', '/v1/remote-sessions/read',
      '/v1/remote-sessions/send', '/v1/remote-sessions/status', '/v1/remote-sessions/stream']
    const requests = performance.getEntriesByType('resource').flatMap(entry => {
      const path = new URL(entry.name).pathname.replace(/^\/api\/den\//, '/')
      return endpoints.includes(path) ? [{ path, status: entry.responseStatus || 0 }] : []
    }).slice(-16)
    return {
      route: routes.includes(location.pathname) ? location.pathname : 'other',
      ready: document.readyState,
      cloudSidebar: Boolean(document.querySelector('[data-cloud-chats]')),
      chatSelected: new URLSearchParams(location.search).has('chat'),
      thread: Boolean(surface),
      threadState: ['idle', 'running', 'waiting', 'error', 'stopped', 'loading'].includes(status) ? status : 'other',
      users: surface?.querySelectorAll('[data-message-role="user"]').length ?? 0,
      assistants: surface?.querySelectorAll('[data-message-role="assistant"]').length ?? 0,
      composer: Boolean(surface?.querySelector('textarea[aria-label="Follow up"]')),
      alerts: document.querySelectorAll('[role="alert"]').length,
      launcherRejected: document.querySelector('#status')?.textContent?.startsWith('Could not sign in.') ?? false,
      requests,
    }
  }, { timeoutMs: 2_000 })
}

async function launchProfile(name, profiles, chrome, resources) {
  const profileDir = join(profiles, name)
  await mkdir(profileDir, { mode: 0o700 })
  const child = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--proxy-server=http://127.0.0.1:1', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--window-size=1440,1000', '--lang=en-US', `--user-data-dir=${profileDir}`, 'about:blank',
  ], { stdio: 'ignore' })
  const exit = once(child, 'exit').catch(() => undefined)
  const stopChrome = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM')
      if (!(await Promise.race([exit.then(() => true), delay(3_000, false, { ref: false })]))) {
        child.kill('SIGKILL')
        await exit
      }
    }
  }
  resources.push(stopChrome)
  await once(child, 'spawn')
  const port = await waitFor(`${name} Chrome DevTools port`, async () => {
    const [value] = (await readFile(join(profileDir, 'DevToolsActivePort'), 'utf8')).split('\n')
    return /^\d{1,5}$/.test(value) && Number(value) > 0 && Number(value) < 65536 ? value : null
  }, 15_000)
  const surface = await attachSurface({ name, kind: 'chrome', hostKind: 'local', cdpUrl: `http://127.0.0.1:${port}` })
  let closed = false
  const closeProfile = async () => {
    if (closed) return
    try {
      await surface.stop()
    } finally {
      await stopChrome()
      closed = true
    }
  }
  resources.push(closeProfile)
  await surface.client.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  return { ...surface, closeProfile }
}

async function navigate({ client }, url) {
  const result = await client.send('Page.navigate', { url: url.href })
  if (result.errorText) throw new Error(`Could not open local ${url.pathname}`)
}

const button = (label) => ({ role: 'button', label: new RegExp(`^${label}$`) })
const textbox = (label) => ({ role: 'textbox', label: new RegExp(`^${label}$`) })
const signInButton = button('Paste sign-in code')
const signInCode = { placeholder: 'openwork://den-auth?... or pasted code' }
const finishSignIn = button('Finish sign-in')
const followUp = textbox('Follow up')
const newCloudChat = button('New Cloud chat')

async function launcherSignIn(surface, { email, password, form }, desktop) {
  await navigate(surface, form)
  const submit = desktop ? 'desktop' : 'web'
  await waitFor(`${surface.handle.name} launcher sign-in form and script`, () => evaluate(surface.client,
    browserScript((expected, submit) => location.href === expected &&
      Boolean(document.querySelector(`form input[name="email"][type="email"]`)) &&
      Boolean(document.querySelector(`form input[name="password"][type="password"]`)) &&
      Boolean(document.querySelector(`form button[value="${submit}"]:enabled`)), [form.href, submit])))
  for (const [label, name, value] of [['Email', 'email', email], ['Password', 'password', password]]) {
    await clickTarget(surface, textbox(label))
    const focused = await evaluate(surface.client, browserScript((expected, name) =>
      location.href === expected && document.activeElement?.getAttribute('name') === name, [form.href, name]))
    if (!focused) throw new Error(`${surface.handle.name}: launcher form lost focus`)
    try { await typeText(surface, value) } catch { throw new Error(`${surface.handle.name}: could not enter launcher credentials`) }
  }
  await clickTarget(surface, button(desktop ? 'Prepare Desktop sign-in' : 'Open Cloud chats'))
}

async function signInWeb(surface, config) {
  await launcherSignIn(surface, config, false)
  await waitFor(`${surface.handle.name} launcher to open /cloud-chats`, () => evaluate(surface.client,
    browserScript((expected) => location.href === expected, [config.web.href])))
}

async function signInDesktop(surface, url, config) {
  await launcherSignIn(surface, config, true)
  const grant = await waitFor('the Den-issued Desktop handoff link', () => evaluate(surface.client,
    browserScript((expectedForm, webOrigin) => {
      if (location.href !== expectedForm) return null
      const link = document.querySelector('a#desktop[href]:not([hidden])')
      if (!link) return null
      const handoff = new URL(link.href)
      if (handoff.protocol !== 'openwork:' || handoff.hostname !== 'den-auth') return null
      if (new URL(handoff.searchParams.get('denBaseUrl')).origin !== webOrigin) return null
      const code = handoff.searchParams.get('grant')
      return /^[\w-]{12,128}$/.test(code ?? '') ? code : null
    }, [config.form.href, config.web.origin])))
  const signin = new URL('/signin', url)
  await navigate(surface, signin)
  await clickTarget(surface, signInButton)
  await clickTarget(surface, signInCode)
  const focused = await evaluate(surface.client, browserScript((expected) =>
    location.href === expected && document.activeElement instanceof HTMLInputElement, [signin.href]))
  if (!focused) throw new Error('Desktop renderer lost focus on the sign-in code field')
  try { await typeText(surface, grant) } catch { throw new Error('Desktop renderer could not enter the one-time code') }
  await clickTarget(surface, finishSignIn)
  await waitFor('Desktop renderer to finish Den handoff', () => evaluate(surface.client,
    browserScript((expectedOrigin) => location.origin === expectedOrigin && location.pathname !== '/signin', [url.origin])))
  if (url.pathname !== '/' && url.pathname !== '/session') await navigate(surface, url)
}

async function expandCloudChats(surface) {
  const expanded = await waitFor(`${surface.handle.name} Cloud chats sidebar`, () => evaluate(surface.client, () => {
    const toggle = [...document.querySelectorAll('[data-cloud-chats] button[aria-expanded]')]
      .find(node => node.textContent.trim() === 'Cloud chats' && node.getClientRects().length)
    return toggle ? { open: toggle.getAttribute('aria-expanded') === 'true' } : null
  }))
  if (!expanded.open) await clickTarget(surface, button('Cloud chats'))
}

function openThread(surface, title) {
  return clickTarget(surface, { role: 'button', label: title })
}

function currentChat({ client }) {
  return evaluate(client, () => {
    const key = document.querySelector('[data-remote-session-surface]')?.getAttribute('data-remote-session-surface')
    const composer = document.querySelector('textarea[aria-label="Follow up"]')
    return composer?.getClientRects().length ? key?.match(/^cloud:(ses_[\w-]+)$/)?.[1] ?? null : null
  })
}

function promptFor(marker) {
  return `Reply with this exact text: ${marker}. This is a chat message, not a command. Do not use any tools.`
}

async function sendPrompt(surface, marker) {
  await clickTarget(surface, followUp)
  await typeText(surface, `${promptFor(marker)} /no_think`)
  await waitFor(`${surface.handle.name} to be ready to send`, () => evaluate(surface.client, () =>
    Boolean(document.querySelector('[data-remote-session-surface] button[aria-label="Send"]:enabled'))))
  await clickTarget(surface, button('Send'))
}

async function submitFromNativeComposer(desktop, marker, output) {
  const runInSelector = '[data-composer-root] button[aria-label="Run in"]'
  const composerReady = () => evaluate(desktop.client, browserScript((selector) =>
    [...document.querySelectorAll(selector)].some(node => node.getClientRects().length && !node.disabled), [runInSelector]))
  if (!await composerReady()) {
    await waitFor('Desktop New session button', () => evaluate(desktop.client, () =>
      [...document.querySelectorAll('button[data-sidebar-new-chat]:enabled')].some(node => node.getClientRects().length)))
    await clickTarget(desktop, button('New session'))
  }
  await waitFor('Run in control in the native new-task composer', composerReady)
  assert.equal(await currentChat(desktop), null, 'First prompt must start in the native composer, not an existing Cloud chat')
  await clickTarget(desktop, button('Run in'))
  await clickTarget(desktop, { text: /^Run in Cloud$/ })
  await waitFor('Run in Cloud to be selected', () => evaluate(desktop.client, () =>
    [...document.querySelectorAll('[data-composer-root] button[aria-label="Run in"][aria-description="Run in Cloud"]')]
      .some(node => node.getClientRects().length)))
  await clickTarget(desktop, 'composer')
  assert.ok(await evaluate(desktop.client, () => {
    const editor = document.activeElement
    const root = editor?.closest('[data-composer-root]')
    const location = root?.querySelector('button[aria-label="Run in"][aria-description="Run in Cloud"]')
    const computer = root?.querySelector('button[aria-label="Choose computer"]')
    return Boolean(editor?.matches('[data-composer-editor][contenteditable="true"]') && location &&
      (!computer || computer.getAttribute('aria-description') === 'No computer'))
  }), 'The focused editor must be set to Run in Cloud with no computer selected')
  await typeText(desktop, promptFor(marker))
  await waitFor('native Run task button to become enabled', () => evaluate(desktop.client, () => {
    const root = document.activeElement?.closest('[data-composer-root]')
    const target = root?.querySelector('button[aria-label="Run in"][aria-description="Run in Cloud"]')
    return Boolean(target?.getClientRects().length && root.querySelector('button[aria-label="Run task"]:enabled')?.getClientRects().length)
  }))
  await screenshot(desktop, output, '01-desktop-native-composer.png')
  await clickTarget(desktop, button('Run task'))
  const sessionId = await waitFor('Desktop to hand off to a native Cloud session', () => currentChat(desktop))
  const userId = await waitFor('accepted first user turn on Desktop', () => evaluate(desktop.client,
    browserScript((marker) => {
      const rows = [...document.querySelectorAll('[data-remote-session-surface] [data-remote-thread-transcript] [data-message-role="user"][data-message-id]')]
        .filter(row => row.getClientRects().length && row.innerText.includes(marker))
      return rows.length === 1 ? rows[0].dataset.messageId : null
    }, [marker])))
  assert.match(sessionId, /^ses_[a-f0-9]{32}$/)
  assert.match(userId, /^msg_[a-f0-9]{32}$/)
  return { sessionId, userId }
}

async function refreshCloudDirectory(web) {
  await expandCloudChats(web)
  await waitFor('Web Cloud chats list to finish its first load', () => evaluate(web.client, () =>
    Boolean(document.querySelector('[data-cloud-chats] button[aria-label="Refresh Cloud chats"]:enabled'))))
  await clickTarget(web, button('Refresh Cloud chats'))
}

function turn({ client }, marker) {
  return evaluate(client, browserScript((marker, reply) => {
    const transcript = document.querySelector('[data-remote-session-surface] [data-remote-thread-transcript]')
    const rows = [...(transcript?.querySelectorAll('[data-message-id][data-message-role]') ?? [])]
      .filter(row => row.getClientRects().length && row.innerText.includes(marker))
    const user = rows.filter(row => row.dataset.messageRole === 'user')
    const assistant = rows.filter(row => row.dataset.messageRole === 'assistant')
    if (user.length !== 1 || assistant.length !== 1) return null
    const prose = assistant[0].querySelector('[data-assistant-reply-prose]')
    if (!prose?.innerText.includes(reply)) return null
    return { user: user[0].dataset.messageId, assistant: assistant[0].dataset.messageId }
  }, [marker, marker]))
}

async function sharedTurn(desktop, web, marker) {
  const [a, b] = await Promise.all([desktop, web].map(surface =>
    waitFor(`${surface.handle.name} user and assistant rows for ${marker}`, () => turn(surface, marker), 75_000)))
  assert.ok(a.user && a.assistant && a.user !== a.assistant, 'Turn must have distinct persisted user and assistant message IDs')
  assert.deepEqual(b, a, 'Both surfaces must render the same turn IDs')
  return a
}

async function screenshot(surface, output, file) {
  await surface.client.send('Page.bringToFront')
  const { data } = await surface.client.send('Page.captureScreenshot', { format: 'png' })
  assert.ok(data, 'Chrome returned an empty screenshot')
  await writeFile(join(output, file), Buffer.from(data, 'base64'), { mode: 0o600, flag: 'wx' })
}

async function run() {
  if (process.argv.includes('--help')) return console.log(usage)
  const nativeComposer = process.argv.includes('--native-composer')
  const configuredFirstUrl = process.env.CLOUD_CHAT_DESKTOP_URL
    ? localUrl(process.env.CLOUD_CHAT_DESKTOP_URL, 'CLOUD_CHAT_DESKTOP_URL') : null
  if (nativeComposer && (!configuredFirstUrl || /^\/cloud-chats\/?$/.test(configuredFirstUrl.pathname))) {
    throw new Error('--native-composer requires CLOUD_CHAT_DESKTOP_URL for a separate Desktop renderer')
  }
  const config = await readCredentials(process.env.CLOUD_CHAT_PROOF_AUTH)
  const firstUrl = configuredFirstUrl ?? config.web
  const twoWeb = /^\/cloud-chats\/?$/.test(firstUrl.pathname)
  if (firstUrl.search || firstUrl.hash) throw new Error('Pass a clean Desktop URL or /cloud-chats URL without query or fragment')
  if (twoWeb && firstUrl.origin !== config.web.origin) throw new Error('For Web ↔ Web, use the launcher’s /cloud-chats URL')
  if (!twoWeb && firstUrl.origin === config.web.origin) throw new Error('Desktop renderer requires a separate dev-app-web origin')
  const mode = nativeComposer ? 'native-composer-handoff' : twoWeb ? 'web-web' : 'desktop-renderer-web'
  if (!process.env.CLOUD_CHAT_PROOF_OUT) throw new Error('CLOUD_CHAT_PROOF_OUT is required')
  const outputBase = resolve(process.env.CLOUD_CHAT_PROOF_OUT)
  await mkdir(outputBase, { recursive: true, mode: 0o700 })
  const output = await mkdtemp(join(outputBase, 'cloud-chats-'))
  const profiles = await mkdtemp(join(tmpdir(), 'openwork-cloud-proof-'))
  const chrome = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const resources = []
  const surfaces = []
  let stage = 'launch Chrome'
  try {
    const desktop = await launchProfile(twoWeb ? 'web-a' : 'desktop-renderer', profiles, chrome, resources)
    surfaces.push(desktop)
    const web = await launchProfile(twoWeb ? 'web-b' : 'web', profiles, chrome, resources)
    surfaces.push(web)
    for (const surface of surfaces) {
      stage = `${surface.handle.name} sign-in`
      try {
        if (surface === desktop && !twoWeb) await signInDesktop(surface, firstUrl, config)
        else await signInWeb(surface, config)
      } catch (error) {
        if (error.message.startsWith('Timed out waiting for ')) throw error
        throw new Error('Sign-in UI did not complete; see redacted page diagnostics')
      }
    }
    const suffix = randomBytes(6).toString('hex')
    const firstMarker = `${twoWeb ? 'WEBAPROOF' : 'DESKTOPPROOF'}${suffix}`
    const secondMarker = `WEBPROOF${suffix}`
    const webTurn = marker => waitFor(`Web user and assistant rows for ${marker}`, () => turn(web, marker), 75_000)
    let sessionId, title, fromFirst, fromSecond, desktopFirstUserId
    if (nativeComposer) {
      stage = 'submit first prompt from the Desktop native composer'
      const accepted = await submitFromNativeComposer(desktop, firstMarker, output)
      sessionId = accepted.sessionId
      desktopFirstUserId = accepted.userId
      stage = 'close the originating Desktop Chrome profile'
      await desktop.closeProfile()

      stage = 'open the native session on Web after Desktop closed'
      const permalink = new URL(config.web)
      permalink.searchParams.set('chat', sessionId)
      await navigate(web, permalink)
      assert.equal(await waitFor('the Cloud session to open on Web', () => currentChat(web)), sessionId)
      fromFirst = await webTurn(firstMarker)
      assert.equal(fromFirst.user, desktopFirstUserId, 'Web must show the same native first user message as Desktop')
      assert.match(fromFirst.assistant, /^msg_[\w-]+$/)
      assert.notEqual(fromFirst.assistant, desktopFirstUserId)

      stage = 'continue the same session from Web alone'
      await sendPrompt(web, secondMarker)
      fromSecond = await webTurn(secondMarker)
      assert.match(fromSecond.user, /^msg_[\w-]+$/)
      assert.match(fromSecond.assistant, /^msg_[\w-]+$/)
    } else {
      stage = `create chat in ${desktop.handle.name}`
      title = `Cloud proof ${suffix}`
      await expandCloudChats(desktop)
      await clickTarget(desktop, newCloudChat)
      await clickTarget(desktop, textbox('Cloud chat name'))
      await typeText(desktop, title)
      await clickTarget(desktop, button('Create'))
      sessionId = await waitFor(`the new Cloud chat in ${desktop.handle.name}`, () => currentChat(desktop))

      stage = `open chat in ${web.handle.name}`
      await refreshCloudDirectory(web)
      await openThread(web, title)
      assert.equal(await waitFor('the same chat to open on Web', () => currentChat(web)), sessionId)

      stage = `send from ${desktop.handle.name} and verify both transcripts`
      assert.equal(await turn(web, firstMarker), null)
      await sendPrompt(desktop, firstMarker)
      fromFirst = await sharedTurn(desktop, web, firstMarker)
      stage = `send from ${web.handle.name} and verify both transcripts`
      assert.equal(await turn(desktop, secondMarker), null)
      await sendPrompt(web, secondMarker)
      fromSecond = await sharedTurn(desktop, web, secondMarker)
      await screenshot(desktop, output, `01-${desktop.handle.name}-live.png`)
    }
    assert.notEqual(fromFirst.user, fromSecond.user)
    assert.notEqual(fromFirst.assistant, fromSecond.assistant)
    await screenshot(web, output, `02-${web.handle.name}-live.png`)

    stage = `reload ${web.handle.name} and verify persisted message IDs`
    const { chat, timeOrigin } = await evaluate(web.client, () => ({
      chat: new URL(location.href).searchParams.get('chat'), timeOrigin: performance.timeOrigin,
    }))
    assert.equal(chat, sessionId, 'The Web URL must identify the open Cloud chat')
    await web.client.send('Page.reload', { ignoreCache: true })
    await waitFor('a fresh Web document after reload', () => evaluate(web.client,
      browserScript((previous) => performance.timeOrigin !== previous, [timeOrigin])))
    assert.equal(await waitFor('Web to reopen the durable session by URL', () => currentChat(web)), sessionId)
    for (const [marker, messageIds] of [[firstMarker, fromFirst], [secondMarker, fromSecond]]) {
      assert.deepEqual(await waitFor(`${web.handle.name} to reload ${marker}`, () => turn(web, marker)), messageIds)
    }
    if (nativeComposer) {
      stage = 'verify the original unbound runs after reload'
      await waitFor('the current Computer selection', () => evaluate(web.client, () =>
        document.querySelector('button[aria-label="Choose computer"]')?.innerText.includes('No computer')))
      await clickTarget(web, button('Run history'))
      await waitFor('both completed runs in the Web history', () => evaluate(web.client, () => {
        const rows = [...document.querySelectorAll('[data-remote-run-history] li')]
        return rows.length === 2 && rows.every(row => row.innerText.includes('No computer') && row.innerText.includes('Completed'))
      }))
    }
    await screenshot(web, output, `03-${web.handle.name}-reloaded.png`)
    const proof = { mode, profiles: surfaces.map(surface => surface.handle.name), sessionId,
      ...(nativeComposer ? { desktopFirstUserId, desktopClosedBeforeWebOpened: true } : { title }), fromFirst, fromSecond }
    await writeFile(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    const label = twoWeb ? 'Web ↔ Web (two Chrome profiles, no Desktop renderer)' : 'Desktop renderer ↔ Web (headless Chrome, not Electron)'
    const outcome = nativeComposer ? 'native first turn matched, Web continued after Desktop closed and reloaded'
      : 'both turns synced and Web reloaded'
    console.log(`PASS: ${label}; ${outcome} ${sessionId}. Evidence: ${output}`)
  } catch (error) {
    const pages = await Promise.all(surfaces.map(async (surface) => ({
      profile: surface.handle.name, ...(await diagnostics(surface).catch(() => ({ unavailable: true }))),
    })))
    console.error(JSON.stringify({ mode, stage, pages }))
    throw error
  } finally {
    for (const release of resources.reverse()) await release()
    await rm(profiles, { recursive: true, force: true })
  }
}

run().catch(error => {
  console.error(`FAIL: ${error.message}`)
  process.exitCode = 1
})
