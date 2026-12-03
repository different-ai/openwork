import type { PersonalAgentAllow, PersonalAgentNever, PersonalAgentToolPolicy } from "@openwork/types/den/personal-agents"
import type { ExternalMcpConnectionRow } from "../capability-sources/external-mcp-connections.js"
import type { PersonalAgentCaller } from "./access.js"
import { normalizedPersonalAgentConnectorName } from "./connector-access.js"
import { personalAgentConnectionTools, personalAgentUsableConnections } from "./permissions-catalog.js"

type Tool = { name: string; title: string; write: boolean }

function words(value: string): string[] {
  return value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

function toolsNamedBy(tools: readonly Tool[], action: string): Tool[] {
  const wanted = words(action)
  return wanted.length ? tools.filter((tool) => [tool.name, tool.title].some((value) => {
    const tokens = words(value)
    return wanted.every((word) => tokens.some((token) => token.includes(word)))
  })) : []
}

export function matchPersonalAgentNeverTools(tools: readonly Tool[], action?: string): string[] {
  const matched = toolsNamedBy(tools, action ?? "")
  return (matched.length ? matched : tools.filter((tool) => tool.write)).map((tool) => tool.name)
}

export function matchPersonalAgentAllowTools(tools: readonly Tool[], action: string): string[] {
  return toolsNamedBy(tools, action).map((tool) => tool.name)
}

export async function personalAgentNeverBlocks(caller: PersonalAgentCaller, never: readonly PersonalAgentNever[]): Promise<PersonalAgentToolPolicy> {
  const policy: PersonalAgentToolPolicy = { connections: {}, tools: {} }
  if (!never.length) return policy
  const connections = await personalAgentUsableConnections(caller)
  for (const connection of connections) {
    const matches = never.filter(({ app }) => connection.name.toLowerCase().includes(app.toLowerCase()))
    if (!matches.length) continue
    if (matches.some(({ action }) => action === undefined)) {
      policy.connections[connection.id] = "block"
      continue
    }
    const { tools } = await personalAgentConnectionTools(caller, connection)
    const blocked = new Set(matches.flatMap(({ action }) => matchPersonalAgentNeverTools(tools, action)))
    if (blocked.size) policy.tools[connection.id] = Object.fromEntries([...blocked].map((name) => [name, "block"]))
  }
  return policy
}

export async function personalAgentAllowedTools(
  caller: PersonalAgentCaller,
  allow: readonly PersonalAgentAllow[],
  usable: readonly ExternalMcpConnectionRow[],
): Promise<Record<string, string[]>> {
  const allowed: Record<string, string[]> = {}
  const apps = new Map<string, string[]>()
  for (const { app, action } of allow) {
    const name = normalizedPersonalAgentConnectorName(app)
    apps.set(name, [...apps.get(name) ?? [], action])
  }
  for (const [name, actions] of apps) {
    const matches = usable.filter((connection) => normalizedPersonalAgentConnectorName(connection.name) === name)
    if (matches.length !== 1) continue
    const [connection] = matches
    const { available, tools } = await personalAgentConnectionTools(caller, connection)
    if (!available) continue
    const names = new Set(actions.flatMap((action) => matchPersonalAgentAllowTools(tools, action)))
    if (names.size) allowed[connection.id] = [...names]
  }
  return allowed
}
