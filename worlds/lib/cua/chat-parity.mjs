import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { allocateFreePorts } from '../../../evals/packages/cdp/src/ports.ts'
import { startTestModel } from '../../../ee/apps/headless-runner/cloud-chats/test-model.mjs'
import { startLocalCloudWeb } from '../../../ee/apps/headless-runner/cloud-chats/web-host.mjs'
import { callbackRelay } from '../../../ee/apps/headless-runner/cloud-chats/fleet/relay.mjs'
import { fleetConfig } from '../../../ee/apps/headless-runner/cloud-chats/fleet/bundle.mjs'

const exec = promisify(execFile)
const base = '/run/world/chat-parity'
const origin = port => `http://127.0.0.1:${port}`
const key = () => randomBytes(32).toString('hex')
const modelId = 'local-test'
const sdk = '/home/world/parity-sdk/node_modules'
const binary = `${sdk}/@cloudflare/workerd-linux-arm64/bin/workerd`
const chat = 'ee/apps/headless-runner/cloud-chats'

async function waitForCell(url, child) {
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null || child.signalCode) throw new Error('Chat worker exited during boot')
    const response = await fetch(`${url}/health`, { redirect: 'error', signal: AbortSignal.timeout(500) }).catch(() => null)
    if (response?.ok && (await response.json()).ok) return
    await delay(150)
  }
  throw new Error('Chat worker did not become ready')
}

async function startCell(stack, settings, org, port) {
  const bundle = join(base, 'bundle')
  const environment = { PATH: process.env.PATH, NODE_PATH: sdk, WORKERD_BIN: binary }
  await exec(process.execPath, [`${chat}/fleet/bundle.mjs`, 'build', bundle], { env: environment })
  const config = fleetConfig({ OPENWORK_CHAT_ORG_ID: org, OPENWORK_CHAT_CELL_TOKEN: settings.env.OPENWORK_CHAT_CELL_TOKEN,
    OPENWORK_CHAT_MODEL_ID: `gwm_${'a'.repeat(26)}` })
  config.vars.OPENWORK_CHAT_MODEL_ID = modelId
  await writeFile(join(bundle, 'wrangler.json'), JSON.stringify(config), { mode: 0o600 })
  const child = spawn(process.execPath, ['ee/packages/cell-host/bin/cell-host.mjs', 'dev', bundle, '--host', '127.0.0.1',
    '--port', String(port), '--outbound', '127.0.0.1/32', '--data-dir', join(base, 'state')], { env: environment, stdio: 'ignore' })
  const exit = once(child, 'close')
  stack.defer(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM')
    await exit
  })
  await waitForCell(origin(port), child)
}

async function tile() {
  const { stdout } = await exec('wmctrl', ['-lx'])
  const rows = stdout.split('\n').filter(Boolean)
  const browser = rows.find(row => /chromium|google-chrome/i.test(row))
  const desktop = rows.find(row => row !== browser && /openwork|electron/i.test(row))
  if (!browser || !desktop) throw new Error('Both parity windows are required')
  for (const [i, row] of [desktop, browser].entries()) {
    const id = row.split(' ')[0]
    await exec('wmctrl', ['-ir', id, '-b', 'remove,maximized_vert,maximized_horz'])
    await exec('wmctrl', ['-ir', id, '-e', `0,${1280 * i},0,1276,1040`])
  }
}

export async function preparePair(stack) {
  if (process.cwd() !== '/workspace' || process.env.DISPLAY !== ':99' || process.getuid() === 0 || process.env.OPENWORK_EVAL_DEN_API_URL)
    throw new Error('Parity is only for an isolated Cua World guest')
  await mkdir(base, { recursive: true, mode: 0o700 })
  const { createWorkspaceStore } = await import('../../../apps/desktop/electron/workspace-store.mjs')
  const workspaceState = join(base, 'openwork-workspaces.json')
  const previous = process.env.OPENWORK_DESKTOP_WORKSPACE_STATE_PATH
  process.env.OPENWORK_DESKTOP_WORKSPACE_STATE_PATH = workspaceState
  let workspaceId
  try {
    const store = createWorkspaceStore({ app: { getPath: () => base } })
    await store.createWorkspace({ folderPath: '/home/world/Project', name: 'Project' })
    workspaceId = (await store.readWorkspaceState()).selectedId
    if (!workspaceId) throw new Error('Could not seed the isolated desktop project')
  } finally {
    if (previous === undefined) delete process.env.OPENWORK_DESKTOP_WORKSPACE_STATE_PATH
    else process.env.OPENWORK_DESKTOP_WORKSPACE_STATE_PATH = previous
  }
  const webPort = 45670
  const [cellPort] = await allocateFreePorts(1)
  const settings = { trustedOrigin: origin(webPort), env: {
    DEN_OPENWORK_WEB_ENABLED: 'true', OPENWORK_CHAT_CELL_URL: origin(cellPort),
    OPENWORK_CHAT_MODEL_ID: modelId, OPENWORK_CHAT_CELL_TOKEN: key(), OPENWORK_CHAT_DEN_TOKEN: key(),
  } }
  let den, model, org, flags
  async function call(path, method = 'GET', body) {
    const r = await fetch(new URL(path, den.ref.apiUrl), { method, redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { origin: den.ref.webUrl, authorization: `Bearer ${den.admin.token}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body) })
    if (!r.ok) throw new Error(`Parity ${method} ${path.split('/')[2]} failed: ${r.status}`)
    return r.status === 204 ? null : r.json()
  }
  return {
    settings, workspaceId,
    desktopEnv: { OPENWORK_DESKTOP_WORKSPACE_STATE_PATH: workspaceState, OPENWORK_ENGINE_V2_PREVIEW: 'chat' },
    async start(instance) {
      den = instance
      if (!den.database || new URL(den.ref.apiUrl).hostname !== '127.0.0.1') throw new Error('Expected isolated Den')
      const account = await call('/v1/org')
      org = account.organization.id
      const path = `/v1/admin/organizations/${org}`
      await call(`${path}/capabilities`, 'PUT', { capabilities: { cloudChats: true } })
      await call(`${path}/openwork-web-access`, 'PUT', { enabled: true, reason: 'Disposable parity World' })
      if (!account.currentMember.openworkWeb) await call(`/v1/members/${account.currentMember.id}/openwork-web`, 'POST', { enabled: true })
      const { featureStates } = await call(`${path}/capabilities`)
      const { features } = await call('/v1/org')
      if (!featureStates.cloudChats?.enabled || !features.cloudChats || !features.computers) throw new Error('Required parity flags unavailable')
      flags = `cloud: ${Object.values(featureStates).filter(f => f.enabled).length}/${Object.keys(featureStates).length} effective`
      model = await startTestModel()
      stack.defer(() => model.close())
      const relay = callbackRelay({ origin: den.ref.apiUrl, token: settings.env.OPENWORK_CHAT_DEN_TOKEN, org,
        request: (url, init) => url.endsWith('/chat/completions')
          ? fetch(`${model.url}/chat/completions`, { ...init, headers: { 'content-type': 'application/json' } }) : fetch(url, init) })
      relay.listen(8789, '127.0.0.1')
      await once(relay, 'listening')
      stack.defer(() => { relay.close(); relay.closeAllConnections() })
      await startCell(stack, settings, org, cellPort)
      const current = await call('/v1/cloud/chats')
      if (!Array.isArray(current.chats)) throw new Error('Denied chat directory')
    },
    async open(desktop, workspaceId, outputs) {
      const { configureProvider } = await import('../../../evals/worlds/chat.ts')
      const { evalIn } = await import('../../../evals/packages/behaviors/src/desktop.ts')
      const provider = 'parity'
      const npm = '@ai-sdk/openai-compatible'
      await configureProvider({ evalIn }, desktop, workspaceId, provider, modelId, {
        enabled_providers: [provider], model: `${provider}/${modelId}`, small_model: `${provider}/${modelId}`,
        provider: { [provider]: { npm, name: 'Parity', options: { baseURL: model.url, apiKey: 'offline' },
          models: { [modelId]: { name: 'OpenWork', tool_call: true, limit: { context: 256000, output: 1024 }, provider: { npm, api: model.url } } } } },
      }, 'v2')
      const { browserScript } = await import('../../../evals/packages/cdp/src/browser-script.ts')
      const saved = await evalIn(desktop, browserScript(async (workspaceId, providerID, modelID) => {
        const port = localStorage.getItem('openwork.server.port')
        const token = localStorage.getItem('openwork.server.token')
        if (!token || !port || !/^[0-9]+$/.test(port)) return false
        const r = await fetch(`http://127.0.0.1:${port}/workspace/${encodeURIComponent(workspaceId)}/default-model`, {
          method: 'PUT', redirect: 'error', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: { providerID, modelID } }),
        })
        const model = r.ok && (await r.json()).model
        return model?.providerID === providerID && model?.modelID === modelID
      }, [workspaceId, provider, modelId]), { awaitPromise: true })
      if (!saved) throw new Error('The offline model was not saved for remote tasks on the test workspace')
      const web = await startLocalCloudWeb({ denUrl: den.ref.apiUrl, denWebUrl: den.ref.webUrl, webOrigin: settings.trustedOrigin, root: base, orgId: org, production: true, prebuilt: true })
      stack.defer(() => web.close())
      const { chromium } = await import('/usr/local/lib/node_modules/playwright/index.mjs')
      const browser = await chromium.launch({ headless: false, executablePath: '/usr/local/bin/chromium', args: ['--window-position=1280,0', '--window-size=1276,1040', '--disable-dev-shm-usage'] })
      stack.defer(() => browser.close())
      const page = await browser.newPage({ viewport: null })
      await page.goto(web.signInUrl)
      if (page.url() !== web.signInUrl) throw new Error('Unexpected guest sign-in page')
      await page.getByLabel('Email').fill(den.admin.email)
      await page.getByLabel('Password').fill(den.admin.password)
      await page.getByRole('button', { name: 'Open Cloud chats' }).click()
      await page.locator('[data-cloud-start-composer] [data-composer-editor]').first().waitFor({ timeout: 90000 })
      const { checkPair } = await import('./pair-check.mjs')
      await tile()
      const checks = await checkPair(desktop, page)
      outputs.features ??= flags
      outputs.webUrl = web.url
      const hardware = await access('/dev/kvm', constants.R_OK | constants.W_OK).then(() => 'KVM present; hardware unverified', () => 'no KVM; hardware blocked')
      await writeFile(join(base, 'state.json'), JSON.stringify({ hardware, paired: true, checks }), { mode: 0o600 })
    },
  }
}
