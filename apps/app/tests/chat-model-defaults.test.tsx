import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ModelOption, ModelRef } from "../src/app/types";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { chatStartMessage, markChatStart, personalChoice, resolveChatStart, sameChatModel } = await import("../src/react-app/kernel/chat-defaults");
const { buildModelCatalog, personalDefaultOptions } = await import("../src/react-app/domains/models/catalog");
const { usePersonalDefaultOptions } = await import("../src/react-app/domains/models/use-pre-workspace-gateway-models");
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
const { refreshCloudModels, watchModelInventory } = await import("../src/react-app/domains/cloud/use-chat-model-sync");
const { cachedDesktopConfig } = await import("../src/react-app/domains/cloud/desktop-config-provider");
const { writeCachedDenDesktopConfig, clearDenSession, writeDenSettings } = await import("../src/app/lib/den");
const { providerCatalogQueryKey, providerListQueryKey } = await import("../src/react-app/infra/provider-list-query");
const { useDeviceDefaultModel, saveDeviceDefaultModel } = await import("../src/react-app/kernel/model-config");
const { useModelContinuation } = await import("../src/react-app/domains/session/surface/model-recovery");

beforeEach(() => window.localStorage.clear());
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const option = (ref: ModelRef, extra: Partial<ModelOption> = {}): ModelOption => ({
  ...ref, title: ref.modelID, behaviorTitle: "", behaviorLabel: "", behaviorDescription: "", behaviorValue: null, isFree: false, ...extra,
});
const picked = { providerID: "ipr_company", modelID: "gwm_picked" };
const personal = { providerID: "ipr_personal", modelID: "gwm_personal" };
const team = { providerID: "ipr_team", modelID: "gwm_team" };
const workspace = { providerID: "local", modelID: "small" };
const project = { providerID: "local", modelID: "large" };
const free = { providerID: "openwork-free", modelID: "openai/gpt-6-luna" };
const cloudFree = { providerID: "openwork", modelID: "openwork-free-auto" };
const paid = { providerID: "openwork", modelID: "openai/gpt-6-luna" };
const saved = (model: ModelRef) => ({ model, variant: "high" });
const base = {
  options: [picked, personal, team, workspace, project].map(ref => option(ref)),
  configured: { ...team, source: "team" as const }, settings: { locked: false, personal: null },
  cloud: false, ready: true, deployment: saved(picked),
};

test("Preferences uses assigned models during engine startup and respects warnings, disabled providers and withdrawals", () => {
  const assigned = [option(team), option(personal, { problem: "Key rejected" })];
  expect(personalDefaultOptions([], assigned, [])).toEqual(assigned);
  const runtime = [option(workspace), option(free), option(team), option(personal), option(picked),
    option({ providerID: "openwork", modelID: team.modelID }, { providerInstanceId: team.providerID })];
  expect(personalDefaultOptions(runtime, assigned, [team.providerID])).toEqual([
    option(workspace), option(free), assigned[1]!,
  ]);
  expect(personalDefaultOptions(runtime, [], [])).toEqual([option(workspace), option(free)]);
});

test("Preferences loads usable assignments before the local engine and responds to the current organization only", async () => {
  const client = new QueryClient();
  const host = document.createElement("div");
  const root = createRoot(host);
  const identity = { organizationId: "org-a", principalId: "member" };
  const suffix = "0".repeat(26);
  const id = `gwm_${suffix}_${suffix}_${suffix}`;
  const assigned = {
    id: "ipr_team", providerId: "fixture", name: "Team", source: "openwork_gateway", credentialStatus: "ready",
    models: [{ id, name: "Assigned", config: { id }, upstreamModelId: "model", modelGroupId: `gmg_${suffix}`,
      modelGroupName: "Default", credentialSetId: `gcs_${suffix}`, credentialSetName: "Shared" }],
  };
  const requests: Array<[string, string | null]> = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push([url.origin + url.pathname + url.search, new Headers(init?.headers).get("x-openwork-org-id")]);
    return Response.json({ inferenceProviders: requests.length === 1 ? [assigned] : [] });
  });
  type Inputs = Parameters<typeof usePersonalDefaultOptions>[0];
  function Choices(input: Inputs) {
    return <span>{usePersonalDefaultOptions(input).map(option => option.title).join(",")}</span>;
  }
  const render = (overrides: Partial<Inputs> = {}) => act(async () => root.render(
    <QueryClientProvider client={client}>
      <DenAuthContext.Provider value={{ status: "signed_in", user: null, isSignedIn: true, verifiedIdentity: identity,
        error: null, refresh: async () => {} }}>
        <Choices enabled inventory={null} disabledProviders={[]} options={[]} {...overrides} />
      </DenAuthContext.Provider>
    </QueryClientProvider>,
  ));
  const expectChoices = async (text: string) => {
    for (let i = 0; i < 50 && host.textContent !== text; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    }
    expect(host.textContent).toBe(text);
  };
  try {
    const settings = { baseUrl: "https://den.example.test", activeOrgId: "org-a", authToken: "fixture" };
    writeDenSettings(settings, { persistBootstrap: false });
    await render({ enabled: false, options: [option(paid)] });
    expect(host.textContent).toBe(paid.modelID);
    await render({ inventory: [], options: [option(team)] });
    expect(host.textContent).toBe("");
    expect(requests).toHaveLength(0);
    await render({ options: [option(team)] });
    await expectChoices("Assigned");
    await act(async () => refreshCloudModels(client, "engine", "org-b"));
    expect(requests).toEqual([["https://den.example.test/api/den/v1/inference-providers?scope=usable", "org-a"]]);
    await act(async () => refreshCloudModels(client, "engine", "org-a"));
    await expectChoices("");
    expect(requests).toHaveLength(2);
    await act(async () => writeDenSettings({ ...settings, activeOrgId: "org-b" }, { persistBootstrap: false }));
    await render({ options: [option(team)] });
    expect(requests).toHaveLength(2);
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    client.clear();
    clearDenSession({ includeBaseUrls: true });
    fetch.mockRestore();
  }
});

test("an explicit chat and Everyone’s lock outrank saved project, workspace and device choices without modifying them", () => {
  const defaults = { ...base, project: saved(project), workspace: saved(workspace), device: saved(personal) };
  const locked = { ...defaults, settings: { locked: true, personal: personalChoice(personal) }, configured: { ...team, source: "organization" as const } };
  expect(resolveChatStart({ ...locked, explicit: saved(picked) })).toEqual(saved(picked));
  expect(resolveChatStart(locked)).toMatchObject({ source: "organization", model: team, variant: null, locked: true });
  expect(resolveChatStart(defaults)).toMatchObject({ ...saved(project), source: "project" });
  expect(resolveChatStart({ ...defaults, project: null })).toMatchObject({ ...saved(workspace), source: "workspace" });
  expect(resolveChatStart({ ...defaults, project: null, workspace: null })).toMatchObject({ ...saved(personal), source: "personal" });
  expect(resolveChatStart(base)).toMatchObject({ model: team, source: "team" });
  expect(resolveChatStart({ ...base, configured: undefined })).toMatchObject({ ...saved(picked), source: "deployment" });
});

test("warnings skip automatic choices, preserve locked choices, and never confer access to a missing model", () => {
  const warning = option(team, { problem: "Key rejected" });
  const missing = { providerID: "other", modelID: "missing" };
  const configured = { ...team, source: "organization" as const };
  const defaults = { ...base, configured, options: [warning, option(picked)] };
  const fallback = resolveChatStart(defaults);
  expect(fallback).toMatchObject({ model: picked, skipped: "organization" });
  expect(chatStartMessage(fallback, option(picked))).toContain("Everyone’s default is unavailable");
  expect(resolveChatStart({ ...defaults, project: saved(missing) })).toMatchObject({ model: picked, skipped: "project" });
  const locked = { ...defaults, settings: { locked: true, personal: null } };
  expect(resolveChatStart(locked)).toMatchObject({ model: team, locked: true });
  expect(chatStartMessage(resolveChatStart(locked), warning)).toContain("Key rejected");
  for (const options of [[option(picked)], [option(team, { disabled: true })], [option(team, { gatewayAuthorization: { cloudProviderId: "one", credentialSetId: "two" } })]]) {
    expect(resolveChatStart({ ...locked, options })).toMatchObject({ model: null, locked: true, unavailable: true });
  }
  expect(resolveChatStart({ ...locked, options: [], ready: false }).model).toEqual(team);
  expect(resolveChatStart({ ...defaults, options: [warning] })).toMatchObject({ model: null, unavailable: true });
  expect(resolveChatStart({ ...base, settings: { ...base.settings, unavailable: true } })).toMatchObject({ model: null, unavailable: true });
});

test("cloud choices use the provider instance for persistence, keep the routing ID, and preserve explicit overrides", () => {
  const cloud = option({ ...team, providerID: "openwork" }, { providerInstanceId: team.providerID, start: { source: "organization", locked: true } });
  expect(personalChoice(cloud)).toEqual({ providerId: team.providerID, modelId: team.modelID });
  expect(personalChoice({ ...team, providerID: "openwork" })).toBeNull();
  expect(personalChoice(workspace)).toBeNull();
  expect(sameChatModel(cloud, team)).toBe(true);
  const start = resolveChatStart({ ...base, cloud: true, options: [option(picked), cloud], project: saved(picked) });
  expect(start).toMatchObject({ model: { providerID: "openwork", modelID: team.modelID }, locked: true });
  expect(markChatStart([option(picked), cloud], start).map(model => !!model.startsNewChats)).toEqual([false, true]);
  expect(resolveChatStart({ ...base, cloud: true, options: [cloud], explicit: saved(picked) })).toEqual(saved(picked));
});

test("buying Models preserves eligible OpenWork Free and its saved identity across clients", () => {
  const input = { runtime: [option(paid), option(free, { isFree: true })], signedIn: true, restrictToCloud: false, checkRestriction: () => false };
  const read = (keepFreeChoice: boolean, code: string | null = null) => buildModelCatalog({ ...input, keepFreeChoice, autoStatus: { ...free, code } }).options;
  expect(read(false).map(item => item.providerID)).toEqual(["openwork"]);
  expect(read(true).map(item => item.providerID).sort()).toEqual(["openwork", "openwork-free"]);
  for (const code of ["free_disabled", "member_free_policy_denied", "free_not_offered"]) {
    expect(read(true, code).map(item => item.providerID)).toEqual(["openwork"]);
  }
  expect(personalChoice(free)).toEqual({ providerId: cloudFree.providerID, modelId: cloudFree.modelID });
  expect(sameChatModel(option(free), cloudFree)).toBe(true);
  expect(sameChatModel(option(paid), cloudFree)).toBe(false);
  expect(resolveChatStart({ ...base, options: read(true), configured: { ...cloudFree, source: "personal" } }).model).toEqual(free);
  const only = { ...base, configured: undefined, deployment: { model: null, variant: null } };
  for (const options of [read(true), read(true).reverse()]) expect(resolveChatStart({ ...only, options }).model).toEqual(free);
});

test("a device default only applies to its verified profile and can be cleared", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  function Choice({ profile }: { profile: string | null }) {
    return <span>{useDeviceDefaultModel(profile)?.model.modelID ?? "unset"}</span>;
  }
  const render = (profile: string | null) => act(async () => root.render(<Choice profile={profile} />));
  try {
    await render("member");
    expect(saveDeviceDefaultModel(null, picked)).toBe(false);
    await act(async () => { expect(saveDeviceDefaultModel("member", workspace)).toBe(true); });
    expect(host.textContent).toBe(workspace.modelID);
    for (const profile of ["local", "teammate", null]) {
      await render(profile);
      expect(host.textContent).toBe("unset");
    }
    await render("member");
    expect(host.textContent).toBe(workspace.modelID);
    await act(async () => { expect(saveDeviceDefaultModel("member", null)).toBe(true); });
    expect(host.textContent).toBe("unset");
  } finally { await act(async () => root.unmount()); }
});

test("cached preferences and the resolved starting model stay private during sign-in and account changes", () => {
  const key = "org-cache";
  const config = { connectEnabled: true, defaultModel: { ...personal, source: "personal" as const },
    chatModelDefaults: { locked: false, personal: personalChoice(personal) } };
  writeCachedDenDesktopConfig(key, config);
  window.localStorage.setItem(`openwork.den.desktopConfigMember:${key}`, "member");
  expect(cachedDesktopConfig(key, "member")).toMatchObject(config);
  for (const member of ["", "teammate"]) {
    const cached = cachedDesktopConfig(key, member);
    expect(cached?.connectEnabled).toBe(true);
    expect(cached?.defaultModel).toBeUndefined();
    expect(cached?.chatModelDefaults).toBeUndefined();
  }
});

test("inventory watches deduplicate revisions, pause when hidden and ignore callbacks from previous subscriptions", () => {
  const refresh = mock(() => {});
  const streams: Array<{ signal: AbortSignal; receive: (revision: string) => void }> = [];
  const visibility = (value: string) => {
    Object.defineProperty(document, "visibilityState", { value, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const stop = watchModelInventory((signal, receive) => {
    streams.push({ signal, receive });
    return new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  }, refresh);
  try {
    expect(streams).toHaveLength(1);
    const first = streams[0]!;
    first.receive("a"); first.receive("a"); first.receive("b");
    expect(refresh).toHaveBeenCalledTimes(2);
    visibility("hidden");
    expect(first.signal.aborted).toBe(true);
    visibility("visible");
    expect(streams).toHaveLength(2);
    first.receive("stale");
    streams[1]!.receive("b");
    expect(refresh).toHaveBeenCalledTimes(2);
    streams[1]!.receive("c");
    expect(refresh).toHaveBeenCalledTimes(3);
    stop();
    streams[1]!.receive("late");
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(streams[1]!.signal.aborted).toBe(true);
  } finally {
    stop();
    Reflect.deleteProperty(document, "visibilityState");
  }
});

test("a cloud model change invalidates the active engine and composer without disturbing another engine", () => {
  const client = new QueryClient();
  const keys = (baseUrl: string) => [providerListQueryKey({ baseUrl, directory: "/one" }), providerCatalogQueryKey({ baseUrl, directory: "/two" })];
  const affected = [...keys("engine"), ["den", "cloud-chat-composer", "org", "member"]];
  const others = [...keys("other"), ["den", "remote-sessions"]];
  for (const queryKey of [...affected, ...others]) client.setQueryData(queryKey, {});
  refreshCloudModels(client, "engine", "org");
  for (const key of affected) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  for (const key of others) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  client.clear();
});

for (const change of ["none", "owner", "turn", "target", "other selection", "unavailable"]) {
  test(`a delayed continuation only submits once for the same turn and model (change: ${change})`, async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const send = mock(() => {});
    const select = mock((_model: ModelRef) => {});
    const initial = { owner: "member/chat", turn: "one", selected: team, target: picked, send, select };
    function Button({ value }: { value: Parameters<typeof useModelContinuation>[0] }) {
      const continuation = useModelContinuation(value);
      return continuation ? <button ref={continuation.attach} onClick={continuation.proceed}>Continue</button> : null;
    }
    const render = (value: Parameters<typeof useModelContinuation>[0]) => act(async () => root.render(<Button value={value} />));
    try {
      await render(initial);
      const button = host.querySelector("button")!;
      await act(async () => { button.click(); button.click(); });
      expect(select).toHaveBeenCalledTimes(1);
      expect(select).toHaveBeenCalledWith(picked);
      await render({ ...initial });
      expect(send).not.toHaveBeenCalled();
      if (change !== "none") await render(change === "unavailable" ? null : {
        ...initial, ...(change === "turn" ? { turn: "two" } : change === "owner" ? { owner: "other" }
          : change === "target" ? { target: personal } : { selected: personal }),
      });
      await render({ ...initial, selected: picked });
      await render({ ...initial, selected: picked });
      expect(send).toHaveBeenCalledTimes(change === "none" ? 1 : 0);
    } finally { await act(async () => root.unmount()); }
  });
}
