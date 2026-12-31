import type { WorkspaceOperation, WorkspaceResult, WorkspaceSnapshot } from "@openwork/types/extension-workspace";

const LIST_TTL_MS = 15_000;
export const ITEM_CONTEXT_MAX = 48_000;

export type ExtensionItem = { extensionId: string; workspaceId: string; name: string; source: string };
export type ItemSource = {
  id: string;
  name: string;
  current: () => boolean;
  request: (operation: WorkspaceOperation, signal: AbortSignal) => Promise<WorkspaceResult>;
};

const sources = new Map<string, ItemSource>();
let listed: { at: number; items: Promise<ExtensionItem[]> } | undefined;

export function registerItemSource(source: ItemSource, signal: AbortSignal) {
  if (signal.aborted) return;
  sources.set(source.id, source);
  listed = undefined;
  signal.addEventListener("abort", () => {
    if (sources.get(source.id) !== source) return;
    sources.delete(source.id);
    listed = undefined;
  }, { once: true });
}

async function list(source: ItemSource): Promise<ExtensionItem[]> {
  const result = await source.request({ op: "list" }, AbortSignal.timeout(10_000)).catch(() => null);
  if (result?.kind !== "index" || !source.current()) return [];
  return result.spaces.map(space => ({ extensionId: source.id, workspaceId: space.id, name: space.name, source: source.name }));
}

export async function listExtensionItems(): Promise<ExtensionItem[]> {
  const active = [...sources.values()].filter(source => source.current());
  if (!active.length) return [];
  if (!listed || Date.now() - listed.at > LIST_TTL_MS) {
    listed = { at: Date.now(), items: Promise.all(active.map(list)).then(items => items.flat()) };
  }
  const items = await listed.items;
  return items.filter(item => sources.get(item.extensionId)?.current());
}

function fields(data: WorkspaceSnapshot["rows"][number]["data"]) {
  const entries = Object.entries(data).filter(([, value]) => value !== null && value !== "");
  return entries.length === 1 ? String(entries[0][1]) : entries.map(([key, value]) => `${key}: ${value}`).join("\n");
}

export function describeExtensionItem(snapshot: Pick<WorkspaceSnapshot, "rows" | "turns">, limit = ITEM_CONTEXT_MAX) {
  const groups = new Map<string, string[]>();
  for (const row of snapshot.rows) groups.set(row.collection, [...(groups.get(row.collection) ?? []), fields(row.data)]);
  const reply = snapshot.turns.at(-1)?.reply;
  const sections = [...groups].map(([name, rows]) => `${name}:\n${rows.join("\n")}`).sort((a, b) => a.length - b.length);
  const text = [...(reply ? [`latest assistant reply:\n${reply}`] : []), ...sections].join("\n\n");
  if (!text) return "  This item has no saved content yet.";
  const kept = text.slice(0, limit);
  return [
    ...kept.replaceAll("</openwork-context>", "").split("\n").map(line => `  ${line}`),
    ...(kept.length < text.length ? [`[Shortened: the first ${kept.length} of ${text.length} characters are shown.]`] : []),
  ].join("\n");
}

export async function readExtensionItem(item: Pick<ExtensionItem, "extensionId" | "workspaceId" | "name">) {
  const unavailable = () => new Error(`Couldn’t open “${item.name}”. Check your access to it, or remove it from the message.`);
  const source = sources.get(item.extensionId);
  if (!source?.current()) throw unavailable();
  const result = await source.request({ op: "sync", workspaceId: item.workspaceId, present: false }, AbortSignal.timeout(20_000)).catch(() => null);
  if (result?.kind !== "sync" || !result.snapshot || !source.current()) throw unavailable();
  return describeExtensionItem(result.snapshot);
}
