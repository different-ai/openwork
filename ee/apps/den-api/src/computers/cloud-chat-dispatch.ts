import { createHash } from "node:crypto"
import { insideSharedFolder, refusal } from "@openwork/computers"
import { COMPUTER_REFUSAL_CODES, computerSandboxScopeSchema, computerToolCallSchema, type ComputerExecution, type ComputerSandboxScope, type ComputerToolCall, type ListedComputer } from "@openwork/types/den/computers"
import { cloudChatSandboxIdSchema, cloudChatSessionIdSchema } from "@openwork/types/den/remote-sessions"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { withPrimaryReads } from "../read-routing.js"
import type { CloudActor } from "../remote-sessions/cloud-actor.js"
import { takeComputerFile } from "../remote-sessions/work-signal.js"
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

export async function canUseCloudComputer(actor: CloudActor) {
  const { getOpenWorkWebRuntimeAccess } = await import("../openwork-web-runtime-access.js")
  return (await withPrimaryReads(() => getOpenWorkWebRuntimeAccess(actor.organizationId, { memberId: actor.memberId }))).hasAccess
}

export class ChatComputerFailure extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message)
  }
}

function failure(status: number, code: string, message: string) {
  return new ChatComputerFailure(status, code, message)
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

function translateCall(root: string, scope: ComputerSandboxScope, call: ComputerToolCall): ComputerToolCall {
  const logicalPath = call.tool === "shell" ? call.input.cwd : call.input.path
  if (!insideSharedFolder(logicalPath, [shared])) {
    const writable = scope.writableFolders ?? []
    if (root !== shared || writable[0] !== shared) throw failure(403, "folder_not_shared", "Use a path inside /shared.")
    const personalRoot = scope.folders.slice(1).sort((a, b) => b.length - a.length).find((folder) => insideSharedFolder(logicalPath, [folder]))
    if (!personalRoot) throw failure(403, "folder_not_shared", "Use a path inside /shared or an explicitly shared folder.")
    if ((call.tool === "write" || call.tool === "edit") && !writable.includes(personalRoot)) {
      throw failure(403, "folder_read_only", "That folder is shared read-only. Use a writable shared folder for changes.")
    }
    return call
  }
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

const safeToolErrors = [
  "That path does not exist on this computer.",
  "That path is a directory, not a file.",
  "This computer cannot list directories.",
  "Could not list that directory on this computer.",
  "Guest file exceeds the 128 KB read/edit limit.",
  "Guest file is binary; only UTF-8 text is supported.",
  "Guest file is not valid UTF-8 text.",
  "Edited guest file exceeds the 128 KB limit.",
  "oldString and newString must differ.",
  "oldString was not found in the guest file.",
  "oldString is ambiguous; provide more context or replaceAll.",
  "Use a relative guest glob without dot segments or control characters.",
  "grep expects a single-line pattern and a basename include glob.",
  "Could not use that grep pattern. Check the regular expression or set literal to true.",
  "Search path is not a directory on this computer.",
  "Could not complete the search on this computer.",
]

function runnerFailure({ code, message }: Extract<ComputerExecution, { state: "failed" }>["error"]) {
  switch (code) {
    case "file_too_large":
      return failure(409, code, "This file is too large to open here. Files up to 12 MB can be opened.")
    case "file_unreadable":
      return failure(409, code, "Couldn’t read this file. Check that it still exists on the selected Computer.")
    case "tool_failed":
      return failure(409, code, safeToolErrors.find((safe) => safe === message)
        ?? "The sandbox tool could not finish this call. Check the requested file or tool input before trying again.")
    case "read_only":
      return failure(403, code, "That folder is shared read-only. Use a writable shared folder for changes.")
    case "sandbox_unavailable":
      return failure(409, code, "The sandbox is unavailable. Check OpenWork on the selected Computer or select a different Computer.")
    case "request_expired":
      return failure(409, code, "The request expired before it ran. Make sure the selected Computer is online before trying again.")
    case "unsupported_request":
      return failure(400, code, "The selected Computer cannot run this request. Update OpenWork on that Computer or choose a supported tool.")
    case "not_picked_up":
      return failure(409, code, "The Computer did not pick up this call. Check that OpenWork is online on the selected Computer.")
    default:
      return failure(409, "computer_command_failed", "The Computer could not finish this call. Check its result before trying again.")
  }
}

type ChatComputerResult = { output: string; truncated: boolean; exitCode?: number }

function completedCommand(result: ComputerExecution) {
  switch (result.state) {
    case "done": return result
    case "refused": {
      const code = COMPUTER_REFUSAL_CODES.find((allowed) => allowed === result.code) ?? "computer_not_allowed"
      throw failure(403, code, refusal(code, { label: "The selected Computer" }).message)
    }
    case "offline": throw failure(409, "computer_offline", "The selected Computer is offline.")
    case "unsupported": throw failure(403, "computer_not_allowed", "This Computer cannot run requests from Cloud chats.")
    case "failed": throw runnerFailure(result.error)
    case "running":
    case "unknown": throw unknownOutcome()
  }
}

export function createCloudChatDispatch(services: Services) {
  const callerFor = (actor: CloudActor) => ({ ...actor, source: services.cloudChatSource(actor.memberId) })
  const list = (caller: ComputerService.ComputerCaller) => withPrimaryReads(() => services.listComputers(caller))
  async function desktop(caller: ComputerService.ComputerCaller, computerId: string, folder: string) {
    const { computers } = await list(caller)
    const computer = computers.find(({ id }) => id === computerId)
    const match = computer ? eligibleComputer(caller, computer) : null
    if (!match) throw failure(403, "computer_not_allowed", "The selected Computer is not authorized for Cloud chats.")
    if (match.entry.folder !== folder) throw failure(409, "binding_changed", "The shared folder changed. Select the Computer again.")
    return match
  }
  async function runDesktop(actor: CloudActor, computerId: string, folder: string, call: ComputerToolCall, signal?: AbortSignal, preview = false) {
    const caller = callerFor(actor)
    const match = await desktop(caller, computerId, folder)
    if (!match.entry.online) throw failure(409, "computer_offline", "The selected Computer is offline.")
    if (preview && match.root !== shared) throw failure(409, "desktop_update_required", "Update OpenWork on the selected Computer and select it again.")
    const translated = translateCall(match.root, match.scope, call)
    if (signal?.aborted) throw failure(409, "computer_canceled", "The Computer call was canceled before it was sent.")
    const result = await services.runComputerTool(caller, computerId, translated, 20_000, signal, match.scope, preview).catch(() => { throw unknownOutcome() })
    if (!("state" in result)) {
      if (result.error === "binding_changed") throw failure(409, "binding_changed", "The shared folder changed. Select the Computer again.")
      throw failure(403, "computer_not_allowed", "The selected Computer is no longer authorized for Cloud chats.")
    }
    if (result.state !== "running") return { result, match }
    if (signal?.aborted) throw unknownOutcome()
    const completed = await services.followComputerCommand(caller, result.id, 240_000, signal).catch(() => { throw unknownOutcome() })
    if (!completed) throw unknownOutcome()
    return { result: completed, match }
  }
  return {
    async readDesktopFile(actor: CloudActor, computerId: string, folder: string, path: string, signal: AbortSignal) {
      if (!insideSharedFolder(path, [shared])) throw failure(403, "folder_not_shared", "Use a path inside /shared.")
      const { result } = await runDesktop(actor, computerId, folder, { tool: "read", input: { path } }, signal, true)
      if (result.state === "failed" && result.error.code === "unsupported_request") {
        throw failure(409, "desktop_update_required", "Update OpenWork on the selected Computer to open this file.")
      }
      const bytes = await takeComputerFile(completedCommand(result).id)
      if (!bytes) throw failure(409, "file_unreadable", "The file transfer expired. Open the file again.")
      await desktop(callerFor(actor), computerId, folder)
      return new Uint8Array(bytes)
    },
    async listChatComputers(actor: CloudActor, includeSandboxes = true) {
      const { computers } = await list(callerFor(actor))
      const sandboxes = includeSandboxes ? await services.sandboxes?.entries(actor) ?? [] : []
      return { computers: [...(services.managedSandbox?.() ? [managedEntry] : []), ...sandboxes, ...computers.flatMap((computer) => {
        const match = eligibleComputer(actor, computer)
        return match ? [match.entry] : []
      })] }
    },
    async dispatchChatComputer(actor: CloudActor, input: unknown, signal?: AbortSignal): Promise<ChatComputerResult> {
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
      const { result, match } = await runDesktop(actor, computerId, folder, call, signal)
      const done = completedCommand(result)
      const output = publicOutput(done.output, match.root, match.scope)
      return {
        output: done.exitCode === 0 ? output : `Exited with code ${done.exitCode}.\n${output}`,
        truncated: done.truncated,
        ...(call.tool === "shell" ? { exitCode: done.exitCode } : {}),
      }
    },
  }
}

async function productionDispatch(managed: boolean) {
  const [services, source] = await Promise.all([import("./service.js"), import("./cloud-chat-source.js")])
  return createCloudChatDispatch({
    ...services, cloudChatSource: source.cloudChatSource,
    ...(managed && { managedSandbox: configuredManagedSandbox, sandboxes: chatSandboxes }),
  })
}

export async function listChatComputers(actor: CloudActor, includeSandboxes = true) {
  return (await productionDispatch(await canUseCloudComputer(actor))).listChatComputers(actor, includeSandboxes)
}

export async function dispatchChatComputer(actor: CloudActor, input: unknown, signal?: AbortSignal) {
  const parsed = cloudChatComputerCallSchema.safeParse(input)
  const managed = parsed.success && !isDenTypeId("remoteDevice", parsed.data.computerId)
  if (managed && !await canUseCloudComputer(actor)) {
    throw failure(403, "openwork_web_access_required", "Choose your own computer or ask an admin for Cloud computer access.")
  }
  return (await productionDispatch(managed)).dispatchChatComputer(actor, input, signal)
}

export async function readDesktopFile(actor: CloudActor, computerId: string, folder: string, path: string, signal: AbortSignal) {
  return (await productionDispatch(false)).readDesktopFile(actor, computerId, folder, path, signal)
}
