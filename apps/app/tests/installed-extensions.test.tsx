import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useContext, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { extensionDigest, extensionRelease, sha256, type ExtensionPin, type ExtensionRelease } from "@openwork/types/extensions";
import { compileClient } from "../../../packages/module-host/runtime/build.mjs";
import savedRelease from "../../../packages/types/test/fixtures/shared-notes-1.0.0.json";
import { interceptRequests } from "./composition-fetch";
import type { DenAuthStore } from "../src/react-app/kernel/den-auth-context";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { PublicPart, useLayoutProtection } = await import("@openwork/ui/modules");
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

const actor = { organizationId: "org_01j00000000000000000000000", userId: "user", memberId: "om_01j00000000000000000000000" };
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
  document.body.append(host);
  root = createRoot(host);
  writeDenSettings({ baseUrl: "https://den.example.test", authToken: "test-only", activeOrgId: actor.organizationId }, { persistBootstrap: false });
  publishVerifiedDenIdentity(auth.verifiedIdentity);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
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
  const active = ui;
  return <>
    <input aria-label="Native" />
    {message && <div role="alert">{message}</div>}
    {active?.resolved.pages.map(({ item: { render: Page }, node, source }) =>
      <Page key={active.instance + node.id} {...active.props(source, node.id)} />)}
  </>;
}

function preview(scope: string | null, reviewing: boolean, children: ReactNode) {
  return <CompositionProvider scope={scope} workspace="workspace" reviewing={reviewing}>{children}</CompositionProvider>;
}

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
}

async function show(key = "first", extra?: ReactNode) {
  await act(async () => root.render(<QueryClientProvider client={cache}>
    <MemoryRouter initialEntries={["/workspace/workspace/session"]}>
      <DenAuthContext value={auth}>
        <ModuleProvider key={key} enabled preview={preview}><Native />{extra}</ModuleProvider>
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
  const config = { revision: 1, registry: 200, granted: true, access: 200, catalog: [pin], status: 200, availability: 200, snapshotStatus: 200, calls: 0, reads: 0, imports: 0, snapshots };
  interceptRequests(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname === "/api/den/v1/org/modules") return Response.json({ revision: config.revision, modules: [] }, { status: config.registry });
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
        const snapshot = snapshots.get(url.pathname);
        if (snapshot instanceof Promise) return snapshot;
        return Response.json(snapshot, { status: config.snapshotStatus });
      }
      if (url.pathname.startsWith(path + "/demo/") && url.pathname.endsWith("/call") && request.method === "POST") {
        const body = await request.json();
        if (body.action !== "rpc-demo.read-brief@1" || body.input.name !== "Demo" || body.request !== "demo:1") throw new Error("Wrong invocation");
        config.calls++;
        if (reply) return reply(request);
        return Response.json({ result: "Welcome!" }, { status: config.status });
      }
      if (reply && url.pathname.includes("/workspaces")) return reply(request);
      throw new Error("Unpinned request");
    }
    return Response.json({
      view: "settings", organization: { id: actor.organizationId, name: "Sample", slug: "sample" },
      currentMember: { id: actor.memberId, userId: actor.userId, role: "member", isOwner: false, permissions: [] },
      features: { openworkModules: config.granted, cloudChats: true }, deploymentCapabilities: { deployment: "cloud" }, capabilities: { openworkWeb: true },
    }, { status: config.access });
  });
  return config;
}

function Layout() {
  return <PublicPart path="sidebar.viewSwitch" required={["workspaces", "feed"]}
    value={{ label: "Sections", view: "workspaces", slots: { workspaces: <span />, feed: <span /> } }}>
    {({ slots }) => <nav>{slots.workspaces}{slots.feed}</nav>}
  </PublicPart>;
}

function Editor() {
  useLayoutProtection(true);
  return null;
}

async function addTheme(state: ReturnType<typeof server>) {
  const code = 'export default () => ({features:{main:{newSession:{label:"Start here"}}}})';
  const release = {
    id: "theme", name: "Theme", version: "1.0.0", format: 1, permissions: [], requiredPermissions: [],
    client: { abi: 1, code, sha256: await sha256(code) },
  } satisfies ExtensionRelease;
  const target = { ...pin, id: release.id, name: release.name, actions: [], digest: await extensionDigest(release) };
  state.snapshots.set([path, target.id, 1, target.digest].join("/"), { ...actor, pin: target, release });
  state.catalog.push(target);
  return target;
}

async function addNotes(state: ReturnType<typeof server>) {
  const code = `export default ({ react }) => {
    function Notes() {
      react.useEffect(() => {
        window.dispatchEvent(new Event("notes-open"))
        return () => window.dispatchEvent(new Event("notes-close"))
      }, [])
      return react.createElement("textarea", { "aria-label": "Notes" })
    }
    function Frame({ children }) { return react.createElement("aside", { "data-notes-frame": true }, children) }
    return {features:{main:{ui:{sidebar:{viewSwitch:{wrap:Frame}}},content:{notes:{label:"Notes", render: Notes}}}}}
  }`;
  const release = {
    id: "notes", name: "Notes", version: "1.0.0", format: 1, permissions: [], requiredPermissions: [],
    client: { abi: 1, code, sha256: await sha256(code) },
  } satisfies ExtensionRelease;
  const target = { ...pin, id: release.id, name: release.name, actions: [], digest: await extensionDigest(release) };
  state.snapshots.set([path, target.id, 1, target.digest].join("/"), { ...actor, pin: target, release });
  state.catalog.push(target);
  return target;
}

function edit(label: string) {
  const node = host.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
  if (!node) throw new Error("Missing " + label);
  node.focus();
  node.value = "Unsent note";
  return () => {
    expect(host.querySelector(`textarea[aria-label="${label}"]`) === node).toBe(true);
    expect(document.activeElement === node).toBe(true);
    expect(node.value).toBe("Unsent note");
  };
}

function backgroundChecks() {
  return ["module-member-access", "installed-extensions"].map(key => {
    const match = cache.getQueryCache().find({ queryKey: ["den", key], type: "active", exact: false });
    if (!match) throw new Error("Missing query: " + key);
    return Reflect.get(match.options, "refetchIntervalInBackground") === true;
  });
}

test("guide lookup rejects late, unassigned and mismatched sections without running a client", async () => {
  const { id, name, revision, digest, version } = pin;
  const source = { id, name, revision, digest, version };
  let memberId = actor.memberId;
  let current = true;
  let after = () => {};
  let section = { id: "start", title: "Start", body: "Review one row." };
  const requests: string[] = [];
  const connection = extensionSession({
    requestOrganization: async (organizationId, route) => {
      requests.push(route);
      expect(organizationId).toBe(actor.organizationId);
      after();
      if (route.includes("extensionId=unknown")) return new Response(null, { status: 403 });
      return Response.json({ ...actor, memberId, result: { kind: "section", source, memberActions: pin.actions, section } });
    },
  }, actor.organizationId, actor.userId)(actor.memberId);
  const load = (extensionId = source.id) => connection.guide({ extensionId, section: "start", digest }, () => current);
  expect(await load()).toEqual({ kind: "section", source, memberActions: pin.actions, section });
  expect(requests).toEqual(["/v1/org/extensions/guides?extensionId=demo&section=start&digest=" + digest]);
  await expect(load("unknown")).rejects.toThrow();
  await expect(connection.guide({ section: "start" }, () => true)).rejects.toThrow();
  expect(requests).toHaveLength(2);
  memberId = "another-member";
  await expect(load()).rejects.toThrow();
  memberId = actor.memberId;
  section = { ...section, id: "other" };
  await expect(load()).rejects.toThrow();
  section = { ...section, id: "start" };
  after = () => { current = false; };
  await expect(load()).rejects.toThrow();
  await expect(load()).rejects.toThrow();
  expect(requests).toHaveLength(5);
});

test("background work refreshes access until the last hold ends, independently of recording", async () => {
  const state = server();
  await addNotes(state);
  await show();
  const hold = ui?.props(pin.id, "sync").hold;
  const other = ui?.props("notes", "upload").hold;
  if (!hold || !other) throw new Error("Missing extension holds");
  expect(backgroundChecks()).toEqual([false, false]);
  const [one, two, upload] = await act(async () => [hold(), hold(), other()]);
  expect(ui?.resolved.report.state.recording).toBe(false);
  expect(ui?.locked).toBe(false);
  expect(backgroundChecks()).toEqual([true, true]);
  await act(async () => { one.release(); one.release(); });
  expect(one.signal.aborted).toBe(true);
  expect(two.signal.aborted).toBe(false);
  state.catalog = [pin];
  await refresh("installed-extensions");
  expect(upload.signal.aborted).toBe(true);
  expect(other).toThrow();
  expect(two.signal.aborted).toBe(false);
  expect(backgroundChecks()).toEqual([true, true]);
  await act(async () => two.release());
  expect(backgroundChecks()).toEqual([false, false]);
  const live = await act(async () => hold());
  await show("another-visit");
  expect(live.signal.aborted).toBe(true);
  expect(hold).toThrow();
  expect(backgroundChecks()).toEqual([false, false]);
});

test("a session contribution survives a page change and unmounts when access is withdrawn", async () => {
  const state = server();
  const sessionCode = `export default ({ react }) => ({ features: {}, exports: {
    app: { session: { after: [{ id: "progress", render: () => react.createElement("output", null, "Syncing") }] } }
  } })`;
  const client = { abi: 1, code: sessionCode, sha256: await sha256(sessionCode) };
  const release = extensionRelease.parse({ ...manifest, client });
  const target = { ...pin, digest: await extensionDigest(release) };
  state.catalog = [target];
  state.snapshots.set([path, target.id, 1, target.digest].join("/"), { ...actor, pin: target, release });
  await show("visit", <span>First page</span>);
  const output = host.querySelector("output");
  expect(output?.textContent).toBe("Syncing");
  await show("visit", <section>Second page</section>);
  expect(host.querySelector("output") === output).toBe(true);
  state.catalog = [];
  await refresh("installed-extensions");
  expect(host.querySelector("output")).toBeNull();
});

test("existing recorder reports acquire and release the same access checks", async () => {
  const state = server();
  await show();
  const recording = ui?.props(pin.id, "recorder");
  await act(async () => { recording?.reportRecording(true); recording?.reportRecording(true); });
  expect(backgroundChecks()).toEqual([true, true]);
  await act(async () => recording?.reportRecording(false));
  expect(backgroundChecks()).toEqual([false, false]);
  await act(async () => recording?.reportRecording(true));
  state.catalog = [];
  await refresh("installed-extensions");
  expect(backgroundChecks()).toEqual([false, false]);
});

test("withdrawing a sibling preserves the focused page, its original RPC and recording", async () => {
  const state = server();
  await addNotes(state);
  const imports = spyOn(URL, "createObjectURL");
  const closed = mock(() => {});
  window.addEventListener("notes-close", closed, { once: true });
  await show();
  const check = edit("Draft");
  const original = ui?.props(pin.id, "demo");
  await act(async () => original?.reportRecording(true));
  state.catalog = [pin];
  await refresh("installed-extensions");
  check();
  expect(closed).toHaveBeenCalledTimes(1);
  expect(ui?.resolved.report.state.recording).toBe(true);
  expect(await original?.discover()).toEqual(pin.actions);
  await act(async () => original?.reportRecording(false));
  expect(ui?.resolved.report.state.recording).toBe(false);
  await act(async () => host.querySelector("button")?.click());
  await settle();
  expect(host.textContent).toBe("Welcome!");
  expect(state.imports).toBe(2);
  expect(imports).toHaveBeenCalledTimes(2);
});

test("withdrawing a client aborts its calls, rejects late replies and leaves the other page mounted", async () => {
  const started = Promise.withResolvers<Request>();
  const response = Promise.withResolvers<Response>();
  const state = server(async request => { started.resolve(request); return response.promise; });
  const notes = await addNotes(state);
  const opens = mock(() => {});
  window.addEventListener("notes-open", opens);
  try {
    await show();
    const check = edit("Notes");
    const stale = ui?.props(pin.id, "demo");
    if (!stale) throw new Error("Missing page");
    const call = () => stale.call(pin.actions[0], { name: "Demo" }, undefined, "demo:1");
    const result = call().catch(() => "denied");
    const request = await started.promise;
    state.catalog = [notes];
    await refresh("installed-extensions");
    expect(request.signal.aborted).toBe(true);
    response.resolve(Response.json({ result: "Late" }));
    expect(await result).toBe("denied");
    await expect(call()).rejects.toThrow();
    await expect(stale.discover()).rejects.toThrow();
    expect(state.calls).toBe(1);
    expect(host.querySelector("button")).toBeNull();
    check();
    expect(opens).toHaveBeenCalledTimes(1);
    expect(state.imports).toBe(2);
  } finally { window.removeEventListener("notes-open", opens); }
});

test("an empty registry revision, a registry outage and recovery leave the installed session intact", async () => {
  const state = server();
  await show();
  const check = edit("Draft");
  state.revision++;
  for (const status of [200, 503, 200]) {
    state.registry = status;
    await refresh("modules");
    check();
    expect(state.imports).toBe(1);
    expect(state.reads).toBe(1);
  }
  await act(async () => host.querySelector("button")?.click());
  await settle();
  expect(host.textContent).toBe("Welcome!");
});

test("a transient UI snapshot retries on a fresh catalog, never replaying activation", async () => {
  const state = server();
  state.snapshotStatus = 503;
  const imports = spyOn(URL, "createObjectURL");
  await show();
  expect(imports).not.toHaveBeenCalled();
  expect(ui).toBeNull();
  state.snapshotStatus = 200;
  await refresh("installed-extensions");
  expect(host.textContent).toBe("Read brief");
  await refresh("installed-extensions");
  expect(state.imports).toBe(2);
  expect(imports).toHaveBeenCalledTimes(1);
});

test.each([true, false])("new React assignments appear without a restart (initially empty: %s)", async empty => {
  const state = server();
  if (empty) state.catalog = [];
  await show();
  const native = host.querySelector("input");
  const check = empty ? undefined : edit("Draft");
  await addNotes(state);
  await refresh("installed-extensions");
  expect(host.querySelector('[aria-label="Notes"]')).toBeTruthy();
  expect(host.querySelector("input") === native).toBe(true);
  expect(host.querySelector("[role=alert]")).toBeNull();
  expect(state.imports).toBe(empty ? 1 : 2);
  check?.();
});

test.each([false, true])("withdrawal releases only the removed source's recording (another active: %s)", async both => {
  const state = server();
  await addNotes(state);
  await show();
  const retained = ui?.props("demo", "content/demo/main/home");
  const removed = ui?.props("notes", "content/notes/main/notes");
  await act(async () => {
    if (both) retained?.reportRecording(true);
    removed?.reportRecording(true);
  });
  expect(ui?.locked).toBe(true);
  state.catalog = [pin];
  await refresh("installed-extensions");
  expect(ui?.resolved.report.state.recording).toBe(both);
  expect(ui?.locked).toBe(both);
  await act(async () => removed?.reportRecording(false));
  expect(ui?.locked).toBe(both);
  await act(async () => retained?.reportRecording(false));
  expect(ui?.locked).toBe(false);
  await act(async () => removed?.reportRecording(true));
  expect(ui?.locked).toBe(false);
});

test("a revoked layout leaves immediately even while a retained recording protects other layouts", async () => {
  const state = server();
  await addNotes(state);
  await show("first", <Layout />);
  expect(host.querySelector("[data-notes-frame]")).toBeTruthy();
  const retained = ui?.props("demo", "content/demo/main/home");
  await act(async () => retained?.reportRecording(true));
  state.catalog = [pin];
  await refresh("installed-extensions");
  expect(ui?.locked).toBe(true);
  expect(host.querySelectorAll("[data-notes-frame]")).toHaveLength(0);
  expect(host.querySelector("nav")).toBeTruthy();
});

test("a temporary choice survives sibling withdrawal and editing still prevents changes", async () => {
  const state = server();
  await addNotes(state);
  const theme = await addTheme(state);
  await show();
  const enabled = () => ui?.resolved.report.features.find(feature => feature.id === "theme/main")?.enabled;
  const toggle = async () => {
    await act(async () => ui?.review?.());
    await settle();
    const toggle = [...document.querySelectorAll("label")].find(label => label.textContent?.includes("Enable Theme"))?.querySelector("input");
    if (!toggle) throw new Error("Missing theme control");
    await act(async () => toggle.click());
    const apply = [...document.querySelectorAll("button")].find(button => button.textContent === "Apply changes");
    if (!apply) throw new Error("Missing apply button");
    await act(async () => apply.click());
    await settle();
  };
  expect(enabled()).toBe(true);
  await toggle();
  expect(enabled()).toBe(false);
  await show("first", <Editor />);
  state.catalog = [pin, theme];
  await refresh("installed-extensions");
  expect(enabled()).toBe(false);
  await toggle();
  expect(enabled()).toBe(false);
  expect(document.querySelector("[role=dialog]")).toBeTruthy();
  await show();
  const apply = [...document.querySelectorAll("button")].find(button => button.textContent === "Apply changes");
  await act(async () => apply?.click());
  await settle();
  expect(enabled()).toBe(true);
});

test("a failed activation never repeats an attempted write on fresh catalog reads", async () => {
  const state = server();
  const code = `export default async (_, call) => {
    await call("rpc-demo.read-brief@1", { name: "Demo" }, { request: "demo:1" })
    throw new Error("failed after dispatch")
  }`;
  const broken = { ...release, client: { abi: 1, code, sha256: await sha256(code) } } satisfies ExtensionRelease;
  const target = { ...pin, digest: await extensionDigest(broken) };
  state.catalog = [target];
  state.snapshots.set([path, pin.id, 1, target.digest].join("/"), { ...actor, pin: target, release: broken });
  await show();
  expect(state.calls).toBe(1);
  expect(host.textContent).toContain("failed to load");
  await refresh("installed-extensions");
  await refresh("modules");
  await refresh("installed-extensions");
  state.availability = 503;
  await refresh("installed-extensions");
  state.availability = 200;
  await refresh("installed-extensions");
  expect(state.calls).toBe(1);
  expect(state.imports).toBe(1);
  expect(host.textContent).toContain("failed to load");
});

test("a service grant change replaces the client in place and never restores the stale callback", async () => {
  const state = server();
  await addNotes(state);
  await show();
  const check = edit("Notes");
  const old = ui?.props(pin.id, "demo");
  const limited = { ...pin, actions: [] };
  state.catalog[0] = limited;
  state.snapshots.set(pinned, { ...actor, pin: limited, release });
  await refresh("installed-extensions");
  expect(host.querySelector("button")).toBeNull();
  await expect(old?.call(pin.actions[0], {})).rejects.toThrow();
  state.catalog[0] = pin;
  state.snapshots.set(pinned, { ...actor, pin, release });
  await refresh("installed-extensions");
  expect(host.querySelector("button")).toBeTruthy();
  await expect(old?.call(pin.actions[0], {})).rejects.toThrow();
  check();
  expect(state.imports).toBe(4);
  expect(state.calls).toBe(0);
});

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

test("a release saved from an earlier version still opens and shows saved notes", async () => {
  const release = extensionRelease.parse(savedRelease);
  const target = { ...pin, id: release.id, name: release.name, actions: [], digest: await extensionDigest(release) };
  const workspaceId = crypto.randomUUID();
  const state = server(async request => {
    const { operation } = await request.json();
    if (operation.op === "list") return Response.json({ kind: "index", spaces: [{ id: workspaceId, name: "Field trip", role: "viewer", revision: 1 }] });
    return Response.json({ kind: "sync", revision: 1, cursor: "a".repeat(64), online: [], snapshot: {
      id: workspaceId, name: "Field trip", revision: 1, role: "viewer", members: [], turns: [], pending: null, guests: [], externalSharing: false,
      rows: [{ id: crypto.randomUUID(), revision: 1, by: actor.memberId, origin: "member", collection: "notes", data: { text: "Pack two tents." } }],
    } });
  });
  state.snapshots.set([path, target.id, 1, target.digest].join("/"), { ...actor, pin: target, release });
  state.catalog = [target];
  await show();
  const open = [...host.querySelectorAll("button")].find(button => button.textContent === "Field trip");
  expect(open).toBeDefined();
  await act(async () => open?.click());
  await settle();
  expect(host.textContent).toContain("Pack two tents.");
  expect(host.querySelector('[role="alert"]')).toBeNull();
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

test("a running viewer calls the provider version that is approved now", async () => {
  const js = 'export default host => ({ features: { get: host["openwork:service/lab"].title } })';
  const source: ExtensionRelease = {
    ...release, servicePermissions: ["service.lab.title"], client: { abi: 1, code: js, sha256: await sha256(js) },
  };
  const viewer = { ...pin, digest: await extensionDigest(source) };
  const lab = { ...pin, id: "lab", name: "Lab", client: false, actions: ["rpc-lab.title@1"] };
  let catalog = [viewer, lab];
  const revisions: number[] = [];
  const connection = () => extensionSession({ requestOrganization: async (_org, url, options) => {
    if (url === "/v1/org/extensions") return Response.json({ ...actor, installations: catalog });
    if (url.endsWith("/service")) {
      revisions.push(JSON.parse(String(options?.body)).provider.revision);
      return Response.json({ result: "Guide" });
    }
    return Response.json({ ...actor, release: source, pin: viewer });
  } }, actor.organizationId, actor.userId)(actor.memberId);
  const current = () => true;
  const signal = new AbortController().signal;
  const session = connection();
  const discover = () => session.discover(current, signal);
  async function load(scope: typeof session) {
    const binding = scope.bind(viewer, current, () => {});
    const bundle = await binding.activate();
    if (!bundle) throw new Error("Viewer did not load");
    return Reflect.get(bundle.features, "get") as (input: object) => Promise<string>;
  }
  await discover();
  const get = await load(session);
  expect(await get({})).toBe("Guide");
  catalog = [viewer, { ...lab, revision: 2, digest: "f".repeat(64) }];
  await discover();
  expect(await get({})).toBe("Guide");
  catalog = [viewer, lab];
  await discover();
  expect(await get({})).toBe("Guide");
  expect(revisions).toEqual([1, 2, 2]);
  catalog = [viewer];
  await discover();
  await expect(get({})).rejects.toThrow();
  expect(revisions).toHaveLength(3);
});

test("an uncertain write requires user action, a changed release asks for a new check and a refusal ends access", async () => {
  let attempts = 0;
  let failure = "request_already_reserved";
  let status = 409;
  const session = extensionSession({ requestOrganization: async (_organization, url) => {
    if (url === "/v1/org/extensions") return Response.json({ ...actor, installations: [pin] });
    attempts++;
    if (attempts === 1) throw new TypeError("Network unavailable");
    return Response.json({ error: failure }, { status });
  } }, actor.organizationId, actor.userId)(actor.memberId);
  const signal = new AbortController().signal;
  const current = () => true;
  const selected = await session.discover(current, signal);
  const withdraw = mock(() => {});
  const refresh = mock(() => {});
  const binding = session.bind(selected.pins[0], current, withdraw, { refresh });
  const invoke = () => binding.call(pin.actions[0], {}, { signal, request: "write:1" });
  await expect(invoke()).rejects.toThrow("check for changes");
  expect(attempts).toBe(1);
  await expect(invoke()).rejects.toThrow("Check the result");
  expect(attempts).toBe(2);
  expect(withdraw).not.toHaveBeenCalled();
  expect(await session.discover(current, signal)).toEqual(selected);
  failure = "revision_conflict";
  await expect(invoke()).rejects.toThrow("has an update");
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(withdraw).not.toHaveBeenCalled();
  expect(binding.current()).toBe(true);
  status = 403;
  await expect(invoke()).rejects.toThrow("unavailable");
  expect(withdraw).toHaveBeenCalledTimes(1);
  expect(binding.current()).toBe(false);
  await expect(invoke()).rejects.toThrow();
  expect(attempts).toBe(4);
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

async function publish(state: ReturnType<typeof server>, revision: number, code = `export default async () => (
  {features:{main:{content:{home:{label:"Home",render:()=>"Version ${revision}"}}}}})`, media?: ExtensionRelease["media"]) {
  const version = revision + ".0.0";
  const release = {
    format: 1, ...identity, version, permissions: [], requiredPermissions: [],
    client: { abi: 1, code, sha256: await sha256(code) }, ...(media && { media }),
  } satisfies ExtensionRelease;
  const target = { ...identity, version, digest: await extensionDigest(release), revision, actions: [], client: true };
  state.snapshots.set([path, pin.id, revision, target.digest].join("/"), { ...actor, pin: target, release });
  state.catalog = [target, ...state.catalog.filter(item => item.id !== pin.id)];
  await refresh("installed-extensions");
}

test("an update replaces the running version in place and leaves everything else mounted", async () => {
  const state = server();
  await addNotes(state);
  await show();
  const first = ui;
  const native = host.querySelector("input");
  const check = edit("Notes");
  const old = ui?.props(pin.id, "demo");
  await publish(state, 2);
  expect(host.textContent).toBe("Version 2");
  expect(ui?.app.sources[0].version).toBe("2.0.0");
  expect(ui?.instance).toBe(first?.instance);
  expect(host.querySelector("input") === native).toBe(true);
  check();
  expect(state.imports).toBe(3);
  await expect(old?.call(pin.actions[0], {})).rejects.toThrow();
  await expect(ui?.props(pin.id, "demo").call(pin.actions[0], {})).rejects.toThrow();
  expect(state.calls).toBe(0);
});

test.each(["hold", "recording", "call"])("an update waits for a running %s, then installs only the newest version", async kind => {
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  const state = server(async () => { started.resolve(); return response.promise; });
  const activated = spyOn(URL, "createObjectURL");
  await show();
  const page = ui?.props(pin.id, "demo");
  if (!page?.hold) throw new Error("Missing extension hold");
  const button = host.querySelector("button");
  const hold = kind === "hold" ? await act(async () => page.hold?.()) : undefined;
  if (kind === "recording") await act(async () => page.reportRecording(true));
  if (kind === "call") await act(async () => { button?.click(); await started.promise; });
  await publish(state, 2);
  await publish(state, 3);
  expect(host.querySelector("button") === button).toBe(true);
  expect(ui?.updates).toEqual([pin.id]);
  expect(activated).toHaveBeenCalledTimes(1);
  await expect(page.call(pin.actions[0], { name: "Demo" })).rejects.toThrow("has an update");
  await act(async () => {
    hold?.release();
    if (kind === "recording") page.reportRecording(false);
    response.resolve(Response.json({ result: "Welcome!" }));
  });
  await settle();
  expect(host.textContent).toBe("Version 3");
  expect(ui?.updates).toEqual([]);
  expect(ui?.locked).toBe(false);
  expect(activated).toHaveBeenCalledTimes(2);
  expect(backgroundChecks()).toEqual([false, false]);
});

test("an update waits while the extension captures sound, even if it reports no recording", async () => {
  const state = server();
  const media = { microphone: "Take notes." };
  const code = await compileClient(() => `
    import { useState } from "react"
    import { request } from "openwork:media"
    function Page() {
      const [capture, setCapture] = useState(null)
      return <button onClick={async () => {
        if (capture) return capture.release()
        const result = await request("microphone")
        if (result.ok) setCapture(result)
      }}>{capture ? "Stop" : "Start"}</button>
    }
    export const content = { home: Page }
  `, { ...manifest, backend: undefined, media }, "client.tsx");
  const track = Object.assign(new EventTarget(), { kind: "audio", readyState: "live", stop: mock(() => {}) });
  const previous = (["userActivation", "mediaDevices"] as const).map(key => [key, Object.getOwnPropertyDescriptor(navigator, key)] as const);
  Object.defineProperty(navigator, "userActivation", { value: { isActive: true }, configurable: true });
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: async () => ({ getTracks: () => [track] }) }, configurable: true });
  const press = async () => { await act(async () => host.querySelector("button")?.click()); await settle(); };
  try {
    await show();
    await publish(state, 2, code, media);
    const digest = state.catalog[0].digest;
    window.localStorage.setItem("openwork.extension-media-consent", JSON.stringify([
      JSON.stringify([actor.organizationId, actor.memberId, pin.id, digest, "microphone"]),
    ]));
    await press();
    expect(host.textContent).toBe("Stop");
    await publish(state, 3);
    expect(host.textContent).toBe("Stop");
    expect(ui?.updates).toEqual([pin.id]);
    expect(track.stop).not.toHaveBeenCalled();
    await press();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe("Version 3");
    expect(ui?.updates).toEqual([]);
  } finally {
    for (const [key, value] of previous) {
      if (value) Object.defineProperty(navigator, key, value);
      else Reflect.deleteProperty(navigator, key);
    }
  }
});

test("an update that cannot start keeps the earlier version until a newer one arrives", async () => {
  const state = server();
  await show();
  const button = host.querySelector("button");
  await publish(state, 2, 'export default () => { throw new Error("private error") }');
  expect(host.querySelector("button") === button).toBe(true);
  expect(host.querySelector("[role=alert]")?.textContent).toContain("earlier version is still shown");
  expect(host.textContent).not.toContain("private error");
  await refresh("installed-extensions");
  expect(state.imports).toBe(2);
  await publish(state, 3);
  expect(host.textContent).toBe("Version 3");
  expect(host.querySelector("[role=alert]")).toBeNull();
});

test("a replaced version cleans up once, after its page has closed", async () => {
  const state = server();
  const events: string[] = [];
  const record = (event: Event) => { if (event instanceof CustomEvent) events.push(event.detail); };
  window.addEventListener("demo", record);
  const code = await compileClient(() => `
    import { useEffect } from "react"
    const send = detail => window.dispatchEvent(new CustomEvent("demo", { detail }))
    function Page() { useEffect(() => { send("open"); return () => send("close") }, []); return "Version 2" }
    export const content = { home: Page }
    export const dispose = () => send("dispose")
  `, { ...manifest, backend: undefined }, "client.tsx");
  try {
    await show();
    await publish(state, 2, code);
    expect(events).toEqual(["open"]);
    await publish(state, 3);
    expect(host.textContent).toBe("Version 3");
    expect(events).toEqual(["open", "close", "dispose"]);
  } finally { window.removeEventListener("demo", record); }
});

test("switching workspace keeps the running extension and its background work", async () => {
  const state = server();
  const { CompositionProvider } = await import("../src/react-app/shell/control/composition-provider");
  const open = async (workspace: string) => {
    await act(async () => root.render(<QueryClientProvider client={cache}><MemoryRouter><DenAuthContext value={auth}>
      <ModuleProvider enabled preview={(scope, reviewing, children) =>
        <CompositionProvider scope={scope} workspace={workspace} reviewing={reviewing}>{children}</CompositionProvider>}><Native /></ModuleProvider>
    </DenAuthContext></MemoryRouter></QueryClientProvider>));
    await settle();
  };
  await open("first");
  const previous = ui;
  const hold = await act(async () => previous?.props(pin.id, "sync").hold?.());
  await act(async () => previous?.props(pin.id, "recorder").reportRecording(true));
  await open("second");
  expect(ui?.resolved.report.state.workspaceId).toBe("second");
  expect(ui?.resolved.report.state.recording).toBe(false);
  expect(host.textContent).toBe("Read brief");
  expect(previous?.current()).toBe(false);
  expect(hold?.signal.aborted).toBe(false);
  expect(state.imports).toBe(1);
  await act(async () => { previous?.props(pin.id, "recorder").reportRecording(true); hold?.release(); });
  expect(ui?.locked).toBe(false);
  expect(backgroundChecks()).toEqual([false, false]);
});

test.each(["installed-extensions", "module-member-access"])("an outage of %s keeps the page, blocks calls once access is unconfirmed and recovers in place", async key => {
  const state = server();
  await show();
  const active = ui;
  const check = edit("Draft");
  const fail = (status: number) => {
    if (key === "installed-extensions") state.availability = status;
    else state.access = status;
  };
  fail(503);
  await refresh(key);
  check();
  expect(active?.current()).toBe(true);
  const later = Date.now() + 61_000;
  const clock = spyOn(Date, "now").mockImplementation(() => later);
  await refresh(key);
  check();
  expect(active?.current()).toBe(false);
  await expect(active?.props(pin.id, "demo").call(pin.actions[0], { name: "Demo" })).rejects.toThrow("confirm your access");
  expect(state.calls).toBe(0);
  fail(200);
  for (const name of ["module-member-access", "installed-extensions"]) await refresh(name);
  check();
  expect(active?.current()).toBe(true);
  expect(state.imports).toBe(1);
  await act(async () => host.querySelector("button")?.click());
  await settle();
  expect(host.textContent).toBe("Welcome!");
  fail(403);
  await refresh(key);
  clock.mockRestore();
  expect(ui).toBeNull();
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.querySelector("input")).toBeTruthy();
});

test("backend-only installations are not imported, and a client added later opens without a restart", async () => {
  const state = server();
  state.catalog = [{ ...pin, client: false }];
  await show();
  expect(state.reads).toBe(1);
  expect(state.imports).toBe(0);
  expect(ui).toBeNull();
  state.catalog = [pin];
  await refresh("installed-extensions");
  expect(state.imports).toBe(1);
  expect(host.textContent).toBe("Read brief");
});

test.each(["Update", "leave"])("an open page asks before it is replaced, then updates (%s)", async choice => {
  const state = server();
  const { useLocation, useNavigate } = await import("react-router");
  const { SidebarMenu, SidebarProvider } = await import("../src/components/ui/sidebar");
  const { TooltipProvider } = await import("../src/components/ui/tooltip");
  const { CompositionSidebar, useCompositionPage } = await import("../src/react-app/shell/composition-surfaces");
  let leave = () => {};
  function Surface() {
    ui = useSourceUI();
    const navigate = useNavigate();
    leave = () => navigate("/workspace/workspace/session");
    const page = useCompositionPage(useLocation().pathname, "workspace");
    return <><SidebarMenu><CompositionSidebar /></SidebarMenu><main>{page?.content}</main></>;
  }
  await act(async () => root.render(<QueryClientProvider client={cache}>
    <MemoryRouter initialEntries={["/workspace/workspace/modules/organization/1.0.0/demo/main/home"]}>
      <DenAuthContext value={auth}><TooltipProvider><SidebarProvider>
        <ModuleProvider enabled preview={preview}><Surface /></ModuleProvider>
      </SidebarProvider></TooltipProvider></DenAuthContext>
    </MemoryRouter>
  </QueryClientProvider>));
  await settle();
  const main = host.querySelector("main");
  const check = edit("Draft");
  await publish(state, 2);
  check();
  expect(host.querySelectorAll("[data-extension-update]")).toHaveLength(1);
  expect(main?.querySelector("[data-extension-update]")?.textContent).toContain("Demo has an update. Anything unsaved on this page will be lost.");
  expect(host.querySelector("[data-source-version]")?.getAttribute("data-source-version")).toBe("1.0.0");
  if (choice === "Update") await act(async () => main?.querySelector<HTMLButtonElement>('[aria-label="Update Demo"]')?.click());
  else await act(async () => leave());
  await settle();
  expect(host.querySelector("[data-extension-update]")).toBeNull();
  expect(ui?.app.sources[0].version).toBe("2.0.0");
  expect(main?.textContent).toBe(choice === "Update" ? "Version 2" : "");
  if (choice !== "Update") return;
  await publish(state, 3, "export default () => ({features:{main:{newSession:{label:'Start'}}}})");
  await act(async () => main?.querySelector<HTMLButtonElement>('[aria-label="Update Demo"]')?.click());
  await settle();
  expect(ui?.app.sources[0].version).toBe("3.0.0");
  expect(ui?.resolved.report.state.activePage).toBeUndefined();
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

function connect(
  snapshot: () => Promise<Response>,
  catalog = { ...actor, installations: [pin] },
  assignment?: (request: Request) => Promise<Response>,
) {
  return extensionSession({
    requestOrganization: async (org, endpoint, init) => {
      if (org !== actor.organizationId) throw new Error("Wrong scope");
      if (endpoint === "/v1/org/extensions") return Response.json(catalog);
      if (assignment && endpoint.endsWith("/sessions")) return assignment(new Request("https://den.example.test" + endpoint, init));
      return snapshot();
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

test("assignment links are opt-in and a late response cannot navigate after revocation", async () => {
  server();
  await show();
  expect(ui?.props(pin.id, "demo").sessions).toBeUndefined();
  const office = { ...release, sessions: "Start a chat for a brief." };
  const target = { ...pin, digest: await extensionDigest(office) };
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<Response>();
  const navigate = mock(() => {});
  let current = true;
  let loaded = false;
  const connection = connect(async () => {
    if (loaded) { started.resolve(); return pending.promise; }
    loaded = true;
    return Response.json({ ...actor, pin: target, release: office });
  }, { ...actor, installations: [target] });
  const listed = await connection.discover(() => true, new AbortController().signal);
  const selected = connection.bind(listed.pins[0], () => current, () => {});
  await selected.activate();
  const sessions = selected.sessions?.(navigate);
  if (!sessions) throw new Error("Missing assignment methods");
  const open = sessions.open("a".repeat(64));
  await started.promise;
  current = false;
  pending.resolve(Response.json({ op: "open", sessionId: `ses_${"a".repeat(32)}`, title: "Brief" }));
  await expect(open).rejects.toThrow("confirm the result");
  await expect(sessions.open("a".repeat(64))).rejects.toThrow("confirm your access");
  expect(navigate).not.toHaveBeenCalled();
});

test("assignment session controls work without transient user activation, support find/delivery and list computers", async () => {
  const office = { ...release, sessions: "Start a chat for a brief." };
  const target = { ...pin, digest: await extensionDigest(office) };
  const ref = "a".repeat(64);
  const { memberId } = actor;
  const followUp = { requestId: "f.1/step", prompt: "More detail" };
  const state = { ref, title: "Brief", status: "working", waitingFor: null, latestStep: "Searching", computerId: null, version: "v1" };
  const computers = [{ id: "computer-1", label: "Work Mac", online: true, kind: "member_machine", startsWhenNeeded: true }];
  const bodies: Record<string, unknown>[] = [];
  const assignment = mock(async (request: Request) => {
    expect(request.method).toBe("POST");
    expect(new URL(request.url).pathname).toBe(`/v1/org/extensions/${target.id}/${target.revision}/${target.digest}/sessions`);
    const body = await request.json() as Record<string, unknown>;
    bodies.push(body);
    switch (body.op) {
      case "find": return Response.json({ op: "find", ref: body.requestId === "missing" ? null : ref });
      case "send": return body.delivery === "queue"
        ? Response.json({ op: "send", ref, queued: true, position: 2 })
        : Response.json({ op: "send", ref, alreadyPresent: false });
      case "stop": return Response.json({ op: "stop", ref, stopped: true });
      case "get": return Response.json({ op: "get", state });
      case "computers": return Response.json({ op: "computers", computers });
      default: throw new Error("Unexpected assignment operation");
    }
  });
  const connection = connect(async () => Response.json({ ...actor, pin: target, release: office }), { ...actor, installations: [target] }, assignment);
  const listed = await connection.discover(() => true, new AbortController().signal);
  const selected = connection.bind(listed.pins[0], () => true, () => {});
  await selected.activate();
  const sessions = selected.sessions?.(mock(() => {}));
  if (!sessions) throw new Error("Missing assignment methods");
  try {
    expect(await sessions.find("missing")).toBeNull();
    expect(await sessions.find("interviews")).toEqual({ ref });
    expect(await sessions.send(ref, followUp)).toEqual({ alreadyPresent: false });
    expect(await sessions.send(ref, { prompt: "Queued detail", delivery: "queue" })).toEqual({ queued: true, position: 2 });
    expect(await sessions.stop(ref)).toEqual({ stopped: true });
    expect(await sessions.get(ref)).toEqual(state);
    expect(await sessions.computers()).toEqual(computers);
    expect(bodies[0]).toEqual({ op: "find", memberId, requestId: "missing" });
    expect(bodies[1]).toEqual({ op: "find", memberId, requestId: "interviews" });
    expect(bodies[2]).toEqual({ op: "send", memberId, ref, ...followUp });
    expect(bodies[3]).toMatchObject({ op: "send", memberId, ref, prompt: "Queued detail", delivery: "queue" });
    expect(typeof bodies[3]?.requestId).toBe("string");
    expect(bodies[4]).toEqual({ op: "stop", memberId, ref });
    expect(bodies[5]).toEqual({ op: "get", memberId, ref });
    expect(bodies[6]).toEqual({ op: "computers", memberId });
  } finally {
    selected.dispose();
  }
});

function channelRoster() {
  return {
    key: "weekly-brief",
    participants: [
      { id: "writer", ref: "a".repeat(64), name: "Writer", description: "Draft the brief" },
      { id: "reviewer", ref: "b".repeat(64), name: "Reviewer", description: "Check the sources" },
    ],
  };
}

const channelId = "c".repeat(64);
const channelTitles = ["Draft workspace chat", "Source review chat"];

async function channelBinding(reply: (body: Record<string, unknown>) => Response) {
  const office = { ...release, sessions: "Prepare a weekly brief." };
  const target = { ...pin, digest: await extensionDigest(office) };
  const bodies: Record<string, unknown>[] = [];
  const connection = connect(async () => Response.json({ ...actor, pin: target, release: office }),
    { ...actor, installations: [target] }, async request => {
      expect(request.method).toBe("POST");
      expect(new URL(request.url).pathname).toBe(`/v1/org/extensions/${target.id}/${target.revision}/${target.digest}/sessions`);
      const body = await request.json() as Record<string, unknown>;
      bodies.push(body);
      return reply(body);
    });
  const listed = await connection.discover(() => true, new AbortController().signal);
  const selected = connection.bind(listed.pins[0], () => true, () => {});
  await selected.activate();
  const sessions = selected.sessions?.(() => {});
  if (!sessions?.channels) throw new Error("Missing session messaging controls");
  return { selected, sessions, channels: sessions.channels, bodies };
}

function channelButton(text: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find(item => item.textContent === text);
  if (!button) throw new Error(`Missing consent button: ${text}`);
  return button;
}

function allowChannel() {
  // Happy DOM cannot produce a hardware click. Simulate trust only for this host-button event.
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  Object.defineProperty(click, "isTrusted", { value: true });
  channelButton("Allow messages").dispatchEvent(click);
}

function openChannelReply(approved = false, id = channelId) {
  return Response.json({ op: "channelOpen", id, stopped: false, approved, titles: channelTitles });
}

test("session messaging asks once in the host, confirms the reviewed roster without user activation, and supports read and stop", async () => {
  const roster = channelRoster();
  const openRequest = { op: "channelOpen", memberId: actor.memberId, ...roster };
  const message = { id: `msg_${"d".repeat(32)}`, sequence: 8, from: "writer", to: "reviewer", text: "Check the sources?", at: 1234, state: "delivered" };
  const receipt = { id: channelId, stopped: false };
  let approved = false;
  let stopped = false;
  const { selected, sessions, channels, bodies } = await channelBinding(body => {
    switch (body.op) {
      case "channelOpen":
        if (body.confirm === true) approved = true;
        return openChannelReply(approved);
      case "channelRead": return Response.json({ op: "channelRead", id: channelId, stopped, messages: [message], more: false });
      case "channelStop": stopped = true; return Response.json({ op: "channelStop", stopped });
      case "send": return Response.json({ op: "send", ref: roster.participants[0].ref, alreadyPresent: false });
      default: throw new Error("Unexpected session messaging operation");
    }
  });
  const activation = Object.getOwnPropertyDescriptor(navigator, "userActivation");
  Object.defineProperty(navigator, "userActivation", { value: { isActive: false, hasBeenActive: false }, configurable: true });
  try {
    const input = structuredClone(roster);
    let opening!: Promise<unknown>;
    await act(async () => { opening = channels.open(input); void opening.catch(() => {}); });
    expect(bodies).toEqual([openRequest]);
    const dialogs = document.querySelectorAll('[role="dialog"]');
    expect(dialogs).toHaveLength(1);
    expect(host.contains(dialogs[0])).toBe(false);
    expect(dialogs[0].textContent).toContain("Demo");
    expect(dialogs[0].textContent).toContain("Prepare a weekly brief.");
    const rows = dialogs[0].querySelectorAll("li");
    expect(rows).toHaveLength(2);
    for (const [index, participant] of roster.participants.entries()) {
      expect(rows[index].textContent).toContain(participant.name);
      expect(rows[index].textContent).toContain(participant.description);
      expect(rows[index].textContent).toContain(channelTitles[index]);
    }
    await act(async () => channelButton("Allow messages").click());
    expect(bodies).toEqual([openRequest]);
    input.participants[0].ref = "e".repeat(64);
    await act(async () => allowChannel());
    expect(await opening).toEqual(receipt);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => expect(await channels.open(roster)).toEqual(receipt));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const followUp = { prompt: "Start the brief", requestId: "brief:1", channelId };
    expect(await sessions.send(roster.participants[0].ref, followUp)).toEqual({ alreadyPresent: false });
    expect(await channels.read(channelId, { after: 7 })).toEqual({ ...receipt, messages: [message], more: false });
    expect(await channels.stop(channelId)).toEqual({ stopped: true });
    expect(await channels.read(channelId, { after: 7 })).toEqual({ ...receipt, stopped: true, messages: [message], more: false });
    expect(bodies).toEqual([
      openRequest, { ...openRequest, confirm: true }, openRequest,
      { op: "send", memberId: actor.memberId, ref: roster.participants[0].ref, ...followUp },
      { op: "channelRead", memberId: actor.memberId, id: channelId, after: 7 },
      { op: "channelStop", memberId: actor.memberId, id: channelId },
      { op: "channelRead", memberId: actor.memberId, id: channelId, after: 7 },
    ]);
  } finally {
    await act(async () => selected.dispose());
    if (activation) Object.defineProperty(navigator, "userActivation", activation);
    else Reflect.deleteProperty(navigator, "userActivation");
  }
});

test.each(["Cancel", "teardown", "different confirmed ID"])("session messaging refuses to open after %s", async outcome => {
  const { selected, channels, bodies } = await channelBinding(body => body.confirm === true
    ? openChannelReply(true, "e".repeat(64))
    : openChannelReply());
  try {
    let rejected!: Promise<boolean>;
    await act(async () => { rejected = channels.open(channelRoster()).then(() => false, () => true); });
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    await act(async () => {
      if (outcome === "Cancel") channelButton("Cancel").click();
      else if (outcome === "teardown") selected.dispose();
      else allowChannel();
    });
    expect(await rejected).toBe(true);
    expect(bodies.map(body => body.confirm)).toEqual(outcome === "different confirmed ID" ? [undefined, true] : [undefined]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally { await act(async () => selected.dispose()); }
});

test("session messaging rejects malformed IDs, unsafe options and forged approval before sending a request", async () => {
  const { selected, sessions, channels, bodies } = await channelBinding(() => openChannelReply(true));
  try {
    const roster = channelRoster();
    const forged = { ...roster, confirm: true };
    const nativeRef = channelRoster();
    nativeRef.participants[0].ref = `ses_${"a".repeat(32)}`;
    const badHandle = channelRoster();
    badHandle.participants[0].id = "Writer";
    for (const input of [forged, nativeRef, badHandle]) await expect(channels.open(input)).rejects.toThrow();
    await expect(channels.read(channelId.toUpperCase())).rejects.toThrow();
    await expect(channels.read(channelId, { after: -1 })).rejects.toThrow();
    await expect(channels.stop("saved channel name")).rejects.toThrow();
    await expect(sessions.send(roster.participants[0].ref, { prompt: "Do not steer", channelId, delivery: "steer" })).rejects.toThrow();
    expect(bodies).toEqual([]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally { selected.dispose(); }
});

test("assignment session controls list Personal Agents, ask them and explain conflicts", async () => {
  const office = { ...release, sessions: "Ask a Personal Agent for a brief." };
  const target = { ...pin, digest: await extensionDigest(office) };
  const { memberId } = actor;
  const agents = [
    { id: "agt_1", name: "Pip", summary: "Sales lead", paused: false },
    { id: "agt_2", name: "Fern", summary: "Research lead", paused: true },
  ];
  const turn = { agentId: "agt_1", agentName: "Pip", turnId: "turn_1", status: "succeeded", reply: "Ready.", error: null };
  const bodies: Record<string, unknown>[] = [];
  const assignment = async (request: Request) => {
    expect(request.method).toBe("POST");
    expect(new URL(request.url).pathname).toBe(`/v1/org/extensions/${target.id}/${target.revision}/${target.digest}/sessions`);
    const body = await request.json() as Record<string, unknown>;
    bodies.push(body);
    switch (body.op) {
      case "agents": return Response.json({ op: "agents", agents });
      case "ask":
        if (body.requestId === "paused") return Response.json({ error: "agent_paused" }, { status: 409 });
        if (body.requestId === "busy") return Response.json({ error: "agent_busy" }, { status: 409 });
        return Response.json({ op: "ask", ...turn });
      default: throw new Error("Unexpected assignment operation");
    }
  };
  const connection = connect(async () => Response.json({ ...actor, pin: target, release: office }), { ...actor, installations: [target] }, assignment);
  const listed = await connection.discover(() => true, new AbortController().signal);
  const selected = connection.bind(listed.pins[0], () => true, () => {});
  try {
    await selected.activate();
    const sessions = selected.sessions?.(mock(() => {}));
    if (!sessions) throw new Error("Missing assignment methods");
    const message = "Prep Acme call";
    expect(await sessions.agents()).toEqual(agents);
    expect(await sessions.ask("agt_1", { message })).toEqual(turn);
    await expect(sessions.ask("agt_1", { message, requestId: "paused" })).rejects.toThrow(/^That agent is currently paused\.$/);
    await expect(sessions.ask("agt_1", { message, requestId: "busy" })).rejects.toThrow(/^That agent is finishing another reply\. Try again in a moment\.$/);
    expect(bodies).toEqual([
      { op: "agents", memberId },
      { op: "ask", memberId, agentId: "agt_1", message, requestId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i) },
      { op: "ask", memberId, agentId: "agt_1", message, requestId: "paused" },
      { op: "ask", memberId, agentId: "agt_1", message, requestId: "busy" },
    ]);
  } finally {
    selected.dispose();
  }
});

test("assignment session subscribe handles unchanged polls cleanly and stops on unsubscribe or revocation", async () => {
  const office = { ...release, sessions: "Start a chat for a brief." };
  const target = { ...pin, digest: await extensionDigest(office) };
  const ref = "a".repeat(64);
  const query = { op: "get", memberId: actor.memberId, ref, includeFinalText: true };
  const v1State = { ref, title: "Brief", status: "working", waitingFor: null, latestStep: "Searching", computerId: null, version: "v1" };
  const v2State = { ...v1State, status: "idle", latestStep: null, finalText: "The brief is ready.", version: "v2", changed: true };
  const lateState = { ...v2State, version: "v3" };
  const polling = Promise.withResolvers<Request>();
  const pendingPoll = Promise.withResolvers<Response>();
  const restarting = Promise.withResolvers<Request>();
  const pendingRestart = Promise.withResolvers<Response>();
  const bodies: unknown[] = [];
  const assignment = mock(async (request: Request) => {
    bodies.push(await request.json());
    switch (bodies.length) {
      case 1: return Response.json({ op: "get", state: v1State });
      case 2: return Response.json({ op: "get", unchanged: true, version: "v1" });
      case 3: return Response.json({ op: "get", state: v2State });
      case 4: polling.resolve(request); return pendingPoll.promise;
      case 5: restarting.resolve(request); return pendingRestart.promise;
      default: throw new Error("Unexpected assignment poll");
    }
  });
  const connection = connect(async () => Response.json({ ...actor, pin: target, release: office }), { ...actor, installations: [target] }, assignment);
  let current = true;
  const listed = await connection.discover(() => true, new AbortController().signal);
  const selected = connection.bind(listed.pins[0], () => current, () => {});
  await selected.activate();
  const sessions = selected.sessions?.(mock(() => {}));
  if (!sessions) throw new Error("Missing assignment methods");
  const onState = mock((_state: unknown) => {});
  const onError = mock((_error: Error) => {});
  try {
    expect(sessions.supportsFinalText).toBe(true);
    const unsubscribe = sessions.subscribe(ref, onState, { onError, includeFinalText: true });
    const poll = await polling.promise;
    expect(bodies).toEqual([
      query,
      { ...query, afterVersion: "v1", waitMs: 20_000 },
      { ...query, afterVersion: "v1", waitMs: 20_000 },
      { ...query, afterVersion: "v2", waitMs: 20_000 },
    ]);
    expect(poll.signal.aborted).toBe(false);
    unsubscribe();
    expect(poll.signal.aborted).toBe(true);
    pendingPoll.resolve(Response.json({ op: "get", state: lateState }));
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(onState.mock.calls).toEqual([[v1State], [v2State]]);
    expect(onError).not.toHaveBeenCalled();
    expect(assignment).toHaveBeenCalledTimes(4);

    sessions.subscribe(ref, onState, { onError, includeFinalText: true });
    const restarted = await restarting.promise;
    expect(bodies[4]).toEqual(query);
    expect(restarted.signal.aborted).toBe(false);
    current = false;
    selected.dispose();
    expect(restarted.signal.aborted).toBe(true);
    pendingRestart.resolve(Response.json({ op: "get", state: lateState }));
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(onState.mock.calls).toEqual([[v1State], [v2State]]);
    expect(onError).not.toHaveBeenCalled();
    expect(assignment).toHaveBeenCalledTimes(5);
  } finally {
    selected.dispose();
    pendingPoll.resolve(Response.error());
    pendingRestart.resolve(Response.error());
  }
});

test("watching a chat never delays an update, pauses while access is unconfirmed and says when to update", async () => {
  const office = { ...release, sessions: "Ask a Personal Agent for a brief." };
  const target = { ...pin, digest: await extensionDigest(office) };
  const ref = "a".repeat(64);
  const catalog = { ...actor, installations: [target] };
  const turn = { agentId: "agt_1", agentName: "Pip", turnId: "turn_1", status: "succeeded", reply: "Ready.", error: null };
  const polls = [Promise.withResolvers<Response>(), Promise.withResolvers<Response>()];
  const started = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const answer = Promise.withResolvers<Response>();
  const unchanged = () => Response.json({ op: "get", unchanged: true, version: "v1" });
  let polled = 0;
  const connection = connect(async () => Response.json({ ...actor, pin: target, release: office }), catalog, async request => {
    const body: unknown = await request.json();
    if (body && typeof body === "object" && "op" in body && body.op === "ask") return answer.promise;
    started[polled].resolve();
    return polls[polled++].promise;
  });
  let confirmed = true;
  const signal = new AbortController().signal;
  const listed = await connection.discover(() => true, signal);
  const settled = mock(() => {});
  const selected = connection.bind(listed.pins[0], () => confirmed, () => {}, { settled });
  await selected.activate();
  const sessions = selected.sessions?.(mock(() => {}));
  if (!sessions) throw new Error("Missing assignment methods");
  const errors: string[] = [];
  const reported = Promise.withResolvers<void>();
  try {
    sessions.subscribe(ref, () => {}, { onError: error => {
      errors.push(error.message);
      if (error.message.includes("has an update")) reported.resolve();
    } });
    await started[0].promise;
    expect(selected.busy()).toBe(false);
    confirmed = false;
    polls[0].resolve(unchanged());
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(errors).toHaveLength(1);
    confirmed = true;
    await started[1].promise;
    const asking = sessions.ask("agt_1", { message: "Prep Acme call" });
    expect(selected.busy()).toBe(true);
    catalog.installations = [{ ...target, version: "2.0.0", revision: 2, digest: "f".repeat(64) }];
    await connection.discover(() => true, signal);
    polls[1].resolve(unchanged());
    await reported.promise;
    expect(errors).toHaveLength(2);
    expect(settled).not.toHaveBeenCalled();
    answer.resolve(Response.json({ op: "ask", ...turn }));
    expect(await asking).toEqual(turn);
    expect(selected.busy()).toBe(false);
    expect(settled).toHaveBeenCalledTimes(1);
    await expect(sessions.get(ref)).rejects.toThrow("has an update");
  } finally {
    selected.dispose();
    for (const poll of polls) poll.resolve(Response.error());
    answer.resolve(Response.error());
  }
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
    const selected = connection.bind(listed.pins[0], () => true, () => {});
    await expect(selected.activate()).rejects.toThrow("unavailable");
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
    const selected = connection.bind(listed.pins[0], () => current, () => {});
    const activation = selected.activate();
    await started.promise;
    if (cancel) selected.dispose();
    else current = false;
    pending.resolve(Response.json({ ...actor, pin, release }));
    await expect(activation).rejects.toThrow();
    await expect(selected.call(pin.actions[0], {}, { signal: controller.signal, request: "request" })).rejects.toThrow();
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
  await addNotes(state);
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
    expect(host.querySelector("[data-extension-pins]")?.getAttribute("data-extension-pins")).toBe("demo@1.0.0,notes@1.0.0");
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
    expect(state.imports).toBe(2);
    expect(state.calls).toBe(1);
    const stale = ui?.props("notes", "content/notes/main/notes");
    const check = edit("Draft");
    state.catalog = [pin];
    await refresh("installed-extensions");
    await act(async () => stale?.close());
    check();
    expect(host.querySelector("main")?.getAttribute("data-location")).toBe(destination);
    expect(state.imports).toBe(2);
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
      expect(host.querySelector("main")?.getAttribute("data-location")).toBe(destination);
      expect(host.querySelector("[data-source-page]")?.textContent).toBe("Read brief");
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

test("a stale model snapshot cannot grant access after a replacement or roll the picker back", async () => {
  const state = server();
  state.catalog = [];
  await show();
  const first = Promise.withResolvers<Response>();
  const release = {
    format: 1, id: "research", name: "Research", version: "1.0.0", permissions: [], requiredPermissions: [],
    variants: [{ id: "persistent", behavior: "openai.responses.persistent", model: "gpt-6.3-astra", deadline: "24h" }],
  } satisfies ExtensionRelease;
  const digest = await extensionDigest(release);
  const initial = { id: release.id, name: release.name, version: release.version, revision: 1, digest, client: false, actions: [] };
  const updated = { ...initial, revision: 2 };
  state.catalog = [initial];
  state.snapshots.set([path, initial.id, 1, digest].join("/"), first.promise);
  await refresh("installed-extensions");
  expect(state.imports).toBe(1);
  expect(effort).toBeUndefined();
  state.catalog = [updated];
  state.snapshots.set([path, updated.id, 2, digest].join("/"), { ...actor, pin: updated, release });
  await refresh("installed-extensions");
  const choice = effort;
  expect(choice?.pin).toBe("research:2:" + digest);
  first.resolve(Response.json({ ...actor, pin: initial, release }));
  await settle();
  expect(effort?.pin).toBe(choice?.pin);
  state.catalog = [initial];
  await refresh("installed-extensions");
  expect(choice?.current()).toBe(false);
  expect(effort).toBeUndefined();
  expect(state.imports).toBe(2);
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
  expect(effort?.pin).toBe("research:2:" + digest);
  expect(effort?.current()).toBe(true);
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

  install(1);
  state.snapshotStatus = 502;
  await show();
  expect(effort).toBeUndefined();
  expect(state.imports).toBe(1);
  state.snapshotStatus = 200;
  await refresh("installed-extensions");
  expect(effort?.pin).toBe("research:1:" + digest);
  expect(effort?.current()).toBe(true);
  expect(state.imports).toBe(2);

  state.snapshotStatus = 504;
  await show("unavailable");
  expect(effort).toBeUndefined();
  expect(state.imports).toBe(3);
  state.snapshotStatus = 200;
  install(2);
  await refresh("installed-extensions");
  expect(effort?.pin).toBe("research:2:" + digest);
  expect(state.imports).toBe(4);

  state.snapshotStatus = 403;
  await show("forbidden");
  expect(effort).toBeUndefined();
  expect(state.imports).toBe(5);
  state.snapshotStatus = 200;
  await refresh("installed-extensions");
  expect(effort).toBeUndefined();
  expect(state.imports).toBe(5);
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
  expect(choices.map(item => item.label)).toEqual(["Audit", "Economical"]);
  expect(choices[1].pin).toStartWith("cost:2:");
  expect(choices[1].variant).not.toBe(first.variant);
  expect(effort?.current()).toBe(true);
  expect(state.imports).toBe(4);
  state.granted = false;
  await refresh("module-member-access");
  expect(third.current()).toBe(false);
  expect(choices).toEqual([]);
  expect(effort).toBeUndefined();
});
