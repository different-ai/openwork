import assert from "node:assert/strict"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { MessageChannel } from "node:worker_threads"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions"
import { servicePeers } from "../../app/src/react-app/kernel/modules/extension-services.ts"
import { createDesktopLocalBackendHost } from "../../app/src/react-app/kernel/modules/desktop-local-backends.ts"
import { LOCAL_EXTENSION_MCP_ENV, LOCAL_EXTENSION_MCP_NAME, localExtensionMcpMap } from "../../server/src/local-extension-mcp.ts"
import { createLocalBackendSupervisor } from "../electron/local-backends/supervisor.mjs"
import { registerLocalBackendIpc } from "../electron/local-backends/ipc.mjs"

const org = "org_test"
const user = "usr_test"
const member = "om_00000000000000000000000000"

const descriptor = {
  protocol: "openwork.backend.v1",
  id: "local-rig",
  revision: "1",
  functions: [
    {
      name: "getState",
      description: "Read the current rig state.",
      tool: true,
      permissions: [],
      input: { type: "object", properties: {}, required: [], additionalProperties: false },
      output: {
        type: "object",
        properties: {
          level: { type: "integer" },
          lastActorKind: { type: "string" },
          lastActorId: { type: "string" },
          hasNodeProgram: { type: "boolean" },
          pid: { type: "integer" },
        },
        required: ["level", "lastActorKind", "lastActorId", "hasNodeProgram", "pid"],
        additionalProperties: false,
      },
    },
    {
      name: "setLevel",
      description: "Update the rig level.",
      tool: true,
      permissions: [],
      input: {
        type: "object",
        properties: { level: { type: "integer" } },
        required: ["level"],
        additionalProperties: false,
      },
      output: { type: "integer" },
    },
    {
      name: "privateReset",
      description: "Reset without exposing as an agent tool.",
      tool: false,
      permissions: [],
      input: { type: "object", properties: {}, required: [], additionalProperties: false },
      output: { type: "boolean" },
    },
  ],
}

const backendCode = `
export default function createBackend({ programs }) {
  let level = 10
  let lastActorKind = "none"
  let lastActorId = "none"
  return {
    functions: {
      getState(_input, { actor }) {
        return {
          level,
          lastActorKind: lastActorKind === "none" ? actor.kind : lastActorKind,
          lastActorId: lastActorId === "none" ? actor.actorId : lastActorId,
          hasNodeProgram: typeof programs.node === "string" && programs.node.length > 0,
          pid: process.pid,
        }
      },
      setLevel({ level: next }, { actor }) {
        level = next
        lastActorKind = actor.kind
        lastActorId = actor.actorId
        return level
      },
      privateReset() {
        level = 0
        return true
      },
    },
    channels: {
      preview() {
        return {
          next() {
            return Uint8Array.of(0xff, 0xd8, level & 0xff, 0xd9)
          },
        }
      },
      rig() {
        return {
          next() {
            return Buffer.from(JSON.stringify({ level }))
          },
          send(input) {
            if (typeof input.level === "number") level = input.level
          },
        }
      },
    },
    machines: {
      status({ operation }) {
        if (operation.op === "execute" && operation.call?.tool === "read" && operation.call.input?.path === "/shared/state.json") {
          return { output: JSON.stringify({ level }), truncated: false }
        }
        throw new Error("Unavailable")
      },
    },
  }
}
`

async function makeProviderRelease() {
  const release = extensionRelease.parse({
    format: 1,
    id: "local-rig",
    name: "Local Rig",
    version: "1.0.0",
    permissions: [],
    requiredPermissions: [],
    backend: {
      binding: "local",
      descriptor,
      provides: {
        functions: ["getState", "setLevel"],
        channels: [{ id: "preview", control: false }, { id: "rig", control: true }],
        machines: [{ id: "status", label: "Rig status", tools: ["read"] }],
      },
      local: {
        abi: 1,
        runtime: "node",
        platforms: [process.platform],
        programs: ["node"],
        agentTools: ["getState", "setLevel"],
        sha256: await sha256(backendCode),
        code: backendCode,
      },
    },
  })
  const digest = await extensionDigest(release)
  const pin = {
    id: release.id,
    name: release.name,
    version: release.version,
    revision: 1,
    digest,
    client: false,
    localBackend: true,
    actions: ["rpc-local-rig.get-state@1", "rpc-local-rig.set-level@1", "rpc-local-rig.private-reset@1"],
  }
  return { release, pin }
}

function createFakeIpcBridge(supervisor, { confirmEnable, mainFrame = true }) {
  const handlers = new Map()
  const listeners = new Map()
  const ipcMain = {
    handle(channel, fn) { handlers.set(channel, fn) },
    on(channel, fn) { listeners.set(channel, fn) },
  }
  registerLocalBackendIpc({
    ipcMain,
    supervisor,
    isMainFrame: () => mainFrame,
    confirmEnable,
  })
  return {
    syncSession: payload => handlers.get("openwork:local-backend:sync-session")({}, payload),
    status: scope => handlers.get("openwork:local-backend:status")({}, scope),
    register: payload => handlers.get("openwork:local-backend:register")({}, payload),
    enable: payload => handlers.get("openwork:local-backend:enable")({}, payload),
    disable: scope => handlers.get("openwork:local-backend:disable")({}, scope),
    connect(payload, onMessage, onClose) {
      const { port1, port2 } = new MessageChannel()
      let closed = false
      const close = () => {
        if (closed) return
        closed = true
        port1.close()
      }
      port1.on("message", data => { if (!closed) onMessage(data) })
      port1.on("close", () => { if (!closed) { close(); onClose() } })
      listeners.get("openwork:local-backend:connect")({ ports: [port2] }, payload)
      return {
        postMessage(data) { if (!closed) port1.postMessage(data) },
        close,
      }
    },
  }
}

test("end-to-end local backend: consent, remembered restart, UI+agent shared state, crash recovery and revocation", async t => {
  const directory = mkdtempSync(join(tmpdir(), "openwork-local-backend-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { release, pin: providerPin } = await makeProviderRelease()
  const consumerPin = {
    id: "viewer",
    name: "Viewer",
    version: "1.0.0",
    revision: 1,
    digest: "b".repeat(64),
    client: true,
    actions: [],
  }
  const permissions = [
    "service.local-rig.getState",
    "service.local-rig.setLevel",
    "channel.local-rig.preview.watch",
    "channel.local-rig.rig.watch",
    "channel.local-rig.rig.control",
  ]

  let prompts = 0
  let allowPrompt = false
  let supervisor = createLocalBackendSupervisor({ directory })
  t.after(() => supervisor.stopAll())

  const bridge1 = createFakeIpcBridge(supervisor, {
    confirmEnable: () => {
      prompts++
      return allowPrompt
    },
  })
  const host1 = createDesktopLocalBackendHost(bridge1)
  assert.ok(host1)
  await host1.syncSession({ organizationId: org, userId: user, memberId: member, pins: [providerPin, consumerPin] })
  await host1.registerRelease({ organizationId: org, memberId: member, provider: providerPin, release })

  const scope = new AbortController()
  t.after(() => scope.abort())
  const remoteCalls = []
  const makePeers = host => servicePeers({
    memberId: member,
    permissions,
    signal: scope.signal,
    localBackends: [host.routeFor({
      organizationId: org,
      memberId: member,
      consumer: consumerPin,
      provider: providerPin,
      permissions,
    })],
    resolve: id => id === providerPin.id ? providerPin : undefined,
    send: async () => { remoteCalls.push("send"); throw new Error("unexpected remote") },
    frames: async () => { remoteCalls.push("frames"); throw new Error("unexpected remote") },
  })

  const peers1 = makePeers(host1)
  const getState1 = peers1["openwork:service/local-rig"].getState
  const open1 = peers1["openwork:channels"].openChannel

  await assert.rejects(getState1({}))
  assert.equal(prompts, 1)
  assert.equal(supervisor.status({ organizationId: org, memberId: member, providerId: providerPin.id, digest: providerPin.digest }).granted, false)

  allowPrompt = true
  const initial = await getState1({})
  assert.equal(prompts, 2)
  assert.equal(initial.level, 10)
  assert.equal(initial.hasNodeProgram, true)
  assert.equal(initial.lastActorKind, "person")
  assert.equal(initial.lastActorId, member)

  const rig = await open1("local-rig.rig", { mode: "control" })
  await rig.send({ level: 35 })
  assert.equal((await getState1({})).level, 35)

  const preview = await open1("local-rig.preview")
  assert.deepEqual(await preview.next(), Uint8Array.of(0xff, 0xd8, 35, 0xd9))
  await assert.rejects(preview.send({ level: 99 }))
  preview.close()
  rig.close()

  const mcp = await supervisor.getMcpServer()
  assert.ok(mcp)
  const discoveryFile = join(directory, "local-extension-mcp.json")
  assert.equal(existsSync(discoveryFile), true)
  const discovered = localExtensionMcpMap({}, { [LOCAL_EXTENSION_MCP_ENV]: discoveryFile })
  assert.equal(discovered[LOCAL_EXTENSION_MCP_NAME]?.url, mcp.url)
  const mcpClient = new Client({ name: "desktop-chat", version: "1.0.0" })
  t.after(() => mcpClient.close())
  await mcpClient.connect(new StreamableHTTPClientTransport(new URL(mcp.url), {
    requestInit: { headers: { authorization: "Bearer " + mcp.token } },
  }))
  const { tools } = await mcpClient.listTools()
  assert.deepEqual(tools.map(item => item.name).sort(), ["local_rig_getState", "local_rig_read_status", "local_rig_setLevel"])
  const updatedByAgent = await mcpClient.callTool({ name: "local_rig_setLevel", arguments: { level: 72 } })
  assert.equal(updatedByAgent.content[0].text, "72")
  const afterAgent = await getState1({})
  assert.equal(afterAgent.level, 72)
  assert.equal(afterAgent.lastActorKind, "agent")
  assert.notEqual(afterAgent.lastActorId, member)
  assert.match(afterAgent.lastActorId, /^agent:/)

  const machineRead = await mcpClient.callTool({ name: "local_rig_read_status", arguments: { path: "/shared/state.json" } })
  assert.equal(JSON.parse(JSON.parse(machineRead.content[0].text).output).level, 72)

  process.kill(afterAgent.pid, "SIGKILL")
  const deadline = Date.now() + 5_000
  let recovered = null
  while (Date.now() < deadline) {
    try {
      recovered = await getState1({})
      break
    } catch {
      await new Promise(resolve => setTimeout(resolve, 60))
    }
  }
  assert.ok(recovered)
  assert.notEqual(recovered.pid, afterAgent.pid)

  await mcpClient.close()
  await supervisor.stopAll()

  supervisor = createLocalBackendSupervisor({ directory })
  const bridge2 = createFakeIpcBridge(supervisor, {
    confirmEnable: () => {
      prompts++
      return false
    },
  })
  const host2 = createDesktopLocalBackendHost(bridge2)
  assert.ok(host2)
  await host2.syncSession({ organizationId: org, userId: user, memberId: member, pins: [providerPin, consumerPin] })
  await host2.registerRelease({ organizationId: org, memberId: member, provider: providerPin, release })
  const peers2 = makePeers(host2)
  const restarted = await peers2["openwork:service/local-rig"].getState({})
  assert.equal(restarted.level, 10)
  assert.equal(prompts, 2)

  await bridge2.disable({ organizationId: org, memberId: member, providerId: providerPin.id, digest: providerPin.digest })
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(existsSync(discoveryFile), false)
  await assert.rejects(peers2["openwork:service/local-rig"].getState({}))
  assert.equal(remoteCalls.length, 0)
})
