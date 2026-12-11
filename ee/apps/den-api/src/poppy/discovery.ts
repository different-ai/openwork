import { DEN_MCP_REQUESTED_SCOPES } from "../mcp/scopes.js"

export type PoppyConfig = {
  domain: string
  name: string
  logoUri?: string
  issuer: string
  mcpResources: { mcp: string; agent: string; admin: string }
}

export function buildPoppyDocument(config: PoppyConfig) {
  return {
    protocol_version: "1.0",
    organization: { name: config.name, domain: config.domain, ...(config.logoUri ? { logo_uri: config.logoUri } : {}) },
    auth: {
      scopes: {
        "mcp:read": "Find and read the skills, workflows, and connections your OpenWork organization gives you. Not enough on its own to use tools from connected services",
        "mcp:write": "Use tools from your connected services and run workflows, including actions that change something, such as sending a message. Needed for most tasks",
        offline_access: "Stay connected so you don't have to sign in again each time",
      },
      scope_hints: {
        "mcp:read": { changes: "none", personal_data: true },
        "mcp:write": { changes: "irreversible", personal_data: true },
      },
    },
    apis: [{
      type: "mcp",
      url: config.mcpResources.agent,
      description: "Your OpenWork organization's skills, workflows, and connected services, such as Google Workspace, Microsoft 365, and MCP servers, through search_capabilities and execute_capability",
    }],
  }
}

export function buildPoppyProtectedResourceMetadata(config: PoppyConfig) {
  return {
    resource: `https://${config.domain}`,
    authorization_servers: [config.issuer],
    scopes_supported: [...DEN_MCP_REQUESTED_SCOPES],
    bearer_methods_supported: ["header"],
  }
}

export function withPoppyProtectedResources(metadata: Record<string, unknown>, config: PoppyConfig | null) {
  if (!config) return metadata
  const { mcp, agent, admin } = config.mcpResources
  return { ...metadata, protected_resources: [...new Set([`https://${config.domain}`, mcp, agent, admin])] }
}
