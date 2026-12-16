import { createHash } from "node:crypto"
import { insideSharedFolder } from "@openwork/computers"
import { computerSandboxScopeSchema, computerToolCallSchema, type ComputerExecution, type ComputerSandboxScope, type ComputerToolCall, type ListedComputer } from "@openwork/types/den/computers"
import { cloudChatSandboxIdSchema, cloudChatSessionIdSchema } from "@openwork/types/den/remote-sessions"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { withPrimaryReads } from "../read-routing.js"
import type { CloudActor } from "../remote-sessions/cloud-actor.js"
import type * as ComputerService from "./service.js"
import type { cloudChatSource } from "./cloud-chat-source.js"
import { chatSandboxes } from "./chat-sandboxes.js"
import { MANAGED_COMPUTER_ID, MANAGED_FOLDER, configuredManagedSandbox, type ManagedSandbox } from "./managed-sandbox.js"

const shared = "/shared"
const metadata = z.string().regex(/^[a-zA-Z0-9_-]{1,240}$/)
const callShape = { sessionId: cloudChatSessionIdSchema, revision: metadata, callId: metadata, call: computerToolCallSchema }
export const cloudChatComputerCallSchema = z.union([
  z.strictObject({
    ...callShape,
    computerId: metadata.refine((id) => isDenTypeId("remoteDevice", id)),
    folder: z.string().regex(/^\/shared\/[a-f0-9]{64}$/),
  }),
  z.strictObject({ ...callShape, computerId: z.literal(MANAGED_COMPUTER_ID), folder: z.literal(MANAGED_FOLDER) }),
  z.strictObject({ ...callShape, computerId: cloudChatSandboxIdSchema, folder: z.literal(MANAGED_FOLDER) }),
])

type Services = Pick<typeof ComputerService, "listComputers" | "runComputerTool" | "followComputerCommand"> & {
  cloudChatSource: typeof cloudChatSource
  managedSandbox?: () => ManagedSandbox | null
  sandboxes?: typeof chatSandboxes
}

const managedEntry: { id: string; label: string; kind: "cloud_sandbox"; online: boolean; folder: string } = {
  id: MANAGED_COMPUTER_ID, label: "Cloud sandbox", kind: "cloud_sandbox", online: true, folder: MANAGED_FOLDER,
}

export function managedWorkspace(actor: CloudActor) {
  return `${actor.organizationId}/${actor.memberId}`
}

function failure(status: number, code: string, message: string) {
  return Object.assign(new Error(message), { status, code })
}

function unknownOutcome() {
  return failure(409, "outcome_unknown", "The Computer did not confirm this call. It may have run and will not be sent again.")
}

function eligibleComputer(actor: CloudActor, computer: ListedComputer) {
  const { id, label, ownerMemberId, reach } = computer
  if (computer.kind !== "member_machine" || ownerMemberId !== actor.memberId || reach.outcome !== "allow" || reach.route !== "checked") return null
  const parsed = computerSandboxScopeSchema.safeParse(reach.scope)
  const root = parsed.data?.folders[0]
  if (!parsed.success || !root) return null
  const scope = parsed.data
  const fingerprint = createHash("sha256").update(JSON.stringify([id, scope.folders, [...(scope.writableFolders ?? [])].sort()])).digest("hex")
  const kind: "member_machine" = computer.kind
  return { root, scope, entry: { id, label, kind, online: computer.availability === "online", folder: `${shared}/${fingerprint}` } }
}

function translateCall(root: string, call: ComputerToolCall): ComputerToolCall {
  const logicalPath = call.tool === "shell" ? call.input.cwd : call.input.path
  if (!insideSharedFolder(logicalPath, [shared])) throw failure(403, "folder_not_shared", "Use a path inside /shared.")
  const path = root + logicalPath.slice(shared.length)
  const translated = computerToolCallSchema.safeParse(call.tool === "shell"
    ? { tool: call.tool, input: { ...call.input, cwd: path } }
    : { tool: call.tool, input: { ...call.input, path } })
  if (!translated.success) throw failure(400, "invalid_computer_call", "The requested path or Computer call is too long.")
  return translated.data
}

function publicOutput(output: string, root: string, scope: ComputerSandboxScope) {
  const paths = [...scope.folders].sort((a, b) => b.length - a.length).map((path) => path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  return output.replace(new RegExp(paths.join("|"), "g"), (path) => path === root ? shared : "[shared folder]")
}

function finish(result: ComputerExecution, root: string, scope: ComputerSandboxScope) {
  switch (result.state) {
    case "done": {
      const output = publicOutput(result.output, root, scope)
      return { output: result.exitCode === 0 ? output : `Exited with code ${result.exitCode}.\n${output}`, truncated: result.truncated }
    }
    case "refused": throw failure(403, result.code, result.message)
    case "offline": throw failure(409, "computer_offline", result.message)
    case "unsupported": throw failure(403, "computer_not_allowed", "This Computer cannot run requests from Cloud chats.")
    case "failed":
      if (result.error.code === "not_picked_up") throw failure(409, result.error.code, result.error.message)
      throw failure(409, "computer_command_failed", "The Computer could not finish this call. Check its result before trying again.")
    case "running":
    case "unknown": throw unknownOutcome()
  }
}

export function createCloudChatDispatch(services: Services) {
  const callerFor = (actor: CloudActor) => ({ ...actor, source: services.cloudChatSource(actor.memberId) })
  const list = (caller: ComputerService.ComputerCaller) => withPrimaryReads(() => services.listComputers(caller))
  return {
    async listChatComputers(actor: CloudActor, includeSandboxes = true) {
      const { computers } = await list(callerFor(actor))
      const sandboxes = includeSandboxes ? await services.sandboxes?.entries(actor) ?? [] : []
      return { computers: [...(services.managedSandbox?.() ? [managedEntry] : []), ...sandboxes, ...computers.flatMap((computer) => {
        const match = eligibleComputer(actor, computer)
        return match ? [match.entry] : []
      })] }
    },
    async dispatchChatComputer(actor: CloudActor, input: unknown, signal?: AbortSignal) {
      const parsed = cloudChatComputerCallSchema.safeParse(input)
      if (!parsed.success) throw failure(400, "invalid_computer_call", "A valid Computer call and current shared folder binding are required.")
      const { computerId, folder, call } = parsed.data
      if (computerId.startsWith("sandbox_") && services.sandboxes) {
        if (!insideSharedFolder(call.tool === "shell" ? call.input.cwd : call.input.path, [shared])) {
          throw failure(403, "folder_not_shared", "Use a path inside /shared.")
        }
        return services.sandboxes.execute(actor, computerId, call, signal ?? new AbortController().signal)
      }
      if (computerId === MANAGED_COMPUTER_ID) {
        const managed = services.managedSandbox?.()
        if (!managed) throw failure(403, "computer_not_allowed", "The selected Computer is not authorized for Cloud chats.")
        if (!insideSharedFolder(call.tool === "shell" ? call.input.cwd : call.input.path, [shared])) {
          throw failure(403, "folder_not_shared", "Use a path inside /shared.")
        }
        return managed.execute({ workspace: managedWorkspace(actor), call, signal })
      }
      const caller = callerFor(actor)
      const { computers } = await list(caller)
      const computer = computers.find(({ id }) => id === computerId)
      const match = computer ? eligibleComputer(actor, computer) : null
      if (!match) throw failure(403, "computer_not_allowed", "The selected Computer is not authorized for Cloud chats.")
      if (match.entry.folder !== folder) throw failure(409, "binding_changed", "The shared folder changed. Select the Computer again.")
      if (!match.entry.online) throw failure(409, "computer_offline", "The selected Computer is offline.")
      const translated = translateCall(match.root, call)
      if (signal?.aborted) throw failure(409, "computer_canceled", "The Computer call was canceled before it was sent.")
      const result = await services.runComputerTool(caller, computerId, translated, 20_000, signal, match.scope).catch(() => { throw unknownOutcome() })
      if (!("state" in result)) {
        if (result.error === "binding_changed") throw failure(409, "binding_changed", "The shared folder changed. Select the Computer again.")
        throw failure(403, "computer_not_allowed", "The selected Computer is no longer authorized for Cloud chats.")
      }
      if (result.state !== "running") return finish(result, match.root, match.scope)
      if (signal?.aborted) throw unknownOutcome()
      const completed = await services.followComputerCommand(caller, result.id, 240_000, signal).catch(() => { throw unknownOutcome() })
      if (!completed) throw unknownOutcome()
      return finish(completed, match.root, match.scope)
    },
  }
}

async function productionDispatch() {
  const [services, source] = await Promise.all([import("./service.js"), import("./cloud-chat-source.js")])
  return createCloudChatDispatch({ ...services, cloudChatSource: source.cloudChatSource, managedSandbox: configuredManagedSandbox, sandboxes: chatSandboxes })
}

export async function listChatComputers(actor: CloudActor, includeSandboxes = true) {
  return (await productionDispatch()).listChatComputers(actor, includeSandboxes)
}

export async function dispatchChatComputer(actor: CloudActor, input: unknown, signal?: AbortSignal) {
  return (await productionDispatch()).dispatchChatComputer(actor, input, signal)
}
