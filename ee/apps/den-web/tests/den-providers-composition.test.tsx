import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { compose, type ClientApp, type UI } from "@openwork/ui/modules";
import { act, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DashboardParts } from "../app/(den)/dashboard/_providers/dashboard-parts";
import type { useOrgDashboard } from "../app/(den)/dashboard/_providers/org-dashboard-provider";

const ownsDom = !GlobalRegistrator.isRegistered;
const actMode = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/dashboard" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actMode);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const pin = { organization: "sample", digest: "approved", app: "desk" };
const session = {
  enabled: true, changing: false, activeOrg: pin.organization, organization: pin.organization,
  user: "user", member: { id: "member", userId: "user" },
};
type Gateway = NonNullable<UI["dashboard"]>["gateway"];

function appFor(gateway: Gateway): ClientApp {
  return {
    id: pin.app, version: "1.0.0", name: "Desk", sources: [{
      id: "directory", name: "Directory", version: "1.0.0", digest: "example", entry: "directory.ts", files: [], permissions: [],
      features: { directory: { ui: { dashboard: { gateway } } } },
    }],
  };
}

function fixture(gateway: Gateway) {
  const cache = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const key = ["dashboard-ui", pin.digest, pin.app, pin.organization, session.member.id, session.user];
  const app = appFor(gateway);
  const setDefaults = (defaults: ClientApp["defaults"]) => cache.setQueryData(key, { ...app, defaults });
  setDefaults(undefined);
  const render = (children: ReactNode, enabled = true) => (
    <QueryClientProvider client={cache}>
      <DashboardParts pin={pin} session={{ ...session, enabled }}>{children}</DashboardParts>
    </QueryClientProvider>
  );
  return { cache, render, setDefaults };
}

function org(permissions: string[] = [], focused = true) {
  return {
    orgId: pin.organization, orgSlug: "private-slug",
    orgContext: {
      organization: { id: pin.organization, name: "Private workspace" }, features: { onboardingImprovement: focused },
      currentMember: { id: session.member.id, role: "member", isOwner: false, permissions },
      teams: [{ id: "private-team", name: "Private audience", memberIds: [] }], members: [],
    },
  } as unknown as ReturnType<typeof useOrgDashboard>;
}

test("provider and router rows compose compact details beside the native names without disclosing private row data", async () => {
  const dashboard = await import("../app/(den)/dashboard/_providers/org-dashboard-provider");
  const data = await import("../app/(den)/dashboard/_components/inference-provider-data");
  const { asInferenceProvider } = await import("../app/(den)/dashboard/_components/inference-provider-request");
  const { GatewayProvidersSection } = await import("../app/(den)/dashboard/_components/inference-providers-screen");
  const provider = asInferenceProvider({
    id: "private-connection", name: "Private provider", providerId: "openai", status: "active",
    credentialMode: "org", credentialStatus: "ready", models: [], modelIds: ["private-model"],
    credentialSets: [{ id: "private-set", name: "Private key", credentialMode: "org", status: "active", configured: true, credentialStatus: "ready" }],
    accessGrants: [{ id: "private-grant", modelGroupId: "private-group", credentialSetId: "private-set", audience: { type: "team", teamId: "private-team" } }],
  });
  if (!provider) throw new Error("Expected a valid provider");
  const context = spyOn(dashboard, "useOrgDashboard").mockReturnValue(org(["desktop_policies.view"]));
  const state = { inferenceProviders: [provider], busy: false, error: null, reloadProviders: async () => {} };
  const list = spyOn(data, "useOrgInferenceProviders").mockReturnValue(state);
  const fields: object[] = [];
  const observe = [{ id: "check", render: (props: object) => { fields.push(props); return null; } }];
  const { cache, render, setDefaults } = fixture({
    providers: {
      heading: { label: "Endpoints" }, search: { placeholder: "Find a connection" },
      columns: { models: { label: "Catalog" }, audience: { label: "Audience" } },
      create: { label: "Connect", icon: () => <i data-add /> }, createRouter: { label: "New route" },
      row: {
        after: observe, mark: { after: observe }, models: { after: observe }, audience: { after: observe }, status: { after: observe },
        details: { render: (props) => { fields.push(props); return <small>{props.kind}</small>; } },
        manage: { label: "Edit", after: observe }, routerType: { label: "Route" },
      },
      empty: { label: "No connections yet" }, retry: { label: "Reload connections" },
    },
    modelAccess: { settings: { label: "Device defaults" } },
  });
  const routes = {
    canEdit: true, routing: "ready",
    routers: [{ id: "private-router", name: "Private router", models: [{ modelId: "private-model" }], assignment: { everyone: true, teamIds: [], memberIds: [] } }],
  };
  const draw = (enabled = true) => renderToStaticMarkup(render(<GatewayProvidersSection />, enabled));
  try {
    cache.setQueryData(["org-auto-routers", pin.organization], routes);
    const html = draw();
    expect(html).toContain('aria-label="Endpoints"');
    expect(html).toContain('placeholder="Find a connection"');
    expect(html).toContain(">Catalog</span>");
    expect(html).toContain(">Audience</span>");
    expect(html).toContain("Private provider</a><small>provider</small>");
    expect(html).toContain("Private router</a><small>router</small>");
    expect(html).toContain('aria-label="Edit Private provider"');
    expect(html).toContain(">Private audience</span>");
    expect(html).toContain('aria-label="Status: Ready"');
    expect(html.match(/private-connection#gateway-access-heading/g)).toHaveLength(2);
    expect(html).toContain("Device defaults");
    expect(html).toContain("New route");
    expect(html).toContain("data-add");
    expect(fields).toHaveLength(14);
    for (const props of fields) {
      expect(props).toEqual(expect.objectContaining({ kind: expect.stringMatching(/^(provider|router)$/) }));
      expect(Object.keys(props).every((field) => ["kind", "native", "label"].includes(field))).toBe(true);
      if ("native" in props) expect(props.native).toBeNull();
      if ("label" in props) expect(props.label).toBe("Edit");
    }

    setDefaults({ choose: { "dashboard.gateway.providers.row.details.render": "openwork" } });
    const withoutDetails = draw();
    expect(withoutDetails).not.toContain("<small>");
    expect(withoutDetails).toContain('aria-label="Edit Private provider"');
    expect(withoutDetails).toContain("Device defaults");
    setDefaults(undefined);
    cache.setQueryData(["org-auto-routers", pin.organization], { ...routes, routing: "missing_key" });
    const paused = draw();
    expect(paused).toContain("<small>router</small>");
    expect(paused).toContain('aria-label="Status: Paused"');
    expect(paused).toContain('data-blocked="missing-key"');
    expect(paused).not.toContain("/smart-routers/new");
    context.mockReturnValue(org());
    cache.setQueryData(["org-auto-routers", pin.organization], { ...routes, canEdit: false });
    const restricted = draw();
    expect(restricted).not.toContain("Device defaults");
    expect(restricted).not.toContain("New route");
    expect(restricted).toContain("Edit Private provider");
    const native = draw(false);
    expect(native).toContain('aria-label="Manage access to Private provider"');
    expect(native).toContain("Smart Router");
    expect(native).not.toContain("<small>");
    expect(native).not.toContain("Device defaults");

    list.mockReturnValue({ ...state, inferenceProviders: [] });
    cache.setQueryData(["org-auto-routers", pin.organization], { ...routes, routers: [] });
    expect(draw()).toContain("No connections yet");
    expect(draw()).toContain("Connect</a>");
    list.mockReturnValue({ ...state, error: "Private error" });
    expect(draw()).toContain("Reload connections");
    expect(draw()).not.toContain("Private error");
  } finally {
    list.mockRestore();
    context.mockRestore();
    cache.clear();
  }
});

test("model policy additions cannot see access rules or replace the native lock and change controls", async () => {
  const dashboard = await import("../app/(den)/dashboard/_providers/org-dashboard-provider");
  const { GatewayWhoCanUseModels } = await import("../app/(den)/dashboard/_components/gateway-who-can-use-models");
  const context = spyOn(dashboard, "useOrgDashboard").mockReturnValue(org([], false));
  const fields: object[] = [];
  const extra = [{ id: "hint", render: (props: object) => { fields.push(props); return <small>Policy help</small>; } }];
  const { cache, render } = fixture({
    modelAccess: { heading: { label: "Device policy", icon: () => <i data-policy /> }, summary: { after: extra }, details: { after: extra } },
  });
  try {
    const locked = renderToStaticMarkup(render(<GatewayWhoCanUseModels />));
    expect(locked).toContain("Device policy");
    expect(locked).toContain("data-policy");
    expect(locked).toContain("Any model");
    expect(locked).toContain("gateway-model-policy-locked");
    expect(locked).not.toContain("gateway-model-policy-open");
    expect(fields).toEqual([{}, {}]);
    context.mockReturnValue(org(["desktop_policies.manage"], false));
    const allowed = renderToStaticMarkup(render(<GatewayWhoCanUseModels />));
    expect(allowed).not.toContain("gateway-model-policy-locked");
    expect(allowed).toContain("gateway-model-policy-open");
    expect(allowed).not.toContain("gateway-model-policy-save");
  } finally {
    context.mockRestore();
    cache.clear();
  }
});

test("untyped attempts to replace protected rows, routes, policy, drafts and filters are rejected", () => {
  for (const patch of [
    { providers: { row: { render: () => null } } }, { modelAccess: { summary: { visible: false } } },
    { providers: { row: { manage: { action: () => {} } } } }, { editor: { name: { wrap: () => null } } },
    { models: { search: { render: () => null } } }, { catalog: { item: { render: () => null } } },
  ]) {
    const gateway = {};
    Object.assign(gateway, patch);
    const app = appFor(gateway);
    const result = compose(app, { app, workspaceId: pin.organization, recording: false });
    expect(result.parts.size).toBe(0);
    expect(result.report.features[0]?.error).toBeTruthy();
  }
});

test("model filtering keeps focus and search state on restore, with selection and disabled controls owned by the host", async () => {
  const { createRoot } = await import("react-dom/client");
  const { GatewayModelScopePicker } = await import("../app/(den)/dashboard/_components/gateway-model-scope-picker");
  const fields: object[] = [];
  const { cache, render } = fixture({
    models: {
      search: { placeholder: "Search catalog", icon: () => <i data-search /> },
      summary: { after: [{ id: "hint", render: (props) => { fields.push(props); return <small>Pick models</small>; } }] },
      noMatches: { label: "Try a shorter search" },
    },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const changes: string[][] = [];
  const models = [{ id: "private-id", name: "Private model", source: "Private provider" }];
  const draw = async (enabled: boolean, disabled: boolean) => act(async () => {
    root.render(render(
      <GatewayModelScopePicker allLabel="All private models" allowAll={false} models={models} selected={[]}
        onAllowAll={() => {}} onPick={() => {}} onSelectedChange={(ids) => changes.push(ids)} icon={() => null} disabled={disabled} />,
      enabled,
    ));
  });
  try {
    await draw(true, true);
    const filter = container.querySelector<HTMLInputElement>('input[type="search"]');
    if (!filter) throw new Error("Missing model search");
    expect(filter.getAttribute("aria-label")).toBe("Search catalog");
    expect(container.querySelector("[data-search]")).toBeTruthy();
    expect(container.textContent).toContain("0 of 1 selected");
    const selectAll = container.querySelector<HTMLButtonElement>('[data-testid="gateway-models-select-all"]');
    expect(selectAll?.disabled).toBe(true);
    await act(async () => selectAll?.click());
    expect(changes).toEqual([]);
    await act(async () => {
      filter.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(filter, "absent");
      filter.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("Try a shorter search");
    expect(fields.at(-1)).toEqual({});
    await draw(false, false);
    expect(container.querySelector('input[type="search"]')).toBe(filter);
    expect(document.activeElement).toBe(filter);
    expect(filter.value).toBe("absent");
    expect(filter.placeholder).toBe("Filter models");
    expect(container.querySelector("[data-search]")).toBeNull();
    expect(container.textContent).toContain("No models match that filter.");
    expect(container.textContent).not.toContain("Pick models");
    expect(selectAll?.disabled).toBe(false);
    await act(async () => selectAll?.click());
    expect(changes).toEqual([["private-id"]]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    cache.clear();
  }
});

test("catalog uses native destinations and retry, and hands only an icon to item additions", async () => {
  const { createRoot } = await import("react-dom/client");
  const dashboard = await import("../app/(den)/dashboard/_providers/org-dashboard-provider");
  const data = await import("../app/(den)/dashboard/_components/llm-provider-data");
  const { InferenceProviderPickerScreen } = await import("../app/(den)/dashboard/_components/inference-provider-picker-screen");
  const context = spyOn(dashboard, "useOrgDashboard").mockReturnValue(org());
  const catalog = spyOn(data, "requestLlmProviderCatalog")
    .mockRejectedValueOnce(new Error("Private service error"))
    .mockResolvedValue(Array.from({ length: 12 }, (_, i) => ({
      id: `private-${i}`, name: `Provider ${i}`, npm: "@ai-sdk/openai", env: ["PRIVATE_KEY"], doc: null, api: null, modelCount: 2,
    })));
  const fields: object[] = [];
  const { cache, render } = fixture({
    catalog: {
      back: { label: "Directory" }, heading: { label: "Choose a connection" }, search: { placeholder: "Find a provider" },
      retry: { label: "Try the catalog again" }, more: { label: "See all providers" }, custom: { label: "Self hosted" },
      item: { icon: () => <i data-item />, after: [{ id: "help", render: (props) => { fields.push(props); return null; } }] },
    },
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(render(<InferenceProviderPickerScreen embedded />)));
    expect(container.querySelector("h2")?.textContent).toBe("Choose a connection");
    expect(container.querySelector("a")?.textContent).toBe("Directory");
    expect(container.querySelector("input")?.placeholder).toBe("Find a provider");
    expect(container.textContent).not.toContain("Private service error");
    const retry = container.querySelector<HTMLButtonElement>('[data-testid="gateway-provider-catalog-retry"]');
    expect(retry?.textContent).toBe("Try the catalog again");
    await act(async () => retry?.click());
    expect(catalog).toHaveBeenCalledTimes(2);
    const more = container.querySelector<HTMLButtonElement>('[data-testid="gateway-provider-catalog-more"]');
    expect(more?.textContent).toBe("See all providers");
    await act(async () => more?.click());
    expect(container.querySelectorAll("[data-item]")).toHaveLength(15);
    expect(fields.length).toBeGreaterThanOrEqual(15);
    expect(fields.every((props) => Object.keys(props).join() === "Icon")).toBe(true);
    const item = container.querySelector('[data-testid="gateway-provider-pick-private-0"]');
    expect(item?.getAttribute("href")).toEndWith("/providers/new?provider=private-0");
    expect(item?.getAttribute("aria-label")).toBe("Add Provider 0");
    expect(container.querySelector('[data-testid="gateway-provider-pick-custom"]')?.textContent).toContain("Self hosted");
    await act(async () => root.render(render(<InferenceProviderPickerScreen embedded />, false)));
    expect(container.querySelectorAll("[data-item]")).toHaveLength(0);
    expect(container.querySelector('[data-testid="gateway-provider-pick-private-0"]')).toBe(item);
    expect(container.querySelector("h2")?.textContent).toBe("Add a provider");
  } finally {
    await act(async () => root.unmount());
    context.mockRestore();
    catalog.mockRestore();
    cache.clear();
  }
});

test("editor additions receive no draft, catalog details or write handles", async () => {
  const dashboard = await import("../app/(den)/dashboard/_providers/org-dashboard-provider");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { InferenceProviderEditorScreen } = await import("../app/(den)/dashboard/_components/inference-provider-editor-screen");
  const context = spyOn(dashboard, "useOrgDashboard").mockReturnValue(org());
  const fields: object[] = [];
  const { cache, render } = fixture({
    editor: {
      back: { label: "All connections" }, loading: { label: "Opening connection" },
      providers: { label: "Directory" }, catalog: { label: "Choose provider" },
      name: { after: [{ id: "hint", render: (props) => { fields.push(props); return <small>Choose a name</small>; } }] },
    },
    models: { heading: { label: "Model catalog" } },
  });
  const noop = () => {};
  const draw = (id?: string) => renderToStaticMarkup(render(
    <AppRouterContext.Provider value={{ bfcacheId: "test", back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop }}>
      <InferenceProviderEditorScreen inferenceProviderId={id} catalogProviderId="openai" />
    </AppRouterContext.Provider>,
  ));
  try {
    const loading = draw("private-connection");
    expect(loading).toContain("All connections");
    expect(loading).toContain('aria-label="Opening connection"');
    expect(fields).toEqual([]);
    const editor = draw();
    expect(editor).toContain("Directory");
    expect(editor).toContain("Choose provider");
    expect(editor).toContain("Choose a name");
    expect(editor).toContain("Model catalog");
    expect(editor).toContain("gateway-provider-title");
    expect(editor).toContain("gateway-provider-test");
    expect(editor).not.toContain("gateway-provider-save");
    expect(fields).toEqual([{}]);
  } finally {
    context.mockRestore();
    cache.clear();
  }
});
