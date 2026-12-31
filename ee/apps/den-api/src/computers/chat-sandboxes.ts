import { createHash } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { isDeepStrictEqual } from "node:util"
import { insideSharedFolder, ownerWholeVmScope } from "@openwork/computers"
import type { SandboxHandle, SandboxProvider } from "@openwork/sandbox"
import { createSandboxToolHost, SandboxToolError } from "@openwork/sandbox/tool-host"
import type { ComputerToolCall } from "@openwork/types/den/computers"
import type { CloudWorkerAccess } from "../workers/worker-access.js"
import type { CloudActor } from "../remote-sessions/cloud-actor.js"
import {
  MANAGED_FILE_OPEN_LIMIT, MANAGED_FOLDER, ManagedSandboxFailure, missingSandboxFile,
  sandboxExecutionResult, sandboxFileTooLarge, type SandboxExecutionResult,
} from "./managed-sandbox.js"

export type ChatSandbox = {
  deviceId?: string
  extension?: true
  identity: string
  root: string
  label: string
  online: boolean
  startsWhenNeeded?: boolean
  acquire(signal: AbortSignal): Promise<{ provider: SandboxProvider; handle: SandboxHandle; workspace?: CloudWorkerAccess }>
}
export type ExtensionMachine = Omit<ChatSandbox, "acquire"> & {
  acquire(signal: AbortSignal): Promise<{
    execute(call: ComputerToolCall, signal: AbortSignal): Promise<SandboxExecutionResult>
    readFile(path: string, signal: AbortSignal): Promise<Uint8Array>
  }>
}
export type SandboxDirectory = (actor: CloudActor, selectedId?: string) => Promise<(ChatSandbox | ExtensionMachine)[]>

function unavailable() {
  return new ManagedSandboxFailure(409, "computer_offline", "The sandbox isn’t ready. Select it again when it’s available.")
}

export function sandboxDirectory(...sources: SandboxDirectory[]) {
  async function list(actor: CloudActor, selectedId?: string) {
    const targets = (await Promise.all(sources.map(source => source(actor, selectedId)))).flat()
    return targets.map(target => {
      const key = JSON.stringify([actor.organizationId, actor.userId, actor.memberId, target.identity, target.root])
      const suffix = target.extension ? "_ext" : target.deviceId ? "_" + target.deviceId : ""
      const id = `sandbox_${createHash("sha256").update(key).digest("hex")}${suffix}`
      return { target, entry: { id, kind: "cloud_sandbox" as const, label: target.label, online: target.online, startsWhenNeeded: target.startsWhenNeeded, folder: MANAGED_FOLDER } }
    })
  }
  async function acquire(actor: CloudActor, id: string, signal: AbortSignal) {
    try {
      signal.throwIfAborted()
      const find = async () => (await list(actor, id)).find(item => item.entry.id === id)?.target
      const target = await find()
      if (!target?.online) throw unavailable()
      signal.throwIfAborted()
      const connection = await target.acquire(signal)
      if (!(await find())?.online || ("handle" in connection && connection.handle.state !== "running")) throw unavailable()
      signal.throwIfAborted()
      return { ...connection, root: target.root }
    } catch {
      if (signal.aborted) throw new ManagedSandboxFailure(409, "computer_canceled", "The Computer call was canceled before it ran.")
      throw unavailable()
    }
  }
  return {
    async workspace(actor: CloudActor, id: string, signal: AbortSignal) {
      const connection = await acquire(actor, id, signal)
      if (!("workspace" in connection) || !connection.workspace) throw unavailable()
      const { url, clientToken, hostToken } = connection.workspace
      return { url, clientToken, hostToken, root: connection.root }
    },
    async entries(actor: CloudActor) { return (await list(actor)).map(({ entry }) => entry) },
    async execute(actor: CloudActor, id: string, call: ComputerToolCall, signal: AbortSignal): Promise<SandboxExecutionResult> {
      const connection = await acquire(actor, id, signal)
      if ("execute" in connection) return connection.execute(call, signal)
      const { provider, handle, root } = connection
      try {
        const host = createSandboxToolHost({ provider, acquire: async () => handle, cwd: root })
        const input = call.tool === "shell" ? { ...call.input, cwd: root + call.input.cwd.slice(MANAGED_FOLDER.length) }
          : { ...call.input, path: root + call.input.path.slice(MANAGED_FOLDER.length) }
        const result = await host.execute(call.tool, input, { sessionID: "", signal })
        const text = result.content.map(part => part.text).join("\n")
        const prefix = `${root}/`
        const output = call.tool === "glob" || call.tool === "grep"
          ? text.split("\n").map(line => line.startsWith(prefix) ? MANAGED_FOLDER + line.slice(root.length) : line).join("\n")
          : text
        return sandboxExecutionResult(call.tool, output, result.metadata)
      } catch (error) {
        if (error instanceof SandboxToolError) throw new ManagedSandboxFailure(409, "tool_failed", error.message.slice(0, 300))
        throw new ManagedSandboxFailure(409, "outcome_unknown", "The sandbox did not confirm the result.")
      }
    },
    async readFile(actor: CloudActor, id: string, path: string, signal: AbortSignal) {
      if (!insideSharedFolder(path, ["/shared"])) throw unavailable()
      const connection = await acquire(actor, id, signal)
      if ("readFile" in connection) return new Uint8Array(await connection.readFile(path, signal))
      const { provider, handle, root } = connection
      const files = provider.blocks?.files
      const absolute = root + path.slice(7)
      const opts = { timeoutMs: 30_000 }
      if (!files) throw unavailable()
      const stat = await files.stat(handle, absolute, opts)
      if (stat?.kind !== "file") throw missingSandboxFile()
      if (stat.size > MANAGED_FILE_OPEN_LIMIT) throw sandboxFileTooLarge(MANAGED_FILE_OPEN_LIMIT)
      signal.throwIfAborted()
      const bytes = await files.read(handle, absolute, opts)
      if (bytes.byteLength > MANAGED_FILE_OPEN_LIMIT) throw sandboxFileTooLarge(MANAGED_FILE_OPEN_LIMIT)
      return new Uint8Array(bytes)
    },
  }
}

async function ownedRuntime(actor: CloudActor, selectedId?: string): Promise<ChatSandbox[]> {
  if (selectedId?.includes("_rdv_") || selectedId?.endsWith("_ext")) return []
  const { cloudRuntimeStore, cloudRuntimeAvailable, cloudRuntimeOrchestratorConfig, cloudToolProvider } = await import("../workers/cloud-runtime.js")
  if (!cloudRuntimeAvailable()) return []
  const { findMemberCloudWorker, memberCloudComputersAvailable } = await import("../routes/cloud/index.js")
  const { resolveCloudRuntimeAccess } = await import("../workers/worker-access.js")
  const { organizationAllowsComputerWork } = await import("./policy.js")
  if (!memberCloudComputersAvailable() || !await organizationAllowsComputerWork(actor.organizationId)) return []
  const lookup = () => findMemberCloudWorker({ orgId: actor.organizationId, userId: actor.userId })
  const worker = await lookup()
  if (!worker) return []
  const record = await cloudRuntimeStore().get(worker.id)
  if (!record) return []
  const { providerId } = record.sandbox
  const root = cloudRuntimeOrchestratorConfig().runtimeWorkspacePath
  return [{
    identity: JSON.stringify([worker.id, providerId, record.storage.workspaceVolumeId]),
    root, label: `${worker.name} (${providerId === "daytona" ? "Daytona" : providerId})`,
    online: worker.status === "healthy" || worker.status === "stopped" || worker.status === "provisioning",
    startsWhenNeeded: worker.status === "stopped",
    async acquire(signal) {
      let workspace: CloudWorkerAccess
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)])
      for (;;) {
        deadline.throwIfAborted()
        const current = await lookup()
        if (current?.id !== worker.id || current.status === "failed") throw unavailable()
        const access = await resolveCloudRuntimeAccess({ organizationId: actor.organizationId, userId: actor.userId }, {
          loadWorker: async () => current,
          existingInstance: { sandbox: record.sandbox, storage: record.storage },
        })
        if (access.status === "ready") {
          if (access.workerId !== worker.id) throw unavailable()
          workspace = access
          break
        }
        if (access.status !== "waking" && access.status !== "provisioning") throw unavailable()
        await delay(1500, undefined, { signal: deadline })
      }
      const latest = await cloudRuntimeStore().get(worker.id)
      const provider = cloudToolProvider(providerId)
      if (!provider || !latest || !isDeepStrictEqual(latest.sandbox, record.sandbox) || !isDeepStrictEqual(latest.storage, record.storage)) throw unavailable()
      const handle = await provider.get(latest.sandbox)
      if (!handle || !isDeepStrictEqual(handle.ref, record.sandbox)) throw unavailable()
      return { provider, handle, workspace }
    },
  }]
}

export async function registeredSandbox(provider: SandboxProvider, device: { id: string; externalId: string; label: string }, root: string): Promise<ChatSandbox | null> {
  const query = { idempotencyKey: device.externalId, labels: { "openwork-cloud-chat": device.id } }
  const initial = await provider.find(query)
  if (!initial || initial.state === "missing") return null
  const ref = JSON.stringify(initial.ref)
  return {
    deviceId: device.id, identity: JSON.stringify([device.id, ref]), root, label: device.label,
    online: ["stopped", "archived", "running", "starting"].includes(initial.state),
    startsWhenNeeded: initial.state === "stopped" || initial.state === "archived",
    async acquire(signal) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)])
      const verify = async () => {
        deadline.throwIfAborted()
        const current = await provider.find(query)
        deadline.throwIfAborted()
        if (!current || JSON.stringify(current.ref) !== ref) throw unavailable()
        return current
      }
      let handle = await verify()
      if (handle.state === "stopped" || handle.state === "archived") {
        await provider.start(handle, { timeoutMs: 90_000 })
        handle = await verify()
      }
      while (handle.state === "starting") {
        await delay(1000, undefined, { signal: deadline })
        handle = await verify()
      }
      if (handle.state !== "running") throw unavailable()
      return { provider, handle }
    },
  }
}

export async function registered(actor: CloudActor, selectedId?: string, providerFor?: (id: string) => SandboxProvider | null): Promise<ChatSandbox[]> {
  if (selectedId && !selectedId.includes("_rdv_")) return []
  const { cloudToolProvider } = await import("../workers/cloud-runtime.js")
  const { listOwnedChatVms } = await import("../remote-devices.js")
  const { loadComputerPolicy } = await import("./policy.js")
  const devices = await listOwnedChatVms(actor)
  const matches = await Promise.all(devices.map(async row => {
    if (selectedId && !selectedId.endsWith(`_${row.id}`)) return null
    const provider = (providerFor ?? cloudToolProvider)(row.provider)
    if (!provider) return null
    const policy = await loadComputerPolicy(actor.organizationId, row.id)
    const root = ownerWholeVmScope(row.id, policy)?.folders[0]
    if (!policy.organization.allowed || !root) return null
    return registeredSandbox(provider, row, root).catch(() => null)
  }))
  return matches.filter(item => item !== null)
}

async function extensions(actor: CloudActor, selectedId?: string) {
  if (!process.env.DEN_EXTENSION_BINDINGS_FILE || (selectedId && !selectedId.endsWith("_ext"))) return []
  const { extensionMachines } = await import("./extension-machines.js")
  return extensionMachines(actor).catch(() => [])
}

export const chatSandboxes = sandboxDirectory(ownedRuntime, registered, extensions)
