// A local operator for the synthetic demo/office installation only.
// In production the host resolves authenticated members, flags and permissions.
import { serveModuleTools } from "../../../../apps/server/src/module-tool-mcp.ts"
import { connect } from "../../client.mjs"
import { createHost } from "../../host.mjs"
import { listen } from "../../http.mjs"
import { reviewInstallation, installBackend } from "../install.mjs"
import meetings from "./meetings.json" with { type: "json" }
import policy from "./office.json" with { type: "json" }

export async function openOffice(backend, approvedDigest) {
  const plan = reviewInstallation(meetings, policy)
  const { organizationId: org, installationId: app, delegate } = policy
  const { memberId: member, actorId: actor } = delegate
  const host = createHost()
  const cleanup = [() => host.close()]
  async function close() {
    const errors = []
    while (cleanup.length) {
      try { await cleanup.pop()() } catch (error) { errors.push(error) }
    }
    if (errors.length) throw new AggregateError(errors, "Could not stop the demo.")
  }
  let active = true
  try {
    const release = await installBackend(host, plan, approvedDigest, {
      backends: { "meetings-v1": backend },
      resources: {
        "records-v1": ({ actor, permission }) => permission === "storage.read" && actor.memberId === member,
      },
      enabled: who => active && who.organizationId === org && who.installationId === app && who.memberId === member,
      authorize: ({ actor: who, name, input }) => {
        if (name === "searchMeetings") return who.kind === "person" && input.query.length <= 120
        return name === "getMeeting" && input.id === "m1"
      },
    })
    cleanup.push(release.uninstall)
    // Prepopulate a new, in-memory organization. Never replace a real grant list.
    host.configure(org, { permitted: release.actions })
    host.install(org, app, { allowed: release.actions })
    host.account(org, member, { kind: "person", member, allowed: release.actions })
    host.account(org, actor, { kind: "agent", member, allowed: release.agentActions })
    const userToken = host.issue({ org, app, actor: member, actions: release.actions })
    const agentToken = host.issue({ org, app, actor, actions: release.agentActions })
    const broker = await listen(host)
    cleanup.push(broker.close)
    const client = connect(broker.origin, userToken)
    const agent = connect(broker.origin, agentToken)
    cleanup.push(client.close, agent.close)

    // One native OpenWork MCP bridge projects just the explicitly reviewed functions.
    const tools = await serveModuleTools({
      client: agent, identity: { org, member, app, actor, kind: "agent" }, grants: release.grants,
    })
    cleanup.push(() => tools.close())
    return {
      client, tools, close,
      disable: () => { active = false },
      revokeAgent: () => host.revoke(agentToken),
      drainAudit: host.drainAudit,
    }
  } catch (error) {
    await close()
    throw error
  }
}
