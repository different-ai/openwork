export type ManagementAccess = Readonly<{
  resource: "providers" | "connections" | "plugins" | "skills" | "commands" | "mcp" | "configuration" | "imports"
    | "environment" | "permissions" | "tokens" | "engine-other";
  access: "read" | "change";
}>;

type Resource = ManagementAccess["resource"];

function serverResource(path: string): Resource | undefined {
  if (/^\/env(?:\/|$)/.test(path)) return "environment";
  if (/^\/tokens(?:\/|$)/.test(path)) return "tokens";
  if (/^\/(?:cloud-provider-sync|runtime-config\/providers|claude-code\/sign-in)(?:\/|$)/.test(path)) return "providers";
  if (/^\/experimental\/(?:connect\/skills|mcp-skills)(?:\/|$)/.test(path)) return "skills";
  if (path === "/experimental/connect/state" || /^\/experimental\/engine-v2-preview(?:\/|$)/.test(path)) return "configuration";
  if (!path.startsWith("/workspace/:id/")) return;
  const relative = path.slice("/workspace/:id/".length);
  if (relative === "runtime-config/disabled-providers" || relative === "default-model") return "providers";
  switch (relative.split("/")[0]) {
    case "skills": return "skills";
    case "commands": return "commands";
    case "plugins":
    case "cloud-plugins": return "plugins";
    case "mcp": return "mcp";
    case "permissions":
    case "sandbox-settings":
    case "authorized-folders": return "permissions";
    case "opencode-import":
    case "claude-import": return "imports";
    case "config":
    case "opencode-config":
    case "runtime-config":
    case "desktop-cloud-sync":
    case "export": return "configuration";
    default: return relative === "engine/reload" ? "configuration" : undefined;
  }
}

function engineResource(path: string, read: boolean): Resource | undefined {
  switch (path.split("/")[1]) {
    case "integration": return "connections";
    case "auth":
    case "provider":
    case "model": return "providers";
    case "config": return "configuration";
    case "mcp": return "mcp";
    case "plugin": return "plugins";
    case "skill": return "skills";
    case "command": return "commands";
    case "session": return;
    default:
      if (/^\/global\/config(?:\/|$)/.test(path)) return "configuration";
      return read ? undefined : "engine-other";
  }
}

export function managementAccess(method: string, template: string, engine?: string): ManagementAccess | undefined {
  if (engine === undefined && template === "/mcp/oauth/callback") return { resource: "mcp", access: "change" };
  if (engine && /^\/(?:mcp|provider|integration)\/.*\/callback$/i.test(engine)) {
    return { resource: engineResource(engine, false) ?? "engine-other", access: "change" };
  }
  const read = method === "GET" || method === "HEAD"
    || (engine === undefined && (template === "/experimental/connect/skills/read" || template === "/experimental/mcp-skills/read"));
  const resource = engine === undefined ? serverResource(template) : engineResource(engine, read);
  if (resource) return { resource, access: read ? "read" : "change" };
}
