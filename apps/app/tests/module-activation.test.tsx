import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DenAuthStore } from "../src/react-app/kernel/den-auth-context";
import { interceptRequests } from "./composition-fetch";
import studio from "../../../examples/modules/studio/openwork.json";

const ownsDom = typeof window === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { createRoot } = await import("react-dom/client");
const { writeDenSettings } = await import("../src/app/lib/den");
const { writeOpenworkServerSettings } = await import("../src/app/lib/openwork-server");
const { DenAuthContext, publishVerifiedDenIdentity } = await import("../src/react-app/kernel/den-auth-context");
const { ModuleProvider, useModules } = await import("../src/react-app/kernel/modules/runtime");
const { loadReviewedClient, useDevelopmentGrant } = await import("../src/react-app/kernel/modules/activation");

const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const organizationId = "org_01j00000000000000000000000";
const user = { id: "user", email: "user@example.test", name: "User" };
const signedIn = {
  status: "signed_in", user, isSignedIn: true, verifiedIdentity: { principalId: user.id, organizationId },
  error: null, refresh: async () => {},
} satisfies DenAuthStore;
const signedOut = {
  status: "signed_out", user: null, isSignedIn: false, verifiedIdentity: null, error: null, refresh: async () => {},
} satisfies DenAuthStore;
const digest = "b".repeat(64);
const connection = { urlOverride: "http://127.0.0.1:8787", hostToken: "fixture-host" };
let cache: QueryClient;
let root: Root;
let host: HTMLDivElement;
let runtime: ReturnType<typeof useModules>;
let preview: ReturnType<typeof useDevelopmentGrant>;
let scope: string | null;

beforeEach(() => {
  window.localStorage.clear();
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  root = createRoot(host);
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
  runtime = useModules();
  return <>
    <button>Native {runtime.enabled ? "with extensions" : "only"}</button>
    {runtime.modules.map(module => <input key={module.id} aria-label={module.name} />)}
  </>;
}
function wrapper(value: string | null, _pending: boolean, content: ReactNode) {
  scope = value;
  return content;
}
async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
}
async function render(content: ReactNode) {
  await act(async () => root.render(<QueryClientProvider client={cache}>{content}</QueryClientProvider>));
  await settle();
  await settle();
}
async function managed(enabled: boolean, auth: DenAuthStore = signedIn) {
  await render(<DenAuthContext value={auth}>
    <ModuleProvider enabled={enabled} preview={wrapper}><Native /></ModuleProvider>
  </DenAuthContext>);
}
async function refresh(queryKey: string[]) {
  await act(async () => { await cache.refetchQueries({ queryKey }); });
  await settle();
  await settle();
}
function session() {
  writeDenSettings({ baseUrl: "https://den.example.test", authToken: "sample", activeOrgId: organizationId }, { persistBootstrap: false });
  publishVerifiedDenIdentity(signedIn.verifiedIdentity);
}

for (const deployment of ["cloud", "self_hosted"]) {
  test(deployment + " requires successful member and registry responses and closes on revocation", async () => {
    session();
    let flag: boolean | undefined;
    let principal = user.id;
    let status = 200;
    let registry = 200;
    let reads = 0;
    const transport = interceptRequests(async input => {
      if (String(input).endsWith("/v1/org/modules")) {
        reads++;
        return Response.json({ revision: 1, modules: [] }, { status: registry });
      }
      return Response.json({
        view: "settings", organization: { id: organizationId, name: "Sample", slug: "sample" },
        currentMember: { id: "member", userId: principal, role: "member", isOwner: false, permissions: [] },
        features: { openworkModules: flag }, deploymentCapabilities: { deployment }, capabilities: {},
      }, { status });
    });
    await managed(false);
    const native = host.firstElementChild;
    expect(host.textContent).toBe("Native only");
    expect(transport).not.toHaveBeenCalled();
    await managed(true);
    expect(scope).toBeNull();
    flag = false;
    const key = ["den", "module-member-access"];
    await refresh(key);
    expect(scope).toBeNull();
    flag = true;
    principal = "different";
    await refresh(key);
    expect(scope).toBeNull();
    expect(reads).toBe(0);
    principal = user.id;
    await refresh(key);
    expect(scope).toContain(deployment);
    expect(host.textContent).toBe("Native with extensions");
    const first = runtime;
    expect(first.current()).toBe(true);
    status = 503;
    await refresh(key);
    expect(first.current()).toBe(false);
    expect(scope).toBeNull();
    status = 200;
    await refresh(key);
    expect(runtime.current()).toBe(true);
    expect(first.current()).toBe(false);
    registry = 403;
    await refresh(["den", "modules"]);
    expect(scope).toBeNull();
    registry = 200;
    await refresh(["den", "modules"]);
    expect(runtime.current()).toBe(true);
    flag = false;
    await refresh(key);
    expect(scope).toBeNull();
    expect(host.textContent).toBe("Native only");
    expect(host.firstElementChild).toBe(native);
    flag = true;
    await refresh(key);
    const active = runtime;
    expect(active.current()).toBe(true);
    await act(async () => { publishVerifiedDenIdentity({ ...signedIn.verifiedIdentity, principalId: "another" }); });
    expect(active.current()).toBe(false);
    expect(scope).toBeNull();
    expect(host.firstElementChild).toBe(native);
  });
}

function Local({ auth, enabled, account }: { auth: DenAuthStore; enabled: boolean; account?: string }) {
  preview = useDevelopmentGrant(auth, { enabled, account, digest, url: connection.urlOverride, hostToken: connection.hostToken });
  return <button>{preview ? "Active" : "Native"}</button>;
}

test("only an explicitly offline signed-out development workspace gets a local fallback", async () => {
  const transport = interceptRequests(async () => Response.error());
  await render(<Local auth={signedOut} enabled={false} />);
  expect(preview).toBeNull();
  await render(<Local auth={signedOut} enabled account="unknown" />);
  expect(preview).toBeNull();
  await render(<Local auth={{ ...signedOut, status: "checking" }} enabled />);
  expect(preview).toBeNull();
  await render(<Local auth={{ ...signedOut, status: "unavailable" }} enabled />);
  expect(preview).toBeNull();
  await render(<Local auth={signedOut} enabled />);
  const local = preview;
  expect(local?.()).toBe(true);
  await act(async () => { session(); });
  expect(local?.()).toBe(false);
  expect(preview).toBeNull();
  await render(<Local auth={signedIn} enabled />);
  expect(preview).toBeNull();
  expect(transport).not.toHaveBeenCalled();
});

test("account preview needs a current host grant before activation and loses access on failure or host change", async () => {
  writeOpenworkServerSettings(connection);
  let status = 403;
  const transport = interceptRequests(async (input, init) => {
    const request = new Request(input, init);
    expect(request.url).toBe(connection.urlOverride + "/modules/services/" + digest);
    expect(request.headers.get("x-openwork-host-token")).toBe(connection.hostToken);
    return Response.json({ provider: null, services: {} }, { status });
  });
  await render(<Local auth={signedOut} enabled account="current" />);
  expect(preview).toBeNull();
  expect(transport).toHaveBeenCalledTimes(1);
  const key = ["module-preview-access"];
  status = 200;
  await refresh(key);
  const granted = preview;
  expect(granted?.()).toBe(true);
  const active = cache.getQueryCache().find({ queryKey: key, exact: false });
  if (!active) throw new Error("Missing account preview grant.");
  expect(JSON.stringify(active.queryKey)).not.toContain(connection.hostToken);
  await act(async () => { cache.setQueryData(active.queryKey, true, { updatedAt: Date.now() - 60_000 }); });
  await settle();
  expect(granted?.()).toBe(false);
  expect(preview).toBeNull();
  await refresh(key);
  expect(preview?.()).toBe(true);
  expect(granted?.()).toBe(false);
  status = 503;
  await refresh(key);
  expect(preview).toBeNull();
  status = 200;
  await refresh(key);
  const beforeSwitch = preview;
  expect(beforeSwitch?.()).toBe(true);
  await act(async () => { writeOpenworkServerSettings({ ...connection, hostToken: "different" }); });
  expect(beforeSwitch?.()).toBe(false);
  await render(<Local auth={signedOut} enabled account="current" />);
  expect(preview).toBeNull();
});

test("a denied or cancelled grant never imports reviewed JS and revocation during import prevents activation", async () => {
  const controller = new AbortController();
  const signal = controller.signal;
  const release = { organizationId, apps: [] };
  const activate = mock(async () => release);
  const importer = mock(async () => ({ default: activate }));
  let granted = false;
  const load = () => loadReviewedClient(signal, () => granted, importer);
  await expect(load()).rejects.toThrow("App access changed");
  expect(importer).not.toHaveBeenCalled();
  granted = true;
  const pending = load();
  granted = false;
  await expect(pending).rejects.toThrow("App access changed");
  expect(activate).not.toHaveBeenCalled();
  granted = true;
  expect((await load()).release).toBe(release);
  expect(activate).toHaveBeenCalledTimes(1);
  controller.abort();
  await expect(load()).rejects.toThrow();
  expect(importer).toHaveBeenCalledTimes(2);
});

test("an unavailable model keeps the draft through revalidation but a revoked membership unmounts it", async () => {
  session();
  const { server, ...manifest } = studio;
  const settings = (enabled: boolean) => Response.json({
    view: "settings", organization: { id: organizationId, name: "Sample", slug: "sample" },
    currentMember: { id: "member", userId: user.id, role: "member", isOwner: false, permissions: [] },
    features: { openworkModules: enabled }, deploymentCapabilities: { deployment: "cloud" }, capabilities: {},
  });
  let published = false;
  let posts = 0;
  let rechecks = 0;
  const checking = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<Response>();
  interceptRequests(async input => {
    if (String(input).endsWith("/v1/org/modules/run")) {
      posts++;
      return Response.json({ error: "module_unavailable" }, { status: 403 });
    }
    if (String(input).endsWith("/v1/org/modules")) {
      if (posts) rechecks++;
      return Response.json({ revision: 1, modules: published ? [{ ...manifest, hosting: "sandbox" }] : [] });
    }
    if (posts === 1) {
      checking.resolve();
      return delayed.promise;
    }
    return settings(!posts);
  });
  await managed(true);
  expect(scope).toBeTruthy();
  window.localStorage.setItem("openwork.modules.review.v1:" + scope, JSON.stringify({
    revision: 1, decisions: [[manifest.id, manifest.version, "allowed"]],
  }));
  published = true;
  await act(async () => window.dispatchEvent(new Event("storage")));
  await refresh(["den", "modules"]);
  const editor = host.querySelector("input");
  if (!editor) throw new Error("Studio did not mount.");
  editor.value = "Keep this draft";
  const run = () => runtime.run(manifest.id, "polish-draft", editor.value);
  const result = Promise.withResolvers<string>();
  await act(async () => {
    void run().then(result.resolve, result.reject);
    await checking.promise;
  });
  await settle();
  expect(host.querySelector("input")).toBe(editor);
  await act(async () => {
    delayed.resolve(settings(true));
    await expect(result.promise).rejects.toThrow("could not finish");
  });
  await settle();
  expect(rechecks).toBe(1);
  expect(host.querySelector("input")).toBe(editor);
  expect(editor.value).toBe("Keep this draft");
  expect(posts).toBe(1);
  const active = runtime;
  await act(async () => { await expect(run()).rejects.toThrow("no longer available"); });
  await settle();
  expect(active.current()).toBe(false);
  expect(host.querySelector("input")).toBeNull();
  expect(posts).toBe(2);
  expect(rechecks).toBe(1);
});
