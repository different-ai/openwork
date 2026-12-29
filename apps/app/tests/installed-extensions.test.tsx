import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useContext, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { extensionDigest, sha256, type ExtensionPin, type ExtensionRelease } from "@openwork/types/extensions";
import { compileClient } from "../../../packages/module-host/runtime/build.mjs";
import { interceptRequests } from "./composition-fetch";
import type { DenAuthStore } from "../src/react-app/kernel/den-auth-context";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { createRoot } = await import("react-dom/client");
const { writeDenSettings } = await import("../src/app/lib/den");
const { DenAuthContext, publishVerifiedDenIdentity } = await import("../src/react-app/kernel/den-auth-context");
const { InstalledBehavior, InstalledBehaviors } = await import("../src/react-app/kernel/modules/installed-behavior");
const { ModuleProvider } = await import("../src/react-app/kernel/modules/runtime");
const { useSourceUI, useSourceProblem } = await import("../src/react-app/kernel/modules/composition");
const { CompositionProvider } = await import("../src/react-app/shell/control/composition-provider");
const { extensionSession } = await import("../src/react-app/kernel/modules/installed-extensions");
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const actor = { organizationId: "org_01j00000000000000000000000", userId: "user", memberId: "member" };
const auth = {
  status: "signed_in", user: { id: actor.userId, email: "user@example.test", name: "User" }, isSignedIn: true,
  verifiedIdentity: { principalId: actor.userId, organizationId: actor.organizationId },
  error: null, refresh: async () => {},
} satisfies DenAuthStore;
const identity = { id: "demo", version: "1.0.0", name: "Demo" };
const manifest = {
  format: 1, ...identity, permissions: [], requiredPermissions: [],
  backend: { binding: "demo", descriptor: {
    protocol: "openwork.backend.v1", id: identity.id, revision: "v1", functions: [{
      name: "readBrief", description: "Read a brief", permissions: [], tool: false,
      input: { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false },
      output: { type: "string" },
    }],
  } },
} satisfies ExtensionRelease;
const code = await compileClient(() => `
  import { useState } from "react"
  import { createPortal } from "react-dom"
  import { Microphone } from "@openwork/ui/modules"
  import { readBrief } from "openwork:backend"
  function Page() {
    const [message, update] = useState(Microphone && createPortal ? "Read brief" : "No host")
    const onClick = () => readBrief({ name: "Demo" }, { request: "demo:1" }).then(update, () => update("Unavailable"))
    return <><textarea aria-label="Draft" /><button onClick={onClick}>{message}</button></>
  }
  export const sidebar = ({user}) => user.can(readBrief) ? {top:{label:"Demo",href:"@home"}} : null
  export const content = ({user}) => user.can(readBrief) ? {home:Page} : null
`, manifest, "client.tsx");
const release: ExtensionRelease = { ...manifest, client: { abi: 1, sha256: await sha256(code), code } };
const pin: ExtensionPin = { ...identity, client: true, digest: await extensionDigest(release), actions: ["rpc-demo.read-brief@1"], revision: 1 };
const path = "/api/den/v1/org/extensions";
const pinned = path + "/" + pin.id + "/1/" + pin.digest;
let cache: QueryClient;
let root: Root;
let host: HTMLDivElement;
let ui: ReturnType<typeof useSourceUI>;
let effort: React.ContextType<typeof InstalledBehavior>;
let choices: React.ContextType<typeof InstalledBehaviors>;

beforeEach(() => {
  window.localStorage.clear();
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  root = createRoot(host);
  writeDenSettings({ baseUrl: "https://den.example.test", authToken: "test-only", activeOrgId: actor.organizationId }, { persistBootstrap: false });
  publishVerifiedDenIdentity(auth.verifiedIdentity);
});
afterEach(async () => {
  await act(async () => root.unmount());
  cache.clear();
  publishVerifiedDenIdentity(null);
  window.localStorage.clear();
  mock.restore();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

function Native() {
  ui = useSourceUI();
  effort = useContext(InstalledBehavior);
  choices = useContext(InstalledBehaviors);
  const message = useSourceProblem();
  const page = ui?.resolved.pages[0];
  const Page = page?.item.render;
  return <>
    <input aria-label="Native" />
    {message && <div role="alert">{message}</div>}
    {ui && page && Page && <Page {...ui.props(page.source, page.node.id)} />}
  </>;
}

function preview(scope: string | null, reviewing: boolean, children: ReactNode) {
  return <CompositionProvider scope={scope} workspace="workspace" reviewing={reviewing}>{children}</CompositionProvider>;
}

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
}

async function show(key = "first") {
  await act(async () => root.render(<QueryClientProvider client={cache}>
    <MemoryRouter initialEntries={["/workspace/workspace/session"]}>
      <DenAuthContext value={auth}>
        <ModuleProvider key={key} enabled preview={preview}><Native /></ModuleProvider>
      </DenAuthContext>
    </MemoryRouter>
  </QueryClientProvider>));
  await settle();
}

async function refresh(key: string) {
  await act(async () => { await cache.refetchQueries({ queryKey: ["den", key] }); });
  await settle();
}

function server(reply?: (request: Request) => Promise<Response>) {
  const snapshots = new Map<string, unknown>([[pinned, { ...actor, pin, release }]]);
  const config = { granted: true, catalog: [pin], status: 200, availability: 200, snapshotStatus: 200, calls: 0, reads: 0, imports: 0, snapshots };
  interceptRequests(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname === "/api/den/v1/org/modules") return Response.json({ revision: 1, modules: [] });
    if (url.pathname === "/api/den/v1/billing/web") return Response.json({ billing: { stripe: { web: {
      hasAccess: true, memberHasAccess: true, accessSource: "complimentary", complimentaryAccess: true,
    } } } });
    if (url.pathname.startsWith(path)) {
      if (request.headers.get("authorization") !== "Bearer test-only" ||
          request.headers.get("x-openwork-org-id") !== actor.organizationId) return new Response(null, { status: 401 });
      if (url.pathname === path) {
        config.reads++;
        return Response.json({ ...actor, installations: config.catalog }, { status: config.availability });
      }
      if (snapshots.has(url.pathname)) {
        config.imports++;
        return Response.json(snapshots.get(url.pathname), { status: config.snapshotStatus });
      }
      if (url.pathname === pinned + "/call" && request.method === "POST") {
        const body = await request.json();
        if (body.action !== "rpc-demo.read-brief@1" || body.input.name !== "Demo" || body.request !== "demo:1") throw new Error("Wrong invocation");
        config.calls++;
        if (reply) return reply(request);
        return Response.json({ result: "Welcome!" }, { status: config.status });
      }
      throw new Error("Unpinned request");
    }
    return Response.json({
      view: "settings", organization: { id: actor.organizationId, name: "Sample", slug: "sample" },
      currentMember: { id: actor.memberId, userId: actor.userId, role: "member", isOwner: false, permissions: [] },
      features: { openworkModules: config.granted, cloudChats: true }, deploymentCapabilities: { deployment: "cloud" }, capabilities: { openworkWeb: true },
    });
  });
  return config;
}

test("the signed-in composition mounts a separately built React bundle, scopes RPC and withdraws a revoked member", async () => {
  const state = server();
  state.granted = false;
  await show();
  const native = host.querySelector("input");
  expect(native).toBeTruthy();
  expect(ui).toBeNull();
  expect(state.reads).toBe(0);
  state.granted = true;
  await refresh("module-member-access");
  expect(host.textContent).toBe("Read brief");
  expect(state.imports).toBe(1);
  expect(ui?.resolved.sidebar[0].node.owner).toBe("demo/main");
  expect(ui?.app.sources[0].digest).toBe(pin.digest);
  const active = ui;
  await act(async () => host.querySelector("button")?.click());
  await settle();
  expect(host.textContent).toBe("Welcome!");
  expect(state.calls).toBe(1);
  await refresh("installed-extensions");
  expect(state.imports).toBe(1);
  expect(host.textContent).toBe("Welcome!");
  state.granted = false;
  await refresh("module-member-access");
  expect(active?.current()).toBe(false);
  await expect(active?.props(pin.id, "demo").call(pin.actions[0], {})).rejects.toThrow();
  expect(state.calls).toBe(1);
  expect(host.querySelector("input")).toBe(native);
  expect(ui).toBeNull();
  expect(host.textContent).toBe("");
});

test("invalid input and transient service failures preserve edits and the selected pin without replaying requests", async () => {
  const state = server();
  await show();
  const active = ui;
  const draft = host.querySelector("textarea");
  if (!draft) throw new Error("The extension page did not mount.");
  draft.value = "Keep this note";
  for (const [index, status] of [400, 502, 504, 429].entries()) {
    state.status = status;
    await act(async () => host.querySelector("button")?.click());
    await settle();
    await refresh("installed-extensions");
    expect(host.textContent).toBe("Unavailable");
    expect(host.querySelector("textarea")).toBe(draft);
    expect(draft.value).toBe("Keep this note");
    expect(active?.current()).toBe(true);
    expect(state.calls).toBe(index + 1);
    expect(state.imports).toBe(1);
  }
  state.status = 200;
  await act(async () => host.querySelector("button")?.click());
  await settle();
  expect(state.calls).toBe(5);
  expect(host.textContent).toBe("Welcome!");
  expect(host.querySelector("textarea")).toBe(draft);
});

test("an uncertain write requires user action, while a conflicting installation withdraws the pin", async () => {
  let attempts = 0;
  let failure = "request_already_reserved";
  const session = extensionSession({ requestOrganization: async (_organization, url) => {
    if (url === "/v1/org/extensions") return Response.json({ ...actor, installations: [pin] });
    attempts++;
    if (attempts === 1) throw new TypeError("Network unavailable");
    return Response.json({ error: failure }, { status: 409 });
  } }, actor.organizationId, actor.userId)(actor.memberId);
  const signal = new AbortController().signal;
  const current = () => true;
  const selected = await session.discover(current, signal);
  const withdraw = mock(() => {});
  const binding = session.bind(selected, current, withdraw);
  const invoke = () => binding.call(pin.id, pin.actions[0], {}, signal, "write:1");
  await expect(invoke()).rejects.toThrow("check for changes");
  expect(attempts).toBe(1);
  await expect(invoke()).rejects.toThrow("Check the result");
  expect(attempts).toBe(2);
  expect(withdraw).not.toHaveBeenCalled();
  expect(await session.discover(current, signal)).toEqual(selected);
  failure = "revision_conflict";
  await expect(invoke()).rejects.toThrow("unavailable");
  expect(withdraw).toHaveBeenCalledTimes(1);
  expect(binding.current()).toBe(false);
  expect((await session.discover(current, signal)).pins).toEqual([]);
  expect(attempts).toBe(3);
});

test("revoked server access invalidates the selected bundle and does not reuse its callbacks", async () => {
  const state = server();
  await show();
  const active = ui;
  expect(active?.current()).toBe(true);
  state.status = 403;
  await act(async () => host.querySelector("button")?.click());
  await settle();
  expect(state.calls).toBe(1);
  expect(active?.current()).toBe(false);
  expect(ui).toBeNull();
  expect(state.imports).toBe(1);
});

async function standalone() {
  const code = 'export default async () => ({features:{main:{content:{home:{label:"Home",render:()=>"Version 2"}}}}})';
  const version = "2.0.0";
  const release = {
    format: 1, ...identity, version, permissions: [], requiredPermissions: [],
    client: { abi: 1, code, sha256: await sha256(code) },
  } satisfies ExtensionRelease;
  const pin = { ...identity, version, digest: await extensionDigest(release), revision: 2, actions: [], client: true };
  return { ...actor, pin, release };
}

test("an update withdraws the old pin and only activates a new UI-only version on the next session", async () => {
  const state = server();
  await show();
  const first = ui;
  expect(host.textContent).toBe("Read brief");
  const next = await standalone();
  state.snapshots.set(path + "/demo/2/" + next.pin.digest, next);
  state.catalog = [next.pin];
  await refresh("installed-extensions");
  expect(first?.current()).toBe(false);
  expect(ui).toBeNull();
  expect(state.imports).toBe(1);
  await show("restart");
  expect(host.textContent).toBe("Version 2");
  expect(ui?.app.sources[0].version).toBe("2.0.0");
  expect(state.imports).toBe(2);
  await expect(ui?.props(pin.id, "demo").call(pin.actions[0], {})).rejects.toThrow();
  expect(state.calls).toBe(0);
});

test("backend-only installations are not imported, and discovery errors withdraw active UI", async () => {
  const state = server();
  state.catalog = [{ ...pin, client: false }];
  await show();
  expect(state.reads).toBe(1);
  expect(state.imports).toBe(0);
  expect(ui).toBeNull();
  state.catalog = [pin];
  await refresh("installed-extensions");
  expect(state.imports).toBe(0);
  await show("restart");
  const active = ui;
  expect(active?.current()).toBe(true);
  state.availability = 503;
  await refresh("installed-extensions");
  expect(active?.current()).toBe(false);
  expect(ui).toBeNull();
  expect(host.querySelector("input")).toBeTruthy();
});

test("a broken module keeps the native shell available with a safe diagnostic", async () => {
  const state = server();
  const code = 'throw new Error("private error");export default 0;';
  const broken = { ...release, client: { abi: 1, code, sha256: await sha256(code) } } satisfies ExtensionRelease;
  const approved = { ...pin, digest: await extensionDigest(broken) };
  state.catalog = [approved];
  state.snapshots.set(path + "/demo/1/" + approved.digest, { ...actor, pin: approved, release: broken });
  await show();
  expect(state.imports).toBe(1);
  expect(ui).toBeNull();
  expect(host.textContent).toContain("failed to load");
  expect(host.textContent).not.toContain("private error");
  expect(host.querySelector("input")).toBeTruthy();
});

function connect(snapshot: () => Promise<Response>, catalog = { ...actor, installations: [pin] }) {
  return extensionSession({
    requestOrganization: async (org, endpoint) => {
      if (org !== actor.organizationId) throw new Error("Wrong scope");
      return endpoint === "/v1/org/extensions" ? Response.json(catalog) : snapshot();
    },
  }, actor.organizationId, actor.userId)(actor.memberId);
}

test("a mismatched principal, membership, organization or duplicate installation fails discovery", async () => {
  const never = mock(async () => Response.error());
  for (const invalid of [{ userId: "other" }, { memberId: "other" }, { organizationId: "other" }, { installations: [pin, pin] }]) {
    const connection = connect(never, { ...actor, installations: [pin], ...invalid });
    await expect(connection.discover(() => true, new AbortController().signal)).rejects.toThrow();
  }
  expect(never).not.toHaveBeenCalled();
});

test("the host never imports stale, unauthorized, incompatible or corrupted bytes", async () => {
  const imports = spyOn(URL, "createObjectURL");
  const signal = new AbortController().signal;
  for (const invalid of [
    { userId: "other" }, { memberId: "other" }, { organizationId: "other" },
    { pin: { ...pin, revision: 2 } }, { pin: { ...pin, actions: [] } },
    { release: { ...release, client: { ...release.client, abi: 2 } } },
    { release: { ...release, client: { ...release.client, code: code + " " } } },
    { release: { ...release, backend: { ...release.backend, binding: "changed" } } },
  ]) {
    const connection = connect(async () => Response.json({ ...actor, pin, release, ...invalid }));
    const listed = await connection.discover(() => true, signal);
    const selected = connection.bind(listed, () => true, () => {});
    await expect(selected.activate(selected.release.apps[0].id, async () => {}, signal)).rejects.toThrow("unavailable");
  }
  expect(imports).not.toHaveBeenCalled();
});

test("sign-out or cancellation during a snapshot read prevents execution and stale service access", async () => {
  const imports = spyOn(URL, "createObjectURL");
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<Response>();
    const connection = connect(async () => { started.resolve(); return pending.promise; });
    let current = true;
    const listed = await connection.discover(() => true, controller.signal);
    const selected = connection.bind(listed, () => current, () => {});
    const activation = selected.activate(selected.release.apps[0].id, async () => {}, controller.signal);
    await started.promise;
    if (cancel) controller.abort();
    else current = false;
    pending.resolve(Response.json({ ...actor, pin, release }));
    await expect(activation).rejects.toThrow();
    await expect(selected.call(pin.id, pin.actions[0], {}, controller.signal, "request")).rejects.toThrow();
  }
  expect(imports).not.toHaveBeenCalled();
});

test("user.can(readBrief) hides links and pages when the reviewed function is unavailable", async () => {
  const state = server();
  const limited = { ...pin, actions: [] };
  state.catalog = [limited];
  state.snapshots.set(pinned, { ...actor, pin: limited, release });
  await show();
  expect(state.imports).toBe(1);
  expect(ui?.resolved.sidebar).toEqual([]);
  expect(ui?.resolved.pages).toEqual([]);
  await expect(ui?.props(pin.id, "demo").call(pin.actions[0], {})).rejects.toThrow();
  expect(state.calls).toBe(0);
});

test("an identity switch aborts an in-flight call and permanently invalidates the old component", async () => {
  const started = Promise.withResolvers<Request>();
  const response = Promise.withResolvers<Response>();
  server(async request => { started.resolve(request); return response.promise; });
  await show();
  const active = ui;
  if (!active) throw new Error("Missing composition");
  const page = active.props(pin.id, "demo");
  const result = page.call(pin.actions[0], { name: "Demo" }, undefined, "demo:1").catch(() => "denied");
  const request = await started.promise;
  await act(async () => { publishVerifiedDenIdentity({ ...auth.verifiedIdentity, principalId: "other" }); });
  await settle();
  expect(request.signal.aborted).toBe(true);
  response.resolve(Response.json({ result: "Old member answer" }));
  expect(await result).toBe("denied");
  expect(ui).toBeNull();
  expect(active.current()).toBe(false);
  await act(async () => { publishVerifiedDenIdentity(auth.verifiedIdentity); });
  await settle();
  expect(ui?.current()).toBe(true);
  expect(active.current()).toBe(false);
  await expect(page.discover()).rejects.toThrow();
});

test("a failed snapshot leaves the healthy extension active and denies the failed source", async () => {
  const state = server();
  const unavailable = { ...pin, id: "other", actions: ["rpc-other.read-brief@1"] };
  state.catalog = [pin, unavailable];
  state.snapshots.set(path + "/other/1/" + pin.digest, { ...actor, pin: unavailable, release });
  await show();
  expect(state.imports).toBe(2);
  expect(host.textContent).toBe("Read brief");
  expect(ui?.app.sources.find(source => source.id === "other")?.failed).toBe(true);
  expect(await ui?.props("other", "other").discover()).toEqual([]);
  await expect(ui?.props("other", "other").call(unavailable.actions[0], {})).rejects.toThrow();
  await act(async () => host.querySelector("button")?.click());
  await settle();
  expect(host.textContent).toBe("Welcome!");
  expect(state.calls).toBe(1);
});

test.each(["hosted cloud", "organization without workspace"])("%s opens a scoped page from the production sidebar", async mode => {
  const hosted = mode === "hosted cloud";
  const state = server();
  state.granted = false;
  const { useLocation } = await import("react-router");
  const { readActiveWorkspaceId, writeActiveWorkspaceId } = await import("../src/react-app/shell/session-memory");
  const { SidebarMenu, SidebarProvider } = await import("../src/components/ui/sidebar");
  const { TooltipProvider } = await import("../src/components/ui/tooltip");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const { cloudEngineScope } = await import("../src/react-app/kernel/cloud-engine");
  const { setHostedWebRuntimeSource, useHostedWebRuntime } = await import("../src/react-app/kernel/hosted-web-runtime");
  const { useOrgFeatureState } = await import("../src/react-app/domains/cloud/use-org-feature");
  const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
  const { OpenWorkWebAccessGate } = await import("../src/react-app/domains/cloud/openwork-web-access-gate");
  const { installHostedWebRuntimeSource } = await import("../src/react-app/shell/hosted-web-runtime-source");
  const { modulePreview } = await import("../src/react-app/shell/control/module-commands");
  const { CompositionSidebar, useCompositionPage } = await import("../src/react-app/shell/composition-surfaces");
  const workspace = hosted ? cloudEngineScope(actor.organizationId) : "";
  const prefix = workspace ? "/workspace/" + encodeURIComponent(workspace) : "";
  function Surface() {
    const { pathname, search } = useLocation();
    ui = useSourceUI();
    const page = useCompositionPage(pathname, workspace || readActiveWorkspaceId());
    return <>
      <SidebarMenu><CompositionSidebar /></SidebarMenu>
      <main data-location={pathname + search}>{page?.content}</main>
    </>;
  }
  function Hosted() {
    const flag = useOrgFeatureState("openworkModules");
    const runtime = useHostedWebRuntime();
    return <div data-runtime={runtime}>
      <ModuleProvider enabled={flag.enabled && flag.resolved} preview={modulePreview}><Surface /></ModuleProvider>
    </div>;
  }
  if (hosted) {
    window.__OPENWORK_GATEWAY__ = { version: 1 };
    installHostedWebRuntimeSource();
  }
  try {
    await act(async () => root.render(<QueryClientProvider client={cache}>
      <DenAuthContext value={auth}>
        <PlatformProvider value={createDefaultPlatform()}>
          <MemoryRouter initialEntries={[prefix + "/session"]}>
            <DesktopConfigProvider><OpenWorkWebAccessGate>
              <TooltipProvider><SidebarProvider><Hosted /></SidebarProvider></TooltipProvider>
            </OpenWorkWebAccessGate></DesktopConfigProvider>
          </MemoryRouter>
        </PlatformProvider>
      </DenAuthContext>
    </QueryClientProvider>));
    const selector = '[data-source-owner="demo/main"][data-source-version="1.0.0"] button';
    for (let i = 0; i < 5 && !host.querySelector("main"); i++) await settle();
    expect(host.querySelector("[data-runtime]")?.getAttribute("data-runtime")).toBe(hosted ? "cloud" : "workspace");
    const native = host.querySelector("main");
    expect(native?.getAttribute("data-location")).toBe(prefix + "/session");
    expect(host.querySelector("[data-extension-pins]")).toBeNull();
    expect(state.reads).toBe(0);
    state.granted = true;
    await refresh("org-features");
    for (let i = 0; i < 5 && !host.querySelector(selector); i++) await settle();
    expect(host.querySelector("main")).toBe(native);
    expect(host.querySelector("[data-extension-pins]")?.getAttribute("data-extension-pins")).toBe("demo@1.0.0");
    await act(async () => host.querySelector<HTMLButtonElement>(selector)?.click());
    await settle();
    const destination = (hosted ? prefix + "/modules/" : "/session?openwork-module=") + "organization/1.0.0/demo/main/home";
    expect(host.querySelector("main")?.getAttribute("data-location")).toBe(destination);
    expect(ui?.resolved.report.state.workspaceId).toBe(workspace);
    expect(ui?.resolved.report.state.activePage).toBe(destination);
    expect(host.querySelector("[data-source-page]")?.textContent).toBe("Read brief");
    await act(async () => host.querySelector<HTMLButtonElement>("[data-source-page] button")?.click());
    await settle();
    expect(host.querySelector("[data-source-page]")?.textContent).toBe("Welcome!");
    expect(state.imports).toBe(1);
    expect(state.calls).toBe(1);
    if (!hosted) {
      const active = ui;
      if (!active) throw new Error("Organization UI did not mount");
      expect(readActiveWorkspaceId()).toBeNull();
      await act(async () => active.props(pin.id, "demo").close());
      expect(host.querySelector("main")?.getAttribute("data-location")).toBe("/session");
      expect(host.querySelector("[data-source-page]")).toBeNull();
      await act(async () => host.querySelector<HTMLButtonElement>(selector)?.click());
      expect(host.querySelector("[data-source-page]")).toBeTruthy();
      await act(async () => writeActiveWorkspaceId("real"));
      await settle();
      expect(active.current()).toBe(false);
      expect(host.querySelector("[data-source-page]")).toBeNull();
      expect(ui?.resolved.report.state.workspaceId).toBe("real");
      expect(ui?.resolved.sidebar[0].node.props.link).toBe("/workspace/real/modules/organization/1.0.0/demo/main/home");
      return;
    }
    state.catalog = [];
    await refresh("installed-extensions");
    expect(host.querySelector("[data-extension-pins]")).toBeNull();
    expect(host.querySelector("[data-source-page]")).toBeNull();
    expect(host.querySelector("main")?.textContent).not.toContain("Welcome!");
    expect(host.querySelector("main")?.getAttribute("data-location")).toBe(prefix + "/session");
  } finally {
    await act(async () => root.render(null));
    setHostedWebRuntimeSource(null);
    delete window.__OPENWORK_GATEWAY__;
  }
});

test("model-only releases pin one verified behavior to the current member without activating client code", async () => {
  const state = server();
  const release = {
    format: 1, id: "research", name: "Research", version: "1.0.0", permissions: [], requiredPermissions: [],
    variants: [{ id: "persistent", behavior: "openai.responses.persistent", model: "gpt-6.3-astra", deadline: "24h" }],
  } satisfies ExtensionRelease;
  const digest = await extensionDigest(release);
  const install = (revision: number, snapshot = release) => {
    const pin = { id: release.id, name: release.name, version: release.version, revision, digest, client: false, actions: [] };
    state.snapshots.set([path, pin.id, revision, digest].join("/"), { ...actor, release: snapshot, pin });
    state.catalog = [pin];
  };
  install(1);
  await show();
  const approved = effort;
  const expected = "research:1:" + digest;
  const hash = await sha256([actor.organizationId, actor.memberId, expected].join(":"));
  expect(approved?.pin).toBe(expected);
  expect(approved?.variant).toBe("ow_persist_" + hash.slice(0, 24));
  expect(approved?.current()).toBe(true);
  expect(ui).toBeNull();
  expect(host.querySelector('[aria-label="Native"]')).not.toBeNull();
  await refresh("installed-extensions");
  expect(state.imports).toBe(1);
  expect(approved?.current()).toBe(true);
  install(2);
  await refresh("installed-extensions");
  expect(approved?.current()).toBe(false);
  expect(effort).toBeUndefined();
  await show("restart");
  expect(effort?.pin).toBe("research:2:" + digest);
  const updated = effort;
  state.granted = false;
  await refresh("module-member-access");
  expect(updated?.current()).toBe(false);
  expect(effort).toBeUndefined();
  state.granted = true;
  install(3, { ...release, name: "Different release" });
  await show("bad-integrity");
  expect(effort).toBeUndefined();
  expect(ui).toBeNull();
});

test("a temporary behavior snapshot failure retries only the same pin, without a grant until verified", async () => {
  const state = server();
  const release = {
    format: 1, id: "research", name: "Research", version: "1.0.0", permissions: [], requiredPermissions: [],
    variants: [{ id: "persistent", behavior: "openai.responses.persistent", model: "gpt-6.3-astra", deadline: "24h" }],
  } satisfies ExtensionRelease;
  const digest = await extensionDigest(release);
  function install(revision: number) {
    const pin = { id: release.id, name: release.name, version: release.version, revision, digest, client: false, actions: [] };
    state.snapshots.set([path, pin.id, revision, digest].join("/"), { ...actor, release, pin });
    state.catalog = [pin];
  }
  const pending = () => cache.getQueriesData<{ pendingBehavior?: boolean }>({
    queryKey: ["den", "installed-extensions"],
  }).some(([, data]) => data?.pendingBehavior);

  install(1);
  state.snapshotStatus = 502;
  await show();
  expect(effort).toBeUndefined();
  expect(pending()).toBe(true);
  state.snapshotStatus = 200;
  await refresh("installed-extensions");
  expect(effort?.pin).toBe("research:1:" + digest);
  expect(effort?.current()).toBe(true);
  expect(pending()).toBe(false);

  state.snapshotStatus = 504;
  await show("unavailable");
  expect(effort).toBeUndefined();
  expect(pending()).toBe(true);
  state.snapshotStatus = 200;
  install(2);
  await refresh("installed-extensions");
  expect(effort).toBeUndefined();
  expect(pending()).toBe(false);

  state.snapshotStatus = 403;
  await show("forbidden");
  expect(effort).toBeUndefined();
  expect(pending()).toBe(false);
  state.snapshotStatus = 200;
  await refresh("installed-extensions");
  expect(effort).toBeUndefined();
  expect(state.imports).toBe(4);
});

test("withdrawing one model behavior preserves the independent React extension and its live RPC", async () => {
  const state = server();
  const release = {
    format: 1, id: "research", name: "Research", version: "1.0.0", permissions: [], requiredPermissions: [],
    variants: [{ id: "persistent", behavior: "openai.responses.persistent", model: "gpt-6.3-astra", deadline: "24h" }],
  } satisfies ExtensionRelease;
  const digest = await extensionDigest(release);
  const capability = { id: release.id, name: release.name, version: release.version, revision: 1, digest, client: false, actions: [] };
  state.snapshots.set(path + "/research/1/" + digest, { ...actor, release, pin: capability });
  state.catalog = [pin, capability];
  await show();
  const previous = ui;
  const approved = effort;
  const button = host.querySelector("button");
  expect(approved?.current()).toBe(true);
  expect(host.textContent).toBe("Read brief");
  state.catalog = [pin];
  await refresh("installed-extensions");
  expect(approved?.current()).toBe(false);
  expect(effort).toBeUndefined();
  expect(previous?.current()).toBe(true);
  expect(host.querySelector("button")).toBe(button);
  expect(state.imports).toBe(2);
  await act(async () => button?.click());
  await settle();
  expect(state.calls).toBe(1);
  expect(host.textContent).toBe("Welcome!");
});

test("independent behavior releases stay scoped to the reviewed pins and active member", async () => {
  const state = server();
  state.catalog = [];
  const add = async (id: string, revision: number, behaviors: ExtensionRelease["behaviors"]) => {
    const release: ExtensionRelease = {
      format: 1, id, name: id, version: "1.0.0", permissions: [], requiredPermissions: [],
      ...(behaviors ? { behaviors, behaviorPermissions: ["models.request.modify"] as const }
        : { variants: [{ id: "persistent", behavior: "openai.responses.persistent", model: "gpt-6.3-astra", deadline: "24h" }] }),
    };
    const digest = await extensionDigest(release);
    const target = { id, name: id, revision, digest, version: release.version, client: false, actions: [] };
    state.snapshots.set([path, id, revision, digest].join("/"), { ...actor, pin: target, release });
    state.catalog.push(target);
  };
  const economy = { id: "economy", label: "Economical", protocol: "openai.responses", maxOutputTokens: 1000 } as const;
  await add("cost", 1, [economy, { ...economy, id: "quick", label: "Quick", effort: "low" }]);
  await add("review", 1, [{ id: "audit", label: "Audit", protocol: "openai.responses", appendInstructions: "Review totals" }]);
  await add("research", 1, undefined);
  await show();
  const [first, second, third] = choices;
  expect(choices.map(item => item.label)).toEqual(["Economical", "Quick", "Audit"]);
  expect(effort?.current()).toBe(true);
  expect(choices.every(item => item.current())).toBe(true);
  expect(first.pin).toBe(second.pin);
  expect(first.variant).not.toBe(second.variant);
  const hash = await sha256([actor.organizationId, actor.memberId, first.pin, "economy"].join(":"));
  expect(first.variant).toBe("ow_behavior_" + hash.slice(0, 24));
  expect(third).not.toHaveProperty("appendInstructions");
  state.catalog = state.catalog.filter(item => item.id !== "cost");
  await add("cost", 2, [economy]);
  await refresh("installed-extensions");
  expect(first.current()).toBe(false);
  expect(second.current()).toBe(false);
  expect(third.current()).toBe(true);
  expect(choices.map(item => item.label)).toEqual(["Audit"]);
  expect(effort?.current()).toBe(true);
  expect(state.imports).toBe(3);
  state.granted = false;
  await refresh("module-member-access");
  expect(third.current()).toBe(false);
  expect(choices).toEqual([]);
  expect(effort).toBeUndefined();
});
