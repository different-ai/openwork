import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { FAST_DEFAULT_VARIANT } from "@openwork/types/cloud-model-fast";
import type { ClientApp, Decisions, UI } from "@openwork/ui/modules";
import type { ReactNode } from "react";
import type { ModelOption } from "../src/app/types";

const ownDom = !GlobalRegistrator.isRegistered;
if (ownDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const { FAST_PRICING_WARNING } = await import("../src/app/lib/model-behavior");
const { ModelSelect } = await import("../src/components/model-select");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
const { ModelPickerList } = await import("../src/react-app/domains/models/model-picker-list");
const { ModelPickerPanel } = await import("../src/react-app/domains/models/model-picker-panel");
const { ModelPickerModal } = await import("../src/react-app/domains/session/modals/model-picker-modal");
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
const config = await import("../src/react-app/domains/cloud/desktop-config-provider");
const { useModelCollectionsStore } = await import("../src/react-app/domains/session/models/model-collections-store");

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownDom) await GlobalRegistrator.unregister();
});

const local: ModelOption = {
  providerID: "device", modelID: "private-model", title: "Local model", description: "Device provider",
  behaviorTitle: "Effort", behaviorLabel: "Default", behaviorDescription: "", behaviorValue: null, isFree: false,
  behaviorOptions: [
    { value: "high", label: "High", description: "Reason more" },
    { value: FAST_DEFAULT_VARIANT, label: "Fast", description: FAST_PRICING_WARNING },
  ],
};
const gateway: ModelOption = {
  ...local, providerID: "ipr_gateway", modelID: "gwm_saved", title: "Managed model", description: "Managed provider",
  gatewayAuthorization: { cloudProviderId: "private-id", credentialSetId: "private-credential" }, organizationPinOrder: 0,
};

async function mount(children: ReactNode) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const host = createPartHost();
  const environment = { host };
  const platform = createDefaultPlatform();
  const draw = (view: ReactNode) => act(async () => root.render(
    <PublicParts environment={environment}><PlatformProvider value={platform}>
      <TooltipProvider>{view}</TooltipProvider>
    </PlatformProvider></PublicParts>,
  ));
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await draw(children);
  return {
    host, draw,
    async apply(models: UI["models"] = {}, decisions?: Partial<Decisions>) {
      const app: ClientApp = {
        id: "work", name: "Work", version: "1", sources: [{
          id: "reviewed", name: "Reviewed", version: "1", digest: "test", files: [], permissions: [],
          entry: "client.tsx", features: {}, exports: { models },
        }],
      };
      const { parts, report } = compose(app, { app, workspaceId: "test", recording: false }, decisions);
      expect(report.features.every(feature => !feature.error)).toBe(true);
      await act(async () => host.commit(parts));
      return report;
    },
  };
}

function find<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error("Missing " + selector);
  return node;
}

const search = () => find<HTMLInputElement>('[aria-label="Search all models"]');
const option = (model: ModelOption) => find(`[data-testid="model-option-${model.providerID}-${model.modelID}"]`);

test("cloud trigger, input and options survive live edits and selective restore with native keyboard selection", async () => {
  const onChange = mock((_model: { providerID: string; modelID: string }) => {});
  const onOpenChange = mock((_open: boolean) => {});
  const { apply, host } = await mount(<ModelSelect cloudCatalog open value={local} fallbackOptions={[local, gateway]}
    onChange={onChange} onOpenChange={onOpenChange} />);
  const input = search();
  const row = option(local);
  const trigger = find('[data-slot="popover-trigger"]');
  await act(async () => input.focus());
  const observations: object[] = [];
  const change: UI["models"] = {
    trigger: { icon: () => <i data-trigger-glyph /> },
    picker: {
      search: { placeholder: "Find a model" },
      providerFilter: { label: "Any provider" },
      option: {
        after: [{ id: "scope", render(props) { observations.push(props); return <small>{props.source}</small>; } }],
        pin: { icon: () => <i data-pin-glyph /> },
        selection: { render: ({ source }) => <b>{source} selected</b> },
      },
    },
  };
  const report = await apply(change);
  expect(host.count("models.picker.option")).toBe(2);
  expect(search()).toBe(input);
  expect(input.placeholder).toBe("Find a model");
  expect(document.activeElement).toBe(input);
  expect(find('[aria-label="Filter models by provider"] [data-slot="select-value"]').textContent).toBe("Any provider");
  expect(trigger.querySelector("[data-trigger-glyph]")).not.toBeNull();
  expect(option(local)).toBe(row);
  expect(row.querySelector("b")?.textContent).toBe("local selected");
  expect(row.querySelector("[data-pin-glyph]")).not.toBeNull();
  expect(option(gateway).querySelector("button")).toBeNull();
  expect(option(gateway).querySelector("small")?.textContent).toBe("gateway");
  expect(observations).toContainEqual({ source: "gateway", selected: false, disabled: false, pinned: true, fixed: true });
  expect(JSON.stringify([observations, report])).not.toContain("private-");
  const badge = report.items.find(item => item.target === "models.picker.option");
  if (!badge) throw new Error("Missing model option contribution");
  await apply(change, { disabled: [badge.id] });
  expect(row.querySelector("small")).toBeNull();
  expect(row.querySelector("b")?.textContent).toBe("local selected");
  await act(async () => row.focus());
  await apply();
  expect(row.querySelector("b")).toBeNull();
  expect(row.querySelector('[data-slot="model-selection"] svg')).not.toBeNull();
  expect(input.placeholder).toBe("Search models…");
  expect(document.activeElement).toBe(row);
  expect(trigger.querySelector("[data-trigger-glyph]")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "Local model");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.querySelectorAll("[data-model-key]")).toHaveLength(1);
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith({ providerID: local.providerID, modelID: local.modelID });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("an edited pin keeps pointer and Shift+P independent of model selection and ignores fixed pins", async () => {
  const snapshot = useModelCollectionsStore.getState();
  const storageKey = "openwork.modelCollections.v1";
  const previous = localStorage.getItem(storageKey);
  cleanups.push(async () => {
    useModelCollectionsStore.setState(snapshot);
    if (previous === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, previous);
  });
  useModelCollectionsStore.setState({ favorites: [], recent: [] });
  const onSelect = mock(() => {});
  const { apply } = await mount(<ModelPickerList options={[local, gateway]} current={local} query=""
    onQueryChange={() => {}} onSelect={onSelect} />);
  await apply({ picker: { option: { pin: { icon: () => <span data-pin /> } } } });
  await act(async () => find('[aria-label="Pin to top: Local model"]').click());
  expect(useModelCollectionsStore.getState().favorites).toHaveLength(1);
  expect(find('[aria-label="Unpin: Local model"]').querySelector("[data-pin]")).not.toBeNull();
  const shortcut = (model: ModelOption) => act(async () => {
    option(model).dispatchEvent(new KeyboardEvent("keydown", { key: "P", bubbles: true, shiftKey: true }));
  });
  await shortcut(gateway);
  expect(useModelCollectionsStore.getState().favorites).toHaveLength(1);
  await shortcut(local);
  expect(useModelCollectionsStore.getState().favorites).toHaveLength(0);
  expect(onSelect).not.toHaveBeenCalled();
});

test("effort focus, Fast pricing warning and connection authority remain with the panel", async () => {
  const onBehaviorChange = mock(() => {});
  const connect = mock(() => {});
  const panel = (allowed: boolean) => <ModelPickerPanel autoVisible={false} options={[local]} current={local}
    behaviorValue={null} onBehaviorChange={onBehaviorChange} onSelect={() => {}} catalogState={{ state: "ready" }}
    onConnectProvider={allowed ? connect : undefined} />;
  const { apply, draw, host } = await mount(panel(true));
  let stale: (() => void) | undefined;
  const seen: object[] = [];
  await apply({ picker: {
    footer: {
      effort: { label: "Reasoning" },
      fast: { after: [{ id: "fast", render: props => { seen.push(props); return null; } }] },
      connect: { label: "Link provider", action: ({ invoke }) => { invoke(); invoke(); },
        render: ({ label, invoke }) => { stale = invoke; return <button data-connect onClick={invoke}>{label}</button>; } },
    },
    effort: { back: { label: "Return to list" } },
  } });
  const effort = () => find<HTMLButtonElement>('[data-testid="model-effort"]');
  expect(effort().textContent).toContain("Reasoning");
  expect(find('[aria-label="Fast mode"]').closest("[title]")?.getAttribute("title")).toBe(FAST_PRICING_WARNING);
  expect(seen).toContainEqual({ enabled: false, disabled: false });
  await act(async () => find('[aria-label="Fast mode"]').click());
  expect(onBehaviorChange).toHaveBeenCalledWith(FAST_DEFAULT_VARIANT);
  await act(async () => effort().click());
  expect(document.activeElement).toBe(find('[aria-label="Return to list"]'));
  expect(host.count("models.picker.effort.option")).toBe(2);
  await act(async () => find('[aria-pressed="false"]').click());
  expect(onBehaviorChange).toHaveBeenCalledWith("high");
  expect(document.activeElement).toBe(effort());
  expect(find("[data-connect]").textContent).toBe("Link provider");
  await act(async () => find("[data-connect]").click());
  expect(connect).toHaveBeenCalledTimes(1);
  await draw(panel(false));
  expect(host.count("models.picker.footer.connect")).toBe(0);
  expect(document.querySelector("[data-connect]")).toBeNull();
  stale?.();
  expect(connect).toHaveBeenCalledTimes(1);
  await apply();
  expect(effort().textContent).toContain("Effort");
});

test("a retained policy block and retry cannot be replaced by notice decorations", async () => {
  const retry = mock(() => {});
  const { apply, host } = await mount(<ModelPickerList options={[]} current={local} query="" onQueryChange={() => {}}
    onSelect={() => {}} retainedSelection={{ model: local, reason: "policy" }}
    catalogState={{ state: "error", refreshing: true, errorMessage: "Account unavailable", onRetry: retry }} />);
  await apply({ picker: {
    retained: { after: [{ id: "reason", render: ({ reason }) => <small>{reason}</small> }] },
    notice: { mark: { render: ({ tone }) => <i>{tone}</i> }, retry: { label: "Reload" } },
  } });
  const alert = find('[role="alert"]');
  expect(alert.textContent).toContain("Account unavailable");
  expect(alert.querySelector("i")?.textContent).toBe("error");
  const button = find<HTMLButtonElement>('[role="alert"] button');
  expect(button.textContent).toBe("Reload");
  expect(button.disabled).toBe(true);
  await act(async () => button.click());
  expect(retry).not.toHaveBeenCalled();
  expect(find('[data-testid="retained-selected-model"]').getAttribute("aria-disabled")).toBe("true");
  expect(document.body.textContent).toContain("blocked by your organization");
  expect(document.body.textContent).toContain("policy");
  expect(host.count("models.picker.option")).toBe(0);
  expect(host.count("models.picker.notice.connect")).toBe(0);
  await apply();
  expect(button.textContent).toBe("Retry");
  expect(alert.querySelector("i")).toBeNull();
});

test("empty search customization clears through the native input and never receives the query", async () => {
  const changeQuery = mock(() => {});
  const { apply } = await mount(<ModelPickerList options={[local]} current={local} query="sensitivequery"
    onSelect={() => {}} onQueryChange={changeQuery} autoFocusSearch={false} />);
  const observations: object[] = [];
  const { items } = await apply({ picker: {
    search: { after: [{ id: "search", render(props) { observations.push(props); return null; } }] },
    noResults: {
      label: "Try another model.",
      after: [{ id: "empty", render(props) { observations.push(props); return null; } }],
      clear: { label: "Reset", action: ({ invoke }) => invoke() },
    },
  } });
  expect(observations).toContainEqual({ placeholder: "Search models…", searching: true });
  expect(observations).toContainEqual({ label: "Try another model.", scoped: false });
  expect(JSON.stringify([items, observations])).not.toContain("sensitivequery");
  const clear = find('[role="status"] button');
  expect(clear.textContent).toBe("Reset");
  await act(async () => clear.click());
  expect(changeQuery).toHaveBeenCalledWith("");
  expect(document.activeElement).toBe(search());
  await apply();
  expect(clear.textContent).toBe("Clear search");
});

test("the full picker preserves the chosen default and only offers eligible Free models alongside paid ones", async () => {
  const restriction = spyOn(config, "useCheckDesktopRestriction").mockReturnValue(() => false);
  const client = new QueryClient();
  cleanups.push(async () => { restriction.mockRestore(); client.clear(); });
  const free = { ...local, providerID: "openwork-free", modelID: "openai/gpt-6-luna", title: "OpenWork Free", isFree: true };
  const paid = { ...local, providerID: "openwork", modelID: "paid", title: "Paid model" };
  const modal = (eligible: boolean) => <QueryClientProvider client={client}>
    <DenAuthContext.Provider value={{
      status: "signed_in", user: null, verifiedIdentity: null, error: null, isSignedIn: true, refresh: async () => {},
    }}>
      <ModelPickerModal open current={paid} target="session" query="" setQuery={() => {}}
        knownOptions={[paid, free]} options={[{ ...paid, startsNewChats: true }, ...(eligible ? [free] : [])]}
        onSelect={() => {}} onBehaviorChange={() => {}} onClose={() => {}} onOpenSettings={() => {}} />
    </DenAuthContext.Provider>
  </QueryClientProvider>;
  const { draw } = await mount(modal(true));
  expect(option(paid).getAttribute("aria-label")).toContain(", default");
  expect(option(free).textContent).toContain("OpenWork Free");
  await draw(modal(false));
  expect(document.querySelector(`[data-testid="model-option-${free.providerID}-${free.modelID}"]`)).toBeNull();
  expect(option(paid).getAttribute("aria-label")).toContain(", default");
});

test("dialog title and login copy leave authorization and disabled providers with the host", async () => {
  const restriction = spyOn(config, "useCheckDesktopRestriction").mockReturnValue(() => false);
  cleanups.push(async () => { restriction.mockRestore(); });
  const login = mock(() => {});
  const select = mock(() => {});
  const provider = { cloudProviderId: "private-cloud", providerId: "pending", name: "Another provider", authUrl: "https://example.invalid/private-auth" };
  const modal = (blocked: boolean) => <DenAuthContext.Provider value={{
    status: "signed_in", user: null, verifiedIdentity: null, error: null, isSignedIn: true, refresh: async () => {},
  }}>
    <ModelPickerModal open current={local} options={[local, gateway]} target="session" query="" setQuery={() => {}}
      onSelect={select} onBehaviorChange={() => {}} onClose={() => {}} onOpenSettings={() => {}}
      gatewayConnectProviders={[provider]} disabledProviders={blocked ? [provider.providerId] : []} onConnectGatewayProvider={login} />
  </DenAuthContext.Provider>;
  const { apply, draw } = await mount(modal(true));
  const observed: object[] = [];
  await apply({ dialog: {
    heading: { label: "Choose a model" },
    login: { label: "Sign in", after: [{ id: "login", render(props) { observed.push(props); return null; } }] },
  } });
  expect(find('[data-testid="all-models-picker"] h2').textContent).toBe("Choose a model");
  expect(observed).toContainEqual({ label: "Sign in", disabled: true });
  const button = [...document.querySelectorAll("button")].find(item => item.textContent === "Sign in");
  if (!button) throw new Error("Missing login control");
  expect(button.disabled).toBe(true);
  await act(async () => button.click());
  expect(login).not.toHaveBeenCalled();
  await act(async () => option(gateway).click());
  expect(select).not.toHaveBeenCalled();
  await draw(modal(false));
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(login).toHaveBeenCalledWith(provider);
  expect(JSON.stringify(observed)).not.toContain("private-");
  await apply();
  expect(button.textContent).toBe("Login");
  expect(find('[data-testid="all-models-picker"] h2').textContent).toBe("Models");
});

test("Enter on a restored focused row selects only that row once even when another model is highlighted", async () => {
  const onChange = mock((_model: { providerID: string; modelID: string }) => {});
  const onOpenChange = mock((_open: boolean) => {});
  const { apply } = await mount(<ModelSelect cloudCatalog open value={local} fallbackOptions={[local, gateway]}
    onChange={onChange} onOpenChange={onOpenChange} />);
  const row = option(local);
  await apply({ picker: { option: { after: [{ id: "help", render: () => <small>Selected</small> }] } } });
  await act(async () => row.focus());
  await apply();
  expect(document.activeElement).toBe(row);
  for (const options of [{ isComposing: true }, { repeat: true }, {}]) {
    await act(async () => { row.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", bubbles: true, cancelable: true, ...options,
    })); });
  }
  expect(onChange.mock.calls).toEqual([[{ providerID: local.providerID, modelID: local.modelID }]]);
  expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test("native Effort requires both an active member grant and an exact route, and discloses the cost before selection", async () => {
  const { InstalledBehavior } = await import("../src/react-app/kernel/modules/installed-behavior");
  const metadata = { pin: "research:1:" + "b".repeat(64), variant: "ow_persist_" + "1".repeat(24) };
  let granted = true;
  const grant = { ...metadata, current: () => granted };
  const change = mock(() => {});
  const standard = mock(() => {});
  const picker = (model: ModelOption, enabled = true, selected = false) =>
    <InstalledBehavior.Provider value={enabled ? grant : undefined}>
      <ModelPickerPanel autoVisible={false} options={[model]} current={model}
        behaviorValue={null} onBehaviorChange={standard} onSelect={() => {}} catalogState={{ state: "ready" }}
        persistent={selected ? { ...grant, providerID: model.providerID, modelID: model.modelID } : undefined}
        onPersistentChange={change} />
    </InstalledBehavior.Provider>;
  const route = { ...gateway, persistent: metadata };
  const { draw } = await mount(picker(route, false));
  const open = () => act(async () => find('[data-testid="model-effort"]').click());
  await open();
  const button = () => Array.from(document.querySelectorAll("button")).find(el => el.textContent.startsWith("Persistent"));
  expect(button()).toBeUndefined();
  await draw(picker(gateway));
  expect(button()).toBeUndefined();
  await draw(picker({ ...gateway, persistent: { ...metadata, variant: "ow_persist_" + "2".repeat(24) } }));
  expect(button()).toBeUndefined();
  await draw(picker(route));
  expect(button()?.textContent).toContain("24 hours");
  expect(button()?.textContent).toContain("cost");
  expect(button()?.getAttribute("aria-pressed")).toBe("false");
  granted = false;
  await act(async () => button()?.click());
  expect(change).not.toHaveBeenCalled();
  granted = true;
  await act(async () => button()?.click());
  expect(change).toHaveBeenCalledWith({ ...grant, providerID: gateway.providerID, modelID: gateway.modelID });
  expect(standard).not.toHaveBeenCalled();
  await draw(picker(route, true, true));
  expect(find('[data-testid="model-effort"]').textContent).toContain("Persistent");
  expect(document.querySelector('[aria-label="Fast mode"]')).toBeNull();
  await open();
  expect(button()?.getAttribute("aria-pressed")).toBe("true");
  await draw(picker(route, false, true));
  expect(button()).toBeUndefined();
  expect(find('[role="status"]').textContent).toContain("Choose another effort");
  await act(async () => Array.from(document.querySelectorAll("button")).find(el => el.textContent === "High")?.click());
  expect(standard).toHaveBeenCalledWith("high");
  expect(change).toHaveBeenCalledTimes(2);
});

test("the regular Effort menu lists only authorized release labels, alongside the Persistent warning", async () => {
  const { InstalledBehavior, InstalledBehaviors } = await import("../src/react-app/kernel/modules/installed-behavior");
  const pin = "team:3:" + "a".repeat(64);
  const grant = { pin, variant: "ow_persist_" + "e".repeat(24), current: () => true };
  let active = true;
  const first = { pin, behaviorId: "quick", variant: "ow_behavior_" + "1".repeat(24), label: "Quick", current: () => active };
  const second = { pin, behaviorId: "review", variant: "ow_behavior_" + "2".repeat(24), label: "Review", current: () => true };
  const change = mock(() => {});
  const menu = (selected = false) => <InstalledBehavior.Provider value={grant}>
    <InstalledBehaviors.Provider value={[first, second]}>
      <ModelPickerPanel autoVisible={false} current={gateway} options={[{ ...gateway, persistent: grant,
        behaviors: [{ ...first, label: "Ignored route label" }, second] }]}
        behaviorValue={null} onSelect={() => {}} catalogState={{ state: "ready" }}
        persistent={selected ? { ...first, providerID: gateway.providerID, modelID: gateway.modelID } : undefined}
        onPersistentChange={change} />
    </InstalledBehaviors.Provider>
  </InstalledBehavior.Provider>;
  const { draw } = await mount(menu());
  const open = () => act(async () => find('[data-testid="model-effort"]').click());
  const option = (name: string) => Array.from(document.querySelectorAll("button")).find(el => el.textContent.startsWith(name));
  await open();
  expect(option("Ignored route label")).toBeUndefined();
  expect(option("Persistent")?.textContent).toContain("24 hours");
  expect(option("Review")?.textContent).toContain("team");
  expect(option("Quick")?.textContent).not.toContain("24 hours");
  await act(async () => option("Quick")?.click());
  expect(change).toHaveBeenCalledWith({ ...first, providerID: gateway.providerID, modelID: gateway.modelID });
  await draw(menu(true));
  expect(find('[data-testid="model-effort"]').textContent).toContain("Quick");
  await open();
  expect(option("Quick")?.getAttribute("aria-pressed")).toBe("true");
  active = false;
  await draw(menu(true));
  expect(option("Quick")).toBeUndefined();
  expect(option("Review")).toBeDefined();
  expect(find('[role="status"]').textContent).toContain("Choose another effort");
});

test("Codex Persistent uses the standard Effort control with no installed behavior", async () => {
  const change = mock((_value: string | null) => {});
  const astra = { ...local, providerID: "openai", modelID: "gpt-6.3-astra",
    behaviorOptions: [{ value: "high", label: "High", description: "Think longer" }, { value: "persistent", label: "Persistent", description: "24 hours" }] };
  const picker = (value: string | null) => <ModelPickerPanel autoVisible={false} options={[astra]} current={astra}
    behaviorValue={value} onBehaviorChange={change} onSelect={() => {}} catalogState={{ state: "ready" }} />;
  const { draw } = await mount(picker(null));
  const open = () => act(async () => find('[data-testid="model-effort"]').click());
  await open();
  const persistent = Array.from(document.querySelectorAll("button")).filter(button => button.textContent?.includes("Persistent"));
  expect(persistent).toHaveLength(1);
  expect(persistent[0].textContent).toContain("May use more tokens");
  await act(async () => persistent[0].click());
  expect(change).toHaveBeenCalledWith("persistent");
  await draw(picker("persistent"));
  expect(find('[data-testid="model-effort"]').textContent).toContain("Persistent");
  await open();
  await act(async () => Array.from(document.querySelectorAll("button")).find(button => button.textContent === "High")!.click());
  expect(change).toHaveBeenLastCalledWith("high");

  const { InstalledBehavior } = await import("../src/react-app/kernel/modules/installed-behavior");
  const legacy = { pin: "astra-persistent:1:" + "a".repeat(64), variant: "ow_persist_" + "a".repeat(24) };
  await draw(<InstalledBehavior.Provider value={{ ...legacy, current: () => true }}>
    <ModelPickerPanel autoVisible={false} options={[{ ...astra, persistent: legacy }]} current={astra}
      behaviorValue={null} onBehaviorChange={change} onSelect={() => {}} catalogState={{ state: "ready" }}
      onPersistentChange={() => {}} />
  </InstalledBehavior.Provider>);
  await open();
  expect(Array.from(document.querySelectorAll("button")).filter(button => button.textContent?.includes("Persistent"))).toHaveLength(1);
});
