import { createHash, createPublicKey, randomUUID, verify } from "node:crypto"
import type { InstalledExtension } from "@openwork/types/extension-manifest"
import { z } from "zod"
import { env } from "../env.js"
import { executeExternalCapability, resolveMcpMemberIdentity } from "../mcp/external-capabilities.js"
import { DEN_MCP_WRITE_SCOPE } from "../mcp/scopes.js"
import { withRequestReads } from "../request-reads.js"
import { standardProcessingAllowed } from "../restricted-processing.js"
import { activeMember, runtimeEnabled, snapshot, type Actor } from "./registry.js"

const envelope = z.strictObject({ value: z.string().min(1).max(32000), signature: z.string().regex(/^[\w-]{86}$/) })
type Step =
  | { point: "pair" | "attachments.add" }
  | { point: "switch.read"; toggle: string }
  | { point: "switch.set"; toggle: string; value: boolean }
  | { point: "models.prepare"; invocation: string; tool: string; prompt: string }
  | { point: "models.complete"; invocation: string; tool: string; text: string }

export function step(actor: Actor, item: InstalledExtension, revision: number, input: Step, signal: AbortSignal) {
  return withRequestReads(() => dispatch(actor, item, revision, input, signal))
}

async function currentMember(actor: Actor) {
  const [id, member] = await Promise.all([activeMember(actor), resolveMcpMemberIdentity(actor)])
  return id && member?.orgMembershipId === id ? member : null
}

async function dispatch(actor: Actor, item: InstalledExtension, revision: number, input: Step, signal: AbortSignal) {
  const endpoint = item.endpoint
  if (!endpoint || !await standardProcessingAllowed(actor.organizationId)) throw new Error("Endpoint unavailable")
  const key = createPublicKey({ key: Buffer.from(endpoint.publicKey, "base64url"), format: "der", type: "spki" })
  if (key.asymmetricKeyType !== "ed25519" || key.export({ format: "der", type: "spki" }).toString("base64url") !== endpoint.publicKey) {
    throw new Error("Invalid signing key")
  }
  const challenge = JSON.stringify({
    version: 1, organization: actor.organizationId, extension: item.id, release: item.release,
    endpoint: endpoint.connectionId, revision, nonce: randomUUID(), ...input,
  })
  const member = await currentMember(actor)
  if (!member) throw new Error("No member")
  const write = input.point === "switch.set"
  let paired: string | undefined
  signal.throwIfAborted()
  const response = await executeExternalCapability({
    organizationId: actor.organizationId, member, scopes: new Set([DEN_MCP_WRITE_SCOPE]),
    connectionId: endpoint.connectionId, toolName: write ? "extension_switch" : "extension_step", args: { challenge },
    requireReadOnly: !write, refuseDestructive: true, usageSource: "app", signal, requirePreapproved: true,
    acceptConnection(connection) {
      paired = createHash("sha256").update(connection.url).digest("hex")
      return input.point === "pair" && !endpoint.destination || paired === endpoint.destination
    },
    cloudWrite: write ? {
      signal,
      async resolveMember() {
        if (!await runtimeEnabled(actor.organizationId) || (await snapshot(actor.organizationId)).revision !== revision) return null
        return currentMember(actor)
      },
      matchesTarget: ({ annotations, connection }) => annotations?.destructiveHint === false && annotations.idempotentHint === true
        && createHash("sha256").update(connection.url).digest("hex") === endpoint.destination,
    } : undefined,
    redirectUriBase: env.apiPublicUrl ?? "http://127.0.0.1",
  })
  signal.throwIfAborted()
  if (!response.ok || response.result.isError || !paired) throw new Error("Endpoint refused")
  const { value, signature } = envelope.parse(response.result.structuredContent)
  if (!verify(null, Buffer.from(`${challenge}\n${value}`), key, Buffer.from(signature, "base64url"))) {
    throw new Error("Invalid extension response")
  }
  if (input.point === "pair") endpoint.destination = paired
  return value
}
