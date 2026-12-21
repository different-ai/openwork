/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { HostedWebRuntime } from "../src/react-app/kernel/hosted-web-runtime";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
const mounted: { root: Root | null; container: HTMLDivElement | null } = { root: null, container: null };

beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "https://web.example.test/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  const { setHostedWebRuntimeSource } = await import("../src/react-app/kernel/hosted-web-runtime");
  await act(async () => mounted.root?.unmount());
  mounted.root = null;
  mounted.container?.remove();
  mounted.container = null;
  setHostedWebRuntimeSource(null);
  Reflect.deleteProperty(window, "__OPENWORK_GATEWAY__");
  window.localStorage.clear();
});

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  if (ownsDom) await GlobalRegistrator.unregister();
});

function signInToHostedWeb() {
  Object.defineProperty(window, "__OPENWORK_GATEWAY__", { value: { version: 1, denBaseUrl: "https://den.example.test" }, configurable: true });
  window.localStorage.setItem("openwork.den.authToken", "den-token");
  window.localStorage.setItem("openwork.den.activeOrgId", "org_1");
  window.localStorage.setItem("openwork.den.activeOrgName", "Example");
}

function runtimeSource(initial: HostedWebRuntime) {
  const state: { runtime: HostedWebRuntime; listeners: Set<() => void> } = { runtime: initial, listeners: new Set() };
  return {
    source: {
      read: () => state.runtime,
      subscribe: (listener: () => void) => {
        state.listeners.add(listener);
        return () => { state.listeners.delete(listener); };
      },
    },
    set(next: HostedWebRuntime) {
      state.runtime = next;
      for (const listener of [...state.listeners]) listener();
    },
  };
}

async function settle() {
  await act(async () => { for (let turn = 0; turn < 40; turn += 1) await Promise.resolve(); });
}

async function render(node: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted.root = root;
  mounted.container = container;
  await act(async () => root.render(node));
  await settle();
  return container;
}

async function recordStartupRequests() {
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { ServerProvider } = await import("../src/react-app/kernel/server-provider");
  const { CloudWorkspaceStatusProvider } = await import("../src/react-app/shell/cloud-workspace-overlay");
  const { useEngineRouting } = await import("../src/react-app/shell/use-engine-routing");
  const requests: string[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(url.pathname);
    if (url.pathname.endsWith("/v1/cloud/instance")) return Response.json({ status: "ready", url: "https://web.example.test" });
    if (url.pathname.endsWith("/health")) return Response.json({ healthy: true, version: "1" });
    return Response.json({ enabled: false, chatRouting: false });
  });
  function EngineRouting() {
    useEngineRouting(true);
    return null;
  }
  try {
    await render(
      <ServerProvider defaultUrl="https://web.example.test/opencode">
        <DenAuthContext.Provider value={{
          status: "signed_in", isSignedIn: true, user: null, error: null, refresh: async () => {},
          verifiedIdentity: { principalId: "member_1", organizationId: "org_1" },
        }}>
          <CloudWorkspaceStatusProvider>
            <EngineRouting />
          </CloudWorkspaceStatusProvider>
        </DenAuthContext.Provider>
      </ServerProvider>,
    );
    await act(async () => mounted.root?.unmount());
    mounted.root = null;
    return [...requests].sort();
  } finally {
    fetchSpy.mockRestore();
  }
}

test("with Cloud chats off, hosted Web makes the same computer requests as before", async () => {
  const { setHostedWebRuntimeSource } = await import("../src/react-app/kernel/hosted-web-runtime");
  signInToHostedWeb();
  const before = await recordStartupRequests();
  expect(before).toEqual(["/api/den/v1/cloud/instance", "/experimental/engine-v2-preview/status", "/opencode/global/health"]);

  setHostedWebRuntimeSource(runtimeSource("workspace").source);
  expect(await recordStartupRequests()).toEqual(before);
});

test("with Cloud chats on, hosted Web asks for no computer, health check or engine routing", async () => {
  const { setHostedWebRuntimeSource } = await import("../src/react-app/kernel/hosted-web-runtime");
  signInToHostedWeb();
  setHostedWebRuntimeSource(runtimeSource("cloud").source);
  expect(await recordStartupRequests()).toEqual([]);
});

test("nothing wakes the computer while the flag is unknown, and a flag-off answer then makes the usual requests", async () => {
  const { setHostedWebRuntimeSource } = await import("../src/react-app/kernel/hosted-web-runtime");
  signInToHostedWeb();
  const usual = await recordStartupRequests();
  const runtime = runtimeSource("pending");
  setHostedWebRuntimeSource(runtime.source);

  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { ServerProvider } = await import("../src/react-app/kernel/server-provider");
  const { CloudWorkspaceStatusProvider } = await import("../src/react-app/shell/cloud-workspace-overlay");
  const requests: string[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(url.pathname);
    if (url.pathname.endsWith("/v1/cloud/instance")) return Response.json({ status: "ready", url: "https://web.example.test" });
    return Response.json({ healthy: true, version: "1" });
  });
  try {
    await render(
      <ServerProvider defaultUrl="https://web.example.test/opencode">
        <DenAuthContext.Provider value={{
          status: "signed_in", isSignedIn: true, user: null, error: null, refresh: async () => {},
          verifiedIdentity: { principalId: "member_1", organizationId: "org_1" },
        }}>
          <CloudWorkspaceStatusProvider><span /></CloudWorkspaceStatusProvider>
        </DenAuthContext.Provider>
      </ServerProvider>,
    );
    expect(requests).toEqual([]);

    await act(async () => runtime.set("workspace"));
    await settle();
    expect([...requests].sort()).toEqual(usual.filter((path) => !path.includes("engine")));
  } finally {
    fetchSpy.mockRestore();
  }
});

test("the access gate keeps the workspace closed until the flag is known", async () => {
  const { setHostedWebRuntimeSource } = await import("../src/react-app/kernel/hosted-web-runtime");
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const { OpenWorkWebAccessGate } = await import("../src/react-app/domains/cloud/openwork-web-access-gate");
  signInToHostedWeb();
  const runtime = runtimeSource("pending");
  setHostedWebRuntimeSource(runtime.source);
  const requests: string[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(url.pathname);
    if (url.pathname.endsWith("/v1/org")) return Response.json({ capabilities: { openworkWeb: true } });
    return Response.json({ billing: { stripe: { web: { hasAccess: true, accessSource: "subscription", hasEligibleSubscription: true, memberHasAccess: true } } } });
  });
  try {
    const container = await render(
      <PlatformProvider value={createDefaultPlatform()}>
        <DenAuthContext.Provider value={{
          status: "signed_in", isSignedIn: true, user: null, error: null, refresh: async () => {},
          verifiedIdentity: { principalId: "member_1", organizationId: "org_1" },
        }}>
          <OpenWorkWebAccessGate><div data-workspace-routes /></OpenWorkWebAccessGate>
        </DenAuthContext.Provider>
      </PlatformProvider>,
    );
    expect(requests).toContain("/api/den/v1/org");
    expect(container.querySelector("[data-workspace-routes]")).toBeNull();
    expect(container.querySelector('[data-testid="web-startup-screen"]')?.textContent).toContain("Checking workspace access");

    await act(async () => runtime.set("cloud"));
    await settle();
    expect(container.querySelector("[data-workspace-routes]")).not.toBeNull();
  } finally {
    fetchSpy.mockRestore();
  }
});
