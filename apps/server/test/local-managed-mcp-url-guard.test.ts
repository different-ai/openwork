import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { ADDRCONFIG, type LookupAddress, type LookupAllOptions } from "node:dns";
import dns from "node:dns/promises";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { isIP, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { Agent, MockAgent } from "undici/index.js";

import {
  assertLocalManagedMcpUrl,
  createLocalManagedMcpGuardedFetch,
  LocalManagedMcpPrivateUrlError,
} from "../src/local-managed-mcp-url-guard.js";
import { resolveMcpAppResource } from "../src/mcp-app-host.js";
import type { ServerConfig } from "../src/types.js";

const WEB = "https://portal.example.test";
const API = "https://api-portal.example.test";
const OTHER = "https://other.example.test";
const fixtureChecked = new Error("Fixture lookup complete without opening a socket");
const privateAddresses = ["10.10.1.10", "172.16.1.10", "192.168.1.10", "100.64.1.10", "fd12::10", "::ffff:10.10.1.10"];
const forbiddenAddresses = [
  "127.0.0.1", "::1", "0.0.0.0", "::", "169.254.169.254", "100.100.100.200", "fe80::1", "fd00:ec2::254",
  "::ffff:169.254.169.254", "::ffff:100.100.100.200", "::ffff:127.0.0.1", "::ffff:0.0.0.0",
  "224.0.0.1", "255.255.255.255", "192.0.2.1", "198.18.0.1", "ff02::1", "2001:db8::1", "3fff::1",
];

let dir: string;
let bootstrapPath: string;
let restoreDns: () => void;
let restoreTls: () => void;
let answers: Record<string, string[]>;
let checked: Array<{ address: string; family: number }>;
let beforeConnectLookup: (() => void) | undefined;
const env = ["OPENWORK_DESKTOP_BOOTSTRAP_PATH", "OPENWORK_ALLOW_PRIVATE_MCP_URLS", "OPENWORK_DEV_MODE", "OPENWORK_RUNTIME_DB", "OPENCODE_CONFIG_DIR"];
let previousEnv: Record<string, string | undefined>;

function writeBootstrap(activated: boolean) {
  writeFileSync(bootstrapPath, JSON.stringify({
    baseUrl: WEB,
    apiBaseUrl: API,
    enterpriseActivation: activated ? { activatedAt: "2026-12-01T00:00:00.000Z", denBaseUrl: WEB, denApiBaseUrl: API } : undefined,
  }));
}

beforeEach(() => {
  previousEnv = Object.fromEntries(env.map((key) => [key, process.env[key]]));
  dir = mkdtempSync(join(tmpdir(), "openwork-private-dns-"));
  bootstrapPath = join(dir, "desktop-bootstrap.json");
  process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH = bootstrapPath;
  delete process.env.OPENWORK_ALLOW_PRIVATE_MCP_URLS;
  delete process.env.OPENWORK_DEV_MODE;
  writeBootstrap(true);
  answers = {};
  checked = [];
  beforeConnectLookup = undefined;
  const dnsLookupAll: { lookup(hostname: string, options: LookupAllOptions): Promise<LookupAddress[]> } = dns;
  const resolve = spyOn(dnsLookupAll, "lookup").mockImplementation(async (hostname, options) => {
    const records = (answers[hostname] ?? []).map((address) => ({ address, family: isIP(address) }));
    return options.hints === ADDRCONFIG ? records.filter(({ family }) => family === 4) : records;
  });
  restoreDns = () => resolve.mockRestore();
  const tlsConnector: { connect(options: Pick<tls.ConnectionOptions, "host" | "lookup">): tls.TLSSocket } = tls;
  const connect = spyOn(tlsConnector, "connect").mockImplementation((options) => {
    const socket = new tls.TLSSocket(new Socket());
    queueMicrotask(() => {
      if (!options.host || !options.lookup) {
        socket.destroy(new Error("Fixture expected a guarded DNS lookup"));
        return;
      }
      beforeConnectLookup?.();
      options.lookup(options.host, { all: true, hints: ADDRCONFIG }, (error, addresses) => {
        if (!error && Array.isArray(addresses)) checked.push(...addresses);
        socket.destroy(error ?? fixtureChecked);
      });
    });
    return socket;
  });
  restoreTls = () => connect.mockRestore();
});

afterEach(() => {
  restoreDns();
  restoreTls();
  for (const key of env) {
    const value = previousEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

function setAnswers(origin: string, ...addresses: string[]) {
  answers[new URL(origin).hostname] = addresses;
}

async function expectBlockedAtBoth(origin: string, appHostOrigin?: string, activated = false) {
  await expect(assertLocalManagedMcpUrl(origin, appHostOrigin)).rejects.toBeInstanceOf(LocalManagedMcpPrivateUrlError);
  const response = createLocalManagedMcpGuardedFetch(appHostOrigin)(origin);
  if (activated) await expect(response).rejects.toBeInstanceOf(LocalManagedMcpPrivateUrlError);
  else await expect(response).rejects.toMatchObject({ cause: expect.any(LocalManagedMcpPrivateUrlError) });
  expect(checked).toEqual([]);
}

test.each(privateAddresses)("allows activated Enterprise DNS address %s at preflight and connect time", async (address) => {
  setAnswers(API, address);
  await expect(assertLocalManagedMcpUrl(API, API)).resolves.toBeUndefined();
  await expect(createLocalManagedMcpGuardedFetch(API)(API)).rejects.toMatchObject({ cause: fixtureChecked });
  expect(checked).toEqual([{ address, family: isIP(address) }]);
});

test.each(forbiddenAddresses)("blocks activated Enterprise DNS address %s under default policy", async (address) => {
  setAnswers(API, address);
  await expectBlockedAtBoth(API, API, true);
});

test.each(["OPENWORK_ALLOW_PRIVATE_MCP_URLS", "OPENWORK_DEV_MODE"] as const)(
  "preserves %s loopback override for activated Enterprise origins",
  async (envKey) => {
    process.env[envKey] = "1";
    setAnswers(API, "127.0.0.1");
    await expect(assertLocalManagedMcpUrl(API, API)).resolves.toBeUndefined();
    await expect(createLocalManagedMcpGuardedFetch(API)(API)).rejects.toMatchObject({ cause: fixtureChecked });
    expect(checked).toEqual([{ address: "127.0.0.1", family: 4 }]);
  },
);

test("rejects a mixed lookup after preflight passed", async () => {
  setAnswers(API, "10.10.1.10");
  await expect(assertLocalManagedMcpUrl(API, API)).resolves.toBeUndefined();
  setAnswers(API, "10.10.1.10", "169.254.169.254");
  await expectBlockedAtBoth(API, API, true);
});

test("rejects a blocked IPv6 answer even with an IPv4-only DNS hint from the connector", async () => {
  setAnswers(API, "10.10.1.10", "fd00:ec2::254");
  await expectBlockedAtBoth(API, API, true);
});

test("the App Host reports unsafe_server_url when connect-time DNS rejects a previously allowed endpoint", async () => {
  process.env.OPENWORK_RUNTIME_DB = join(dir, "runtime.sqlite");
  process.env.OPENCODE_CONFIG_DIR = join(dir, "opencode-global");
  writeFileSync(join(dir, "opencode.json"), JSON.stringify({ mcp: { fixture: { type: "remote", url: API } } }));
  const serverConfig: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "test", hostToken: "host-test", configPath: join(dir, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [], readOnly: false,
    startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  setAnswers(API, "10.10.1.10");
  let reachedConnect = false;
  beforeConnectLookup = () => {
    reachedConnect = true;
    setAnswers(API, "10.10.1.10", "169.254.169.254");
  };
  await expect(resolveMcpAppResource({
    serverConfig, workspaceId: "ws_private_dns", workspaceRoot: dir, projectedToolName: "fixture_open_app",
  })).rejects.toMatchObject({ code: "unsafe_server_url" });
  expect(reachedConnect).toBe(true);
  expect(checked).toEqual([]);
});

test("does not grant the carve-out before activation, to the default guard, or across origins", async () => {
  setAnswers(API, "10.10.1.10");
  setAnswers(OTHER, "10.10.1.10");
  await expectBlockedAtBoth(API);
  await expectBlockedAtBoth(OTHER, OTHER);
  await expectBlockedAtBoth(`${API}:8443`, API, true);
  await expect(createLocalManagedMcpGuardedFetch(API)(OTHER)).rejects.toBeInstanceOf(LocalManagedMcpPrivateUrlError);
  writeBootstrap(false);
  await expectBlockedAtBoth(API, API);
});

test("keeps the existing explicit private URL override for other callers", async () => {
  process.env.OPENWORK_ALLOW_PRIVATE_MCP_URLS = "1";
  setAnswers(OTHER, "10.10.1.10");
  await expect(assertLocalManagedMcpUrl(OTHER, OTHER)).resolves.toBeUndefined();
  await expect(createLocalManagedMcpGuardedFetch()(OTHER)).rejects.toMatchObject({ cause: fixtureChecked });
  expect(checked).toEqual([{ address: "10.10.1.10", family: 4 }]);
});

async function withRedirect(target: string, check: () => Promise<void>) {
  const fixture = new MockAgent();
  fixture.disableNetConnect();
  fixture.get(API).intercept({ path: "/" }).reply(302, "", { headers: { location: target } });
  const dispatch = Agent.prototype.dispatch;
  const redirect = spyOn(Agent.prototype, "dispatch").mockImplementation(function (this: Agent, options, handler) {
    if (String(options.origin) === API && options.path === "/start") {
      return fixture.dispatch({ ...options, path: "/" }, handler);
    }
    return dispatch.call(this, options, handler);
  });
  try {
    await check();
    fixture.assertNoPendingInterceptors();
  } finally {
    redirect.mockRestore();
    await fixture.close();
  }
}

test("keeps the carve-out on a same-origin redirect", async () => {
  setAnswers(API, "10.10.1.10");
  await withRedirect("/next", async () => {
    await expect(createLocalManagedMcpGuardedFetch(API)(`${API}/start`)).rejects.toMatchObject({ cause: fixtureChecked });
    expect(checked).toEqual([{ address: "10.10.1.10", family: 4 }]);
  });
});

test.each([OTHER, WEB, `${API}:8443`])("does not carry the carve-out on a redirect to %s", async (target) => {
  process.env.OPENWORK_ALLOW_PRIVATE_MCP_URLS = "1";
  setAnswers(target, "10.10.1.10");
  await withRedirect(target, async () => {
    await expect(createLocalManagedMcpGuardedFetch(API)(`${API}/start`)).rejects.toBeInstanceOf(LocalManagedMcpPrivateUrlError);
    expect(checked).toEqual([]);
  });
});
