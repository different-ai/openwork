import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApprovalService } from "../src/approvals.js";
import { ReloadEventStore } from "../src/events.js";
import { matchRoute, type Route } from "../src/routes/registry.js";
import { registerSandboxStatusRoutes } from "../src/routes/sandbox-status.js";
import { createSandboxSupport } from "../src/sandbox-support.js";
import { startServer } from "../src/server.js";
import { TokenService } from "../src/tokens.js";
import type { ServerConfig } from "../src/types.js";
import { UiControlMailbox } from "../src/ui-control.js";
import { createWindowsSandboxSetup } from "../src/windows-sandbox-setup.js";

type Facts = { feature: number | null; hypervisor: boolean | null; firmware: boolean | null };
const ready: Facts = { feature: 1, hypervisor: true, firmware: false };
const featureOff: Facts = { feature: 2, hypervisor: false, firmware: true };
const allowed = async () => ({ available: true, scope: "org" });

beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });

function windows(initial: Facts | Error, library = true) {
  let facts = initial;
  const probes: string[] = [];
  const changes: { finish: (code: number, next?: Facts) => void }[] = [];
  const setup = createWindowsSandboxSetup({
    libraryPresent: async () => library,
    powershell: script => {
      if (script.includes("RunAs")) {
        return new Promise(resolve => changes.push({ finish: (code, next) => { facts = next ?? facts; resolve({ code, stdout: "" }); } }));
      }
      probes.push(script);
      return facts instanceof Error ? Promise.reject(facts) : Promise.resolve({ code: 0, stdout: JSON.stringify(facts) });
    },
  });
  return { setup, probes, changes };
}

test.each([
  ["everything on", ready, true, "ready"],
  ["firmware reported off only because the hypervisor runs", { ...ready, firmware: false }, true, "ready"],
  ["feature off, hypervisor off", featureOff, false, "turn_on"],
  ["feature off while WSL already runs the hypervisor", { feature: 2, hypervisor: true, firmware: false }, false, "turn_on"],
  ["feature removed from the image", { feature: 3, hypervisor: false, firmware: true }, false, "turn_on"],
  ["feature on, restart outstanding", { feature: 1, hypervisor: false, firmware: true }, true, "restart"],
  ["feature on, library not there yet", ready, false, "restart"],
  ["virtualization off in firmware", { feature: 1, hypervisor: false, firmware: false }, true, "firmware"],
  ["incomplete answer with the library", { feature: null, hypervisor: true, firmware: null }, true, "ready"],
  ["incomplete answer without the library", { feature: null, hypervisor: true, firmware: null }, false, "unknown"],
] satisfies [string, Facts, boolean, string][])("readiness: %s", async (_name, facts, library, state) => {
  expect(await windows(facts, library).setup.readiness()).toEqual({ state, failure: null });
});

test("a blocked PowerShell keeps the earlier library check instead of blocking the sandbox", async () => {
  expect(await windows(new Error("blocked"), true).setup.readiness()).toMatchObject({ state: "ready" });
  expect(await windows(new Error("blocked"), false).setup.readiness()).toMatchObject({ state: "unknown" });
});

test("a known answer is reused until setup changes it", async () => {
  const f = windows(featureOff);
  await Promise.all([f.setup.readiness(), f.setup.readiness()]);
  await f.setup.readiness();
  expect(f.probes).toHaveLength(1);
});

test("turning it on runs once, then asks for a restart without probing again", async () => {
  const f = windows(featureOff);
  await f.setup.readiness();
  f.setup.turnOn();
  f.setup.turnOn();
  expect(f.changes).toHaveLength(1);
  expect(await f.setup.readiness()).toEqual({ state: "turning_on", failure: null });
  f.changes[0].finish(3010);
  await vi.waitFor(async () => expect(await f.setup.readiness()).toEqual({ state: "restart", failure: null }));
});

test("a computer that needs no restart becomes ready", async () => {
  const f = windows({ feature: 2, hypervisor: true, firmware: false });
  f.setup.turnOn();
  f.changes[0].finish(0, ready);
  await vi.waitFor(async () => expect(await f.setup.readiness()).toEqual({ state: "ready", failure: null }));
});

test.each([
  ["a declined prompt", 1223, "declined"],
  ["a Windows error", 5, "failed"],
  ["success that changed nothing", 0, "failed"],
])("%s leaves the button available and says why", async (_name, code, failure) => {
  const f = windows(featureOff);
  f.setup.turnOn();
  f.changes[0].finish(code);
  await vi.waitFor(async () => expect(await f.setup.readiness()).toEqual({ state: "turn_on", failure }));
  f.setup.turnOn();
  expect(f.changes).toHaveLength(2);
});

const config: ServerConfig = {
  host: "127.0.0.1", port: 0, token: "client", hostToken: "host", approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [],
  authorizedRoots: [], readOnly: false, startedAt: 0, tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
};

test("support never probes Windows while the organization has it off", async () => {
  const f = windows(featureOff);
  const read = (available: boolean, scope: string) => createSandboxSupport(config, { platform: "win32", access: async () => ({ available, scope }), setup: f.setup }).read();
  expect(await read(false, "org")).toMatchObject({ state: "unavailable", message: "The sandbox isn't available on this Windows computer yet." });
  expect(await read(false, "unverified")).toMatchObject({ state: "unavailable", message: "OpenWork couldn't check whether the sandbox is available." });
  expect(f.probes).toHaveLength(0);
});

test("support loads the real runtime before calling Windows ready", async () => {
  const missing = Object.assign(new Error("cannot open shared library"), { code: "ERR_DLOPEN_FAILED" });
  const support = (loadRuntime: () => Promise<unknown>) => createSandboxSupport(config, { platform: "win32", access: allowed, setup: windows(ready).setup, check: async () => undefined, loadRuntime }).read();
  expect(await support(async () => undefined)).toEqual({ state: "ready", message: null, action: null });
  expect(await support(async () => { throw missing; })).toMatchObject({ state: "unavailable" });
});

test("other computers report the platform check and never touch Windows setup", async () => {
  const setup = { readiness: vi.fn(), turnOn: vi.fn() };
  const support = (check: () => Promise<void>) => createSandboxSupport(config, { platform: "darwin", setup, check });
  expect(await support(async () => undefined).read()).toMatchObject({ state: "ready" });
  expect(await support(async () => { throw new Error("no virtualization"); }).turnOn()).toMatchObject({ state: "unavailable" });
  expect(setup.readiness).not.toHaveBeenCalled();
  expect(setup.turnOn).not.toHaveBeenCalled();
});

test("Linux keeps finding out when the sandbox starts", async () => {
  const check = vi.fn();
  expect(await createSandboxSupport(config, { platform: "linux", check }).read()).toEqual({ state: "unchecked", message: null, action: null });
  expect(check).not.toHaveBeenCalled();
});

test("only OpenWork on the same computer can start Windows setup", async () => {
  const f = windows(featureOff);
  const routes: Route[] = [];
  registerSandboxStatusRoutes({
    routes, config, requireClientScope: () => undefined, resolveWorkspaceWithoutBootstrap: async () => { throw new Error("unused"); },
    support: createSandboxSupport(config, { platform: "win32", access: allowed, setup: f.setup }),
  });
  const hit = async (method: string, path: string, auth: string, headers: Record<string, string> = {}) => {
    const url = new URL(`http://localhost${path}`);
    const route = matchRoute(routes, method, path);
    if (!route) throw new Error("Missing route");
    expect(route.auth).toBe(auth);
    const response = await route.handler({ url, params: {}, request: new Request(url, { method, headers }), config,
      approvals: new ApprovalService(config.approval), reloadEvents: new ReloadEventStore(), uiControl: new UiControlMailbox(), tokens: new TokenService(config) });
    return response.json();
  };
  expect(await hit("GET", "/sandbox-support", "client")).toMatchObject({ state: "turn_on", canTurnOn: false, action: "Open OpenWork on that computer to turn it on." });
  expect(await hit("GET", "/sandbox-support", "client", { "x-openwork-host-token": "host" })).toMatchObject({ state: "turn_on", canTurnOn: true });
  expect(f.changes).toHaveLength(0);
  expect(await hit("POST", "/sandbox-support/turn-on", "host-token")).toMatchObject({ state: "turning_on", canTurnOn: false });
  expect(f.changes).toHaveLength(1);
});

test("the server serves support to a client and refuses setup without the computer's own token", async () => {
  const root = await mkdtemp(join(tmpdir(), "sandbox-support-"));
  const server = await startServer({ ...config, configPath: join(root, "server.json"), trustedDenOrigin: "http://127.0.0.1:1", startedAt: Date.now() }, { deferManagedEngineStartup: true });
  const call = (path: string, method: string, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { authorization: `Bearer ${config.token}`, ...headers } });
  try {
    const response = await call("/sandbox-support", "GET");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ canTurnOn: false });
    expect((await call("/sandbox-support/turn-on", "POST")).status).toBe(401);
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
});
