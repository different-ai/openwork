import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { attachSurface, button, controls, editor, eventually, observeRequests, routePattern, workspaceTitle } from './bench-hosted-browser.mjs'
import { startTestModel } from './test-model.mjs'

const [webUrl, cdpUrl] = process.argv.slice(2)
for (const value of [webUrl, cdpUrl]) {
  const url = new URL(value)
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && value === url.origin)
}
assert.ok(process.env.HOSTED_WEB_OUT, 'Set HOSTED_WEB_OUT to the proof output directory')
const output = resolve(process.env.HOSTED_WEB_OUT)
const workspace = resolve(process.cwd(), '../..')
const marker = '<html><body><h1>Local desktop flag-off preview</h1></body></html>'
const folder = await mkdtemp(join(workspace, 'hosted-parity-'))
let surface
let traffic
let ui
let model
let undoProvider
try {
  const filename = 'flag-off.html'
  await writeFile(join(folder, filename), marker, { mode: 0o600 })
  surface = await attachSurface({ name: 'hosted-desktop-flag-off', kind: 'chrome', hostKind: 'local', cdpUrl })
  ui = controls(surface, output)
  traffic = await observeRequests(surface.client.webSocketDebuggerUrl)
  await ui.go(new URL('/session', webUrl).href)
  await eventually('local workspace composer', () => ui.has(editor), 30_000)
  const workspaces = await eventually('ordinary workspace in sidebar', async () => {
    const names = await ui.query(workspaceTitle)
    return names.length > 0 && names
  })
  assert.ok(!workspaces.includes('Cloud'), 'Expected ordinary local workspaces only')
  await ui.click(button('New session'))
  await eventually('the fully loaded local workspace route', async () => /^\/workspace\/[^/]+\/session$/.test(await ui.path()))
  await ui.click(button('Add files, skills, connectors, and more'))
  await eventually('the composer plus menu', () => ui.has('[data-composer-plus-menu]'))
  assert.equal(await ui.has('[data-plus-menu-item="attach-folder"]'), false, 'Local composer offered Add a folder')
  await ui.press('Escape')
  const manifest = JSON.parse(await readFile(join(workspace, 'tmp/dev-headless-web.json'), 'utf8'))
  assert.equal(manifest.webUrl, webUrl)
  assert.equal(manifest.workspace, workspace)
  const localServer = new URL(manifest.openworkUrl)
  assert.ok(localServer.protocol === 'http:' && localServer.hostname === '127.0.0.1')
  const workspaceId = (await ui.path()).split('/')[2]
  const mount = `/workspace/${encodeURIComponent(workspaceId)}`
  const providerId = `hosted-parity-${process.pid}`
  const modelName = 'Flag-off proof model'
  const request = async (path, method = 'GET', body) => fetch(new URL(path, localServer), {
    method, headers: { Authorization: `Bearer ${manifest.token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000),
  })
  const status = await request('/experimental/engine-v2-preview/status').then(response => response.json())
  const v2 = status.enabled && status.chatRouting
  const refresh = async () => {
    if (!v2) await request(`${mount}/engine/reload`, 'POST')
  }
  const patch = provider => request(`${mount}/config`, 'PATCH', { opencode: { provider } })
  model = await startTestModel()
  const configured = await patch({ [providerId]: { npm: '@ai-sdk/openai-compatible', name: modelName,
    options: { baseURL: model.url, apiKey: 'fixture-only' }, models: { 'local-test': { name: modelName } },
  } })
  assert.ok(configured.ok, `Could not configure fixture model (${configured.status})`)
  undoProvider = async () => { await patch({ [providerId]: null }); await refresh() }
  await refresh()
  await ui.reload()
  await ui.click(button('Change model'), 25_000)
  await ui.click({ role: 'option', label: new RegExp(modelName) }, 25_000)
  const relativePath = `${folder.split('/').at(-1)}/${filename}`
  await ui.send(`Echo exactly this marker: [${filename}](${relativePath})`)
  await eventually('a normal local session URL', async () => routePattern.test(await ui.path()))
  await ui.reply(filename)
  await ui.waitIdle()
  await ui.click({ role: 'link', label: filename })
  await eventually('the file panel displays the original HTML', () => ui.probe((name, content) =>
    [...document.querySelectorAll('iframe')].some(frame => frame.title === name && frame.srcdoc === content), filename, marker))
  await eventually('the HTML heading renders in the preview panel', async () =>
    (await ui.frameStyle('h1').catch(() => null))?.text === 'Local desktop flag-off preview')
  assert.equal(traffic.counts.chats, 0)
  const screenshot = await ui.shot('desktop-flag-off-passed')
  process.stdout.write(`HOSTED_WEB desktop passed: local workspace, HTML source, no Add a folder, zero Cloud chat requests; screenshot: ${screenshot}\n`)
} catch (error) {
  const screenshot = await ui?.shot('desktop-flag-off-failed').catch(() => undefined)
  process.stderr.write(`HOSTED_WEB desktop failed: ${error.message}; screenshot: ${screenshot}; requests: ${JSON.stringify(traffic?.counts)}\n`)
  process.exitCode = 1
} finally {
  traffic?.close()
  try {
    await undoProvider?.()
  } finally {
    await Promise.all([surface?.stop(), model?.close(), rm(folder, { recursive: true, force: true })])
  }
}
