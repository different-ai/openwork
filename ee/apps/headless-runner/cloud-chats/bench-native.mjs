import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const SELECTORS = {
  newChat: ['[data-cloud-start-composer]', 'apps/app/src/react-app/shell/cloud-chat-web.tsx:231'],
  native: ['[data-session-surface-id]', 'apps/app/src/react-app/domains/session/surface/session-surface.tsx:3188'],
  viewer: ['[data-remote-session-surface]', 'apps/app/src/react-app/domains/session/remote-threads/remote-session-surface.tsx:208'],
  composer: ['[data-composer-root]', 'apps/app/src/react-app/domains/session/surface/composer/composer.tsx:1741'],
  editor: ['[data-composer-editor][contenteditable="true"]', 'apps/app/src/react-app/domains/session/surface/composer/editor.tsx:2044'],
  send: ['button[aria-label="Run task"]', 'apps/app/src/react-app/domains/session/surface/composer/composer.tsx:1994', 'apps/app/src/i18n/locales/en.ts:246'],
  stop: ['button[aria-label="Stop"]', 'apps/app/src/react-app/domains/session/surface/composer/composer.tsx:1989', 'apps/app/src/i18n/locales/en.ts:266'],
  messages: ['[data-message-role][data-message-id]', 'apps/app/src/components/chat/message-list.tsx:766', 'apps/app/src/components/chat/message-list.tsx:1143'],
  user: ['[data-message-role="user"][data-message-id]', 'apps/app/src/components/chat/message-list.tsx:1143'],
  contextTrigger: ['[data-slot="context-menu-trigger"]', 'apps/app/src/components/ui/context-menu.tsx:25', 'apps/app/src/components/chat/message-list.tsx:1146'],
  userContent: ['.not-prose', 'apps/app/src/components/chat/message-list.tsx:1159'],
  assistant: ['[data-message-role="assistant"]', 'apps/app/src/components/chat/message-list.tsx:767'],
  prose: ['[data-assistant-reply-prose]', 'apps/app/src/components/chat/message-list.tsx:780'],
  queued: ['[data-queued-item-id]', 'apps/app/src/react-app/domains/session/modals/queued-messages-panel.tsx:205'],
  waitNotice: ['.cn-toast', 'apps/app/src/components/ui/sonner.tsx:51', 'apps/app/src/react-app/domains/session/chat/new-task-composer.tsx:699'],
  menuItem: ['[role="menuitem"]', 'apps/app/src/components/ui/action-menu-items.tsx:32'],
  edit: ['Edit message', 'apps/app/src/components/chat/message-list.tsx:1134'],
  revert: ['Revert', 'apps/app/src/components/chat/message-list.tsx:1137'],
  reverted: ['[data-testid="reverted-messages-banner"]', 'apps/app/src/react-app/domains/session/surface/session-surface.tsx:557'],
  restore: ['Restore', 'apps/app/src/react-app/domains/session/surface/session-surface.tsx:569', 'apps/app/src/i18n/locales/en.ts:2034'],
  assistantGroup: ['[class~="group/message-group"]', 'apps/app/src/components/chat/message-list.tsx:2015'],
  branch: ['button[aria-label="Branch in new chat"]', 'apps/app/src/components/chat/message-list.tsx:2106'],
  sidebar: ['[data-cloud-chats]', 'apps/app/src/react-app/domains/session/sidebar/cloud-chats.tsx:265'],
  activeList: ['[aria-label="Conversations"]', 'apps/app/src/react-app/domains/session/sidebar/cloud-chats.tsx:349'],
  sidebarRow: ['button[data-session-row-layout]', 'apps/app/src/react-app/domains/session/sidebar/cloud-chat-row.tsx:57'],
  rowMenu: ['[data-session-row-menu]', 'apps/app/src/react-app/domains/session/sidebar/session-row-controls.tsx:60'],
  rename: ['Rename session', 'apps/app/src/react-app/domains/session/sidebar/session-menu-actions.tsx:90', 'apps/app/src/i18n/locales/en.ts:2762'],
  renameField: ['#rename-session-title', 'apps/app/src/react-app/domains/session/modals/rename-session-modal.tsx:48'],
  header: ['[data-session-header-title]', 'apps/app/src/react-app/domains/session/remote-threads/remote-session-surface.tsx:126', 'apps/app/src/react-app/domains/session/chat/session-title-menu.tsx:30'],
  find: ['input[aria-label="Find in conversation"]', 'apps/app/src/react-app/domains/session/surface/find-bar.tsx:273', 'apps/app/src/components/find-field.tsx:46'],
  findCount: ['span[aria-live="polite"]', 'apps/app/src/components/find-field.tsx:51', 'apps/app/src/react-app/domains/session/surface/find-bar.tsx:267'],
  archive: ['Archive session', 'apps/app/src/react-app/domains/session/sidebar/session-menu-actions.tsx:107', 'apps/app/src/i18n/locales/en.ts:2880'],
  archivedSession: ['[data-testid="archived-session"]', 'apps/app/src/react-app/domains/session/surface/session-surface.tsx:3400'],
  signInForm: ['form button[value="web"]:enabled', 'ee/apps/headless-runner/cloud-chats/web-host.mjs:19'],
  signInOnly: ['input[type="password"], a#desktop[href^="openwork:"]', 'ee/apps/headless-runner/cloud-chats/web-host.mjs:18', 'ee/apps/headless-runner/cloud-chats/web-host.mjs:22', 'apps/app/src/react-app/shell/cloud-chat-web.tsx:112'],
}
const S = Object.fromEntries(Object.entries(SELECTORS).map(([key, [selector]]) => [key, selector]))
const longPrompt = 'Stream the long parity sample'
const longReply = 'One two three four five six seven eight nine ten eleven twelve.'
const followUp = 'Second while busy'
const renameTo = 'Native parity chat'
const file = fileURLToPath(import.meta.url)
const defaultChrome = process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  : '/usr/bin/google-chrome'
let stage = 'validate invocation'

class BenchError extends Error {}
class Unavailable extends BenchError {}
class TimedOut extends BenchError {}

function requireThat(ok, message) {
  if (!ok) throw new BenchError(message)
}

async function waitFor(label, probe, timeout = 12_000) {
  const end = performance.now() + timeout
  do {
    const value = await probe()
    if (value) return value
    await delay(100)
  } while (performance.now() < end)
  throw new TimedOut(`Timed out waiting for ${label}.`)
}

function fixtureOrigin(href) {
  const url = new URL(href)
  requireThat(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && href === url.origin,
    'Expected the local fixture Web origin.')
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
  requireThat(process.argv.length === 2 && process.cwd().endsWith('/apps/server'), 'Run from the checkout’s apps/server directory.')
  requireThat(!process.env.OPENWORK_CHAT_MODEL_URL?.trim() && !process.env.OPENWORK_CHAT_MODEL_ID?.trim(),
    'Unset external model overrides to use the offline test model.')
  requireThat(process.env.BENCH_NATIVE_OUT?.trim(), 'BENCH_NATIVE_OUT is required.')
  const output = resolve(process.env.BENCH_NATIVE_OUT)
  await mkdir(output, { recursive: true, mode: 0o700 })
  const stat = await lstat(output)
  requireThat(stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o700,
    'BENCH_NATIVE_OUT must be an owned directory with mode 0700.')
  const chrome = process.env.CHROME_BIN || defaultChrome
  requireThat(chrome.startsWith('/'), 'CHROME_BIN must be an absolute executable path.')
  const production = process.env.BENCH_PRODUCTION !== '0'
  const repo = resolve(process.cwd(), '../..')
  stage = 'boot isolated fixture'
  const { startLocalCloud } = await import('./local.mjs')
  const cloud = await startLocalCloud({ web: production ? 'production' : true })
  try {
    requireThat(cloud.modelId === 'local-test', 'Expected the bundled offline test model.')
    const webOrigin = fixtureOrigin(cloud.web.url)
    stage = 'run the plain Node Chrome/CDP child'
    const child = spawn(process.execPath, ['--conditions=development', '--experimental-transform-types', file, '--cdp-child'], {
      stdio: ['pipe', 'inherit', 'inherit'],
      env: Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL']
        .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]])),
    })
    const exit = once(child, 'exit')
    const sent = new Promise((done, reject) => {
      child.stdin.once('error', reject)
      child.stdin.end(JSON.stringify({ repo, chrome, runDirectory: cloud.runDirectory, webOrigin, production, output }), done)
    })
    const stop = () => child.kill('SIGTERM')
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    try {
      const [[code]] = await Promise.all([exit, sent])
      requireThat(code === 0, 'Chrome/CDP child did not complete.')
    } finally {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
    }
  } finally {
    await cloud.close().catch(() => process.stderr.write('NATIVE fixture cleanup did not complete.\n'))
  }
}

const button = label => ({ role: 'button', label })
const textbox = label => ({ role: 'textbox', label })
const message = id => `[data-message-id=${JSON.stringify(id)}]`
const actionId = id => `session-actions-${id}`
const activeList = `${S.sidebar} ${S.activeList}`
const sidebarMenu = id => `${activeList} ${S.rowMenu}[data-testid=${JSON.stringify(actionId(id))}]`
const sidebarRow = id => `${activeList} :has(> ${S.rowMenu}[data-testid=${JSON.stringify(actionId(id))}]) > ${S.sidebarRow}`
const waitText = 'Wait for this turn to finish before sending.'
const reason = error => error instanceof BenchError ? error.message : error?.name ?? 'Unknown error'

function pageState(s) {
  const visible = node => Boolean(node?.getClientRects().length && node.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
  const read = node => node?.innerText.trim() ?? ''
  const one = (root, selector) => [...root?.querySelectorAll(selector) ?? []].find(visible)
  const all = (root, selector) => [...root?.querySelectorAll(selector) ?? []].filter(visible)
  const chat = new URLSearchParams(location.search).get('chat')
  const native = all(document, s.native).find(node => node.dataset.sessionSurfaceId === chat)
  const viewer = all(document, s.viewer).find(node => node.dataset.remoteSessionSurface === `cloud:${chat}`)
  const root = native ?? viewer ?? one(document, s.newChat)
  const composer = one(root, s.composer)
  return {
    chat, timeOrigin: performance.timeOrigin,
    renderer: native ? 'native' : viewer ? 'viewer' : null,
    draft: read(one(composer, s.editor)),
    idle: Boolean(one(composer, s.send)),
    busy: Boolean(one(composer, s.stop)),
    title: read(one(document, s.header)),
    messages: all(root, s.messages).map(row => {
      const prose = all(row, s.prose)
      const user = row.matches(s.user) ? one(row, s.userContent) : null
      return {
        id: row.dataset.messageId, role: row.dataset.messageRole,
        text: user ? read(user) : prose.length ? prose.map(read).join('\n') : read(row),
        hasProse: prose.length > 0,
        renderer: prose[0]?.closest(s.native) ? 'native' : prose[0]?.closest(s.viewer) ? 'viewer' : null,
      }
    }),
    queue: all(root, s.queued).map(item => ({ id: item.dataset.queuedItemId, text: read(item) })),
    notices: all(document, s.waitNotice).map(read),
  }
}

function currentChat({ chat, renderer }, expected) {
  return renderer && /^ses_[\w-]+$/.test(chat ?? '') && (!expected || chat === expected) ? chat : null
}

async function runJourney({ surface, input, probe, openPeer, output, web, production }) {
  const { client } = surface
  const { clickAt, clickTarget, hoverAt, pressKey, typeText } = input
  const readState = () => probe(pageState, S)
  const mod = await probe(() => /Mac/i.test(navigator.platform) ? 'Meta' : 'Control').catch(() => process.platform === 'darwin' ? 'Meta' : 'Control')
  const stem = randomUUID().slice(0, 8)
  const report = { mode: production ? 'production' : 'vite', sessionId: null, renderer: null, branchId: null, steps: [], messageIds: {}, screenshots: {} }
  const visible = selector => probe(css => [...document.querySelectorAll(css)]
    .some(node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true })), selector)
  const control = async (selector, timeout = 3_000) => {
    try {
      await waitFor(selector, () => visible(selector), timeout)
    } catch (error) {
      if (!(error instanceof TimedOut)) throw error
      throw new Unavailable(`Missing ${selector}`)
    }
  }
  const click = async (target, selector, timeout) => {
    try {
      await control(selector, timeout)
    } catch (error) {
      const disabled = selector.endsWith(':enabled') && await visible(selector.slice(0, -':enabled'.length))
      if (error instanceof Unavailable && disabled) throw new BenchError(`Disabled ${selector.slice(0, -':enabled'.length)}`)
      throw error
    }
    try {
      return await clickTarget(surface, target, { timeoutMs: timeout ?? 3_000 })
    } catch (error) {
      if (!await visible(selector)) throw new Unavailable(`Missing ${selector}`)
      if (error instanceof input.DisabledTargetError) throw new BenchError(`Disabled ${selector}`)
      throw new BenchError(`Could not click ${selector}`)
    }
  }
  const selectMenu = async label => {
    try {
      await waitFor(`menu item ${label}`, () => probe((selector, label) => [...document.querySelectorAll(selector)]
        .some(node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
          (node.getAttribute('aria-label') ?? node.innerText.trim()) === label), S.menuItem, label), 1_500)
    } catch (error) {
      if (!(error instanceof TimedOut)) throw error
      await pressKey(surface, 'Escape').catch(() => undefined)
      throw new Unavailable(`Missing ${S.menuItem} named ${JSON.stringify(label)}`)
    }
    return click({ role: 'menuitem', label }, S.menuItem)
  }
  const pointFor = async selector => {
    await control(selector)
    return waitFor(`clickable point in ${selector}`, () => probe(css => {
      const node = [...document.querySelectorAll(css)].find(node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      if (!node) return null
      node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      const rect = node.getBoundingClientRect()
      const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      return node.contains(document.elementFromPoint(point.x, point.y)) ? point : null
    }, selector), 2_000)
  }
  const fill = async (scope, text) => {
    const editor = `${scope} ${S.editor}`
    await click('composer', editor, 5_000)
    requireThat(await probe(css => document.activeElement?.matches(css), editor), `Focus did not reach ${editor}.`)
    await pressKey(surface, `${mod}+A`)
    await typeText(surface, text)
    await waitFor(`composer text ${JSON.stringify(text)}`, () => probe((css, text) => document.activeElement?.matches(css)
      && document.activeElement.innerText.trim() === text, editor, text), 1_500)
  }
  const go = async url => {
    const result = await client.send('Page.navigate', { url })
    requireThat(!result.errorText, 'Could not open the original chat URL.')
  }
  const selected = async () => {
    if (!report.sessionId) {
      const { chat } = await readState()
      if (/^ses_[\w-]+$/.test(chat ?? '')) report.sessionId = chat
    }
    if (!report.sessionId) throw new Unavailable(`No selected ?chat= with ${S.native} or ${S.viewer}`)
    try {
      return await waitFor('the original selected chat surface', async () => {
        const state = await readState().catch(() => null)
        return state && currentChat(state, report.sessionId) && state
      })
    } catch (error) {
      if (error instanceof TimedOut && !await visible(`${S.native}, ${S.viewer}`)) {
        throw new Unavailable(`Missing ${S.native}, ${S.viewer}`)
      }
      throw error
    }
  }
  const thread = state => state.renderer === 'native' ? S.native : S.viewer
  const waitReply = text => waitFor(`assistant prose ${JSON.stringify(text)}`, async () => {
    const state = await readState()
    return state.chat === report.sessionId && state.messages.find(row => row.role === 'assistant' && row.hasProse && row.text === text)
  }, 30_000)
  const openRowMenu = async () => {
    await selected()
    const row = sidebarRow(report.sessionId)
    await hoverAt(surface, await pointFor(row))
    await click({ testId: actionId(report.sessionId) }, sidebarMenu(report.sessionId))
  }
  const screenshot = async (step, label) => {
    const file = `${step}-${label}-${stem}.png`
    await client.send('Page.bringToFront')
    requireThat(await probe((web, s) => location.origin === new URL(web).origin && location.pathname === '/cloud-chats'
      && !new URLSearchParams(location.search).has('grant') && !document.querySelector(s.signInOnly)
      && Boolean(document.querySelector(`${s.composer}, ${s.archivedSession}`)), web, S), 'Refusing to capture outside a signed-in chat screen.')
    const { data } = await client.send('Page.captureScreenshot', { format: 'png' }, { timeoutMs: 3_000 })
    requireThat(data, 'Chrome returned an empty screenshot.')
    await writeFile(join(output, file), Buffer.from(data, 'base64'), { mode: 0o600, flag: 'wx' })
    report.screenshots[step] = file
  }
  const run = async (step, label, perform, capture = false) => {
    const start = performance.now()
    let status = 'passed'
    let detail
    try {
      detail = await perform()
    } catch (error) {
      status = error instanceof Unavailable ? 'unavailable' : 'failed'
      detail = reason(error)
    }
    if (capture && !report.screenshots[step]) {
      try { await screenshot(step, label) } catch (error) { detail += `; screenshot: ${reason(error)}` }
    }
    const state = await readState().catch(() => null)
    if (state && report.sessionId && state.chat === report.sessionId) {
      report.messageIds[step] = state.messages.map(row => row.id)
    }
    detail = detail.replace(/\s+/g, ' ').trim()
    report.steps.push({ step, status, detail, ms: Math.round(performance.now() - start) })
    process.stdout.write(`NATIVE ${step} ${status} ${detail}\n`)
  }

  function partials(state) {
    return state.messages.filter(row => row.role === 'assistant' && row.hasProse && row.text && longReply.startsWith(row.text))
  }
  let longId
  let busyMode
  let queuedId

  await probe(() => {
    globalThis.__benchErrors = []
    addEventListener('error', event => globalThis.__benchErrors.push(String(event.message).slice(0, 300)))
    addEventListener('unhandledrejection', event => globalThis.__benchErrors.push(String(event.reason?.message ?? event.reason).slice(0, 300)))
    const original = console.error
    console.error = (...args) => {
      globalThis.__benchErrors.push(args.map(value => String(value?.message ?? value)).join(' ').slice(0, 300))
      original(...args)
    }
  })
  await run('a', 'created', async () => {
    await fill(S.newChat, 'hi')
    await click(button('Run task'), `${S.newChat} ${S.send}:enabled`)
    report.sessionId = await waitFor('the fresh ?chat= URL', async () => {
      const { chat } = await readState()
      return /^ses_[\w-]+$/.test(chat ?? '') && chat
    }, 30_000)
    const echo = await waitReply('Echo: hi')
    requireThat(echo.renderer, `Reply is outside ${S.native} and ${S.viewer}.`)
    report.renderer = echo.renderer
    return `Echo: hi in ${S[echo.renderer]} (${echo.renderer === 'native' ? 'native' : 'viewer only'}; ${echo.id})`
  }, true)

  if (!report.renderer) {
    report.diagnostics = await probe(() => ({
      route: `${location.pathname}${location.search ? '?…' : ''}`,
      marks: ['data-cloud-native-surface', 'data-session-surface-id', 'data-remote-session-surface', 'data-cloud-native-session',
        'data-remote-session-loading', 'data-remote-session-missing', 'data-composer-root'].filter(name => document.querySelector(`[${name}]`)),
      text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 900),
      errors: globalThis.__benchErrors ?? [],
    })).catch(error => ({ failed: reason(error) }))
    process.stdout.write(`NATIVE_DIAGNOSTICS ${JSON.stringify(report.diagnostics)}\n`)
    const { data } = await client.send('Page.captureScreenshot', { format: 'png' }, { timeoutMs: 3_000 }).catch(() => ({}))
    if (data && !(await probe(s => Boolean(document.querySelector(s.signInOnly)), S).catch(() => true))) {
      await writeFile(join(output, `debug-${stem}.png`), Buffer.from(data, 'base64'), { mode: 0o600, flag: 'wx' })
    }
  }

  await run('b', 'stream', async () => {
    const state = await selected()
    await waitFor('idle before the long prompt', async () => (await readState()).idle)
    await fill(thread(state), longPrompt)
    await click(button('Run task'), `${thread(state)} ${S.send}:enabled`)
    const first = await waitFor(`initial partial in ${S.assistant} ${S.prose}`, async () => {
      const [row] = partials(await readState())
      requireThat(row?.text !== longReply, 'The full reply arrived without a visible partial.')
      return row
    }, 10_000)
    longId = first.id
    const next = await waitFor('a strictly growing partial on the same assistant row', async () => {
      const row = (await readState()).messages.find(row => row.id === longId && row.role === 'assistant')
      if (!row?.text) return null
      requireThat(row.text !== longReply, 'The full reply arrived before a second partial.')
      requireThat(longReply.startsWith(row.text) && row.text.startsWith(first.text), 'The assistant partial regressed or did not match the sample.')
      return row.text.length > first.text.length && row
    }, 2_500)
    return `${longId} grew from ${JSON.stringify(first.text)} to ${JSON.stringify(next.text)} before completion`
  }, true)

  await run('c', 'busy-enter', async () => {
    const state = await selected()
    const stop = `${thread(state)} ${S.stop}`
    await control(stop, 1_000)
    await fill(thread(state), followUp)
    requireThat((await readState()).busy, 'The long reply was no longer streaming when Enter was pressed.')
    await pressKey(surface, 'Enter')
    const outcome = await waitFor(`a busy follow-up outcome (${S.queued}, a sent user message, or a wait notice)`, async () => {
      const state = await readState()
      const sent = state.messages.find(row => row.role === 'user' && row.text === followUp)
      if (sent) return { mode: 'steer', detail: `sent immediately as ${sent.id}` }
      const queued = state.queue.find(item => item.text.includes(followUp))
      if (queued) return { mode: 'queue', detail: `${S.queued} id=${queued.id}`, id: queued.id }
      if (state.notices.some(text => text.includes(waitText))) return { mode: 'wait', detail: waitText }
      return null
    }, 1_500)
    busyMode = outcome.mode
    queuedId = outcome.id
    return `${outcome.mode}: ${outcome.detail}`
  }, true)

  await run('d', 'stop', async () => {
    const before = await selected()
    const partial = partials(before).find(row => !longId || row.id === longId)
    const stop = `${thread(before)} ${S.stop}`
    await control(stop, 1_000)
    await click(button('Stop'), stop, 1_000)
    const idle = await waitFor('idle composer after Stop', async () => {
      const state = await readState()
      return currentChat(state, report.sessionId) && state.idle && !state.busy && state
    })
    await delay(900)
    const settled = await readState()
    const stopped = settled.messages.find(row => row.id === (longId ?? partial?.id))
    const idleText = idle.messages.find(row => row.id === stopped?.id)?.text
    const disposition = settled.queue.some(item => item.id === queuedId || item.text.includes(followUp)) ? 'still queued'
      : settled.messages.some(row => row.role === 'user' && row.text === followUp) ? 'in transcript'
        : settled.draft.includes(followUp) ? 'in draft' : 'not present'
    const queue = `follow-up (${busyMode ?? 'unclassified'}) ${disposition}`
    requireThat(settled.idle && !settled.busy && stopped?.text && longReply.startsWith(stopped.text) && !stopped.text.endsWith('twelve.')
      && stopped.text === idleText, `No stable truncated reply after Stop; ${queue}.`)
    return `${stopped.id} stopped at ${JSON.stringify(stopped.text)}; idle; ${queue}`
  })

  await run('e', 'edit', async () => {
    const state = await selected()
    const user = state.messages.find(row => row.role === 'user')
    if (!user) throw new Unavailable(`Missing ${S.user}`)
    await clickAt(surface, await pointFor(`${thread(state)} ${S.user}${message(user.id)} > ${S.contextTrigger} ${S.userContent}`), { button: 'right' })
    await selectMenu(S.edit)
    const editor = `${thread(state)} ${S.editor}`
    await control(editor)
    let prefill
    try {
      await waitFor('the original text to prefill the editor', async () => {
        prefill = (await readState()).draft
        report.editPrefill = prefill
        return prefill === 'hi'
      }, 2_000)
    } catch (error) {
      if (!(error instanceof TimedOut)) throw error
      throw new BenchError(`Expected edit prefill "hi"; observed ${JSON.stringify(prefill)}.`)
    }
    await fill(thread(state), 'hi again')
    await click(button('Run task'), `${thread(state)} ${S.send}:enabled`)
    const echo = await waitReply('Echo: hi again')
    return `prefilled ${JSON.stringify(prefill)}; Echo: hi again (${echo.id})`
  })

  await run('f', 'reverted', async () => {
    const state = await selected()
    const user = state.messages.findLast(row => row.role === 'user')
    if (!user) throw new Unavailable(`Missing ${S.user}`)
    await clickAt(surface, await pointFor(`${thread(state)} ${S.user}${message(user.id)} > ${S.contextTrigger} ${S.userContent}`), { button: 'right' })
    await selectMenu(S.revert)
    await waitFor(S.reverted, () => visible(S.reverted))
    await screenshot('f', 'reverted').catch(() => undefined)
    await click(button(S.restore), `${S.reverted} button`)
    await waitFor('the reverted messages to return and the banner to close', async () => {
      const restored = await readState()
      return restored.chat === report.sessionId && state.messages.every(row => restored.messages.some(after => after.id === row.id && after.text === row.text))
        && !await visible(S.reverted)
    })
    return `reverted latest user ${user.id}; Restore returned the messages`
  }, true)

  await run('g', 'branch', async () => {
    const state = await selected()
    const assistant = state.messages.findLast(row => row.role === 'assistant' && row.text)
    if (!assistant) throw new Unavailable(`Missing ${S.assistant} ${S.prose}`)
    const group = `${thread(state)} ${S.assistantGroup}:has(${S.assistant}${message(assistant.id)})`
    const branch = `${group} ${S.branch}`
    await hoverAt(surface, await pointFor(`${thread(state)} ${S.assistant}${message(assistant.id)} ${S.prose}`))
    await control(branch)
    const nth = await probe((button, branch) => [...document.querySelectorAll(button)].filter(node =>
      node.checkVisibility({ opacityProperty: true, visibilityProperty: true })).findIndex(node => node.matches(branch)), S.branch, branch)
    if (nth < 0) throw new Unavailable(`Missing ${branch}`)
    const original = new URL(web)
    original.searchParams.set('chat', report.sessionId)
    try {
      await click({ ...button('Branch in new chat'), nth }, branch)
      report.branchId = await waitFor('a different ?chat= after Branch', async () => {
        const { chat } = await readState()
        return /^ses_[\w-]+$/.test(chat ?? '') && chat !== report.sessionId && chat
      })
      const turns = state.messages.slice(0, state.messages.indexOf(assistant) + 1).map(({ role, text }) => ({ role, text }))
      const branched = await waitFor('the branch to contain the earlier turns in order', async () => {
        const state = await readState()
        return currentChat(state, report.branchId) && turns.every(({ role, text }, index) => {
          const row = state.messages[index]
          return row?.role === role && row.text === text
        }) && state
      })
      report.messageIds.branch = branched.messages.map(row => row.id)
    } finally {
      if (report.branchId || (await readState().catch(() => null))?.chat !== report.sessionId) {
        try {
          await probe(() => history.back())
          await selected()
        } catch (error) {
          await go(original.href)
          await selected()
          throw new BenchError(`Browser Back did not return to the original chat: ${reason(error)}`)
        }
      }
    }
    return `branched from ${assistant.id} into ${report.branchId} with the earlier turns; returned to the original`
  })

  await run('h', 'renamed', async () => {
    const original = await selected()
    const peer = await openPeer(`${web}?chat=${encodeURIComponent(report.sessionId)}`)
    const row = sidebarRow(report.sessionId)
    const hasTitle = (row, header, title) => document.title === title && document.querySelector(row)?.getAttribute('title') === title
      && [...document.querySelectorAll(header)].some(node => node.getClientRects().length && node.innerText.trim() === title)
    try {
      await waitFor('the existing title in the second tab', () => peer.probe(hasTitle, row, S.header, original.title).catch(() => false), 25_000)
      await openRowMenu()
      await selectMenu(S.rename)
      await click(textbox('Session name'), S.renameField)
      await pressKey(surface, `${mod}+A`)
      await typeText(surface, renameTo)
      await pressKey(surface, 'Enter')
      await waitFor('the new sidebar, header and document titles in both tabs without reload', async () =>
        await probe(hasTitle, row, S.header, renameTo) && await peer.probe(hasTitle, row, S.header, renameTo))
    } finally {
      await peer.close()
    }
    return `sidebar, header and document show ${JSON.stringify(renameTo)} in both tabs without reload`
  }, true)

  await run('i', 'find', async () => {
    const state = await selected()
    await pressKey(surface, `${mod}+f`)
    await click(textbox('Find in conversation'), `${thread(state)} ${S.find}`)
    await typeText(surface, 'Echo')
    try {
      const count = await waitFor('a positive match count for Echo', () => probe((field, counter) => {
        const input = [...document.querySelectorAll(field)].find(node => node.getClientRects().length && node.value === 'Echo')
        const value = input?.parentElement.querySelector(counter)?.innerText.trim()
        return /^\d+\/[1-9]\d*$/.test(value ?? '') && value
      }, S.find, S.findCount), 5_000)
      return `Echo matched (${count})`
    } finally {
      await pressKey(surface, 'Escape').catch(() => undefined)
    }
  })

  await run('j', 'reloaded', async () => {
    await selected()
    const before = await waitFor('the idle transcript before reload', async () => {
      const state = await readState()
      return state.idle && state.title && state.messages.length && state
    })
    const turns = state => state.messages.map(({ id, role, text }) => [id, role, text])
    await client.send('Page.reload', { ignoreCache: true })
    const after = await waitFor('a new document with the same chat, title, and ordered message IDs and texts', async () => {
      const state = await readState().catch(() => null)
      return state && state.timeOrigin !== before.timeOrigin && currentChat(state, before.chat) && state.title === before.title
        && JSON.stringify(turns(state)) === JSON.stringify(turns(before)) && state
    }, 25_000)
    return `${after.chat} kept ${after.messages.length} ordered message IDs and texts and title ${JSON.stringify(after.title)}`
  }, true)

  await run('k', 'archive', async () => {
    await openRowMenu()
    await selectMenu(S.archive)
    await waitFor('the archived chat to leave the active sidebar list', () => probe((list, row) =>
      Boolean(document.querySelector(list)) && !document.querySelector(row), activeList, sidebarRow(report.sessionId)))
    await waitFor('the read-only archived chat with no composer', () => probe((s, id) =>
      new URLSearchParams(location.search).get('chat') === id
        && Boolean(document.querySelector(`${s.native} ${s.archivedSession} button:enabled`))
        && !document.querySelector(`${s.native} ${s.composer}`), S, report.sessionId))
    await screenshot('k', 'archive')
    await click(button(S.restore), `${S.archivedSession} button`)
    await waitFor('the restored chat and active sidebar row', async () => {
      const state = await readState()
      return currentChat(state, report.sessionId) && state.idle && await probe(row => Boolean(document.querySelector(row)), sidebarRow(report.sessionId))
    })
    return `${report.sessionId} became read-only and left the active list; Restore brought both back`
  }, true)

  try {
    const temporary = join(output, `native-proof-${stem}.json`)
    await writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, join(output, 'native-proof.json'))
  } catch (error) {
    process.stderr.write(`NATIVE could not write native-proof.json (${reason(error)}).\n`)
  }
  const counts = ['passed', 'failed', 'unavailable'].map(status => `${status}=${report.steps.filter(step => step.status === status).length}`)
  process.stdout.write(`NATIVE_RESULT ${counts.join(' ')}\n`)
}

async function runBrowser() {
  stage = 'receive disposable fixture setup'
  let payload = ''
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    payload += chunk
    requireThat(payload.length < 4096, 'Fixture setup is larger than expected.')
  }
  const { repo, chrome, runDirectory, webOrigin, production, output } = JSON.parse(payload)
  const signIn = await readFixtureReceipt(runDirectory, fixtureOrigin(webOrigin))
  const cdp = join(repo, 'evals/packages/cdp/src')
  const [{ browserScript }, { connect, debuggerUrlFor, evaluate }, input, { attachSurface }, { targetById }] = await Promise.all([
    import(join(cdp, 'browser-script.ts')), import(join(cdp, 'cdp.ts')),
    import(join(cdp, 'input.ts')), import(join(cdp, 'surface.ts')), import(join(cdp, 'targets.ts')),
  ])
  stage = 'launch fresh local Chrome'
  const profile = join(runDirectory, 'native-chrome')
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
      const text = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error
        return ''
      })
      const [first] = text.split('\n')
      return /^\d{1,5}$/.test(first) && Number(first) > 0 && Number(first) < 65536 && first
    }, 15_000)
    surface = await attachSurface({ name: 'cloud-native', kind: 'chrome', hostKind: 'local', cdpUrl: `http://127.0.0.1:${port}` })
    const { client } = surface
    const probe = (fn, ...args) => evaluate(client, browserScript(fn, args), { timeoutMs: 2_000 })
    await client.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await client.send('Page.bringToFront')
    stage = 'sign in to the local fixture in Chrome'
    const navigation = await client.send('Page.navigate', { url: signIn.form })
    requireThat(!navigation.errorText, 'Chrome could not open the local sign-in form.')
    await waitFor('the local sign-in form', () => probe((form, selector) => location.href === form
      && Boolean(document.querySelector(selector)), signIn.form, S.signInForm).catch(() => false))
    for (const [label, name, value] of [['Email', 'email', signIn.email], ['Password', 'password', signIn.password]]) {
      await input.clickTarget(surface, textbox(label))
      requireThat(await probe((form, name) => location.href === form && document.activeElement?.getAttribute('name') === name,
        signIn.form, name), 'The expected disposable sign-in field did not receive focus.')
      await input.typeText(surface, value)
    }
    await input.clickTarget(surface, button('Open Cloud chats'))
    await waitFor('the signed-in Cloud chats sidebar', () => probe((web, sidebar) => location.href === web
      && Boolean(document.querySelector(sidebar)), signIn.web, S.sidebar).catch(() => false), 45_000)
    const openPeer = async url => {
      const { targetId } = await client.send('Target.createTarget', { url, background: true })
      const closeTab = () => client.send('Target.closeTarget', { targetId }).catch(() => undefined)
      try {
        const endpoint = surface.handle.cdpUrl
        const target = await targetById(endpoint, targetId, { timeoutMs: 5_000 })
        const peer = await connect(debuggerUrlFor(endpoint, target))
        return {
          probe: (fn, ...args) => evaluate(peer, browserScript(fn, args), { timeoutMs: 2_000 }),
          async close() { peer.close(); await closeTab() },
        }
      } catch (error) {
        await closeTab()
        throw error
      }
    }
    stage = 'measure native chat actions'
    await runJourney({ surface, input, probe, openPeer, output, web: signIn.web, production })
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    try {
      await surface?.stop().catch(() => process.stderr.write('NATIVE Chrome debugger cleanup did not complete.\n'))
    } finally {
      if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
        stop()
        if (!(await Promise.race([exit.then(() => true), delay(3_000, false, { ref: false })]))) proc.kill('SIGKILL')
        await exit
      }
    }
  }
}

try {
  if (process.argv[2] === '--cdp-child') await runBrowser()
  else await runFixture()
} catch (error) {
  process.stderr.write(`NATIVE failed (${stage}): ${reason(error)}\n`)
  process.exitCode = 1
}
