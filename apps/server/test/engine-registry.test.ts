import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  buildEngineAuthProbeHeader,
  readEngineRegistry,
  reapOrphanEngineInstances,
  registerEngineInstance,
  type EngineInstanceRecord,
} from "../src/engine-registry.js";
import type { ServerConfig } from "../src/types.js";

const enginePid = 501_001;
const ownerPid = 501_002;
const authProbe = buildEngineAuthProbeHeader("test-engine", "test-password");

async function fixture(t: TestContext, options: {
  ownerAlive?: boolean;
  health?: number | "disconnect";
  beforeHealthReply?: (config: ServerConfig, entry: EngineInstanceRecord) => Promise<void>;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "engine-registry-"));
  const previousRuntimeDb = process.env.OPENWORK_RUNTIME_DB;
  process.env.OPENWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  t.after(async () => {
    if (previousRuntimeDb === undefined) delete process.env.OPENWORK_RUNTIME_DB;
    else process.env.OPENWORK_RUNTIME_DB = previousRuntimeDb;
    await rm(root, { recursive: true, force: true });
  });
  const config = { configPath: join(root, "server.json") } as ServerConfig;

  // Exercise the mocked POSIX signal path even on Windows runners.
  if (process.platform === "win32") {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    t.after(() => { Object.defineProperty(process, "platform", platform); });
  }
  const commandLookup = t.mock.method(childProcess, "spawnSync", () => ({
    status: 0,
    stdout: "/test/opencode serve\n",
    stderr: "",
    signal: null,
    pid: 0,
    output: [null, "/test/opencode serve\n", ""],
  }));
  syncBuiltinESMExports();
  t.after(() => {
    commandLookup.mock.restore();
    syncBuiltinESMExports();
  });

  const livePids = new Set(options.ownerAlive ? [enginePid, ownerPid] : [enginePid]);
  const signals: Array<{ pid: number; signal: NodeJS.Signals | number | undefined }> = [];
  t.mock.method(process, "kill", (pid: number, signal?: NodeJS.Signals | number) => {
    if (signal !== 0) signals.push({ pid, signal });
    if (!livePids.has(pid)) throw Object.assign(new Error("Process not found"), { code: "ESRCH" });
    if (signal === "SIGTERM") livePids.delete(pid);
    return true;
  });

  const probes: Array<{ path: string | undefined; authorization: string | undefined }> = [];
  const server = createServer(async (req, res) => {
    probes.push({ path: req.url, authorization: req.headers.authorization });
    if (options.health === "disconnect") {
      req.socket.destroy();
      return;
    }
    try {
      await options.beforeHealthReply?.(config, entry);
      res.writeHead(req.headers.authorization === authProbe && req.url === "/global/health"
        ? (options.health ?? 200)
        : 403).end();
    } catch (error) {
      res.destroy(error as Error);
    }
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const entry: EngineInstanceRecord = {
    id: "original-engine",
    pid: enginePid,
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    startedAt: 1,
    role: "primary",
    serverRunId: "original-run",
    ownerPid,
    authProbe,
    bin: "/test/opencode",
  };
  await registerEngineInstance(config, entry);

  return {
    entry,
    config,
    commandLookup,
    probes,
    signals,
    reap: () => reapOrphanEngineInstances(config, { killWaitMs: 0 }),
  };
}

const healthProbe = { path: "/global/health", authorization: authProbe };

test("spares an engine with a live owner without probing or signaling it", async (t) => {
  const { entry, config, commandLookup, probes, signals, reap } = await fixture(t, { ownerAlive: true });

  assert.deepEqual(await reap(), { killed: [], spared: [enginePid], dropped: [] });
  assert.equal(commandLookup.mock.callCount(), 0);
  assert.deepEqual(probes, []);
  assert.deepEqual(signals, []);
  assert.deepEqual(await readEngineRegistry(config), [entry]);
});

test("reaps an orphan with a matching command and authenticated health response", async (t) => {
  const { config, commandLookup, probes, signals, reap } = await fixture(t);

  assert.deepEqual(await reap(), { killed: [enginePid], spared: [], dropped: [] });
  assert.equal(commandLookup.mock.callCount(), 1);
  assert.deepEqual(probes, [healthProbe]);
  assert.deepEqual(signals, [{ pid: enginePid, signal: "SIGTERM" }]);
  assert.deepEqual(await readEngineRegistry(config), []);
});

test("does not signal a matching orphan if the health endpoint is unreachable", async (t) => {
  const { commandLookup, probes, signals, reap } = await fixture(t, { health: "disconnect" });

  const result = await reap();
  assert.equal(commandLookup.mock.callCount(), 1);
  assert.deepEqual(probes[0], healthProbe);
  assert.deepEqual(result.killed, []);
  assert.deepEqual(signals, []);
});

for (const health of [401, 403]) {
  test(`does not signal a matching orphan if the health endpoint responds ${health}`, async (t) => {
    const { commandLookup, probes, signals, reap } = await fixture(t, { health });

    assert.deepEqual(await reap(), { killed: [], spared: [], dropped: [enginePid] });
    assert.equal(commandLookup.mock.callCount(), 1);
    assert.deepEqual(probes, [healthProbe]);
    assert.deepEqual(signals, []);
  });
}

test("drops only the stale record when a different ID registers the same PID during reaping", async (t) => {
  function replacement(entry: EngineInstanceRecord): EngineInstanceRecord {
    return { ...entry, id: "replacement-engine", serverRunId: "replacement-run", startedAt: 2 };
  }
  const { entry, config, probes, signals, reap } = await fixture(t, {
    health: 401,
    // The reaper has read the original snapshot and cannot reconcile until this reply.
    beforeHealthReply: (config, stale) => registerEngineInstance(config, replacement(stale)),
  });

  assert.deepEqual(await reap(), { killed: [], spared: [], dropped: [enginePid] });
  assert.deepEqual(probes, [healthProbe]);
  assert.deepEqual(signals, []);
  assert.deepEqual(await readEngineRegistry(config), [replacement(entry)]);
});
