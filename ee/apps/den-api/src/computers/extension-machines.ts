import { randomUUID } from "node:crypto"
import { and, eq, isNotNull } from "@openwork-ee/den-db/drizzle"
import { ExtensionInstallationsTable as installs } from "@openwork-ee/den-db/schema"
import { insideSharedFolder } from "@openwork/computers"
import { computerToolCallSchema, COMPUTER_OUTPUT_MAX_BYTES, type ComputerToolCall } from "@openwork/types/den/computers"
import { isPermissionSensitive } from "@openwork/types/den/permissions"
import { extensionAssigned, extensionManifest, MAX_EXTENSIONS, verifyExtensionRelease } from "@openwork/types/extensions"
import { z } from "zod"
import { db } from "../db.js"
import { providerBinding } from "../modules/extension-backend.js"
import { currentPin, type Reference } from "../modules/extension-registry.js"
import { moduleAccess } from "../modules/registry.js"
import { resolvePermissionsForMember } from "../permissions/resolve.js"
import { withPrimaryReads } from "../read-routing.js"
import { resolveCloudActor, type CloudActor } from "../remote-sessions/cloud-actor.js"
import { canUseCloudComputer } from "./cloud-chat-dispatch.js"
import type { ExtensionMachine } from "./chat-sandboxes.js"
import { MANAGED_FOLDER, ManagedSandboxFailure, sandboxExecutionResult } from "./managed-sandbox.js"
import { organizationAllowsComputerWork } from "./policy.js"

type Operation = { op: "execute"; call: ComputerToolCall } | { op: "file"; path: string }
const result = z.strictObject({
  output: z.string().refine(value => Buffer.byteLength(value) <= COMPUTER_OUTPUT_MAX_BYTES),
  truncated: z.boolean(), exitCode: z.int().optional(),
})

function denied(): never {
  throw new ManagedSandboxFailure(409, "computer_offline", "This extension computer is unavailable. Select an authorized computer.")
}

async function authorized(actor: CloudActor) {
  if (!await moduleAccess(actor) || !await organizationAllowsComputerWork(actor.organizationId)) return false
  const resolution = await resolveCloudActor(actor.organizationId, actor.userId, true)
  return "actor" in resolution && resolution.actor.memberId === actor.memberId && await canUseCloudComputer(actor)
}

async function granted(actor: CloudActor, required: z.infer<typeof extensionManifest>["requiredPermissions"]) {
  if (!required.length) return true
  const permissions = await withPrimaryReads(() => resolvePermissionsForMember(actor))
  return required.every(key => !isPermissionSensitive(key) && permissions.has(key))
}

export async function extensionMachines(actor: CloudActor): Promise<ExtensionMachine[]> {
  if (!await authorized(actor)) return []
  const rows = await db.$primary.select({
    id: installs.extensionId, digest: installs.digest, revision: installs.revision,
    manifest: installs.manifest, audience: installs.audience,
  }).from(installs).where(and(eq(installs.organizationId, actor.organizationId), isNotNull(installs.digest))).limit(MAX_EXTENSIONS)
  const entries: ExtensionMachine[] = []
  for (const row of rows) {
    if (!row.digest || !extensionAssigned(row.audience, actor.memberId)) continue
    const parsed = extensionManifest.safeParse(row.manifest)
    if (!parsed.success || parsed.data.id !== row.id) continue
    const machines = parsed.data.backend?.provides?.machines
    if (!machines || !await granted(actor, parsed.data.requiredPermissions)) continue
    const provider: Reference = { id: row.id, revision: row.revision, digest: row.digest }
    for (const item of machines) {
      const machine = item.id
      let binding: ReturnType<typeof providerBinding>
      try { binding = providerBinding(parsed.data, actor.organizationId, provider.digest, { machine }) }
      catch { continue }
      const current = async (signal: AbortSignal) => {
        signal.throwIfAborted()
        if (!await authorized(actor) || !await granted(actor, parsed.data.requiredPermissions)
          || !await currentPin(actor, provider) || !binding.current()) return denied()
        signal.throwIfAborted()
      }
      async function dispatch(operation: Operation, signal: AbortSignal) {
        const tool = operation.op === "file" ? "read" : operation.call.tool
        const path = operation.op === "file" ? operation.path : operation.call.tool === "shell"
          ? operation.call.input.cwd : operation.call.input.path
        if (!item.tools.includes(tool) || !insideSharedFolder(path, [MANAGED_FOLDER])) return denied()
        await current(signal)
        try {
          const response = await binding.service.machine({
            protocol: "openwork.machine.v1", provider, machine, operation, requestId: randomUUID(),
            actor: { kind: "agent", organizationId: actor.organizationId, memberId: actor.memberId },
          }, { signal })
          await current(signal)
          if (!binding.safe(response)) return denied()
          return response
        } catch {
          throw new ManagedSandboxFailure(409, "outcome_unknown", "The extension computer did not confirm the result. Check before trying again.")
        }
      }
      entries.push({
        extension: true, identity: JSON.stringify(["extension", provider, machine]), root: MANAGED_FOLDER,
        label: item.label + " (" + row.id + ")", online: true,
        async acquire(signal) {
          const [stored] = await db.$primary.select({ client: installs.client }).from(installs).where(and(
            eq(installs.organizationId, actor.organizationId), eq(installs.extensionId, provider.id),
            eq(installs.revision, provider.revision), eq(installs.digest, provider.digest),
          )).limit(1)
          if (!stored) return denied()
          await verifyExtensionRelease({ ...parsed.data, client: stored.client ?? undefined }, provider.digest)
          await current(signal)
          await binding.verify(signal)
          return {
            async execute(raw, signal) {
              const call = computerToolCallSchema.parse(raw)
              const data = result.safeParse(await dispatch({ op: "execute", call }, signal))
              if (!data.success) return denied()
              return sandboxExecutionResult(call.tool, data.data.output, data.data)
            },
            async readFile(path, signal) {
              const data = await dispatch({ op: "file", path }, signal)
              if (!(data instanceof Uint8Array)) return denied()
              return data
            },
          }
        },
      })
    }
  }
  return entries
}
