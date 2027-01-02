import { randomUUID } from "node:crypto";
import { availableParallelism, loadavg } from "node:os";
import { z } from "zod";
import type { EngineConnection } from "./opencode-v2-context-bridge.js";
import { localCheck } from "./local-checks.js";
import { loopbackFetch } from "./server-fetch.js";

type Owner = { directory: string; sessionId: string; callId: string };
type Slot = Owner & { started: number; returned: boolean };
const shellSchema = z.object({
  id: z.string().regex(/^sh_[\w-]+$/), status: z.string(), command: z.string(),
  metadata: z.object({ sessionID: z.string(), callID: z.string(), persistent: z.boolean().optional(), background: z.boolean().optional() }),
  time: z.object({ started: z.number() }),
});
const sessionSchema = z.object({
  id: z.string(), outcome: z.string().optional(), time: z.object({ idle: z.number().optional(), busy: z.number().optional() }),
});

export function localCapacity(cores = availableParallelism(), memory = process.availableMemory(), load = loadavg()[0]) {
  return cores >= 6 && memory >= 6 * 2 ** 30 && load < cores * 0.75 ? 2 : 1;
}

export async function stillRunning(connection: EngineConnection, owner: Slot, signal: AbortSignal) {
  const request = async (path: string, method = "GET") => {
    const url = new URL("/api/" + path, connection.url);
    url.searchParams.set("location[directory]", owner.directory);
    const response = await loopbackFetch(url, {
      method, signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]), redirect: "error",
      headers: { authorization: `Basic ${Buffer.from(connection.username + ":" + connection.password).toString("base64")}` },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Could not verify local command ownership.");
    }
    if (method === "DELETE") { await response.body?.cancel(); return; }
    return z.object({ data: z.unknown() }).parse(await response.json()).data;
  };
  const owns = (item: z.infer<typeof shellSchema>) => item.metadata.sessionID === owner.sessionId
    && item.metadata.callID === owner.callId && item.status === "running" && !item.metadata.persistent
    && item.time.started >= owner.started && localCheck(item);
  const shells = z.array(z.unknown()).parse(await request("shell"));
  const shell = shells.map(item => shellSchema.safeParse(item).data).find(item => item && owns(item));
  if (!shell) return !owner.returned && Date.now() - owner.started < 120_000;
  const session = sessionSchema.parse(await request("session/" + encodeURIComponent(owner.sessionId)));
  const idle = session.time.idle ?? 0;
  if (session.id !== owner.sessionId || idle < shell.time.started || idle < (session.time.busy ?? 0)) return true;
  if (shell.metadata.background && (session.outcome !== "interrupted" || !session.time.busy || session.time.busy > shell.time.started)) return true;
  const path = "shell/" + shell.id;
  const current = shellSchema.parse(await request(path));
  if (current.id !== shell.id || current.time.started !== shell.time.started || !owns(current)) return false;
  await request(path, "DELETE");
  return false;
}

export function createLocalShellQueue(
  enabled: () => Promise<boolean>,
  engine: () => EngineConnection | undefined,
  capacity = localCapacity,
  inspect = stillRunning,
) {
  const active = new Map<string, Slot>();
  const waiting: Array<{ grant: (value: string | null) => void; owner: Owner; signal: AbortSignal }> = [];
  const lifetime = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sweeping = false;
  const drain = () => {
    while (waiting.length && active.size < capacity()) {
      const entry = waiting.shift();
      if (!entry || entry.signal.aborted) continue;
      const key = randomUUID();
      active.set(key, { ...entry.owner, started: Date.now(), returned: false });
      entry.grant(key);
    }
    if (active.size && !timer && !sweeping && !lifetime.signal.aborted) {
      timer = setTimeout(() => { timer = undefined; void sweep(); }, 3000);
      timer.unref();
    }
  };
  const reset = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    active.clear();
    for (const entry of waiting.splice(0)) entry.grant(null);
  };
  async function sweep() {
    if (sweeping || lifetime.signal.aborted) return;
    sweeping = true;
    try {
      const connection = engine();
      if (!connection || !await enabled().catch(() => false)) return reset();
      await Promise.all([...active].map(async ([key, slot]) => {
        if (!slot.returned && Date.now() - slot.started < 120_000) return;
        try {
          if (!await inspect(connection, slot, lifetime.signal)) active.delete(key);
        } catch {
          if (Date.now() - slot.started > 30 * 60_000) active.delete(key);
        }
      }));
    } finally {
      sweeping = false;
      drain();
    }
  }
  return {
    async acquire(owner: Owner, signal: AbortSignal) {
      lifetime.signal.throwIfAborted();
      if (!engine() || !await enabled().catch(() => false)) return undefined;
      signal.throwIfAborted();
      lifetime.signal.throwIfAborted();
      return new Promise<string | null>((resolve, reject) => {
        const entry = { owner, signal, grant(value: string | null) {
          signal.removeEventListener("abort", cancel);
          if (lifetime.signal.aborted) reject(lifetime.signal.reason);
          else resolve(value);
        } };
        function cancel() {
          const index = waiting.indexOf(entry);
          if (index >= 0) waiting.splice(index, 1);
          reject(signal.reason);
        }
        signal.addEventListener("abort", cancel, { once: true });
        waiting.push(entry);
        drain();
      });
    },
    finish(key: string, detached: boolean) {
      const slot = active.get(key);
      if (!slot) return;
      if (detached) slot.returned = true;
      else active.delete(key);
      drain();
    },
    sweep,
    close() { lifetime.abort(); reset(); },
  };
}
