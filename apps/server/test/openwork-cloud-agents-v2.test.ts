import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { z } from "zod";
import { PLUGIN_AGENT_RPC, pluginAgentId } from "@openwork/types/plugin-agents";
import { createManagedOpencodeV2Server } from "../src/managed-opencode-v2.js";
import { serve } from "../src/serve-node.js";

const pluginId = `plg_${"1".repeat(26)}`;
const lead = { pluginId, pluginName: "Editorial", name: "Editor", description: "Review drafts", mode: "primary",
  configObjectId: `cob_${"2".repeat(26)}`, instructions: "Delegate to the writers.", permissions: [{ action: "*", resource: "*", effect: "allow" }] };
const workers = Array.from({ length: 7 }, (_, i) => ({ ...lead, name: `Writer ${i}`, mode: "subagent",
  instructions: "Write a draft.", configObjectId: `cob_${"3".repeat(25)}${i}` }));

test("native v2 makes one lead selectable, retains managed policy and removes the team on refresh", { timeout: 30000 }, async t => {
  const bin = process.env.OPENWORK_TEST_OPENCODE2 ?? "/Applications/OpenWork.app/Contents/Resources/sidecars/opencode2";
  try { await access(bin); } catch { return t.skip("Requires the desktop OpenCode V2 binary"); }
  const root = await realpath(await mkdtemp(join(tmpdir(), "shared-agents-")));
  const directory = join(root, "work");
  await mkdir(directory);
  let granted = true;
  const bridge = await serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const { name } = z.object({ name: z.string() }).parse(await request.json());
    return Response.json(name === "openwork_agents" ? { agents: granted ? [lead, ...workers] : [] } : { skills: [] });
  } });
  t.after(async () => { await bridge.stop(); await rm(root, { recursive: true, force: true }); });
  const rule = { action: "shell", resource: "*", effect: "deny" as const };
  const engine = await createManagedOpencodeV2Server({ bin, rootDir: join(root, "engine"),
    contextTools: { url: `http://127.0.0.1:${bridge.port}`, token: "fixture" }, permissions: async () => [rule],
    env: { HOME: root, XDG_CONFIG_HOME: join(root, "etc"), XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"), OPENCODE_DISABLE_MODELS_FETCH: "true" },
  });
  t.after(() => engine.close());
  const catalog = async () => {
    const result = await engine.fetchJson("/api/agent", { directory });
    return z.object({ data: z.array(z.object({ id: z.string(), mode: z.string(), permissions: z.array(z.unknown()), instructions: z.unknown().optional() })) }).parse(result.json).data;
  };
  const id = pluginAgentId(pluginId, lead.configObjectId);
  for (let i = 0; i < 80 && !(await catalog()).some(a => a.id === id); i++) await delay(60);
  const agents = await catalog();
  const primary = agents.find(a => a.id === id);
  assert.ok(primary, `Agents: ${agents.map(a => a.id).join(", ")}`);
  assert.equal(primary.mode, "primary");
  const permissions = z.array(z.object({ action: z.string(), resource: z.string(), effect: z.string() })).parse(primary.permissions);
  assert.deepEqual(permissions.filter(entry => entry.action === "shell" || entry.action === "*").at(-1), rule);
  for (const worker of workers) {
    const workerId = pluginAgentId(pluginId, worker.configObjectId);
    assert.equal(agents.find(a => a.id === workerId)?.mode, "subagent");
    assert.ok(String(primary.instructions).includes(workerId));
  }
  const created = await engine.fetchJson("/api/session", { method: "POST", body: { location: { directory } } });
  const session = z.object({ data: z.object({ id: z.string() }) }).parse(created.json).data;
  const switched = await engine.fetchJson(`/api/session/${session.id}/agent`, { method: "POST", directory, body: { agent: id } });
  assert.ok(switched.status < 300, JSON.stringify(switched));
  granted = false;
  const refreshed = await engine.fetchJson(`/api/rpc/${PLUGIN_AGENT_RPC}/refresh`, { method: "POST", directory, body: { input: {} } });
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed));
  assert.equal((await catalog()).some(a => a.id.includes(pluginId)), false);
});
