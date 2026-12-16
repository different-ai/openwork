import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const cdp = new URL('../../../../evals/packages/cdp/src/', import.meta.url)
const nativeTypes = registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith(cdp.href) || !url.endsWith('.ts')) return nextLoad(url, context)
    const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' })
    return { format: 'module', source, shortCircuit: true }
  },
})
const [{ browserScript, browserSource }, { connect, debuggerUrlFor, evaluate }, input, { attachSurface }, { targetById }] = await Promise.all(
  ['browser-script.ts', 'cdp.ts', 'input.ts', 'surface.ts', 'targets.ts'].map(file => import(new URL(file, cdp))),
).finally(() => nativeTypes.deregister())
const { clickAt, clickTarget, hoverAt, pressKey, typeText } = input
export { attachSurface }

export async function eventually(label, read, timeout = 12_000) {
  const end = Date.now() + timeout
  do {
    try {
      const value = await read()
      if (value) return value
    } catch (error) {
      if (!/CDP call Runtime\.evaluate timed out|execution context was destroyed|Cannot find context/i.test(error.message)) throw error
      if (Date.now() >= end) throw error
    }
    await delay(80)
  } while (Date.now() < end)
  throw new Error(`Waiting for ${label} timed out`)
}

export async function observeRequests(debuggerUrl) {
  const counts = { instance: 0, resolve: 0, engine: 0, health: 0, chats: 0 }
  const sends = []
  let fileReads = 0
  const inboxSessions = new Set()
  const failedResources = new Set()
  const socket = new WebSocket(debuggerUrl)
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP Network.enable timed out')), 5000)
      socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method: 'Network.enable', params: { maxPostDataSize: 4096 } })))
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP network socket failed')) })
      socket.addEventListener('message', event => {
        const message = JSON.parse(String(event.data))
        if (message.id === 1) {
          clearTimeout(timer)
          if (message.error) reject(new Error('CDP Network.enable failed'))
          else resolve()
        }
        if (message.method === 'Network.responseReceived' && message.params.response.status >= 400 && failedResources.size < 12) {
          const { status, url } = message.params.response
          failedResources.add(`${status} ${new URL(url).pathname}`)
        }
        if (message.method !== 'Network.requestWillBeSent') return
        const { request } = message.params
        const path = new URL(request.url).pathname
        if (/\/v1\/cloud\/instance\/?$/.test(path)) counts.instance++
        if (/\/v1\/cloud\/gateway\/resolve\/?$/.test(path)) counts.resolve++
        if (/\/experimental\/engine-v2-preview\/status\/?$/.test(path)) counts.engine++
        if (/\/health\/?$/.test(path)) counts.health++
        if (/\/v1\/cloud\/chats(?:\/|$)/.test(path)) counts.chats++
        const inbox = /\/v1\/cloud\/chats\/engine\/opencode2\/api\/session\/([^/]+)\/inbox$/.exec(path)
        if (request.method === 'GET' && inbox) inboxSessions.add(inbox[1])
        if (/\/v1\/cloud\/chats\/[^/]+\/computer\/file(?:\/bytes)?$/.test(path)) fileReads++
        if (request.method === 'POST' && path.endsWith('/v1/remote-sessions/send') && request.postData) {
          try { sends.push(JSON.parse(request.postData).delivery ?? null) } catch {}
        }
      })
    })
    return { counts, sends, failedResources, fileReads: () => fileReads, readInbox: sessionId => inboxSessions.has(sessionId), close: () => socket.close() }
  } catch (error) {
    socket.close()
    throw error
  }
}

export const editor = '[data-composer-editor][contenteditable="true"]'
export const workspaceTitle = '[data-sidebar-workspace-title]'
export const assistantProse = '[data-message-role="assistant"] [data-assistant-reply-prose]'
export const routePattern = /^\/workspace\/[^/]+\/session\/[^/]+$/
export const button = label => ({ role: 'button', label })
export const menuItem = label => ({ role: 'menuitem', label })

export function controls(surface, output) {
  const { client } = surface
  const probe = (fn, ...args) => evaluate(client, browserScript(fn, args), { timeoutMs: 4000 })
  const query = selector => probe(css => [...document.querySelectorAll(css)].filter(node => node.getClientRects().length &&
    node.checkVisibility({ visibilityProperty: true, opacityProperty: true })).map(node => (node.innerText ?? '').trim()), selector)
  const has = async selector => (await query(selector)).length > 0
  const path = () => probe(() => location.pathname)
  const click = (target, timeoutMs = 6000) => clickTarget(surface, target, { timeoutMs })
  const press = key => pressKey(surface, key)
  const type = text => typeText(surface, text)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const point = css => eventually(`clickable ${css}`, () => probe(css => {
    const node = [...document.querySelectorAll(css)].find(node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
    if (!node) return null
    node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    const bounds = node.getBoundingClientRect()
    const x = bounds.x + bounds.width / 2
    const y = bounds.y + bounds.height / 2
    return node.contains(document.elementFromPoint(x, y)) ? { x, y } : null
  }, css), 5000)
  const fill = async value => {
    await click('composer')
    await press(`${mod}+A`)
    await type(value)
    await eventually('the typed prompt in the composer', () => probe((selector, expected) => {
      const active = document.activeElement
      if (!active?.matches(selector)) return false
      const draft = active.cloneNode(true)
      for (const chip of draft.querySelectorAll('[contenteditable="false"]')) chip.remove()
      for (const br of draft.querySelectorAll('br')) br.replaceWith('\n')
      return draft.textContent.replace(/\s+/g, ' ').trim() === expected.replace(/\s+/g, ' ').trim()
    }, editor, value))
  }
  const waitIdle = () => eventually('the idle composer', () => has('button[aria-label="Run task"]'), 30_000)
  const send = async text => {
    await waitIdle()
    await fill(text)
    await click(button('Run task'))
  }
  const body = () => probe(() => document.body?.innerText ?? '')
  const see = (label, timeout) => eventually(`visible ${label}`, async () => (await body()).includes(label), timeout)
  const reply = (label, timeout = 30_000) => eventually(`an assistant reply containing ${label}`, async () =>
    (await query(assistantProse)).find(text => text.includes(label)), timeout)
  const go = async url => assert.ok(!(await client.send('Page.navigate', { url })).errorText, 'Could not navigate to the local app')
  const shot = async label => {
    if (!output || await probe(() => Boolean(document.querySelector('input[type=password]')) || !/^\/(?:session|workspace|dashboard)(?:\/|$)/.test(location.pathname)).catch(() => true)) return
    const { data } = await client.send('Page.captureScreenshot', { format: 'png' }, { timeoutMs: 5000 })
    assert.ok(data, 'No screenshot returned')
    const file = join(output, `${label}.png`)
    await writeFile(file, Buffer.from(data, 'base64'), { mode: 0o600 })
    return file
  }
  const reload = async () => {
    const before = await probe(() => performance.timeOrigin)
    await client.send('Page.reload')
    await eventually('a fresh document after reload', () => probe(() => performance.timeOrigin).then(now => now !== before).catch(() => false))
  }
  const files = async (selector, paths) => {
    const { root } = await client.send('DOM.getDocument')
    const { nodeId } = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector })
    assert.ok(nodeId, `No file input ${selector}`)
    await client.send('DOM.setFileInputFiles', { nodeId, files: paths })
  }
  const peer = async url => {
    const { targetId } = await client.send('Target.createTarget', { url, background: true })
    const closeTab = () => client.send('Target.closeTarget', { targetId }).catch(() => undefined)
    try {
      const endpoint = surface.handle.cdpUrl
      const target = await targetById(endpoint, targetId, { timeoutMs: 5000 })
      const peer = await connect(debuggerUrlFor(endpoint, target))
      return { ...controls({ client: peer, handle: surface.handle }), async close() { peer.close(); await closeTab() } }
    } catch (error) {
      await closeTab()
      throw error
    }
  }
  const frameStyle = async selector => {
    const { frameTree } = await client.send('Page.getFrameTree')
    const isPreview = url => url === 'about:srcdoc' || url.startsWith('blob:')
    const sample = browserSource(browserScript(css => {
      const node = document.querySelector(css)
      return node && { text: node.innerText, color: getComputedStyle(node).color }
    }, [selector]))
    const frame = frameTree.childFrames?.find(node => isPreview(node.frame.url))
    if (frame) {
      const { executionContextId } = await client.send('Page.createIsolatedWorld', { frameId: frame.frame.id, worldName: 'hosted-web-proof' })
      const result = await client.send('Runtime.evaluate', { contextId: executionContextId, returnByValue: true, expression: sample })
      return result.result.value
    }
    const { targetInfos } = await client.send('Target.getTargets')
    const target = targetInfos.find(info => info.type === 'iframe' && info.parentId === client.targetId && isPreview(info.url))
    if (!target) return null
    const { sessionId } = await client.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
    try {
      const result = await client.send('Runtime.evaluate', { returnByValue: true, expression: sample }, { sessionId })
      return result.result.value
    } finally { await client.send('Target.detachFromTarget', { sessionId }).catch(() => undefined) }
  }
  return { client, probe, query, has, path, click, press, type, point, fill, send, reply, see, body, go, shot, reload, files, peer, frameStyle, waitIdle, mod,
    hover: async css => hoverAt(surface, await point(css)),
    rightClick: async css => clickAt(surface, await point(css), { button: 'right' }),
    clickCss: async css => clickAt(surface, await point(css)),
  }
}

export async function withChrome(cloud, output, signal, run) {
  const chrome = process.env.CHROME_BIN ?? (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')
  assert.ok(isAbsolute(chrome), 'CHROME_BIN must be an absolute path to a local Chrome executable')
  const origin = new URL(cloud.web.url)
  assert.equal(origin.hostname, '127.0.0.1')
  const receipt = JSON.parse(await readFile(cloud.receiptPath, 'utf8'))
  assert.match(receipt.email, /^cloud-chat-[a-f0-9]+@example\.test$/)
  assert.ok(receipt.password.startsWith('Local!2'))
  assert.equal(receipt.signInUrl, new URL('/local-cloud-sign-in', origin).href)
  const profile = join(cloud.runDirectory, 'hosted-chrome')
  const proc = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-quic', '--use-mock-keychain', '--password-store=basic',
    '--proxy-server=http://127.0.0.1:1', `--proxy-bypass-list=<-loopback>;${origin.host}`,
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--window-size=1440,1000',
    '--lang=en-US', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' })
  const finished = once(proc, 'close').catch(() => undefined)
  const stop = () => proc.kill('SIGTERM')
  signal.addEventListener('abort', stop)
  let surface
  let traffic
  try {
    await once(proc, 'spawn')
    signal.throwIfAborted()
    const port = await eventually('the Chrome debug port', async () => {
      signal.throwIfAborted()
      const text = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error
        return ''
      })
      const [value] = text.split('\n')
      return /^\d{1,5}$/.test(value) && value
    }, 12_000)
    surface = await attachSurface({ name: 'hosted-web', kind: 'chrome', hostKind: 'local', cdpUrl: `http://127.0.0.1:${port}` })
    traffic = await observeRequests(surface.client.webSocketDebuggerUrl)
    const ui = controls(surface, output)
    await ui.client.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const login = new URL(receipt.signInUrl)
    login.searchParams.set('normalRoute', '1')
    await ui.go(login.href)
    for (const [label, name, value] of [['Email', 'email', receipt.email], ['Password', 'password', receipt.password]]) {
      await ui.click({ role: 'textbox', label })
      assert.ok(await ui.probe((url, field) => location.href === url && document.activeElement?.getAttribute('name') === field, login.href, name), 'Disposable fixture sign-in lost focus')
      await ui.type(value)
    }
    await ui.click(button('Open Cloud chats'))
    await eventually('normal session route after fixture sign-in', () => ui.probe(() => /^\/(?:session|workspace\/[^/]+\/session)$/.test(location.pathname)), 30_000)
    await run(ui, traffic)
  } finally {
    try {
      traffic?.close()
      await surface?.stop()
    } finally {
      signal.removeEventListener('abort', stop)
      if (proc.pid && proc.exitCode === null && proc.signalCode === null) stop()
      if (!(await Promise.race([finished.then(() => true), delay(3000, false, { ref: false })]))) proc.kill('SIGKILL')
      await finished
    }
  }
}
