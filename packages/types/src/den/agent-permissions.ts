import { z } from "zod";

/**
 * Agent permissions: what agents may do on members' computers. An
 * organization's admins set them for everyone and override them per team in
 * Den; each member's desktop app applies engine permissions on OpenCode v2,
 * refuses legacy v1 execution under restrictive external-folder rules,
 * applies website permissions in its built-in browser, and enforces computer
 * use permissions (using apps, moving files and copying between them, app
 * scripting) at the desktop host on both engines.
 *
 * A permission is one family of agent actions (commands, file edits, folders
 * outside the workspace, computer use, files and the clipboard between apps,
 * app scripting, websites, web search,
 * local skills, local MCP servers, skills from MCP servers) with
 *
 *   - a decision: Allow, Ask first or Block (a picklist), or on/off for the
 *     families that cannot ask (a switch);
 *   - for commands and websites, optional "Always allowed" and "Always
 *     blocked" lists of patterns.
 *
 * Local skills and local MCP servers are whole switches for what is on the
 * member's computer; the organization's own skills and connections in
 * OpenWork Cloud, and the servers OpenWork registers for them, are not
 * covered.
 *
 * A member's permissions resolve to OpenCode permission rules
 * `{ action, resource, effect }`, checked in order with the last matching
 * rule deciding, exactly as OpenCode does. Blocked patterns come last, so a
 * block always wins.
 *
 * To add a permission: add a definition below and enforce it wherever that
 * action can happen. Only engine actions belong in agent-permission-engine.ts;
 * browser_upload, file_send, host_execution, sandbox_opt_out, mcp_skill and the five private_value
 * actions are enforced by the OpenWork host and must never enter the engine grammar.
 *
 * host_execution is the sandbox-only switch: blocking it means the agent's
 * commands and files run in the local sandbox, and everything else that runs
 * on the member's computer (apps, the built-in browser, local MCP servers) is
 * refused by the host. A member's own setting can only be stricter.
 */

export const AGENT_PERMISSION_DECISIONS = ["allow", "ask", "deny"] as const;
export type AgentPermissionDecision = (typeof AGENT_PERMISSION_DECISIONS)[number];

/** OpenCode permission actions, plus local MCP, computer use (with its files and clipboard) and app scripting enforced by OpenWork. */
export const AGENT_PERMISSION_ACTIONS = ["shell", "edit", "webfetch", "websearch", "skill", "mcp", "mcp_skill", "external_directory", "computer", "computer_files", "computer_clipboard", "script", "browser_upload", "file_send", "host_execution", "sandbox_opt_out", "private_value_fill", "private_value_command", "private_value_paste", "private_value_terminal", "private_value_run"] as const;

export const AGENT_HARNESS_PERMISSION_KEYS = ["externalFolders", "computerUse", "computerFiles", "computerClipboard", "appScripting", "hostExecution", "sandboxOptOut"] as const;
export const AGENT_HARNESS_PERMISSION_ACTIONS = ["external_directory", "computer", "computer_files", "computer_clipboard", "script", "host_execution", "sandbox_opt_out"] as const;

/** Desktops that enforce host_execution say so; Den keeps it from the ones that do not. */
export const AGENT_SANDBOX_ONLY_CAPABILITY_HEADER = "X-OpenWork-Sandbox-Only";
/**
 * Desktops that know both sandbox modes (Use and Force) say so. Without it Den
 * keeps sandbox_opt_out from the desktop: published desktops reject an action
 * they do not know, and the ones that sent only the sandbox-only header already
 * offer the sandbox next to the usual tools whenever its rollout is on.
 */
export const AGENT_SANDBOX_MODES_CAPABILITY_HEADER = "X-OpenWork-Sandbox-Modes";
/**
 * Desktops that read skills from MCP servers say so; Den keeps mcp_skill from
 * the ones that do not. They load no such skills, so nothing is loosened.
 */
export const AGENT_MCP_SKILLS_CAPABILITY_HEADER = "X-OpenWork-Mcp-Skill-Permissions";
/** Desktops that enforce the private-value permissions say so; Den keeps their rules from the ones that do not. */
export const AGENT_PRIVATE_VALUES_CAPABILITY_HEADER = "X-OpenWork-Private-Value-Permissions";
export const PRIVATE_INPUT_ONLY_HEADER = "X-OpenWork-Private-Input-Only";
export const AGENT_PRIVATE_VALUE_PERMISSION_KEYS = ["privateValueFills", "privateValueCommands", "privateValuePaste", "privateValueTerminal", "privateValueRuns"] as const;
export const AGENT_PRIVATE_VALUE_PERMISSION_ACTIONS = ["private_value_fill", "private_value_command", "private_value_paste", "private_value_terminal", "private_value_run"] as const;
/** What blocking computer use blocks too: everything else the agent does in apps. */
export const AGENT_COMPUTER_USE_DEPENDENT_ACTIONS = ["computer_files", "computer_clipboard", "script"] as const;
export type AgentPermissionAction = (typeof AGENT_PERMISSION_ACTIONS)[number];

export type AgentPermissionPatternKind = "command" | "website";

export type AgentPermissionSection = "commands" | "files" | "computer" | "web" | "privateValues" | "extensions";

export const agentPermissionSections: readonly { id: AgentPermissionSection; label: string }[] = [
  { id: "commands", label: "Commands" },
  { id: "files", label: "Files" },
  { id: "computer", label: "Computer use" },
  { id: "web", label: "Web" },
  { id: "privateValues", label: "Private values" },
  { id: "extensions", label: "Skills and MCP servers" },
];

type AgentPermissionDefinitionEntry = {
  key: string;
  section: AgentPermissionSection;
  label: string;
  description: string;
  action: AgentPermissionAction;
  control: "choice" | "toggle";
  decisions?: readonly AgentPermissionDecision[];
  toggleMeans?: "allows" | "requires";
  patterns: AgentPermissionPatternKind | null;
  patternNoun: string | null;
};

export const agentPermissionDefinitions = [
  {
    key: "commands",
    section: "commands",
    label: "Run commands",
    description: "Commands the agent runs in a terminal on the member's computer.",
    action: "shell",
    control: "choice",
    patterns: "command",
    patternNoun: "command",
  },
  {
    key: "sandboxOptOut",
    section: "commands",
    label: "Use OpenWork Sandbox",
    description: "Members' agents get a separate, safe space on their computer for risky work. Their usual tools keep working.",
    action: "sandbox_opt_out",
    control: "toggle",
    toggleMeans: "requires",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "hostExecution",
    section: "commands",
    label: "Force OpenWork Sandbox",
    description: "Everything members' agents run stays inside the sandbox. It can only reach the project and authorized folders.",
    action: "host_execution",
    control: "toggle",
    toggleMeans: "requires",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "fileEdits",
    section: "files",
    label: "Edit files",
    description: "Creating, changing and deleting files in the member's workspace. Blocking it also blocks running commands, since any command can change files.",
    action: "edit",
    control: "choice",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "externalFolders",
    section: "files",
    label: "Use folders outside the workspace",
    description: "Reading and changing files in folders outside the member's workspace. Ask first asks the member each time.",
    action: "external_directory",
    control: "choice",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "computerUse",
    section: "computer",
    label: "Use apps on the computer",
    description: "Seeing and controlling apps and remote computers through computer use. Ask first asks the member before the agent takes control in each chat. Blocking it also blocks moving files, copying between apps and app scripting.",
    action: "computer",
    control: "choice",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "computerFiles",
    section: "computer",
    label: "Move files between apps and folders",
    description: "Files the agent hands to an app (opening a file in it, or choosing files in its Open panel) and files it saves or exports from an app. Allow never asks. Ask first shows the member each file before it moves.",
    action: "computer_files",
    control: "choice",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "computerClipboard",
    section: "computer",
    label: "Copy and paste between apps",
    description: "The agent's own clipboard for computer use: copying or cutting in one app and pasting into another. The member's clipboard is never pasted.",
    action: "computer_clipboard",
    control: "toggle",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "appScripting",
    section: "computer",
    label: "Script Mac apps",
    description: "AppleScript, JavaScript for Automation and Blender scripts the agent runs in the member's Mac apps. Ask first shows the member every script, with no standing approval.",
    action: "script",
    control: "choice",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "websites",
    section: "web",
    label: "Open websites",
    description: "Pages the agent fetches, and pages the desktop app's built-in browser opens.",
    action: "webfetch",
    control: "choice",
    patterns: "website",
    patternNoun: "website",
  },
  {
    key: "browserUploads",
    section: "web",
    label: "Upload files to websites",
    description: "Files the agent uploads through the built-in browser. Member decides asks unless the member remembered approval. Ask first requires approval for every upload, even when the member previously allowed that website.",
    action: "browser_upload",
    control: "choice",
    patterns: "website",
    patternNoun: "website",
  },
  {
    key: "privateValueFills",
    section: "privateValues",
    label: "Fill private values on websites",
    description: "Passwords, codes and other values the agent puts into a website without seeing them. The member approves every fill on a card. Ask first also stops a member from choosing Always. Always allow lists the websites left to the member when the rest are blocked.",
    action: "private_value_fill",
    control: "choice",
    decisions: ["ask", "deny"],
    patterns: "website",
    patternNoun: "website",
  },
  {
    key: "privateValueCommands",
    section: "privateValues",
    label: "Get private values from commands",
    description: "Commands OpenWork runs on the member's computer to get a private value, such as a password manager's own command. The agent never sees what a command prints.",
    action: "private_value_command",
    control: "choice",
    decisions: ["allow", "deny"],
    patterns: "command",
    patternNoun: "command",
  },
  {
    key: "privateValuePaste",
    section: "privateValues",
    label: "Paste private values in the chat",
    description: "The member pastes a value into OpenWork's own card and it goes straight to the website, program or request that needs it. The agent never sees it.",
    action: "private_value_paste",
    control: "toggle",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "privateValueTerminal",
    section: "privateValues",
    label: "Let the agent run its private-value programs in its own terminal",
    description: "Older desktops keep source programs out of the terminal by default. New desktops use command permissions instead. Replace an explicit block with command rules before upgrading.",
    action: "private_value_terminal",
    control: "toggle",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "privateValueRuns",
    section: "privateValues",
    label: "Give private values to programs",
    description: "Programs the agent runs with a private value in their environment or in a file only they read, such as a deploy script that needs a token. The member approves each run on a card, or chooses Always there for one chat, and the agent sees what the program prints with every value hidden.",
    action: "private_value_run",
    control: "choice",
    decisions: ["allow", "deny"],
    patterns: "command",
    patternNoun: "command",
  },
  {
    key: "fileSends",
    section: "files",
    label: "Send files to connected accounts",
    description: "Files the agent uploads to Google Drive, saves back to Drive, OneDrive or SharePoint, or attaches to Gmail and Outlook drafts. Member decides asks unless the member remembered approval. Ask first requires approval for every file, even when the member previously allowed it.",
    action: "file_send",
    control: "choice",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "webSearch",
    section: "web",
    label: "Search the web",
    description: "Web searches the agent runs.",
    action: "websearch",
    control: "toggle",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "localSkills",
    section: "extensions",
    label: "Use local skills",
    description: "Skills installed on the member's computer. The organization's skills in OpenWork Cloud are not affected.",
    action: "skill",
    control: "toggle",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "localMcpServers",
    section: "extensions",
    label: "Use local MCP servers",
    description: "MCP servers added on the member's computer. The organization's connections in OpenWork Cloud are not affected.",
    action: "mcp",
    control: "toggle",
    patterns: null,
    patternNoun: null,
  },
  {
    key: "mcpServerSkills",
    section: "extensions",
    label: "Use skills from MCP servers",
    description: "Skills that MCP servers added on the member's computer offer the agent. The organization's skills in OpenWork Cloud are not affected.",
    action: "mcp_skill",
    control: "toggle",
    patterns: null,
    patternNoun: null,
  },
] as const satisfies readonly AgentPermissionDefinitionEntry[];

export type AgentPermissionKey = (typeof agentPermissionDefinitions)[number]["key"];
export type AgentPermissionDefinition = AgentPermissionDefinitionEntry & { key: AgentPermissionKey };

export const agentPermissionKeys: readonly AgentPermissionKey[] = agentPermissionDefinitions.map((definition) => definition.key);

export function agentPermissionDefinition(key: AgentPermissionKey): AgentPermissionDefinition {
  const definition = agentPermissionDefinitions.find((entry) => entry.key === key);
  if (!definition) throw new Error(`Unknown agent permission: ${key}`);
  return definition;
}

export const agentPermissionDecisionLabels: Record<AgentPermissionDecision, string> = {
  allow: "Allow",
  ask: "Ask first",
  deny: "Block",
};

/** The decision each control offers: a toggle cannot ask, and a choice may offer fewer than all three. */
export function agentPermissionDecisionsFor(definition: Pick<AgentPermissionDefinition, "control" | "decisions">): readonly AgentPermissionDecision[] {
  return definition.control === "toggle" ? ["allow", "deny"] : definition.decisions ?? AGENT_PERMISSION_DECISIONS;
}

/** Existing permissions allow by default: the member's own settings apply. */
export const AGENT_PERMISSION_DEFAULT_DECISION: AgentPermissionDecision = "allow";

/**
 * Permissions the member decides when the administrator sets nothing: the
 * app asks, and the member may remember their answer. An explicit Allow is
 * authority to skip that prompt; an explicit Ask first asks every time.
 * Private-value fills offer no Allow: nothing skips their card, and an
 * allowed website is one left to the member.
 */
export const AGENT_PERMISSION_MEMBER_DECIDES_KEYS = ["browserUploads", "fileSends", "privateValueFills"] as const satisfies readonly AgentPermissionKey[];
export const AGENT_PERMISSION_MEMBER_DECIDES_ACTIONS = ["browser_upload", "file_send", "private_value_fill"] as const satisfies readonly AgentPermissionAction[];

export function agentPermissionMemberDecides(key: string): boolean {
  return AGENT_PERMISSION_MEMBER_DECIDES_KEYS.some((entry) => entry === key);
}

function actionMemberDecides(action: AgentPermissionAction): boolean {
  return AGENT_PERMISSION_MEMBER_DECIDES_ACTIONS.some((entry) => entry === action);
}

/**
 * Member-decided permissions ask by default, without asserting an administrator's authority.
 * Password managers in the agent's own terminal are blocked until an administrator allows them.
 */
export function agentPermissionDefaultDecision(key: AgentPermissionKey): AgentPermissionDecision {
  if (key === "privateValueTerminal") return "deny";
  return agentPermissionMemberDecides(key) ? "ask" : AGENT_PERMISSION_DEFAULT_DECISION;
}

export const AGENT_PERMISSION_LIST_MAX = 100;
const PATTERN_MAX_LENGTH: Record<AgentPermissionPatternKind, number> = { command: 300, website: 300 };

export const agentPermissionPatternPlaceholders: Record<AgentPermissionPatternKind, string> = {
  command: "npm test *",
  website: "docs.example.com",
};

type WebsitePattern =
  | { kind: "any" }
  | { kind: "site"; scheme: "http" | "https" | null; host: string; subdomains: boolean; port: string | null; path: string };

function websiteScheme(value: string | undefined): "http" | "https" | null | undefined {
  if (value === undefined) return null;
  const scheme = value.toLowerCase();
  return scheme === "http" || scheme === "https" ? scheme : undefined;
}

function withoutTrailingDot(host: string): string {
  return host.endsWith(".") ? host.slice(0, -1) : host;
}

function parseWebsitePattern(input: string): WebsitePattern | null {
  const value = input.trim();
  if (value === "*") return { kind: "any" };
  if (!value || /[\s?#@\\]/.test(value)) return null;
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(value);
  const scheme = websiteScheme(schemeMatch?.[1]);
  if (scheme === undefined) return null;
  const rest = schemeMatch ? value.slice(schemeMatch[0].length) : value;
  const slash = rest.indexOf("/");
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  let path = slash === -1 ? "" : rest.slice(slash);
  if (path.endsWith("/*")) path = path.slice(0, -2);
  while (path.endsWith("/")) path = path.slice(0, -1);
  if (path.includes("*")) return null;
  const subdomains = authority.startsWith("*.");
  const hostAndPort = subdomains ? authority.slice(2) : authority;
  if (!hostAndPort || hostAndPort.includes("*")) return null;
  let parsed: URL;
  try {
    parsed = new URL(`http://${hostAndPort}`);
  } catch {
    return null;
  }
  if (parsed.pathname !== "/" || parsed.username || parsed.password) return null;
  const portNumber = /:(\d{1,5})$/.exec(hostAndPort)?.[1];
  const explicitPort = portNumber === undefined ? null : String(Number(portNumber));
  if (explicitPort !== null && Number(explicitPort) > 65535) return null;
  return {
    kind: "site",
    scheme,
    host: withoutTrailingDot(parsed.hostname),
    subdomains,
    port: explicitPort,
    path,
  };
}

function formatWebsitePattern(pattern: WebsitePattern): string {
  if (pattern.kind === "any") return "*";
  return `${pattern.scheme ? `${pattern.scheme}://` : ""}${pattern.subdomains ? "*." : ""}${pattern.host}${pattern.port ? `:${pattern.port}` : ""}${pattern.path}`;
}

/** The pattern in its stored form, or null when it is not a valid pattern of that kind. */
export function normalizeAgentPermissionPattern(kind: AgentPermissionPatternKind, input: string): string | null {
  const value = input.trim();
  if (!value || value.length > PATTERN_MAX_LENGTH[kind] || /[\r\n]/.test(value)) return null;
  if (kind === "website") {
    const website = parseWebsitePattern(value);
    return website ? formatWebsitePattern(website) : null;
  }
  return value;
}

export const agentPermissionPatternErrors: Record<AgentPermissionPatternKind, string> = {
  command: "Enter a command, using * for any text.",
  website: "Enter a site like docs.example.com, *.example.com or example.com/docs.",
};

/**
 * OpenCode's Wildcard.match: `*` matches any text and `?` one character,
 * case-sensitively, with `\` read as `/`; a pattern ending in ` *` also
 * matches the command alone (`git *` matches `git`). Implemented without a
 * regular expression so a long command cannot backtrack catastrophically.
 */
export function wildcardMatch(value: string, pattern: string): boolean {
  const text = value.replaceAll("\\", "/");
  const glob = pattern.replaceAll("\\", "/");
  if (glob.endsWith(" *") && globMatches(glob.slice(0, -2), text)) return true;
  return globMatches(glob, text);
}

function globMatches(pattern: string, value: string): boolean {
  let patternIndex = 0;
  let valueIndex = 0;
  let star = -1;
  let retry = 0;
  while (valueIndex < value.length) {
    const token = pattern[patternIndex];
    if (token === "?" || (token !== undefined && token !== "*" && token === value[valueIndex])) {
      patternIndex++;
      valueIndex++;
    } else if (token === "*") {
      star = patternIndex++;
      retry = valueIndex;
    } else if (star >= 0) {
      patternIndex = star + 1;
      valueIndex = ++retry;
    } else {
      return false;
    }
  }
  while (pattern[patternIndex] === "*") patternIndex++;
  return patternIndex === pattern.length;
}

function canonicalWebsitePath(path: string): string {
  const decoded = path
    .replace(/%([0-9a-f]{2})/gi, (encoded, hex: string) => {
      const char = String.fromCharCode(Number.parseInt(hex, 16));
      if (char === "/" || char === "\\") return "/";
      return /^[A-Za-z0-9._~-]$/.test(char) ? char : encoded.toUpperCase();
    })
    .replace(/\/{2,}/g, "/");
  try {
    return new URL(decoded, "http://host").pathname;
  } catch {
    return decoded;
  }
}

/**
 * Whether a website pattern covers a URL: the host (and its subdomains for
 * `*.host`), the port and scheme when the pattern names them, and the path
 * as a prefix, both paths compared in canonical form. Only http and https URLs
 * are websites; `*` covers every URL.
 */
export function websitePatternMatches(url: string, pattern: string): boolean {
  const website = parseWebsitePattern(pattern);
  if (!website) return false;
  if (website.kind === "any") return true;
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") return false;
  if (website.scheme && target.protocol !== `${website.scheme}:`) return false;
  const host = withoutTrailingDot(target.hostname.toLowerCase());
  if (website.subdomains ? !host.endsWith(`.${website.host}`) : host !== website.host) return false;
  if (website.port && (target.port || (target.protocol === "https:" ? "443" : "80")) !== website.port) return false;
  if (!website.path) return true;
  const prefix = canonicalWebsitePath(website.path).replace(/\/+$/, "");
  const path = canonicalWebsitePath(target.pathname);
  return !prefix || path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * OpenCode resources for a website pattern, for engines that match URLs with
 * plain wildcards. `allow` resources cover at least every URL the pattern
 * does and `deny` resources at most, so the engine never blocks a URL the
 * pattern allows; OpenWork's policies plugin then decides with the exact
 * pattern.
 */
export function websitePatternEngineResources(pattern: string, effect: AgentPermissionDecision): string[] {
  const website = parseWebsitePattern(pattern);
  if (!website) return [];
  if (website.kind === "any") return ["*"];
  const host = `${website.subdomains ? "*." : ""}${website.host}`;
  const ports = website.port ? [`:${website.port}`] : effect === "deny" ? [""] : ["", ":*"];
  return (website.scheme ? [website.scheme] : ["https", "http"]).flatMap((scheme) => {
    const defaultPort = website.port === (scheme === "https" ? "443" : "80");
    return (effect !== "deny" && defaultPort ? [...ports, ""] : ports).flatMap((port) => {
      const site = `${scheme}://${host}${port}${website.path}`;
      return effect === "deny" ? [site, `${site}/*`] : [`${site}*`];
    });
  });
}

export const agentPermissionSettingSchema = z
  .object({
    decision: z.enum(AGENT_PERMISSION_DECISIONS).optional(),
    allow: z.array(z.string().max(500)).max(AGENT_PERMISSION_LIST_MAX).optional(),
    block: z.array(z.string().max(500)).max(AGENT_PERMISSION_LIST_MAX).optional(),
  })
  .strict()
  .meta({ ref: "AgentPermissionSetting" });

export type AgentPermissionSetting = {
  decision?: AgentPermissionDecision;
  allow?: string[];
  block?: string[];
};

const settingsShape = Object.fromEntries(
  agentPermissionKeys.map((key) => [key, agentPermissionSettingSchema.optional()]),
) as { [key in AgentPermissionKey]: z.ZodOptional<typeof agentPermissionSettingSchema> };

/** Unset settings inherit for a team, otherwise use the permission's default. */
export const agentPermissionSettingsSchema = z
  .object(settingsShape)
  .strict()
  .superRefine((settings, context) => {
    for (const definition of agentPermissionDefinitions) {
      const setting = settings[definition.key];
      if (!setting) continue;
      if (setting.decision && !agentPermissionDecisionsFor(definition).includes(setting.decision)) {
        const offered = agentPermissionDecisionsFor(definition).map((decision) => agentPermissionDecisionLabels[decision]).join(" or ");
        context.addIssue({ code: "custom", path: [definition.key, "decision"], message: definition.control === "toggle" ? `${definition.label} is either allowed or blocked.` : `${definition.label} is set to ${offered}.` });
      }
      for (const list of ["allow", "block"] as const) {
        const patterns = setting[list] ?? [];
        if (patterns.length > 0 && definition.patterns === null) {
          context.addIssue({ code: "custom", path: [definition.key, list], message: `${definition.label} has no ${list === "allow" ? "allowed" : "blocked"} list.` });
          continue;
        }
        patterns.forEach((pattern, index) => {
          if (definition.patterns && normalizeAgentPermissionPattern(definition.patterns, pattern) === null) {
            context.addIssue({ code: "custom", path: [definition.key, list, index], message: agentPermissionPatternErrors[definition.patterns] });
          }
        });
      }
    }
  })
  .meta({ ref: "AgentPermissionSettings" });

export type AgentPermissionSettings = Partial<Record<AgentPermissionKey, AgentPermissionSetting>>;

/** Settings exposed while the harness permission feature is off, without changing stored settings. */
export function withoutAgentHarnessPermissions(settings: AgentPermissionSettings): AgentPermissionSettings {
  const visible = { ...settings };
  for (const key of AGENT_HARNESS_PERMISSION_KEYS) delete visible[key];
  return visible;
}

/** Hide only browser upload settings while their independent rollout is off. */
export function withoutBrowserUploadPermissions(settings: AgentPermissionSettings): AgentPermissionSettings {
  const visible = { ...settings };
  delete visible.browserUploads;
  return visible;
}

/** Hide only connected-account file settings while their independent rollout is off. */
export function withoutFileSendPermissions(settings: AgentPermissionSettings): AgentPermissionSettings {
  const visible = { ...settings };
  delete visible.fileSends;
  return visible;
}

/** Hide the private-value settings from editors that do not know them, or while their rollout is off. */
export function withoutPrivateValuePermissions(settings: AgentPermissionSettings): AgentPermissionSettings {
  const visible = { ...settings };
  for (const key of AGENT_PRIVATE_VALUE_PERMISSION_KEYS) delete visible[key];
  return visible;
}

/** Hide the sandbox-only setting from editors that do not know it, or while its rollout is off. */
export function withoutHostExecutionPermissions(settings: AgentPermissionSettings): AgentPermissionSettings {
  const visible = { ...settings };
  delete visible.hostExecution;
  return visible;
}

/** Hide the Use requirement from editors that do not know it. */
export function withoutSandboxOptOutPermissions(settings: AgentPermissionSettings): AgentPermissionSettings {
  const visible = { ...settings };
  delete visible.sandboxOptOut;
  return visible;
}

/** Hide the MCP server skills setting from editors that do not know it. */
export function withoutMcpSkillPermissions(settings: AgentPermissionSettings): AgentPermissionSettings {
  const visible = { ...settings };
  delete visible.mcpServerSkills;
  return visible;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAgentPermissionDecision(value: unknown): value is AgentPermissionDecision {
  return AGENT_PERMISSION_DECISIONS.some((decision) => decision === value);
}

function normalizePatternList(kind: AgentPermissionPatternKind | null, value: unknown): string[] {
  if (kind === null || !Array.isArray(value)) return [];
  const patterns = value.flatMap((entry) => {
    const pattern = typeof entry === "string" ? normalizeAgentPermissionPattern(kind, entry) : null;
    return pattern === null ? [] : [pattern];
  });
  return [...new Set(patterns)].slice(0, AGENT_PERMISSION_LIST_MAX);
}

/**
 * One permission's setting in stored form, or null when it sets nothing.
 * Settings saved before a permission lost its lists or its Ask first never
 * read as looser: a switch saved as Ask first blocks, and so does one that
 * blocked any names, since the switch can only block everything. Lists it no
 * longer has are then dropped.
 */
export function normalizeAgentPermissionSetting(definition: AgentPermissionDefinition, value: unknown): AgentPermissionSetting | null {
  if (!isRecord(value)) return null;
  const blockedNames = definition.patterns === null && Array.isArray(value.block) && value.block.length > 0;
  const stored = definition.control === "toggle" && (value.decision === "ask" || blockedNames) ? "deny" : value.decision;
  const decision = isAgentPermissionDecision(stored) && agentPermissionDecisionsFor(definition).includes(stored)
    ? stored
    : undefined;
  const allow = normalizePatternList(definition.patterns, value.allow);
  const block = normalizePatternList(definition.patterns, value.block);
  if (!decision && allow.length === 0 && block.length === 0) return null;
  return {
    ...(decision ? { decision } : {}),
    ...(allow.length > 0 ? { allow } : {}),
    ...(block.length > 0 ? { block } : {}),
  };
}

/** Settings in stored form: valid patterns only, trimmed and deduplicated, and nothing empty. */
export function normalizeAgentPermissionSettings(value: unknown): AgentPermissionSettings {
  const raw = isRecord(value) ? value : {};
  const settings: AgentPermissionSettings = {};
  for (const definition of agentPermissionDefinitions) {
    const setting = normalizeAgentPermissionSetting(definition, raw[definition.key]);
    if (setting) settings[definition.key] = setting;
  }
  return settings;
}

/** One delivered rule, checked strictly where it is enforced (Den sends them in `DenDesktopConfig.agentPermissions`). */
export const agentPermissionRuleSchema = z.object({
  action: z.enum(AGENT_PERMISSION_ACTIONS),
  resource: z.string().min(1).max(500),
  effect: z.enum(AGENT_PERMISSION_DECISIONS),
  source: z.string().min(1).max(255),
});

export type AgentPermissionRule = z.infer<typeof agentPermissionRuleSchema>;

/** Rules delivered while the harness permission feature is off. */
export function withoutAgentHarnessRules(rules: readonly AgentPermissionRule[]): AgentPermissionRule[] {
  return rules.filter((rule) => !AGENT_HARNESS_PERMISSION_ACTIONS.some((action) => action === rule.action));
}

/** Browser-only upload rules must not reach clients while the rollout is off. */
export function withoutBrowserUploadRules(rules: readonly AgentPermissionRule[]): AgentPermissionRule[] {
  return rules.filter((rule) => rule.action !== "browser_upload");
}

/** Host-only file-send rules must not reach clients while the rollout is off, or clients that cannot read them. */
export function withoutFileSendRules(rules: readonly AgentPermissionRule[]): AgentPermissionRule[] {
  return rules.filter((rule) => rule.action !== "file_send");
}

/** Private-value rules must not reach clients that cannot read them, or any client while the rollout is off. */
export function withoutPrivateValueRules(rules: readonly AgentPermissionRule[]): AgentPermissionRule[] {
  return rules.filter((rule) => !AGENT_PRIVATE_VALUE_PERMISSION_ACTIONS.some((action) => action === rule.action));
}

/** host_execution rules must not reach clients that cannot read them. */
export function withoutHostExecutionRules(rules: readonly AgentPermissionRule[]): AgentPermissionRule[] {
  return rules.filter((rule) => rule.action !== "host_execution");
}

/** sandbox_opt_out rules must not reach clients that cannot read them. */
export function withoutSandboxOptOutRules(rules: readonly AgentPermissionRule[]): AgentPermissionRule[] {
  return rules.filter((rule) => rule.action !== "sandbox_opt_out");
}

/** mcp_skill rules must not reach clients that cannot read them. */
export function withoutMcpSkillRules(rules: readonly AgentPermissionRule[]): AgentPermissionRule[] {
  return rules.filter((rule) => rule.action !== "mcp_skill");
}

/**
 * What the organization requires of the OpenWork Sandbox for this member.
 * Force (host_execution blocked) implies Use. A member's own setting can only
 * be stricter.
 */
export function resolveSandboxRequirement(rules: readonly AgentPermissionRule[] | undefined): {
  use: boolean;
  force: boolean;
  useSource: string | null;
  forceSource: string | null;
} {
  const forceRule = matchingAgentPermissionRule(rules, "host_execution", "*");
  const useRule = matchingAgentPermissionRule(rules, "sandbox_opt_out", "*");
  const force = forceRule !== null && forceRule.effect !== "allow";
  const ownUse = useRule !== null && useRule.effect !== "allow";
  return {
    use: force || ownUse,
    force,
    useSource: ownUse ? useRule.source : force ? forceRule.source : null,
    forceSource: force ? forceRule.source : null,
  };
}

/** Whether the organization requires sandbox-only for this member. */
export function agentPermissionRulesRequireSandbox(rules: readonly AgentPermissionRule[] | undefined): boolean {
  return matchingAgentPermissionRule(rules, "host_execution", "*")?.effect === "deny";
}

export const AGENT_SANDBOX_ONLY_UPDATE_REQUIRED_SOURCE = "Sandbox-only policy requires an updated OpenWork app";

const SANDBOX_ONLY_LEGACY_BLOCKED_ACTIONS = ["shell", "edit", "external_directory", "computer", "computer_files", "computer_clipboard", "script", "mcp", "webfetch"] as const satisfies readonly AgentPermissionAction[];

/**
 * The rules one desktop receives. Each capability is a request header the
 * desktop sends; without it the desktop would reject or ignore that action.
 * Dropping a rule must never loosen what the organization required, so a
 * dropped requirement is replaced by blocks the desktop does understand.
 * Whether the sandbox rollout is on plays no part: a stored requirement keeps
 * blocking host execution when the rollout is turned off.
 */
export function agentPermissionRulesForClient(
  rules: readonly AgentPermissionRule[],
  supports: { browserUploads: boolean; fileSends: boolean; sandboxOnly: boolean; sandboxModes?: boolean; privateValues?: boolean; privateInputOnly?: boolean; mcpSkills?: boolean },
): AgentPermissionRule[] {
  let delivered: AgentPermissionRule[] = [...rules];
  if (!supports.privateValues) delivered = withoutPrivateValueRules(delivered);
  else if (!supports.privateInputOnly && matchingAgentPermissionRule(delivered, "private_value_terminal", "*") === null) {
    delivered.push({ action: "private_value_terminal", resource: "*", effect: "deny", source: AGENT_PERMISSION_EVERYONE });
  }
  if (!supports.sandboxModes) delivered = withoutSandboxOptOutRules(delivered);
  if (!supports.mcpSkills) delivered = withoutMcpSkillRules(delivered);
  if (!supports.browserUploads) delivered = withoutBrowserUploadRules(delivered);
  if (!supports.fileSends) delivered = withoutFileSendRules(delivered);
  if (!supports.sandboxOnly) delivered = withoutHostExecutionRules(delivered);
  if (!supports.browserUploads && rules.some((rule) => rule.action === "browser_upload")) {
    delivered.push({ action: "webfetch", resource: "*", effect: "deny", source: "Browser upload policy requires an updated OpenWork app" });
  }
  if (!supports.sandboxOnly && agentPermissionRulesRequireSandbox(rules)) {
    for (const action of SANDBOX_ONLY_LEGACY_BLOCKED_ACTIONS) {
      delivered.push({ action, resource: "*", effect: "deny", source: AGENT_SANDBOX_ONLY_UPDATE_REQUIRED_SOURCE });
    }
  }
  return delivered;
}

/**
 * The member's legacy execution setting merged with the
 * organization's: the stricter wins. A member's Allow cannot undo the
 * organization's Block, and a member's Block stands when the organization allows.
 */
export function resolveHostExecution(input: {
  localAllow: boolean;
  rules: readonly AgentPermissionRule[] | undefined;
}): { decision: "allow" | "deny"; managed: boolean; source: string | null } {
  const rule = matchingAgentPermissionRule(input.rules, "host_execution", "*");
  const organization: AgentPermissionDecision = rule && rule.effect !== "allow" ? "deny" : "allow";
  const decision = stricterAgentPermissionDecision(input.localAllow ? "allow" : "deny", organization);
  const managed = organization === "deny";
  return { decision: decision === "allow" ? "allow" : "deny", managed, source: managed ? rule?.source ?? null : null };
}

export const AGENT_PERMISSION_EVERYONE = "Everyone";

export type AgentPermissionPolicySettings = {
  source: string;
  settings: AgentPermissionSettings;
};

const STRICTNESS: Record<AgentPermissionDecision, number> = { allow: 0, ask: 1, deny: 2 };

export function stricterAgentPermissionDecision(left: AgentPermissionDecision, right: AgentPermissionDecision): AgentPermissionDecision {
  return STRICTNESS[right] > STRICTNESS[left] ? right : left;
}

export type ResolvedAgentPermission = {
  definition: AgentPermissionDefinition;
  decision: AgentPermissionDecision;
  decisionSource: string | null;
  allow: { pattern: string; source: string }[];
  block: { pattern: string; source: string }[];
};

/**
 * A member's effective permissions. Each of the member's teams has its own
 * decision, else everyone's, and everyone's allowed patterns plus its own; a
 * member in no team has everyone's. The strictest decision of the member's
 * teams applies, and an allowed pattern is an exception to it only when every
 * team that restricts the permission allows it, so no team's list undoes
 * another team's decision. Blocked patterns add up: everyone's, then each team's.
 */
export function resolveAgentPermissions(input: {
  everyone: AgentPermissionPolicySettings | null;
  teams: readonly AgentPermissionPolicySettings[];
}): ResolvedAgentPermission[] {
  const policies = [...(input.everyone ? [input.everyone] : []), ...input.teams];
  return agentPermissionDefinitions.map((definition) => {
    const listed = (policy: AgentPermissionPolicySettings | null, list: "allow" | "block") =>
      (policy?.settings[definition.key]?.[list] ?? []).map((pattern) => ({ pattern, source: policy!.source }));
    const scopes = (input.teams.length > 0 ? input.teams : [null]).map((team) => {
      const teamDecision = team?.settings[definition.key]?.decision;
      const everyoneDecision = input.everyone?.settings[definition.key]?.decision;
      return {
        decision: teamDecision ?? everyoneDecision ?? agentPermissionDefaultDecision(definition.key),
        decisionSource: teamDecision ? team!.source : everyoneDecision ? input.everyone!.source : null,
        allow: [...listed(input.everyone, "allow"), ...listed(team, "allow")],
      };
    });
    let strictest = scopes[0]!;
    for (const scope of scopes) {
      if (stricterAgentPermissionDecision(strictest.decision, scope.decision) !== strictest.decision
        || (scope.decision === strictest.decision && strictest.decisionSource === null && scope.decisionSource !== null)) strictest = scope;
    }
    const restricting = scopes.filter((scope) => scope.decision !== "allow");
    const seen = new Set<string>();
    const allow = strictest.allow.filter(({ pattern }) => {
      if (seen.has(pattern)) return false;
      seen.add(pattern);
      return restricting.every((scope) => scope.allow.some((entry) => entry.pattern === pattern));
    });
    const blocked = new Set<string>();
    const block = policies.flatMap((policy) => listed(policy, "block")).filter(({ pattern }) => {
      if (blocked.has(pattern)) return false;
      blocked.add(pattern);
      return true;
    });
    return { definition, decision: strictest.decision, decisionSource: strictest.decisionSource, allow, block };
  });
}

/**
 * OpenCode permission rules for resolved permissions, in order. A decision
 * other than Allow becomes a `*` rule, its allowed patterns follow as
 * exceptions, and blocked patterns come last so they always win. A
 * permission that allows adds no rules: the member's own settings apply,
 * except an explicit Allow of a member-decided permission (browser uploads,
 * files sent to connected accounts), which authorizes skipping its prompt.
 * An unset member-decided Ask emits no base rule or administrator source.
 */
export function agentPermissionRules(resolved: readonly ResolvedAgentPermission[]): AgentPermissionRule[] {
  const rules = resolved.flatMap(({ definition, decision, decisionSource, allow, block }) => {
    const action = definition.action;
    const restricted = decision !== "allow" && decisionSource !== null;
    const memberDecides = actionMemberDecides(action);
    const explicit = decisionSource !== null && (restricted || memberDecides || action === "private_value_terminal");
    return [
      ...(explicit ? [{ action, resource: "*", effect: decision, source: decisionSource }] : []),
      ...(restricted || memberDecides ? allow.map(({ pattern, source }) => ({ action, resource: pattern, effect: "allow" as const, source })) : []),
      ...block.map(({ pattern, source }) => ({ action, resource: pattern, effect: "deny" as const, source })),
    ];
  });
  const edits = resolved.find((entry) => entry.definition.action === "edit");
  if (edits?.decision === "deny" && edits.decisionSource !== null) {
    rules.push({ action: "shell", resource: "*", effect: "deny", source: edits.decisionSource });
  }
  const computer = resolved.find((entry) => entry.definition.action === "computer");
  if (computer?.decision === "deny" && computer.decisionSource !== null) {
    for (const action of AGENT_COMPUTER_USE_DEPENDENT_ACTIONS) rules.push({ action, resource: "*", effect: "deny", source: computer.decisionSource });
  }
  return rules;
}

/** Whether these settings block file edits, which also blocks every command. */
export function agentPermissionCommandsBlockedByEdits(rules: readonly AgentPermissionRule[]): boolean {
  return rules.some((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "deny");
}

/** Whether these settings block computer use, which also blocks every app script. */
export function agentPermissionScriptingBlockedByComputerUse(rules: readonly AgentPermissionRule[]): boolean {
  return rules.some((rule) => rule.action === "computer" && rule.resource === "*" && rule.effect === "deny");
}

export function resolveAgentPermissionRules(input: {
  everyone: AgentPermissionPolicySettings | null;
  teams: readonly AgentPermissionPolicySettings[];
}): AgentPermissionRule[] {
  return agentPermissionRules(resolveAgentPermissions(input));
}

function ruleMatches(rule: AgentPermissionRule, resource: string): boolean {
  return rule.action === "webfetch" || rule.action === "browser_upload" || rule.action === "private_value_fill" ? websitePatternMatches(resource, rule.resource) : wildcardMatch(resource, rule.resource);
}

/** The last rule for this action that matches the resource, as OpenCode evaluates permission rules. */
export function matchingAgentPermissionRule(
  rules: readonly AgentPermissionRule[] | undefined,
  action: AgentPermissionAction,
  resource: string,
): AgentPermissionRule | null {
  for (let index = (rules?.length ?? 0) - 1; index >= 0; index--) {
    const rule = rules?.[index];
    if (rule && rule.action === action && ruleMatches(rule, resource)) return rule;
  }
  return null;
}

export type AgentPermissionDecisionResult = {
  effect: AgentPermissionDecision;
  rule: AgentPermissionRule | null;
  resource: string;
};

/** The organization's decision for an action on several resources: the strictest of them. */
export function decideAgentPermission(
  rules: readonly AgentPermissionRule[] | undefined,
  action: AgentPermissionAction,
  resources: readonly string[],
): AgentPermissionDecisionResult {
  const defaultEffect = actionMemberDecides(action) ? "ask" : "allow";
  let result: AgentPermissionDecisionResult | null = null;
  for (const resource of resources.length > 0 ? resources : ["*"]) {
    const rule = matchingAgentPermissionRule(rules, action, resource);
    const effect = rule?.effect ?? defaultEffect;
    if (!result || STRICTNESS[effect] > STRICTNESS[result.effect] || (effect === result.effect && !result.rule && rule)) {
      result = { effect, rule, resource };
    }
  }
  return result ?? { effect: defaultEffect, rule: null, resource: "*" };
}

const BLOCKED_SUBJECT: Record<AgentPermissionAction, (resource: string) => string> = {
  shell: (resource) => resource === "*" ? "running commands" : "this command",
  edit: () => "editing files",
  external_directory: (resource) => resource === "*" ? "folders outside the workspace" : `the folder ${resource}`,
  computer: () => "using apps on this computer",
  computer_files: () => "moving files between apps and folders",
  computer_clipboard: () => "copying and pasting between apps",
  script: () => "running app scripts",
  webfetch: (resource) => resource === "*" ? "opening websites" : `opening ${resource}`,
  browser_upload: (resource) => resource === "*" ? "uploading files to websites" : `uploading files to ${resource}`,
  file_send: () => "sending files to connected accounts",
  private_value_fill: (resource) => resource === "*" ? "filling private values on websites" : `filling private values on ${resource}`,
  private_value_command: (resource) => resource === "*" ? "getting private values from commands" : `getting a private value from the command \`${resource}\``,
  private_value_paste: () => "pasting private values in the chat",
  private_value_terminal: () => "running its private-value programs in the agent's own terminal",
  private_value_run: (resource) => resource === "*" ? "giving private values to programs" : `giving private values to the command \`${resource}\``,
  host_execution: () => "running tools on this computer outside the sandbox",
  sandbox_opt_out: () => "working without the OpenWork Sandbox",
  websearch: () => "searching the web",
  skill: (resource) => resource === "*" ? "local skills" : `the local skill "${resource}"`,
  mcp: (resource) => resource === "*" ? "local MCP servers" : `the local MCP server "${resource}"`,
  mcp_skill: () => "skills from MCP servers",
};

/** The sentence a member or an agent sees when a rule blocks something: what, which rule, and who set it. */
export function agentPermissionDenialMessage(rule: AgentPermissionRule, resource: string): string {
  const by = rule.resource === "*" || (rule.action === "shell" && rule.resource === resource)
    ? `set for ${rule.source}`
    : `"${rule.resource}" is blocked for ${rule.source}`;
  return `Your organization's agent permissions block ${BLOCKED_SUBJECT[rule.action](resource)} (${by}).`;
}
