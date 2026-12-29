import assert from "node:assert/strict"
import { test } from "node:test"
import { defineModule, librarySections, librarySubmitAction, moduleManifest, select, ui as components, type ModuleManifest } from "../src/modules.ts"

const ui = {
  id: "writing-tools",
  name: "Writing tools",
  version: "0.5.0",
  reason: "Add a writing shortcut and customize native surfaces.",
  permissions: ["composer.style", "composer.insert", "artifacts.style", "library.add"],
  surfaces: {
    composer: { placeholder: "Write a note", tone: "muted", buttons: ["outline"] },
    artifacts: { layout: "list", sort: "title" },
    library: { title: "Writing tools", buttons: ["help"] },
  },
  actions: [
    { id: "outline", title: "Insert outline", kind: "insert", text: "Outline" },
    { id: "help", title: "Help", kind: "local", code: "return 'Choose Insert outline in a chat.'" },
  ],
} satisfies ModuleManifest

const sandbox = {
  id: "draft-helper",
  name: "Draft helper",
  version: "0.5.0",
  reason: "Process a reviewed draft and return text for insertion.",
  permissions: ["composer.read", "composer.insert", "models.request"],
  models: ["gwm_0123456789abcdef01234567"],
  actions: [{ id: "summarize", title: "Summarize", kind: "run", input: "draft", result: "insert" }],
  server: { summarize: "return input.text.trim()" },
} satisfies ModuleManifest

const binding = { connectionId: "emc_example", tool: "summarize" }
const run = { id: "summarize", title: "Summarize", kind: "run", input: "text", result: "show" } as const
const remote = {
  id: "remote-helper",
  name: "Remote helper",
  version: "0.5.0",
  reason: "Send supplied text to the selected connector tool.",
  permissions: ["connections.call"],
  actions: [run],
  connections: [binding],
  remote: binding,
} satisfies ModuleManifest

for (const [host, manifest] of Object.entries({ ui, sandbox, remote })) {
  test(`module manifest accepts valid ${host} configuration`, () => {
    assert.deepEqual(moduleManifest.parse(manifest), manifest)
  })
}

function without(manifest: ModuleManifest, permission: ModuleManifest["permissions"][number]) {
  return { ...manifest, permissions: manifest.permissions.filter((value) => value !== permission) }
}

const invalid: [string, unknown][] = [
  ["composer styling without permission", without(ui, "composer.style")],
  ["artifact styling without permission", without(ui, "artifacts.style")],
  ["library surface without permission", without(ui, "library.add")],
  ["Library insert without a composer", { ...ui, surfaces: { library: { title: "Notes", buttons: ["outline"] } } }],
  ["composer with no draft handler", { ...ui, surfaces: { library: { title: "Notes", composer: true, buttons: ["outline"] } } }],
  ["insert action without permission", without(ui, "composer.insert")],
  ["unreviewed draft duplication", { ...ui, permissions: [...ui.permissions, "composer.read"], actions: [{ id: "outline", title: "Copy", kind: "insert", input: "draft" }, ui.actions[1]] }],
  ["text action with no source", { ...ui, actions: [{ id: "outline", title: "Add", kind: "insert", input: "none" }, ui.actions[1]] }],
  ["ambiguous dynamic and static text", { ...ui, actions: [{ ...ui.actions[0], input: "text" }, ui.actions[1]] }],
  ["send action without permission", { ...ui, actions: [{ ...ui.actions[0], kind: "send" }] }],
  ["button replacement without permission", { ...ui, placements: [{ target: "composer.button.send", position: "replace", action: "outline" }] }],
  ["native styling without permission", { ...without(ui, "composer.style"), surfaces: {}, modifications: { "composer.button.send": { showLabel: true } } }],
  ["arbitrary native callback", { ...ui, modifications: { "composer.button.send": { showLabel: true, onClick: "outline" } } }],
  ["conflicting edit and replacement", { ...ui, modifications: { "artifacts.search": { placeholder: "Find" } },
    placements: [{ target: "artifacts.search", position: "replace", action: "help" }] }],
  ["draft input without read permission", { ...without(sandbox, "composer.read"), actions: [{ ...run, input: "draft" }] }],
  ["local JavaScript attached to a send", { ...ui, actions: [{ ...ui.actions[0], code: "return input.text" }] }],
  ["insert result without insert permission", { ...without(sandbox, "composer.insert"), actions: [{ ...run, result: "insert" }] }],
  ["model allowlist without permission", without(sandbox, "models.request")],
  ["model discovery without a declared allowlist", { ...sandbox, permissions: ["models.list", "composer.read", "composer.insert"], models: undefined }],
  ["model discovery on the client", { ...ui, permissions: [...ui.permissions, "models.list"], models: sandbox.models }],
  ["connector allowlist without permission", { ...sandbox, connections: [binding] }],
  ["remote host without call permission", without(remote, "connections.call")],
  ["remote host without an allowlist", { ...remote, connections: undefined }],
  ["remote host bound to the wrong connection", { ...remote, connections: [{ ...binding, connectionId: "emc_other" }] }],
  ["remote host bound to the wrong tool", { ...remote, connections: [{ ...binding, tool: "other" }] }],
  ["composer button referencing a missing action", { ...ui, surfaces: { ...ui.surfaces, composer: { buttons: ["missing"] } } }],
  ["duplicate action IDs", { ...ui, actions: [...ui.actions, { ...ui.actions[0], title: "Another outline" }] }],
  ["run action without a host", { ...sandbox, server: undefined }],
  ["server body bound to the wrong action", { ...sandbox, server: { other: sandbox.server.summarize } }],
  ["server body bound to a non-run action", { ...ui, server: { outline: sandbox.server.summarize } }],
  ["both remote and sandbox hosts", { ...remote, server: sandbox.server }],
  ["unexpanded CLI server file", { ...sandbox, server: { summarize: { file: "./run.js" } } }],
  ["invalid module ID", { ...ui, id: "Writing_tools" }],
  ["invalid action ID", { ...sandbox, actions: [{ ...run, id: "1run" }], server: { "1run": sandbox.server.summarize } }],
  ["unknown permission", { ...ui, permissions: [...ui.permissions, "network.fetch"] }],
  ["unknown composer tone", { ...ui, surfaces: { ...ui.surfaces, composer: { tone: "loud" } } }],
  ["unknown action field", { ...sandbox, actions: [{ ...sandbox.actions[0], autoSend: true }] }],
  ["client-supplied hosting field", { ...ui, hosting: "sandbox" }],
  ["remote URL instead of a connector binding", { ...remote, remote: "https://worker.example.invalid/run" }],
  ["remote URL alongside a connector binding", { ...remote, remote: { ...binding, url: "https://worker.example.invalid/run" } }],
  ["model endpoint URL instead of a gateway alias", { ...sandbox, models: ["https://models.example.invalid/chat"] }],
]

for (const [name, manifest] of invalid) {
  test(`module manifest rejects ${name}`, () => {
    assert.equal(moduleManifest.safeParse(manifest).success, false)
  })
}

test("compose native surfaces without mutating the original manifest", () => {
  const buttons = ["outline"]
  const copy = defineModule({ ...ui, permissions: [...ui.permissions, "composer.replace"] },
    components.composer.modify({ tone: "accent", buttons }),
    components.composer.append("help"),
    components.artifacts.modify({ layout: "grid" }),
    select("composer.button.send").modify({ showLabel: true }),
    select("artifacts.search").modify({ placeholder: "Find a project" }),
    select("composer.button.send").before("outline"),
    select("composer.button.voice").replace("outline"))
  assert.equal(copy.surfaces?.composer?.tone, "accent")
  assert.equal(ui.surfaces.composer.tone, "muted")
  assert.deepEqual(copy.surfaces?.composer?.buttons, ["outline", "help"])
  assert.deepEqual(buttons, ["outline"])
  assert.deepEqual(copy.modifications, { "composer.button.send": { showLabel: true }, "artifacts.search": { placeholder: "Find a project" } })
  assert.equal(copy.placements?.length, 2)
  assert.equal(copy.surfaces?.artifacts?.layout, "grid")
})

test("independent Library sections can reuse a composer and choose their own submit action", () => {
  const manifest = defineModule({ ...ui, permissions: [...ui.permissions, "composer.read"], actions: [
    ...ui.actions,
    { id: "count", title: "Count", kind: "local", input: "draft", code: "return String(input.text.length)" },
    { id: "trim", title: "Trim", kind: "local", input: "draft", code: "return input.text.trim()" },
  ] },
  components.library.append({ title: "Length", composer: true, buttons: ["outline", "count"] }),
  components.library.append({ title: "Cleanup", composer: true, buttons: ["count", "trim"], submit: "trim" }))
  const sections = librarySections(manifest.surfaces?.library)
  assert.deepEqual(sections.map(section => librarySubmitAction(section, manifest.actions)?.id), [undefined, "count", "trim"])
  assert.deepEqual(ui.surfaces.library, { title: "Writing tools", buttons: ["help"] })
  sections[1]!.submit = "trim"
  assert.equal(moduleManifest.safeParse(manifest).success, false)
})
