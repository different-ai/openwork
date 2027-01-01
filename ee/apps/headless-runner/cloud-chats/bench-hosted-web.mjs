import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startLocalCloud } from './local.mjs'
import { assistantProse, button, editor, eventually, menuItem, routePattern, withChrome, workspaceTitle } from './bench-hosted-browser.mjs'

const stop = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop.abort(new Error(`Interrupted by ${signal}`)))
process.stdout.on('error', error => stop.abort(error))
process.stderr.on('error', error => stop.abort(error))
const print = line => process.stdout.write(`${line}\n`)
const steps = [
  ['01', 'normal route shows Cloud without a Web VM'], ['02', 'first reply streams in a normal session'],
  ['03', 'Auto uses the selected Cloud sandbox without approval'], ['04', 'Deny leaves no file and Allow once writes it'],
  ['05', 'HTML opens beside chat with CSS, Code and Reload'], ['06', 'conversation and files survive guest replacement'],
  ['07', 'file and folder go to the model and survive reload'], ['08', 'PowerPoint opens with both slides'],
  ['09', 'rename, find, archive, restore and reopen in a second tab'], ['10', 'stop, edit, resend and branch'],
  ['11', 'queue and steer'], ['12', 'delegation'], ['13', 'connector write'], ['14', 'Code Mode'],
  ['B', 'flag-off hosted Web keeps the Web-computer startup path'],
]
const counts = { passed: 0, failed: 0, skipped: 0 }
const completed = new Set()
class Skip extends Error {}
function record([id, label], status, detail = '') {
  completed.add(id)
  counts[status]++
  print(`HOSTED_WEB ${id} ${status}: ${label}${detail ? ` — ${detail.replace(/\s+/g, ' ')}` : ''}`)
}

async function beat(index, ui, action) {
  const step = steps[index]
  let status = 'passed'
  let detail = ''
  try {
    stop.signal.throwIfAborted()
    detail = await action() ?? ''
  } catch (error) {
    status = error instanceof Skip ? 'skipped' : 'failed'
    detail = error?.message ?? String(error)
  }
  if (status !== 'skipped') {
    try {
      const path = await ui.shot(`${step[0]}-${status}`)
      if (path) detail += `; screenshot: ${path}`
      else if (status === 'passed') { status = 'failed'; detail += '; refused screenshot outside the normal route' }
    } catch (error) {
      status = 'failed'
      detail += `; screenshot failed: ${error.message}`
    }
  }
  record(step, status, detail)
  return status === 'passed'
}

const longPrompt = 'Stream the long parity sample'
const longReply = 'One two three four five six seven eight nine ten eleven twelve.'
const approval = '[data-permission-approval]'
const title = '[data-session-header-title]'
const paneCode = '[data-testid="file-view-code"]'
const panePreview = '[data-testid="file-view-preview"]'
const fileMarker = 'Hosted Web preview sample'
const html = `<link rel="stylesheet" href="style.css"><main id="parity">${fileMarker}</main>`
const css = '#parity { color: rgb(12, 85, 129); }'
const attachmentPrompt = 'Acknowledge the attached parity samples'
const attachments = ['parity-note.txt', 'parity-folder/first.txt', 'parity-folder/sub/second.txt']
const computerPicker = '[data-testid="composer-computer-picker"]'
const chromeOnly = '[data-testid="cloud-approval-mode-trigger"], [data-plus-menu-item="attach-folder"]'
const reason = error => [error.message, error.cause?.message, error.cause?.cause?.message].filter(Boolean).join(': ')

async function onJourney(ui, network, cloud, witness, officeTools) {
  const run = (index, action) => beat(index, ui, action)
  const wait = (label, probe, ms) => eventually(label, probe, ms)
  const hasText = async (selector, text) => (await ui.query(selector)).some(value => value.includes(text))
  const shown = (selector, text) => wait(`${text} in ${selector}`, () => hasText(selector, text))
  const visible = selector => wait(selector, () => ui.has(selector))
  const selectSandbox = async () => {
    await visible(`${computerPicker}[data-computer-selected=""]:not(:disabled)`)
    await ui.clickCss(computerPicker)
    const option = '[data-computer-id="managed"]'
    await visible(option)
    await ui.clickCss(option)
    await visible(`${computerPicker}[data-computer-selected="managed"]`)
    await shown(computerPicker, 'Cloud sandbox')
  }
  const idle = ui.waitIdle
  const waitPath = () => wait('normal workspace/session URL', async () => {
    const path = await ui.path()
    return routePattern.test(path) && path
  }, 30_000)
  const assistantRows = () => ui.query(assistantProse)
  const latestReply = () => ui.probe(selector => {
    const prose = [...document.querySelectorAll(selector)].filter(node => node.getClientRects().length).at(-1)
    return prose ? { text: prose.innerText.trim(), id: prose.closest('[data-message-id]')?.dataset.messageId } : null
  }, assistantProse)
  const turn = async (text, reply) => {
    const before = await latestReply()
    await ui.send(text)
    const answer = await wait(`a new assistant reply for ${text.split('\n')[0].slice(0, 80)}`, async () => {
      const after = await latestReply()
      return after?.id && after.id !== before?.id && after.text && (!reply || after.text.includes(reply) && !after.text.startsWith('Echo: run in /shared:')) && after.text
    }, 30_000)
    await idle()
    return answer
  }
  const mode = async (from, to) => {
    await ui.click(button(`Approvals: ${from}`))
    await ui.clickCss(`[role="menuitemradio"][aria-label=${JSON.stringify(to)}]`)
    await visible(`button[aria-label="Approvals: ${to}"]`)
  }
  const showApproval = async (...values) => {
    await visible(approval)
    for (const value of values) await shown(approval, value)
  }
  const linkFor = name => `[data-assistant-reply-prose] a[data-openwork-link-href=${JSON.stringify(`/shared/${name}`)}], [data-assistant-reply-prose] [data-openwork-inline-code-path=${JSON.stringify(`/shared/${name}`)}]`
  const openFile = async name => {
    if (await ui.has(linkFor(name))) await ui.clickCss(linkFor(name))
    else {
      const targets = await ui.probe(name => [...document.querySelectorAll('[data-assistant-reply-prose] :is(a,button)')]
        .filter(node => node.innerText.trim() === name || node.innerText.trim() === `/shared/${name}`).map(node => ({ role: node.localName === 'a' ? 'link' : 'button', label: node.innerText.trim() })), name)
      assert.ok(targets.length, `No file action for ${name} in the reply`)
      await ui.click(targets.at(-1))
    }
  }
  const pageRunning = () => wait('the preview frame displays the heading with external CSS', async () => {
    const sample = await ui.frameStyle('#parity').catch(() => null)
    return sample?.text === fileMarker && sample.color === 'rgb(12, 85, 129)'
  })
  let thread
  let webReady = false
  await run(0, async () => {
    await wait('Cloud in the ordinary workspace list', () => hasText(workspaceTitle, 'Cloud'), 65_000)
    await visible(editor)
    await ui.see('No tasks yet.')
    assert.match(decodeURIComponent(await ui.path()), /^(?:\/session|\/workspace\/cloud:[^/]+\/session)$/, 'Expected the normal new-session route')
    await wait('Cloud history requests from the normal route', () => network.counts.chats > 0)
    const { chats, ...vm } = network.counts
    assert.deepEqual(vm, { instance: 0, resolve: 0, engine: 0, health: 0 }, 'Unexpected VM startup requests before opening a chat')
    webReady = true
    return `VM requests ${JSON.stringify(vm)}`
  })
  await run(1, async () => {
    await wait('the local-test model in the composer', async () => (await ui.query('[data-composer-root]')).some(text => text.includes('local-test')), 20_000)
    if (await ui.has('input[placeholder="Search models..."]')) await ui.press('Escape')
    await ui.send(longPrompt)
    thread = await waitPath()
    const first = await wait('a partial assistant reply', async () => {
      const body = await ui.body()
      assert.ok(!body.includes('Couldn’t verify the computer selection'), 'The first send opened a chat but showed “Couldn’t verify the computer selection” instead of streaming')
      const row = (await assistantRows()).find(text => text && longReply.startsWith(text))
      assert.notEqual(row, longReply, 'The full reply appeared before any partial')
      return row
    })
    await wait('a growing partial before completion', async () => (await assistantRows()).some(text =>
      text.startsWith(first) && text.length > first.length && text.length < longReply.length))
    await ui.reply(longReply)
    await idle()
    return 'a visible partial grew before the final reply'
  })
  if (!thread) thread = await ui.path().then(path => routePattern.test(path) ? path : null).catch(() => null)
  if (!thread) {
    for (const step of steps.slice(2, 14)) record(step, 'skipped', 'no session reached in step 02')
    return
  }
  await run(2, async () => {
    await selectSandbox()
    await ui.send('run in /shared: printf parity-auto-ran')
    const result = await wait('Auto tool result', async () => {
      assert.equal(await ui.has(approval), false, 'Auto unexpectedly prompted for approval')
      return (await assistantRows()).some(text => text.includes('parity-auto-ran') && !text.startsWith('Echo: run in /shared:'))
    }, 35_000)
    assert.ok(result)
    await shown(computerPicker, 'Cloud sandbox')
    await visible('button[aria-label="Approvals: Auto"]')
  })
  await run(3, async () => {
    const file = '/shared/parity-consent.txt'
    const content = 'One approved line.\nSecond approved line.'
    await mode('Auto', 'Ask before actions')
    try {
      const ask = async () => {
        await ui.send(`write ${file} with ${content}`)
        await showApproval('Cloud sandbox', file, content)
      }
      await ask()
      await ui.shot('04-approval')
      await ui.click(button('Deny'))
      await idle()
      await ui.send(`run in /shared: if test -e ${file}; then printf unexpected; else printf parity-file-absent; fi`)
      await showApproval(file)
      await ui.click(button('Allow once'))
      await ui.reply('parity-file-absent')
      await idle()
      await ask()
      await ui.click(button('Allow once'))
      await idle()
    } finally {
      await mode('Ask before actions', 'Auto')
    }
    await turn(`read ${file}`, 'Second approved line.')
  })
  await run(4, async () => {
    await turn(`write /shared/style.css with ${css}`)
    await turn(`write /shared/index.html with ${html}`)
    await turn('Echo exactly this marker: [index.html](/shared/index.html)', 'index.html')
    await openFile('index.html')
    await pageRunning()
    await ui.clickCss(paneCode)
    await ui.see('rel="stylesheet"')
    await ui.clickCss(panePreview)
    await pageRunning()
    const fileReads = network.fileReads()
    await ui.click(button('Reload file'))
    await wait('a fresh file request from the Reload file action', () => network.fileReads() > fileReads)
    await pageRunning()
    const labels = await ui.probe(() => {
      return [...document.querySelectorAll('h3:not(.sr-only), button[aria-label="Select tab: index.html"]')].filter(node =>
        node.getClientRects().length && node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && node.innerText?.trim() === 'index.html').length
    })
    assert.equal(labels, 1, 'Expected one filename label in the file panel header')
  })
  await run(5, async () => {
    const { scope, provider } = cloud.managed
    const guests = () => provider.list({ labels: { 'openwork.sandbox.scope': scope } })
    const [old] = await guests()
    assert.ok(old, 'No managed sandbox guest to replace')
    await provider.destroy(old, { timeoutMs: 30_000 })
    assert.equal((await guests()).length, 0)
    await ui.reload()
    await wait('the same session after reload', async () => await ui.path() === thread)
    await ui.reply('index.html')
    if (!await ui.has(panePreview)) await openFile('index.html')
    await pageRunning()
    await turn('read /shared/index.html', fileMarker)
    const [replacement] = await guests()
    assert.ok(replacement && replacement.ref.ref.sandboxId !== old.ref.ref.sandboxId, 'The read did not use a replacement guest')
  })
  await run(6, async () => {
    const note = join(cloud.runDirectory, attachments[0])
    const folder = join(cloud.runDirectory, 'parity-folder')
    await mkdir(join(folder, 'sub'), { recursive: true })
    await Promise.all([writeFile(note, 'Parity note marker'), writeFile(join(folder, 'first.txt'), 'First folder marker'), writeFile(join(folder, 'sub/second.txt'), 'Second folder marker')])
    await idle()
    await ui.fill(attachmentPrompt)
    await ui.clickCss('[data-composer-plus-trigger]')
    await visible('[data-plus-menu-item="attach"]')
    await ui.press('Escape')
    await ui.files('[data-composer-root] input[type=file]:not([webkitdirectory])', [note])
    await ui.see(attachments[0])
    await ui.clickCss('[data-composer-plus-trigger]')
    await visible('[data-plus-menu-item="attach-folder"]')
    await ui.press('Escape')
    await ui.files('[data-composer-root] input[type=file][webkitdirectory]', [folder])
    await visible('[role="alertdialog"], [role="dialog"]')
    await shown('[role="alertdialog"], [role="dialog"]', 'parity-folder')
    await shown('[role="alertdialog"], [role="dialog"]', '2 files')
    await ui.shot('07-folder-confirmation')
    await ui.click(button(/^(Add|Attach)( folder| 2 files)?$/))
    for (const name of attachments) await shown('[data-composer-root]', name)
    await ui.click(button('Run task'))
    await ui.reply(attachmentPrompt)
    await idle()
    assert.ok(witness.files, 'No deterministic model request named all three attachment paths')
    await ui.reload()
    await ui.reply(attachmentPrompt)
    for (const name of attachments) await shown('[data-message-role="user"]', name)
  })
  await run(7, async () => {
    if (!officeTools) throw new Skip('Office tools not available (enable HOSTED_WEB_OFFICE=1)')
    const script = 'from pptx import Presentation\ndeck=Presentation()\nfor marker in ("Parity slide one", "Parity slide two"):\n    deck.slides.add_slide(deck.slide_layouts[5]).shapes.title.text=marker\ndeck.save("parity.pptx")'
    await turn(`write /shared/make.py with ${script}`)
    await turn('run in /shared: python3 make.py && printf parity-deck-written', 'parity-deck-written')
    await turn('Echo exactly this marker: [parity.pptx](/shared/parity.pptx)', 'parity.pptx')
    await openFile('parity.pptx')
    await shown('[data-pptx-slide="1"]', 'Parity slide one')
    await shown('[data-pptx-slide="2"]', 'Parity slide two')
  })
  await run(8, async () => {
    const name = 'Hosted Web parity chat'
    const findMarker = 'Hosted history witness'
    await turn(`Echo exactly this marker: ${findMarker}`, findMarker)
    const before = await latestReply()
    assert.ok(before?.text, 'Expected a visible reply to verify in the second tab')
    await ui.click(button('Session menu'))
    await ui.click(menuItem('Rename session'))
    await ui.click({ role: 'textbox', label: 'Session name' })
    await ui.press(`${ui.mod}+A`)
    await ui.type(name)
    await ui.press('Enter')
    await shown(title, name)
    await ui.press(`${ui.mod}+f`)
    await ui.click({ role: 'textbox', label: 'Find in conversation' })
    await ui.type(findMarker)
    await wait('a positive match count in Find', async () => (await ui.query('[aria-live="polite"]')).some(text => /^\d+\s*\/\s*[1-9]\d*$/.test(text)))
    await ui.press('Escape')
    const id = thread.split('/').at(-1)
    const row = `[data-sidebar-session-id=${JSON.stringify(id)}]`
    const activeRow = `[data-sidebar-workspace-id] ${row}`
    const archivedRows = '[data-global-archived-sessions]'
    const rowMenu = `[data-testid=${JSON.stringify(`session-actions-${id}`)}]`
    await ui.hover(row)
    await ui.clickCss(rowMenu)
    await ui.click(menuItem('Archive session'))
    await wait('the archived chat to leave the active sidebar and appear under Archived', async () =>
      !await ui.has(activeRow) && await ui.has(archivedRows))
    await ui.clickCss(`${archivedRows} button[aria-expanded="false"]`)
    await shown(`${archivedRows} ${row}`, name)
    await ui.clickCss(`${archivedRows} ${row} button[data-session-row-layout]`)
    await visible('[data-testid="archived-session"]')
    await ui.click(button('Restore'))
    await idle()
    const peer = await ui.peer(new URL(thread, cloud.web.url).href)
    try {
      await wait('same renamed header in the second tab', async () => (await peer.query(title).catch(() => [])).includes(name), 30_000)
      await peer.reply(before.text.split('\n')[0])
      assert.equal(await peer.path(), thread)
    } finally { await peer.close() }
  })
  const openFixtureChat = async title => {
    const sessionId = `ses_${randomUUID().replaceAll('-', '')}`
    const created = await cloud.request('POST', '/v1/cloud/chats', { sessionId, title })
    assert.equal(created.status, 200, 'Could not seed an existing Cloud conversation for this independent step')
    assert.equal(created.body?.sessionId, sessionId, 'The fixture did not create the requested conversation')
    const path = `${thread.slice(0, thread.lastIndexOf('/') + 1)}${sessionId}`
    await ui.go(new URL(path, cloud.web.url).href)
    await wait(`the ${title} conversation in the normal route`, async () =>
      await ui.path() === path && await hasText('[data-session-header-title]', title), 35_000)
    await selectSandbox()
    await idle()
    return path
  }
  await run(9, async () => {
    const original = await openFixtureChat('Hosted editing proof')
    const before = await latestReply()
    await ui.send(longPrompt)
    const partial = await wait('the second stream to start', async () => {
      const reply = await latestReply()
      return reply?.id && reply.id !== before?.id && reply.text && longReply.startsWith(reply.text) && reply.text !== longReply && reply
    })
    await ui.click(button('Stop'))
    await idle()
    const stopped = await latestReply()
    assert.ok(stopped?.id === partial.id && stopped.text.startsWith(partial.text) && stopped.text !== longReply, 'Stop did not preserve the incomplete reply')
    const user = await ui.probe(() => [...document.querySelectorAll('[data-message-role="user"][data-message-id]')].at(-1)?.dataset.messageId)
    await ui.rightClick(`[data-message-id=${JSON.stringify(user)}] [data-slot="context-menu-trigger"] .not-prose`)
    await ui.click(menuItem('Edit message'))
    await shown(editor, longPrompt)
    await ui.fill('Hosted Web edited turn')
    await ui.click(button('Run task'))
    await ui.reply('Echo: Hosted Web edited turn')
    await idle()
    const group = '[class~="group/message-group"]'
    const last = await ui.probe(group => [...document.querySelectorAll(group)].findLast(node => node.innerText.includes('Echo: Hosted Web edited turn'))
      ?.querySelector('[data-message-role="assistant"]')?.dataset.messageId, group)
    const reply = `[data-message-id=${JSON.stringify(last)}]`
    await ui.hover(`${reply} [data-assistant-reply-prose]`)
    await ui.clickCss(`${group}:has(${reply}) button[aria-label="Branch in new chat"]`)
    await wait('a different branch URL', async () => (await waitPath()) !== original)
    await ui.reply('Echo: Hosted Web edited turn')
    await ui.go(new URL(original, cloud.web.url).href)
    await idle()
  })
  const { runGapSteps } = await import('./bench-hosted-gaps.mjs')
  await runGapSteps({ run, ui, network, witness, turn, idle, mode, showApproval, visible, shown, wait, openFixtureChat,
    skip(feature) { throw new Skip(`${feature} not available`) },
  })
  if (webReady && Object.entries(network.counts).some(([key, count]) => key !== 'chats' && count > 0)) {
    throw new Error(`Unexpected VM requests during the hosted Cloud journey: ${JSON.stringify(network.counts)}`)
  }
}

async function offJourney(ui, network) {
  const takeover = await eventually('the existing Web-computer startup takeover', async () => {
    const text = await ui.body().catch(() => '')
    return text.match(/Checking cloud workspace…|Creating your cloud workspace…|Starting your cloud workspace…|Connecting to your workspace…|Workspace needs attention|Couldn.t check your workspace|Your cloud workspace is taking longer than usual/)?.[0]
  }, 60_000).catch(async () => assert.fail(`No baseline takeover; visible: ${(await ui.body().catch(() => '')).slice(0, 180)}; ${JSON.stringify(network.counts)}; errors: ${[...network.failedResources].join(', ')}`))
  assert.ok(!await ui.has(chromeOnly) && !(await ui.query(computerPicker)).includes('Cloud sandbox'), 'Found Cloud-only composer controls')
  assert.ok(!(await ui.query(workspaceTitle)).includes('Cloud'), 'Found Cloud in the workspace list')
  if (await ui.has('[data-composer-plus-trigger]')) {
    await ui.clickCss('[data-composer-plus-trigger]')
    assert.ok(!await ui.has('[data-plus-menu-item="attach-folder"]'), 'Local composer offered Add a folder')
    await ui.press('Escape')
  }
  await eventually('cloud instance, engine status and health requests', () => {
    const { instance, engine, health } = network.counts
    return instance && engine && health
  }, 12_000).catch(() => assert.fail(`Missing baseline startup witness; ${takeover}; ${JSON.stringify(network.counts)}`))
  assert.equal(network.counts.chats, 0, 'Flag-off Web called a Cloud chats route')
  return `${takeover}; ${JSON.stringify(network.counts)}`
}

async function hosted(output, enabled) {
  const root = await mkdtemp(join(tmpdir(), 'hosted-web-parity-'))
  const witness = { files: false, offered: new Set() }
  let cloud
  const officeTools = enabled && process.env.HOSTED_WEB_OFFICE === '1'
  try {
    const gapFixture = await import('./bench-hosted-gaps.mjs')
    cloud = await startLocalCloud({ root, hostedWeb: true, cloudChats: enabled, managedSandbox: true, officeTools,
      ...gapFixture.fixtureOptions(enabled, witness),
      onModelRequest({ messages, tools }) {
        for (const tool of tools ?? []) if (tool.function?.name) witness.offered.add(tool.function.name)
        if (messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(attachmentPrompt))) {
          const request = JSON.stringify(messages)
          witness.files ||= attachments.every(path => request.includes(path))
        }
      },
    })
    assert.equal(cloud.modelId, 'local-test')
    await withChrome(cloud, output, stop.signal, async (ui, traffic) => {
      if (enabled) await onJourney(ui, traffic, cloud, witness, officeTools)
      else await beat(14, ui, () => offJourney(ui, traffic))
    })
  } finally {
    try { await cloud?.close() } finally { await rm(root, { recursive: true, force: true }) }
  }
}

async function outputDirectory() {
  assert.ok(process.cwd().endsWith('/apps/server'), 'Run from apps/server')
  assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL && !process.env.OPENWORK_CHAT_MODEL_ID, 'Unset model overrides; this journey runs fully offline')
  assert.ok(process.env.HOSTED_WEB_OUT, 'Set HOSTED_WEB_OUT to an owned mode-0700 directory')
  const dir = resolve(process.env.HOSTED_WEB_OUT)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const stat = await lstat(dir)
  assert.ok(stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o700)
  return dir
}

async function flagOff() {
  const proc = fork(fileURLToPath(import.meta.url), ['--flag-off-child'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
  let summary
  proc.on('message', message => { summary = message })
  const kill = () => proc.kill('SIGTERM')
  stop.signal.addEventListener('abort', kill)
  try {
    const [code] = await once(proc, 'exit')
    if (summary) {
      completed.add('B')
      for (const key of Object.keys(counts)) counts[key] += summary[key] ?? 0
      if (code !== 0 && !summary.failed) record(['cleanup-off', 'flag-off fixture cleanup'], 'failed')
    } else record(steps[14], 'failed', `flag-off child exited without a report (${code})`)
  } finally { stop.signal.removeEventListener('abort', kill) }
}

const child = process.argv[2] === '--flag-off-child'
try {
  const output = await outputDirectory()
  if (child) await hosted(output, false)
  else {
    try { await hosted(output, true) } catch (error) { record(['A', 'flag-on fixture or network invariant'], 'failed', reason(error)) }
    for (const step of steps.slice(0, 14)) if (!completed.has(step[0])) record(step, 'skipped', 'flag-on fixture did not reach this step')
    if (!stop.signal.aborted) await flagOff()
  }
} catch (error) {
  record(child && !completed.has('B') ? steps[14] : ['setup', 'journey setup or cleanup'], 'failed', reason(error))
} finally {
  if (child) {
    await new Promise((done, reject) => process.send(counts, error => error ? reject(error) : done()))
    process.disconnect()
  } else {
    await new Promise(done => process.stdout.write(`HOSTED_WEB_RESULT passed=${counts.passed} failed=${counts.failed} skipped=${counts.skipped}\n`, done))
  }
  process.exit(counts.failed || stop.signal.aborted ? 1 : 0)
}
