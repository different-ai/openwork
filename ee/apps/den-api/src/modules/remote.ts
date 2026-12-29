import { randomUUID } from "node:crypto"
import { modulePrimitive, type ModuleManifest } from "@openwork/types/modules"
import { z } from "zod"
import { callConnection } from "./connections.js"
import type { Primitive } from "./primitives.js"
import type { Actor } from "./registry.js"

const protocol = "openwork.module.remote.v1"
const maxPrimitiveCalls = 4
const maxMessageBytes = 128 * 1024
const correlation = {
  protocol: z.literal(protocol),
  invocationId: z.uuid(),
  stepId: z.uuid(),
}
const replySchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...correlation, kind: z.literal("done"), text: z.string() }),
  z.strictObject({
    ...correlation,
    kind: z.literal("invoke"),
    primitive: modulePrimitive,
    args: z.record(z.string(), z.unknown()),
  }),
])

type Payload = { kind: "start"; input: { text: string; action: string } } | { kind: "result"; result: unknown }

function assertMessageSize(message: unknown) {
  let json: string | undefined
  try {
    json = JSON.stringify(message)
  } catch {
    throw new Error("Remote module message is not JSON")
  }
  if (json === undefined || Buffer.byteLength(json) > maxMessageBytes) {
    throw new Error("Remote module message exceeds the protocol limit")
  }
}

export async function runRemote(
  actor: Actor,
  manifest: ModuleManifest,
  input: { text: string; action: string },
  invoke: Primitive,
  signal: AbortSignal,
  check: () => Promise<void>,
): Promise<string> {
  const binding = manifest.remote
  if (!binding || !manifest.permissions.includes("connections.call") || !manifest.connections?.some(
    (entry) => entry.connectionId === binding.connectionId && entry.tool === binding.tool,
  )) {
    throw new Error("Remote module requires a reviewed connection binding")
  }

  const { connectionId, tool } = binding
  const invocationId = randomUUID()
  const guard = async () => {
    signal.throwIfAborted()
    await check()
    signal.throwIfAborted()
  }

  let payload: Payload = { kind: "start", input: { text: input.text, action: input.action } }
  for (let calls = 0; calls <= maxPrimitiveCalls; calls++) {
    await guard()
    const stepId = randomUUID()
    const args = { protocol, invocationId, stepId, ...payload }
    assertMessageSize(args)
    const response = await callConnection(actor, { connectionId, tool, args }, signal, check)
    await guard()
    assertMessageSize(response)
    const parsed = replySchema.safeParse(response)
    if (!parsed.success || parsed.data.invocationId !== invocationId || parsed.data.stepId !== stepId) {
      throw new Error("Invalid remote module reply")
    }
    const reply = parsed.data
    if (reply.kind === "done") return reply.text
    if (calls === maxPrimitiveCalls) throw new Error("Remote module exceeded its primitive call limit")
    if (reply.primitive === "connections.call" && reply.args.connectionId === connectionId && reply.args.tool === tool) {
      throw new Error("Remote module cannot call its worker as a primitive")
    }
    const result = await invoke(reply.primitive, reply.args)
    if (result === undefined) throw new Error("Remote module primitive did not return JSON")
    payload = { kind: "result", result }
  }
  throw new Error("Remote module exceeded its step limit")
}
