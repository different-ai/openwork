import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { env } from "../env.js"
import { agentReadScopes } from "../mcp/agent-read-sources.js"
import { executeExternalCapability, resolveMcpMemberIdentity, revalidateModuleRead } from "../mcp/external-capabilities.js"
import { DEN_MCP_READ_SCOPE } from "../mcp/scopes.js"
import { withPrimaryReads } from "../read-routing.js"
import { withRequestReads } from "../request-reads.js"
import { standardProcessingAllowed } from "../restricted-processing.js"
import { digest } from "./approval-scope.js"
import { pauseReads, startReads, type ModuleApproval } from "./read-sequence.js"
import type { Actor } from "./registry.js"

const callInput = z.strictObject({
  connectionId: z.string().min(1).max(128),
  tool: z.string().min(1).max(128).refine((value) => value !== "*"),
  args: z.record(z.string(), z.unknown()),
})
const maxInputBytes = 128 * 1024
const maxResultBytes = 64 * 1024

function boundedJson(value: unknown, bytes: number, message: string): unknown {
  try {
    const encoded = JSON.stringify(value)
    if (encoded !== undefined && Buffer.byteLength(encoded, "utf8") <= bytes) return JSON.parse(encoded)
  } catch { throw new Error(message) }
  throw new Error(message)
}

export function callConnection(actor: Actor, args: unknown, signal: AbortSignal, check: () => Promise<void>, approval?: ModuleApproval): Promise<unknown> {
  return withPrimaryReads(() => withRequestReads(async () => {
    signal.throwIfAborted()
    const request = callInput.safeParse(args)
    if (!request.success) throw new Error("Invalid connection call.")
    const connectionId = normalizeDenTypeId("externalMcpConnection", request.data.connectionId)
    const toolName = request.data.tool
    const toolArgs = boundedJson(request.data.args, maxInputBytes, "Invalid or oversized connection arguments.")
    const resolveMember = async () => {
      signal.throwIfAborted()
      await check()
      if (!await standardProcessingAllowed(actor.organizationId)) return null
      const member = await resolveMcpMemberIdentity(actor)
      signal.throwIfAborted()
      return member?.orgMembershipId === actor.memberId && member.userId === actor.userId ? member : null
    }
    const member = await resolveMember()
    if (!member) throw new Error("Connection access denied.")

    const failure = "Connection tool could not be read."
    const input = {
      organizationId: actor.organizationId,
      member,
      connectionId,
      toolName,
      scopes: new Set([DEN_MCP_READ_SCOPE, ...agentReadScopes({
        kinds: [], connectionIds: [connectionId], tools: [{ connectionId, names: [toolName] }],
      })]),
      redirectUriBase: env.apiPublicUrl ?? env.betterAuthUrl,
    }
    const sequence = approval && env.features.deployment === "cloud" ? await (approval.sequence ??= startReads(actor, approval)) : null
    const position = sequence?.reads.length ?? 0
    const readId = (identity: string, schema: string) => {
      if (!sequence) throw new Error(failure)
      const hash = digest([sequence.key, position, sequence.reads.at(-1)?.id, identity, schema, connectionId, toolName, toolArgs])
      return `${sequence.prefix}${hash.slice(0, 40)}` as const
    }
    const previous = sequence?.resume?.reads[position]
    if (sequence && previous) {
      const target = await revalidateModuleRead({ ...input, signal, approved: previous.approved })
      if (!target || previous.id !== readId(target.identity, target.schema)) throw new Error(failure)
      await check()
      signal.throwIfAborted()
      sequence.reads.push(previous)
      return previous.result
    }
    let id: `module:${string}` | undefined
    let approved = false
    const response = await executeExternalCapability({
      ...input, args: toolArgs,
      preapprovedRead: {
        signal, resolveMember,
        approvalFor: approval && sequence ? (identity, schema) => {
          id = readId(identity, schema)
          if (sequence.resume && position === sequence.resume.reads.length && sequence.resume.next !== id) throw new Error(failure)
          return { id, label: `Module ${approval.moduleId}/${approval.action}`, onClaim: () => { approved = true } }
        } : undefined,
      },
      browserApprovalUserId: approval ? actor.userId : undefined,
      usageSource: "app",
    }).catch(() => {
      signal.throwIfAborted()
      throw new Error(failure)
    })
    signal.throwIfAborted()
    await check()
    signal.throwIfAborted()
    if (!response.ok && response.error === "needs_approval" && response.approvalUrl && approval && sequence && id) {
      await pauseReads(sequence, id, response.approvalUrl)
      approval.pending()
    }
    if (!response.ok || response.result.isError) throw new Error(failure)
    const { structuredContent, content } = response.result

    const result = structuredContent ?? {
      content: content.flatMap((part) => part.type === "text" ? [{ type: "text", text: part.text }] : []),
    }
    const data = boundedJson(result, maxResultBytes, "Invalid or oversized connection result.")
    if (sequence && id) sequence.reads.push({ id, approved, result: data })
    return data
  }))
}
