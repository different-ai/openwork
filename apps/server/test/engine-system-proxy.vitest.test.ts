import { expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerConfig } from "../src/types.js";
import { createEngineSystemProxy } from "../src/engine-system-proxy.js";
import { inheritedEngineEnv } from "../src/managed-opencode-v2.js";

const RELAY = "http://openwork:secret@127.0.0.1:5000";
const relayEnv = async () => ({ HTTP_PROXY: RELAY, HTTPS_PROXY: RELAY, http_proxy: RELAY, https_proxy: RELAY, NO_PROXY: "localhost,127.0.0.1,::1,[::1]", no_proxy: "localhost,127.0.0.1,::1,[::1]" });

async function fixture() {
  const temp = await mkdtemp(join(tmpdir(), "engine-system-proxy-"));
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host", configPath: join(temp, "state", "server.json"),
    trustedDenOrigin: "http://127.0.0.1:1", approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: [], authorizedRoots: [temp], readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  return { config, cleanup: () => rm(temp, { force: true, recursive: true }) };
}

test("the desktop engine always receives the system proxy relay when configured", async () => {
  const f = await fixture();
  f.config.engineSystemProxyEnv = relayEnv;
  try {
    const proxy = createEngineSystemProxy(f.config);
    expect(proxy.available).toBe(true);
    expect(proxy.wanted()).toBe(true);
    expect((await proxy.env()).HTTPS_PROXY).toBe(RELAY);
  } finally { await f.cleanup(); }
});

test("a server that is not the desktop app never uses a relay", async () => {
  const f = await fixture();
  try {
    const standalone = createEngineSystemProxy(f.config);
    expect(standalone.available).toBe(false);
    expect(standalone.wanted()).toBe(false);
    expect(await standalone.env()).toEqual({});
  } finally { await f.cleanup(); }
});

test("a relay that cannot start leaves the engine connecting directly", async () => {
  const f = await fixture();
  f.config.engineSystemProxyEnv = async () => { throw new Error("no port"); };
  try {
    const proxy = createEngineSystemProxy(f.config);
    expect(await proxy.env()).toEqual({});
  } finally { await f.cleanup(); }
});

test("the relay address reaches the engine in both spellings and loopback stays off it", async () => {
  const env = inheritedEngineEnv({ ...(await relayEnv()), OPENCODE_MODELS_URL: "https://models.example.test" }, { PATH: "/bin", DATABASE_URL: "secret" }, "linux");
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) expect(env[name]).toBe(RELAY);
  expect(env.NO_PROXY).toBe("localhost,127.0.0.1,::1,[::1]");
  expect(env.no_proxy).toBe("localhost,127.0.0.1,::1,[::1]");
  expect(env.DATABASE_URL).toBeUndefined();
});
