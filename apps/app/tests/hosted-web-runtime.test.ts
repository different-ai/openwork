import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";

beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "https://web.example.test/" });
});

afterEach(async () => {
  const { setHostedWebRuntimeSource } = await import("../src/react-app/kernel/hosted-web-runtime");
  setHostedWebRuntimeSource(null);
  Reflect.deleteProperty(window, "__OPENWORK_GATEWAY__");
  window.localStorage.clear();
});

afterAll(async () => {
  if (ownsDom) await GlobalRegistrator.unregister();
});

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: Error) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

type Member = import("../src/react-app/shell/hosted-web-runtime-source").HostedWebMember;

async function memberSource(initial: Member) {
  const { createHostedWebRuntimeSource } = await import("../src/react-app/shell/hosted-web-runtime-source");
  const state: { member: Member; changed: (() => void) | null; watchers: number } = { member: initial, changed: null, watchers: 0 };
  const source = createHostedWebRuntimeSource({
    member: () => state.member,
    watch: (listener) => {
      state.changed = listener;
      state.watchers += 1;
      return () => { state.changed = null; state.watchers -= 1; };
    },
  });
  return { source, state };
}

const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

test("chat readiness follows the verified account and cannot change the computer entitlement", async () => {
  const { parseDenOpenWorkWebAccess } = await import("../src/app/lib/den");
  const { resolveOpenWorkWebAccessGateState: resolve } = await import("../src/react-app/domains/cloud/openwork-web-access-state");
  const input = {
    gatewayMode: true, authStatus: "signed_in" as const, authToken: "fixture", organizationId: "team",
    verifiedIdentity: { principalId: "member", organizationId: "team" }, expectedScope: "current", chatRuntime: true,
  };
  const web = { hasAccess: false, accessSource: null, memberHasAccess: false, memberCanChat: true, chatReady: false };
  const access = parseDenOpenWorkWebAccess({ billing: { stripe: { web } } });
  expect(access).toEqual(web);
  const check = { ...web, scope: "current", state: "denied" as const };
  expect(resolve({ ...input, check })).toBe("chat_unavailable");
  expect(resolve({ ...input, check: { ...check, scope: "other" } })).toBe("checking");
  expect(resolve({ ...input, check: { ...check, memberCanChat: false } })).toBe("not_assigned");
  expect(resolve({ ...input, check: { ...check, chatReady: true } })).toBe("granted");
  expect(resolve({ ...input, check: { ...check, chatReady: true }, chatRuntime: false })).toBe("denied");
});

test("a signed-out visitor stays on the workspace runtime without reading the flag", async () => {
  const { source } = await memberSource({ state: "signed-out" });
  const stop = source.subscribe(() => undefined);
  expect(source.read()).toBe("workspace");
  stop();
});

test("the runtime stays pending until the member is verified and the flag answers", async () => {
  const flag = deferred<boolean>();
  let reads = 0;
  const { source, state } = await memberSource({ state: "verifying" });
  const seen: string[] = [];
  const stop = source.subscribe(() => seen.push(source.read()));
  expect(source.read()).toBe("pending");
  expect(reads).toBe(0);

  state.member = { state: "verified", key: "member-1", cloudChats: () => { reads += 1; return flag.promise; } };
  state.changed?.();
  expect(source.read()).toBe("pending");
  expect(reads).toBe(1);

  flag.resolve(true);
  await flag.promise;
  await Promise.resolve();
  expect(source.read()).toBe("cloud");
  expect(seen.at(-1)).toBe("cloud");

  state.changed?.();
  expect(reads).toBe(2);
  expect(source.read()).toBe("cloud");
  stop();
  expect(state.watchers).toBe(0);
});

test("an explicit off decision opens the workspace; a failed check stays closed and can recover in place", async () => {
  const off = await memberSource({ state: "verified", key: "off", cloudChats: async () => false });
  off.source.subscribe(() => undefined);
  await Promise.resolve();
  await Promise.resolve();
  expect(off.source.read()).toBe("workspace");

  const failed = await memberSource({ state: "verified", key: "failed", cloudChats: async () => { throw new Error("offline"); } });
  failed.source.subscribe(() => undefined);
  await Promise.resolve();
  await Promise.resolve();
  expect(failed.source.read()).toBe("pending");
  expect(failed.source.failed?.()).toBe(true);
  failed.state.member = { state: "verified", key: "failed", cloudChats: async () => true };
  failed.source.retry?.();
  expect(failed.source.failed?.()).toBe(false);
  expect(failed.source.read()).toBe("pending");
  await settle();
  expect(failed.source.read()).toBe("cloud");
});

test("the decision is kept for the member and read again for another member", async () => {
  const { source, state } = await memberSource({ state: "verified", key: "a", cloudChats: async () => true });
  source.subscribe(() => undefined);
  await Promise.resolve();
  await Promise.resolve();
  expect(source.read()).toBe("cloud");

  state.member = { state: "verified", key: "b", cloudChats: async () => false };
  state.changed?.();
  expect(source.read()).toBe("pending");
  await Promise.resolve();
  await Promise.resolve();
  expect(source.read()).toBe("workspace");

  state.member = { state: "verified", key: "a", cloudChats: async () => { throw new Error("offline"); } };
  state.changed?.();
  expect(source.read()).toBe("cloud");
  await settle();
  expect(source.read()).toBe("cloud");
  expect(source.ended?.()).toBe(false);
});

test("a remembered workspace never starts a computer before identity and settings are confirmed", async () => {
  window.localStorage.setItem("openwork.hostedWebRuntime", JSON.stringify({ "web|org": "workspace" }));
  const flag = deferred<boolean>();
  const { source, state } = await memberSource({ state: "verifying" });
  source.subscribe(() => undefined);
  expect(source.read()).toBe("pending");
  state.member = { state: "verified", key: "m", cloudChats: () => flag.promise };
  state.changed?.();
  expect(source.read()).toBe("pending");
  flag.resolve(false);
  await settle();
  expect(source.read()).toBe("workspace");
});

test("the current member's Cloud decision replaces old browser settings without a restart", async () => {
  window.localStorage.setItem("openwork.hostedWebRuntime", JSON.stringify({ "web|org": "workspace" }));
  const { source, state } = await memberSource({ state: "verifying" });
  source.subscribe(() => undefined);
  expect(source.read()).toBe("pending");
  state.member = { state: "verified", key: "m", cloudChats: async () => true };
  state.changed?.();
  expect(source.read()).toBe("pending");
  await settle();
  expect(source.read()).toBe("cloud");
});

test("turning the flag off while a Cloud page is open keeps the page on Cloud, reports that it ended and stops asking", async () => {
  let enabled = true;
  let reads = 0;
  const { source, state } = await memberSource({ state: "verified", key: "m", cloudChats: async () => { reads += 1; return enabled; } });
  const seen: boolean[] = [];
  source.subscribe(() => seen.push(source.ended?.() ?? false));
  await settle();
  expect(source.read()).toBe("cloud");
  expect(source.ended?.()).toBe(false);
  enabled = false;
  state.changed?.();
  await settle();
  expect(source.read()).toBe("cloud");
  expect(source.ended?.()).toBe(true);
  expect(seen.at(-1)).toBe(true);
  const before = reads;
  state.changed?.();
  await settle();
  expect(reads).toBe(before);
});

test("turning the flag on while a workspace page is open changes nothing until the next load", async () => {
  let enabled = false;
  const { source, state } = await memberSource({ state: "verified", key: "m", cloudChats: async () => enabled });
  source.subscribe(() => undefined);
  await settle();
  expect(source.read()).toBe("workspace");
  enabled = true;
  state.changed?.();
  await settle();
  expect(source.read()).toBe("workspace");
  expect(source.ended?.()).toBe(false);
});

test("outside hosted Web the runtime is always the workspace, whatever the source says", async () => {
  const { readHostedWebRuntime, setHostedWebRuntimeSource, settledHostedWebRuntime } = await import("../src/react-app/kernel/hosted-web-runtime");
  setHostedWebRuntimeSource({ read: () => "cloud", subscribe: () => () => undefined });
  expect(readHostedWebRuntime()).toBe("workspace");
  expect(await settledHostedWebRuntime()).toBe("workspace");
});

test("hosted Web keeps today’s gateway connection when the flag is off and reports the Cloud engine when it is on", async () => {
  const { setHostedWebRuntimeSource } = await import("../src/react-app/kernel/hosted-web-runtime");
  const { resolveOpenworkConnection } = await import("../src/react-app/shell/openwork-connection");
  Object.defineProperty(window, "__OPENWORK_GATEWAY__", { value: { version: 1 }, configurable: true });
  window.localStorage.setItem("openwork.den.authToken", "den-token");
  const gateway = {
    normalizedBaseUrl: window.location.origin,
    resolvedToken: "den-token",
    resolvedHostToken: "",
    hostInfo: null,
    source: "gateway" as const,
  };

  expect(await resolveOpenworkConnection()).toEqual(gateway);

  setHostedWebRuntimeSource({ read: () => "workspace", subscribe: () => () => undefined });
  expect(await resolveOpenworkConnection()).toEqual(gateway);

  setHostedWebRuntimeSource({ read: () => "cloud", subscribe: () => () => undefined });
  expect(await resolveOpenworkConnection()).toEqual({
    normalizedBaseUrl: "", resolvedToken: "", resolvedHostToken: "", hostInfo: null, source: "cloud-engine",
  });
});

test("a connection asked for while the flag is unknown waits for the answer", async () => {
  const { setHostedWebRuntimeSource } = await import("../src/react-app/kernel/hosted-web-runtime");
  const { resolveOpenworkConnection } = await import("../src/react-app/shell/openwork-connection");
  Object.defineProperty(window, "__OPENWORK_GATEWAY__", { value: { version: 1 }, configurable: true });
  window.localStorage.setItem("openwork.den.authToken", "den-token");
  const state: { runtime: "pending" | "cloud"; listener: (() => void) | null } = { runtime: "pending", listener: null };
  setHostedWebRuntimeSource({
    read: () => state.runtime,
    subscribe: (listener) => { state.listener = listener; return () => { state.listener = null; }; },
  });

  let settled = false;
  const pending = resolveOpenworkConnection().then((connection) => { settled = true; return connection; });
  await Promise.resolve();
  await Promise.resolve();
  expect(settled).toBe(false);

  state.runtime = "cloud";
  state.listener?.();
  expect((await pending).source).toBe("cloud-engine");
  expect(state.listener).toBeNull();
});

test("the Cloud workspace keeps the engine scope as its id and resolves an endpoint with no server client", async () => {
  const { cloudWorkspaceConnection, engineChatRouting } = await import("../src/react-app/shell/cloud-workspace-connection");
  const { cloudEngineBaseUrl, cloudEngineScope, isCloudEngineBaseUrl } = await import("../src/react-app/kernel/cloud-engine");
  const { resolveWorkspaceEndpoint, hasServerClient } = await import("../src/app/lib/workspace-endpoint");
  const { routeSessionEndpoint } = await import("../src/react-app/shell/route-workspaces");
  const settings = { baseUrl: "https://den.example.test", apiBaseUrl: "https://api.example.test", authToken: " den-token ", activeOrgId: " org_1 " };

  expect(cloudWorkspaceConnection({ ...settings, authToken: null })).toBeNull();
  expect(cloudWorkspaceConnection({ ...settings, activeOrgId: null })).toBeNull();

  const cloud = cloudWorkspaceConnection(settings);
  if (!cloud) throw new Error("Expected a Cloud workspace");
  expect(cloud.workspace).toMatchObject({ id: cloudEngineScope("org_1"), displayNameResolved: "Cloud", path: "", workspaceType: "local" });
  expect(cloud.server.token).toBe("den-token");

  const endpoint = resolveWorkspaceEndpoint(cloud.workspace, cloud.server);
  if (!endpoint) throw new Error("Expected an endpoint");
  expect(endpoint.client).toBeNull();
  expect(hasServerClient(endpoint)).toBe(false);
  expect(endpoint.workspaceId).toBe(cloudEngineScope("org_1"));
  expect(endpoint.opencodeBaseUrl).toBe(cloudEngineBaseUrl(settings));
  expect(`${endpoint.mountedBaseUrl}/opencode2`).toBe(cloudEngineBaseUrl(settings));
  expect(isCloudEngineBaseUrl(endpoint.opencodeBaseUrl)).toBe(true);
  expect(engineChatRouting({}, endpoint)).toBe(true);
  expect(await routeSessionEndpoint(endpoint)).toBe(endpoint);

  const server = resolveWorkspaceEndpoint({ id: "ws_1" }, { baseUrl: "http://localhost:4100", token: "token-1" });
  if (!server) throw new Error("Expected a server endpoint");
  expect(hasServerClient(server)).toBe(true);
  expect(server.opencodeBaseUrl).toBe("http://localhost:4100/workspace/ws_1/opencode");
  expect(engineChatRouting({}, server)).toBeUndefined();
  expect(engineChatRouting({ [JSON.stringify([server.baseUrl, server.token])]: false }, server)).toBe(false);
  expect(engineChatRouting({}, null)).toBeUndefined();
});

test("only an explicit original Web session link opens the coding checkout", async () => {
  const { isOriginalWebChat } = await import("../src/react-app/shell/hosted-web-runtime-source");
  const original = (path: string) => isOriginalWebChat(new URL(path, "https://web.example.test"));
  expect(original("/session/ses_abc123?originalWebChat=1")).toBe(true);
  expect(original("/session/ses_abc123")).toBe(false);
  expect(original("/cloud-chats?originalWebChat=1")).toBe(false);
  expect(original("/session/other?originalWebChat=1")).toBe(false);
});
