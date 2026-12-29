import { after, test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { review } from "../../../../packages/module-host/source/build.mjs"

const app = new URL("../../../../apps/app/", import.meta.url)
const fromApp = createRequire(new URL("package.json", app))
const { GlobalRegistrator } = fromApp("@happy-dom/global-registrator")
const { build } = createRequire(new URL("../../../../packages/module-host/package.json", import.meta.url))("esbuild")

async function load() {
  const { client } = await review(fileURLToPath(new URL("../teams.json", import.meta.url)))
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(app),
      contents: client + `
        export * from "@openwork/ui/modules"
        export { createElement as h, act } from "react"
        export { createRoot } from "react-dom/client"
      `,
    },
    jsx: "automatic", bundle: true, format: "esm", write: false,
    plugins: [{
      name: "app-react",
      setup(engine) {
        engine.onResolve({ filter: /^react(-dom)?(\/|$)/ }, ({ path }) => ({
          path: pathToFileURL(fromApp.resolve(path)).href, external: true,
        }))
      },
    }],
  })
  return import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"))
}

GlobalRegistrator.register()
globalThis.IS_REACT_ACT_ENVIRONMENT = true
after(async () => {
  delete globalThis.IS_REACT_ACT_ENVIRONMENT
  await GlobalRegistrator.unregister()
})
const { default: select, compose, defaultsFor, propose, diff, h, act, createRoot, createPartHost, PublicParts, PublicPart } = await load()
const { apps: [office, field], organizationId } = await select()
const state = app => ({ app, workspaceId: "sample", recording: false })
const primary = compose(office, state(office))
const initial = compose(field, state(field))
const remaining = "settings.providers.row.usage/team/quota/after/remaining"
const quotaOff = propose(initial.report, defaultsFor(field), { item: remaining, enabled: false })
const noQuota = compose(field, state(field), quotaOff)

test("Office and Field Sales share links and quota with independent choices", () => {
  assert.equal(organizationId, "local")
  assert.deepEqual(field.sources.find(source => source.id === "outreach").permissions, ["sales.board@1"])
  assert.ok(!office.sources.some(source => source.id === "outreach"))
  for (const view of [primary, initial]) {
    assert.deepEqual(view.report.features.filter(f => f.error), [])
    const usage = view.parts.get("settings.providers.row.usage")
    assert.equal(usage.render, undefined)
    assert.deepEqual(usage.after.map(part => part.id), [remaining])
    assert.equal(usage.after[0].owner, "team/quota")
    assert.equal(view.parts.get("sidebar.navigation.library").props.label, "Team library")
  }
  assert.deepEqual(diff(initial.report.tree, noQuota.report.tree).map(change => change.target), [remaining])
  const quotaOn = propose(noQuota.report, quotaOff, { item: remaining, enabled: true })
  assert.deepEqual(compose(field, state(field), quotaOn).report.tree, initial.report.tree)
  assert.equal(primary.parts.has("session.frame"), false)
  assert.equal(primary.parts.get("composer.submit").props.label, "Send message")
  const target = "composer.submit.label"
  const choice = initial.report.choices.find(c => c.target === target)
  assert.equal(choice.conflict, true)
  assert.equal(choice.selected, "openwork")
  const edits = propose(initial.report, defaultsFor(field), { target, owner: "outreach/send" })
  const selected = compose(field, state(field), edits)
  assert.equal(selected.parts.get("composer.submit").props.label, "Send update")
  const item = "sidebar.top/team/tools/shortcuts"
  const without = compose(field, state(field), propose(selected.report, edits, { item, enabled: false }))
  assert.deepEqual(diff(selected.report.tree, without.report.tree).map(change => change.target), [item])
  const visible = view => view.sidebar.filter(row => row.node.visible).map(row => row.node.id)
  const recording = compose(field, { ...state(field), recording: true }, edits)
  for (const view of [without, recording]) {
    assert.ok(!visible(view).includes(item))
    assert.ok(visible(view).includes("sidebar.top/team/tools/providers"))
  }
  assert.ok(visible(selected).includes(item))
  assert.ok(visible(primary).includes(item))
  const released = propose(selected.report, edits, { target, owner: null })
  assert.deepEqual(compose(field, state(field), released).report.tree, initial.report.tree)
})

test("Field Sales keeps native slots and scopes the visit check to its source and lifetime", async t => {
  const calls = []
  let allowed = true
  let board = Promise.resolve({ rows: [{}] })
  let active
  const host = createPartHost(initial.parts, undefined, undefined, source => ({
    discover: async () => allowed ? ["sales.board@1"] : [],
    call: async (operation, input, signal) => {
      calls.push([source, operation, input])
      active = signal
      return board
    },
  }))
  const Button = ({ children, onClick, disabled }) => h("button", { onClick, disabled }, children)
  const container = document.createElement("div")
  const root = createRoot(container)
  t.after(() => act(() => root.unmount()))
  const slots = { panels: "Chat", extensions: "Extensions", rail: "Files" }
  const render = (plan, quota) => act(() => root.render(h(PublicParts, { plan, environment: { host, primitives: { Button } } },
    h(PublicPart, { path: "session.frame", value: { slots }, required: Object.keys(slots) }, "Native frame"),
    h(PublicPart, { path: "settings.providers.row.usage", value: { quota } }, "Native usage"),
  )))
  await render(initial.parts, "Quota available")
  assert.equal(host.errors("session.frame"), 0)
  assert.equal(container.textContent, "ChatCheck visitsExtensionsFilesNative usageQuota available")
  await render(noQuota.parts, "Quota available")
  assert.equal(container.textContent, "ChatCheck visitsExtensionsFilesNative usage")
  await render(initial.parts, null)
  assert.equal(container.textContent, "ChatCheck visitsExtensionsFilesNative usage")
  assert.deepEqual(calls, [])
  await act(async () => container.querySelector("button").click())
  assert.equal(container.querySelector('[role="status"]').textContent, "1 visit")
  assert.deepEqual(calls, [["outreach", "sales.board@1", {}]])
  allowed = false
  await act(async () => container.querySelector("button").click())
  assert.match(container.textContent, /Ask your administrator/)
  assert.equal(calls.length, 1)
  allowed = true
  const pending = Promise.withResolvers()
  board = pending.promise
  await act(async () => container.querySelector("button").click())
  assert.equal(container.querySelector("button").disabled, true)
  assert.equal(active.aborted, false)
  await render(primary.parts, null)
  assert.equal(active.aborted, true)
  await act(async () => pending.resolve({ rows: [{}, {}] }))
  assert.equal(container.textContent, "Native frameNative usage")
  await render(initial.parts, null)
  assert.equal(container.querySelector('[role="status"]').textContent, "")
  assert.equal(calls.length, 2)
})
