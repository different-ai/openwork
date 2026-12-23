import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { ApiError } from "./errors.js";
import type { ManagedOpencodeV2Server } from "./managed-opencode-v2.js";
import { MCP_READINESS_RPC_ID } from "./opencode-v2-mcp-readiness.js";

export const AUTOMATION_ENGINE_HEADER = "x-openwork-automation-engine";
export const automationEngineRequest = z.strictObject({
  lease: z.uuid(),
  previous: z.uuid().optional(),
  expiresAt: z.number().int().positive(),
  url: z.url({ protocol: /^https?$/ }).refine(value => {
    const url = new URL(value);
    return (url.protocol === "https:" || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
      && !url.username && !url.password && !url.hash && !url.search && url.pathname.endsWith("/mcp/agent");
  }),
  token: z.string().min(1).max(4096).regex(/^\S+$/),
  provider: z.string().min(1),
  model: z.string().min(1),
});

export type AutomationEngineRequest = z.infer<typeof automationEngineRequest>;
type Lease = { directory: string; engine: ManagedOpencodeV2Server; timer: ReturnType<typeof setTimeout>; ready: boolean };
const unavailable = () => new ApiError(503, "automation_engine_unavailable", "The Automation engine is not available.");
const cloud = "openwork-cloud";
const catalog = z.object({ data: z.array(z.object({
  providerID: z.string(), id: z.string(), capabilities: z.object({ tools: z.boolean().optional() }).optional(),
})) });
const connections = z.object({ data: z.array(z.object({ name: z.string(), status: z.object({ status: z.string() }) })) });

async function waitForModel(engine: ManagedOpencodeV2Server, directory: string, input: AutomationEngineRequest, signal: AbortSignal) {
  const deadline = Date.now() + 8_000;
  do {
    signal.throwIfAborted();
    const models = await engine.fetchJson("/api/model", { directory, timeoutMs: 5_000 });
    const parsed = catalog.safeParse(models.json);
    if (models.status !== 200 || !parsed.success) throw unavailable();
    const model = parsed.data.data.find(m => m.providerID === input.provider && m.id === input.model);
    if (model?.capabilities?.tools) return;
    if (model) throw new ApiError(409, "model_access_lost", "The selected model cannot use Connect.");
    await delay(200, undefined, { signal });
  } while (Date.now() < deadline);
  throw unavailable();
}

export function createAutomationEngines() {
  const leases = new Map<string, Lease>();
  const starting = new Set<string>();
  let generation = 0;

  function take(id: string, directory: string) {
    const lease = leases.get(id);
    if (!lease || lease.directory !== directory) return;
    leases.delete(id);
    clearTimeout(lease.timer);
    return lease.engine;
  }
  async function release(id: string, directory: string) {
    await take(id, directory)?.close();
  }
  return {
    release,
    connection(id: string, directory: string) {
      const lease = leases.get(id);
      if (!lease?.ready || lease.directory !== directory || lease.engine.exitCode !== null) throw unavailable();
      return lease.engine;
    },
    async stop() {
      generation++;
      await Promise.allSettled([...leases].map(([id, lease]) => release(id, lease.directory)));
    },
    async acquire(parent: ManagedOpencodeV2Server, directory: string, input: AutomationEngineRequest,
      config: Record<string, unknown>, signal: AbortSignal) {
      const { lease: id, previous, expiresAt } = input;
      const current = generation;
      if (leases.has(id) || starting.has(id) || expiresAt <= Date.now() || expiresAt > Date.now() + 3_600_000 + 30_000) throw unavailable();
      signal.throwIfAborted();
      starting.add(id);
      try {
        if (previous && !leases.get(previous)?.ready) throw unavailable();
        const engine = previous ? take(previous, directory) : await parent.forkAutomation();
        if (!engine) throw unavailable();
        const timer = setTimeout(() => void release(id, directory).catch(() => {}), Math.max(0, expiresAt - Date.now()));
        timer.unref();
        const lease = { directory, engine, timer, ready: false };
        leases.set(id, lease);
        if (current !== generation || signal.aborted || expiresAt <= Date.now()) throw unavailable();
        await waitForModel(engine, directory, input, signal);
        const put = await engine.fetchJson(`/api/experimental/mcp/${cloud}`, {
          method: "PUT", directory, body: { config }, timeoutMs: 30_000,
        });
        if (put.status !== 204) throw unavailable();
        const deadline = Date.now() + 15_000;
        for (;;) {
          const live = await engine.fetchJson("/api/mcp", { directory, timeoutMs: 5_000 });
          const status = connections.parse(live.json).data.find(entry => entry.name === cloud)?.status.status;
          if (status === "connected") break;
          if (Date.now() >= deadline || status === "needs_auth" || status === "failed" || status === "disabled") throw unavailable();
          await delay(100, undefined, { signal });
        }
        const ready = await engine.fetchJson(`/api/rpc/${MCP_READINESS_RPC_ID}/waitForTools`, {
          method: "POST", directory, body: { input: { server: cloud } }, timeoutMs: 15_000,
        });
        if (ready.status !== 200 || !z.object({ output: z.object({ ready: z.literal(true) }) }).safeParse(ready.json).success
          || signal.aborted || leases.get(id) !== lease) throw unavailable();
        lease.ready = true;
      } catch (error) {
        await release(id, directory);
        throw error instanceof ApiError ? error : unavailable();
      } finally {
        starting.delete(id);
      }
    },
  };
}
