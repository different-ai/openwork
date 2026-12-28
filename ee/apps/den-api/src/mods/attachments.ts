import { createExtensionKit, createExtensionPolicy, type ExtensionPolicy } from "@openwork/types/extension-points"
import { step } from "./endpoint.js"
import { activeMember, runtimeEnabled, snapshot, type Actor } from "./registry.js"

const { compose, defineExtension } = createExtensionKit<{ "attachments.add": ExtensionPolicy<Actor> }>({ "attachments.add": "policy" })

export async function decideAttachment(actor: Actor, signal?: AbortSignal) {
  const point = { id: "attachments.add", kind: "policy", version: 1 } as const
  const closed = { point: point.id, organizationId: actor.organizationId, revision: -1, decision: "deny" } as const
  try {
    if (!await runtimeEnabled(actor.organizationId)) return { ...closed, revision: 0, decision: "pass" } as const
    const { extensions, revision } = await snapshot(actor.organizationId)
    const rules = compose(extensions.filter(item => item.attachments).map(item => defineExtension({
      id: item.id, version: 1,
      contributes: { "attachments.add": [{
        id: item.id, version: 1,
        async evaluate(facts, cancel) {
          if (item.attachments !== "remote") return "deny"
          return await step(facts, item, revision, { point: point.id }, cancel) === "pass" ? "pass" : "deny"
        },
      }] },
    })))
    const policy = createExtensionPolicy<Actor>(point, rules.get(point.id), { timeoutMs: 900 })
    const decision = await policy.decide(actor, signal)
    if (decision === "pass") {
      const [current, member] = await Promise.all([snapshot(actor.organizationId), activeMember(actor)])
      if (!member || current.revision !== revision) return closed
    }
    return { ...closed, revision, decision: signal?.aborted ? "deny" as const : decision }
  } catch {
    return closed
  }
}
