import { z } from "zod";

export const MANAGED_OPENCODE_CONFIG_CAPABILITY_HEADER = "X-OpenWork-Managed-Opencode-Config";
export const MANAGED_OPENCODE_CONFIG_APPLIED_HEADER = "X-OpenWork-Managed-Opencode-Config-Applied";
export const MANAGED_OPENCODE_CONFIG_RESTORED_HEADER = "X-OpenWork-Managed-Opencode-Config-Restored";

export const MANAGED_OPENCODE_CONFIG_MAX_BYTES = 256 * 1024;
export const MANAGED_OPENCODE_CONFIG_MAX_DEPTH = 32;
export const MANAGED_OPENCODE_CONFIG_MAX_NODES = 20_000;
export const MANAGED_OPENCODE_CONFIG_MAX_PER_ORGANIZATION = 50;
export const MANAGED_OPENCODE_CONFIG_NAME = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

export const MANAGED_OPENCODE_CONFIG_REPLACED_ACTIONS = ["shell", "edit", "external_directory", "websearch", "skill"] as const;

export const MANAGED_OPENCODE_CONFIG_REPLACED_PERMISSIONS = [
  "Commands",
  "File edits",
  "Folders outside the workspace",
  "Web search",
  "Skills on the computer",
] as const;

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const V1_KEYS: Readonly<Record<string, string>> = {
  permission: "permissions",
  provider: "providers",
  plugin: "plugins",
  agent: "agents",
  command: "commands",
};
const RESERVED_PROVIDER = /^(?:openwork|ipr_)/i;
const RESERVED_MCP = /^openwork/i;
const EFFECTS = new Set(["allow", "ask", "deny"]);

export type ManagedOpencodeConfigDocument = Record<string, unknown>;

export type ManagedOpencodeConfigIssue = { path: string; message: string };

export type ManagedOpencodeConfigCheck =
  | { ok: true; config: ManagedOpencodeConfigDocument; canonical: string; sizeBytes: number; summary: ManagedOpencodeConfigSummary }
  | { ok: false; issues: ManagedOpencodeConfigIssue[] };

export const managedOpencodeConfigSummarySchema = z.object({
  keys: z.array(z.string()),
  permissionRules: z.number().int(),
  policyRules: z.number().int(),
  providers: z.array(z.string()),
  plugins: z.number().int(),
  mcpServers: z.array(z.string()),
  runsCode: z.boolean(),
  redirectsModels: z.boolean(),
}).meta({ ref: "ManagedOpencodeConfigSummary" });

export type ManagedOpencodeConfigSummary = z.infer<typeof managedOpencodeConfigSummarySchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (!isRecord(value)) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) sorted[key] = canonicalValue(value[key]);
  return sorted;
}

export function canonicalManagedOpencodeConfig(config: ManagedOpencodeConfigDocument): string {
  return JSON.stringify(canonicalValue(config));
}

function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index++;
    } else bytes += 3;
  }
  return bytes;
}

function walk(value: unknown, path: string, depth: number, state: { nodes: number; issues: ManagedOpencodeConfigIssue[] }): void {
  state.nodes++;
  if (state.nodes > MANAGED_OPENCODE_CONFIG_MAX_NODES || state.issues.length >= 20) return;
  if (depth > MANAGED_OPENCODE_CONFIG_MAX_DEPTH) {
    state.issues.push({ path, message: `Nested more than ${MANAGED_OPENCODE_CONFIG_MAX_DEPTH} levels deep.` });
    return;
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    state.issues.push({ path, message: "Not a finite number." });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => walk(entry, `${path}[${index}]`, depth + 1, state));
    return;
  }
  if (!isRecord(value)) return;
  for (const key of Object.keys(value)) {
    const child = path ? `${path}.${key}` : key;
    if (UNSAFE_KEYS.has(key)) {
      state.issues.push({ path: child, message: "This key name is not allowed." });
      continue;
    }
    walk(value[key], child, depth + 1, state);
  }
}

function summarize(config: ManagedOpencodeConfigDocument): ManagedOpencodeConfigSummary {
  const providers = isRecord(config.providers) ? Object.keys(config.providers).sort() : [];
  const plugins = Array.isArray(config.plugins) ? config.plugins.length : 0;
  const mcp = isRecord(config.mcp) && isRecord(config.mcp.servers) ? Object.keys(config.mcp.servers).sort() : [];
  return {
    keys: Object.keys(config).sort(),
    permissionRules: Array.isArray(config.permissions) ? config.permissions.length : 0,
    policyRules: Array.isArray(config.policies) ? config.policies.length : 0,
    providers,
    plugins,
    mcpServers: mcp,
    runsCode: plugins > 0 || mcp.length > 0,
    redirectsModels: providers.length > 0,
  };
}

export function checkManagedOpencodeConfig(value: unknown): ManagedOpencodeConfigCheck {
  if (!isRecord(value)) return { ok: false, issues: [{ path: "", message: "The file must be a JSON object." }] };
  const state: { nodes: number; issues: ManagedOpencodeConfigIssue[] } = { nodes: 0, issues: [] };
  walk(value, "", 0, state);
  if (state.nodes > MANAGED_OPENCODE_CONFIG_MAX_NODES) {
    return { ok: false, issues: [{ path: "", message: `The file has more than ${MANAGED_OPENCODE_CONFIG_MAX_NODES} values.` }] };
  }
  const issues = state.issues;
  const config: ManagedOpencodeConfigDocument = { ...value };
  delete config.$schema;

  for (const [old, current] of Object.entries(V1_KEYS)) {
    if (Object.hasOwn(config, old)) {
      issues.push({ path: old, message: `"${old}" is the OpenCode v1 name. OpenWork applies managed files with the current format: use "${current}".` });
    }
  }

  if (config.providers !== undefined) {
    if (!isRecord(config.providers)) issues.push({ path: "providers", message: "Must be an object keyed by provider id." });
    else for (const id of Object.keys(config.providers)) {
      if (RESERVED_PROVIDER.test(id)) issues.push({ path: `providers.${id}`, message: "This provider id is reserved for OpenWork's own providers." });
    }
  }

  if (config.mcp !== undefined) {
    if (!isRecord(config.mcp)) issues.push({ path: "mcp", message: "Must be an object." });
    else if (config.mcp.servers !== undefined) {
      if (!isRecord(config.mcp.servers)) issues.push({ path: "mcp.servers", message: "Must be an object keyed by server name." });
      else for (const name of Object.keys(config.mcp.servers)) {
        if (RESERVED_MCP.test(name)) issues.push({ path: `mcp.servers.${name}`, message: "This server name is reserved for OpenWork's own connections." });
      }
    }
  }

  if (config.permissions !== undefined) {
    if (!Array.isArray(config.permissions)) issues.push({ path: "permissions", message: "Must be a list of { action, resource, effect } rules." });
    else config.permissions.forEach((rule, index) => {
      const valid = isRecord(rule)
        && typeof rule.action === "string" && rule.action.length > 0
        && typeof rule.resource === "string" && rule.resource.length > 0
        && typeof rule.effect === "string" && EFFECTS.has(rule.effect);
      if (!valid) issues.push({ path: `permissions[${index}]`, message: "Each rule needs an action, a resource and an effect of allow, ask or deny." });
    });
  }

  if (config.plugins !== undefined && !Array.isArray(config.plugins)) issues.push({ path: "plugins", message: "Must be a list." });
  if (config.policies !== undefined && !Array.isArray(config.policies)) issues.push({ path: "policies", message: "Must be a list." });
  if (config.skills !== undefined && !(Array.isArray(config.skills) && config.skills.every((entry) => typeof entry === "string"))) {
    issues.push({ path: "skills", message: "Must be a list of folders." });
  }

  const canonical = canonicalManagedOpencodeConfig(config);
  const sizeBytes = utf8Bytes(canonical);
  if (sizeBytes > MANAGED_OPENCODE_CONFIG_MAX_BYTES) {
    issues.push({ path: "", message: `The file is ${sizeBytes} bytes. The limit is ${MANAGED_OPENCODE_CONFIG_MAX_BYTES}.` });
  }
  if (issues.length > 0) return { ok: false, issues: issues.slice(0, 20) };
  return { ok: true, config, canonical, sizeBytes, summary: summarize(config) };
}

export const managedOpencodeConfigNameSchema = z.string().regex(MANAGED_OPENCODE_CONFIG_NAME, "Use lowercase letters, digits and hyphens, up to 48 characters.");

export const managedOpencodeConfigRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  hash: z.string(),
  sizeBytes: z.number().int(),
  version: z.number().int(),
  summary: managedOpencodeConfigSummarySchema,
  updatedAt: z.string().datetime(),
  updatedBy: z.string().nullable(),
  assignments: z.number().int(),
}).meta({ ref: "ManagedOpencodeConfig" });

export type ManagedOpencodeConfigRecord = z.infer<typeof managedOpencodeConfigRecordSchema>;

export const managedOpencodeConfigAssignmentSchema = z.object({
  scope: z.enum(["everyone", "team", "member"]),
  teamId: z.string().nullable(),
  memberId: z.string().nullable(),
  label: z.string(),
  config: z.string(),
  assignedAt: z.string().datetime(),
  locked: z.boolean(),
}).meta({ ref: "ManagedOpencodeConfigAssignment" });

export type ManagedOpencodeConfigAssignment = z.infer<typeof managedOpencodeConfigAssignmentSchema>;

export const MANAGED_OPENCODE_CONFIG_MEMBER_STATES = ["applied", "delivered", "outdated", "waiting"] as const;

export const managedOpencodeConfigMemberStatusSchema = z.object({
  memberId: z.string(),
  name: z.string(),
  email: z.string(),
  config: z.string(),
  via: z.string(),
  state: z.enum(MANAGED_OPENCODE_CONFIG_MEMBER_STATES),
  version: z.number().int(),
  deliveredVersion: z.number().int().nullable(),
  deliveredAt: z.string().datetime().nullable(),
  appliedAt: z.string().datetime().nullable(),
  locked: z.boolean(),
  changedLocallyAt: z.string().datetime().nullable(),
  localChanges: z.number().int(),
}).meta({ ref: "ManagedOpencodeConfigMemberStatus" });

export type ManagedOpencodeConfigMemberStatus = z.infer<typeof managedOpencodeConfigMemberStatusSchema>;

