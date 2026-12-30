import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { writeDenSettings, clearDenSession } = await import("../src/app/lib/den");
const { clearCloudInventoryCache } = await import("../src/react-app/domains/connections/cloud-inventory-cache");
const { useOrgMcpConnections } = await import("../src/react-app/domains/connections/use-org-mcp-connections");

const connectionId = "emc_test";
const authorizeUrl = "https://provider.example.test/authorize";
const oldConnectedAt = "2026-12-23T15:00:00.000Z";
const newConnectedAt = "2026-12-23T15:00:01.000Z";
let root: Root | undefined;
let current: ReturnType<typeof useOrgMcpConnections>;

function Harness() {
  current = useOrgMcpConnections();
  return null;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  mock.restore();
  clearDenSession({ includeBaseUrls: true });
  clearCloudInventoryCache();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

async function mount(reauthorizeSupported?: boolean, credentialMode: "per_member" | "shared" = "per_member", connectedForMe = true) {
  writeDenSettings({ baseUrl: "https://den.example.test", authToken: "app-session", activeOrgId: "org_test" }, { persistBootstrap: false });
  const calls: string[] = [];
  let credentialSaved = connectedForMe;
  let connectedAt = connectedForMe ? oldConnectedAt : null;
  let check: (() => unknown) | undefined;
  const setInterval = window.setInterval.bind(window);
  spyOn(window, "setInterval").mockImplementation((callback, delay, ...args) => {
    if (delay !== 2000 || typeof callback !== "function") return setInterval(callback, delay, ...args);
    check = () => callback(...args);
    return -1;
  });
  const open = spyOn(window, "open").mockReturnValue(null);
  spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/v1/mcp-connections")) {
      return Response.json({ connections: [{
        id: connectionId, name: "Sample", url: "https://provider.example.test/mcp", authType: "oauth", credentialMode,
        connected: Boolean(connectedAt), connectedForMe: Boolean(connectedAt), connectedAt, reauthorizeSupported,
      }] });
    }
    if (path.endsWith(`/v1/mcp-connections/${connectionId}/disconnect-my-account`)) {
      calls.push(`${init?.method} disconnect`);
      credentialSaved = false;
      connectedAt = null;
      return Response.json({ ok: true });
    }
    if (path.endsWith(`/v1/mcp-connections/${connectionId}/connect/start`)) {
      calls.push(`${init?.method} start`);
      return reauthorizeSupported || !credentialSaved
        ? Response.json({ status: "needs_auth", authorizeUrl })
        : Response.json({ status: "connected", authorizeUrl: null });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  root = createRoot(document.createElement("div"));
  await act(async () => root?.render(<Harness />));
  return {
    calls, open,
    poll: async (timestamp: string | null) => {
      connectedAt = timestamp;
      await act(async () => { await check?.(); });
    },
    hasSavedCredential: () => credentialSaved,
  };
}

for (const supported of [undefined, false, true]) {
  test(`explicit reconnect with reauthorizeSupported=${supported} waits for a newer credential`, async () => {
    const server = await mount(supported);
    const complete = mock(() => {});
    expect(current.connections[0]?.reauthorizeSupported).toBe(supported === true);
    expect(server.calls).toEqual([]);
    await act(async () => current.connect(connectionId, { forceFreshAuthorization: true, onReady: { isCurrent: () => true, complete } }));
    expect(server.calls).toEqual(supported ? ["GET start"] : ["POST disconnect", "GET start"]);
    expect(server.hasSavedCredential()).toBe(supported === true);
    expect(server.open).toHaveBeenCalledWith(authorizeUrl, "_blank", "noopener,noreferrer");
    expect(current.connectingId).toBe(connectionId);
    await server.poll(oldConnectedAt);
    expect(complete).not.toHaveBeenCalled();
    expect(current.connectingId).toBe(connectionId);
    await server.poll(newConnectedAt);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(current.connectingId).toBeNull();
  });
}

test.each([
  { reconnect: false, mode: "per_member", connected: true },
  { reconnect: true, mode: "shared", connected: true },
  { reconnect: true, mode: "per_member", connected: false },
] as const)("legacy start does not disconnect outside a connected per-member reconnect: %j", async ({ reconnect, mode, connected }) => {
  const server = await mount(undefined, mode, connected);
  await act(async () => current.connect(connectionId, { forceFreshAuthorization: reconnect }));
  expect(server.calls).toEqual(["GET start"]);
});
