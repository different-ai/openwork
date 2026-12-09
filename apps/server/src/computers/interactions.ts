import { z } from "zod";
import { runtimeDbPath } from "../runtime-db.js";
import type { ServerConfig } from "../types.js";
import { createWorkspaceKvStore, isRecord } from "../workspace-kv-store.js";

export const COMPUTER_INTERACTION_THROTTLE_MS = 60_000;
export const COMPUTER_INTERACTION_RETENTION_MS = 90 * 24 * 60 * 60_000;
const interactionsKey = "__install__";
const isoTimestamp = z.iso.datetime({ offset: true });
const writes = new Map<string, Promise<void>>();
const store = createWorkspaceKvStore<Record<string, string>>({
  tableName: "computer_interactions",
  valueColumn: "interactions_json",
  parse(json) {
    let data: unknown;
    try { data = JSON.parse(json); } catch { return {}; }
    if (!isRecord(data)) return {};
    return Object.fromEntries(Object.entries(data).flatMap(([id, timestamp]): [string, string][] => {
      const parsed = isoTimestamp.safeParse(timestamp);
      return id && parsed.success ? [[id, parsed.data]] : [];
    }));
  },
  serialize: JSON.stringify,
});

export function computerInteractions(config: ServerConfig, now = Date.now) {
  async function read(): Promise<Record<string, string>> {
    return await store.get(config, interactionsKey) ?? {};
  }
  async function touch(computerId: string): Promise<void> {
    const path = runtimeDbPath(config);
    const previous = writes.get(path);
    const pending = (previous ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const items = await read();
      const timestamp = now();
      if (Object.hasOwn(items, computerId) && timestamp - Date.parse(items[computerId]) < COMPUTER_INTERACTION_THROTTLE_MS) return;
      const kept = Object.fromEntries(Object.entries(items).filter(([, at]) => timestamp - Date.parse(at) < COMPUTER_INTERACTION_RETENTION_MS));
      await store.set(config, interactionsKey, { ...kept, [computerId]: new Date(timestamp).toISOString() }, timestamp);
    });
    writes.set(path, pending);
    try { await pending; }
    finally { if (writes.get(path) === pending) writes.delete(path); }
  }
  return { read, touch };
}
