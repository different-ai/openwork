export type ToolGroup = "computer" | "browser";

const ALWAYS_OFFERED = new Set(["computer_discover", "computer_open", "computer_script", "browser_tabs", "browser_open"]);
const OPENS_NOTHING = new Set(["computer_discover", "computer_script"]);
const SESSION_MEMORY = 1_000;

function groupOf(name: string): ToolGroup | null {
  if (name.startsWith("computer_")) return "computer";
  if (name.startsWith("browser_") || name.startsWith("webmcp_")) return "browser";
  return null;
}

export function deferredGroup(name: string): ToolGroup | null {
  return ALWAYS_OFFERED.has(name) ? null : groupOf(name);
}

export function groupOpenedBy(name: string): ToolGroup | null {
  return OPENS_NOTHING.has(name) ? null : groupOf(name);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function groupsUsedIn(messages: unknown): Set<ToolGroup> {
  const used = new Set<ToolGroup>();
  if (!Array.isArray(messages)) return used;
  for (const message of messages) {
    if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (!isRecord(part) || part.type !== "tool-call" || typeof part.name !== "string") continue;
      const group = groupOpenedBy(part.name);
      if (group) used.add(group);
    }
  }
  return used;
}

export function scopeRequestTools(tools: Record<string, unknown>, open: ReadonlySet<ToolGroup>, cloudTools: ReadonlySet<string> | null): void {
  for (const name of Object.keys(tools)) {
    const group = deferredGroup(name);
    if ((group && !open.has(group)) || cloudTools?.has(name)) delete tools[name];
  }
}

export function sessionGroups() {
  const opened = new Map<string, Set<ToolGroup>>();
  return {
    mark(sessionID: string, tool: string) {
      const group = groupOpenedBy(tool);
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
