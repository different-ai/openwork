import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { button, eventually, withChrome } from './bench-hosted-browser.mjs'
import { startLocalCloud } from './local.mjs'

const root = await mkdtemp(join(tmpdir(), 'cloud-artifacts-'))
const cloud = await startLocalCloud({ root, hostedWeb: true })
try {
  const token = await cloud.den.mintMcpToken(cloud.owner, cloud.orgId)
  for (const title of ['Reading list', 'Project notes']) {
    const created = await cloud.den.callMcpTool(token, 'create_app', {
      title, textFallback: title,
      storage: { collections: [{ name: 'notes', fields: [{ name: 'title', type: 'text' }] }] },
      reactSource: `export default function Notes({ app, result }) {
        const [count, setCount] = React.useState(null)
        React.useEffect(() => {
          if (!result) return
          app.callServerTool({ name: 'storage_read', arguments: { collection: 'notes' } })
            .then(answer => setCount(answer.structuredContent.total))
        }, [result])
        async function add() {
          const answer = await app.callServerTool({ name: 'storage_write',
            arguments: { collection: 'notes', action: 'insert', values: { title: 'Review' } } })
          if (answer.structuredContent.row) setCount(count + 1)
        }
        return <main><h1>{result?.structuredContent?.app?.title}</h1>
          <p>{count === null ? 'Loading' : count + ' saved'}</p>
          <button style={{ width: '100%', height: 80 }} disabled={count === null} onClick={add}>Add note</button>
        </main>
      }`,
    })
    assert.equal(created.isError, false)
  }
  await withChrome(cloud, process.argv[2], AbortSignal.timeout(120_000), async (ui, traffic) => {
    await eventually('Cloud home', () => ui.has('[data-composer-root]'), 55_000)
    await ui.go(`${cloud.web.url}/dashboard`)
    await eventually('artifact list', () => ui.has('[aria-label="Open Reading list"]'), 40_000)
    const frame = '[data-artifact-detail-body] [data-dashboard-tile][aria-busy="false"] iframe[src*="/mcp-apps/sandbox.html"]'
    const ready = (title, count) => eventually(`${title}: ${count} saved`, async () => {
      if (!await ui.has(frame)) return false
      const { targetInfos } = await ui.client.send('Target.getTargets')
      const target = targetInfos.find(info => info.type === 'iframe' && info.url.startsWith(`${cloud.web.url}/mcp-apps/sandbox.html?`))
      if (!target) return false
      const { sessionId } = await ui.client.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
      try {
        const { documents, strings } = await ui.client.send('DOMSnapshot.captureSnapshot', { computedStyles: [] }, { sessionId })
        return documents.some(({ layout }) => {
          const text = layout.text.map(index => strings[index])
          return text.includes(title) && text.includes(`${count} saved`)
        })
      } finally { await ui.client.send('Target.detachFromTarget', { sessionId }) }
    }, 20_000).then(() => ui.probe(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))))
    await ui.click(button('Open Reading list'))
    await ready('Reading list', 0)
    assert.equal(await ui.probe(css => document.querySelector(css).getAttribute('sandbox'), frame), 'allow-scripts')
    await ui.shot('artifact-open')
    const { x, y } = await ui.probe(css => {
      const bounds = document.querySelector(css).getBoundingClientRect()
      return { x: bounds.left + bounds.width / 2, y: bounds.bottom - 40 }
    }, frame)
    for (const type of ['mousePressed', 'mouseReleased']) {
      await ui.client.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    }
    await ready('Reading list', 1)
    await ui.probe(() => performance.clearResourceTimings())
    await ui.clickCss('[data-artifact-host-chrome] [aria-label="Refresh Reading list"]')
    await eventually('fresh launch and read', () => ui.probe(() => performance.getEntriesByType('resource')
      .filter(e => e.name.includes('/cloud/artifacts/') && e.name.endsWith('/call') && e.responseStatus === 200).length >= 2))
    await ready('Reading list', 1)
    await ui.shot('artifact-refresh')
    await ui.click(button('Open Project notes'))
    await ready('Project notes', 0)
    await ui.click(button('Open Reading list'))
    await ready('Reading list', 1)
    assert.equal(traffic.counts.instance, 0)
    assert.equal(traffic.counts.resolve, 0)
    console.log('PASS Cloud artifacts: read, click, refresh, switch and reopen with one saved note and no Web VM')
  })
} finally {
  await cloud.close()
  await rm(root, { recursive: true, force: true })
}
