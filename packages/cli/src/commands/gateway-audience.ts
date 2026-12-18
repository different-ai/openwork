import { ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import type { Context } from "../context.ts"
import type { OrgDetails } from "../den.ts"
import { audienceFromFlags, describeAudience } from "../directory.ts"
import { CliError } from "../io.ts"
import { everyonesAgents, mineOrAnyAgent } from "./agents.ts"

export async function gatewayAgent(context: Context, session: Session) {
  const wanted = context.flags.agent?.trim()
  if (!wanted || context.flags.everyone || context.flags.teams || context.flags.members) {
    throw new CliError("usage", "Pass --agent <id-or-name> on its own, without --everyone, --teams or --members.")
  }
  const agent = await mineOrAnyAgent(context, session, wanted)
  if (!agent.memberId || agent.state !== "active") throw new CliError("agent_unavailable", `${agent.name} has no active agent membership.`)
  return { id: agent.memberId, name: agent.name, agentId: agent.id }
}

export async function gatewayAudience(context: Context, session: Session, details: OrgDetails) {
  if (context.flags.agent === undefined) {
    const audience = audienceFromFlags(context, details)
    return { ...audience, label: describeAudience(audience) }
  }
  const agent = await gatewayAgent(context, session)
  return { everyone: false, teams: [], members: [agent], label: `agent ${agent.name}` }
}

export type GatewayAudience = Awaited<ReturnType<typeof gatewayAudience>>

export async function spenderLabels(context: Context, session: Session, details: OrgDetails, ids: (string | null)[]) {
  const names = new Map(details.members.map(member => [member.id, member.email]))
  if (ids.some(id => id && !names.has(id))) {
    try {
      for (const agent of await everyonesAgents(context, session)) {
        if (agent.memberId) names.set(agent.memberId, `agent ${agent.name}`)
      }
    } catch (error) {
      if (!(error instanceof ApiError && [403, 404].includes(error.status))) throw error
    }
  }
  return (id: string | null) => id ? names.get(id) ?? id : ""
}
