export type ToolGroup = "computer" | "browser" | "cloud";
export type ScopedTools = { bridged: ReadonlySet<string>; cloud: ReadonlySet<string> };

const ALWAYS_OFFERED = new Set(["computer_discover", "computer_open", "computer_script", "browser_tabs", "browser_open"]);
const OPENS_NOTHING = new Set(["computer_discover", "computer_script", "computer_run"]);
const EITHER_SURFACE = "computer_run";
const SESSION_MEMORY = 1_000;

function groupOf(name: string, scoped: ScopedTools): ToolGroup | null {
  if (scoped.cloud.has(name)) return "cloud";
  if (!scoped.bridged.has(name)) return null;
  return name.startsWith("computer_") ? "computer" : "browser";
}

export function groupOpenedBy(name: string, scoped: ScopedTools): ToolGroup | null {
  return OPENS_NOTHING.has(name) ? null : groupOf(name, scoped);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function groupsUsedIn(messages: unknown, scoped: ScopedTools): Set<ToolGroup> {
  const used = new Set<ToolGroup>();
  if (!Array.isArray(messages)) return used;
  for (const message of messages) {
    if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (!isRecord(part) || part.type !== "tool-call" || typeof part.name !== "string") continue;
      const group = groupOpenedBy(part.name, scoped);
      if (group) used.add(group);
    }
  }
  return used;
}

function offered(name: string, scoped: ScopedTools, open: ReadonlySet<ToolGroup>, cloudConnected: boolean): boolean {
  const group = groupOf(name, scoped);
  if (group === null || ALWAYS_OFFERED.has(name)) return true;
  if (group === "cloud") return cloudConnected || open.has("cloud");
  if (name === EITHER_SURFACE) return open.has("computer") || open.has("browser");
  return open.has(group);
}

export function scopeRequestTools(tools: Record<string, unknown>, scoped: ScopedTools, open: ReadonlySet<ToolGroup>, cloudConnected: boolean): void {
  for (const name of Object.keys(tools)) if (!offered(name, scoped, open, cloudConnected)) delete tools[name];
}

export function sessionGroups(scoped: ScopedTools) {
  const opened = new Map<string, Set<ToolGroup>>();
  return {
    mark(sessionID: string, tool: string) {
      const group = groupOpenedBy(tool, scoped);
      if (!group) return;
      const groups = opened.get(sessionID) ?? new Set<ToolGroup>();
      groups.add(group);
      opened.delete(sessionID);
      const oldest = opened.keys().next().value;
      if (opened.size >= SESSION_MEMORY && oldest !== undefined) opened.delete(oldest);
      opened.set(sessionID, groups);
    },
    get(sessionID: string): ReadonlySet<ToolGroup> {
      return opened.get(sessionID) ?? new Set();
    },
  };
}

export function cloudConnected(list: unknown): boolean {
  const entries = isRecord(list) && Array.isArray(list.data) ? list.data : Array.isArray(list) ? list : [];
  return entries.some(entry => isRecord(entry) && entry.name === "openwork-cloud"
    && (entry.status === "connected" || (isRecord(entry.status) && entry.status.status === "connected")));
}
