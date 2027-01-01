import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { compose, type ClientApp, type UI } from "@openwork/ui/modules";
import { act, type ReactNode } from "react";
import { DashboardParts } from "../app/(den)/dashboard/_providers/dashboard-parts";
import { EMPTY_MODEL_SETTINGS } from "../app/(den)/dashboard/_components/custom-provider-models";
import type { ModelListProps } from "../app/(den)/dashboard/_components/custom-provider-model-list";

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
  changing: false, activeOrg: pin.organization, organization: pin.organization,
  user: "user", member: { id: "member", userId: "user" },
};
type Editor = NonNullable<NonNullable<UI["dashboard"]>["gateway"]>["editor"];

function appFor(editor: Editor): ClientApp {
  return {
    id: pin.app, name: "Desk", version: "1.0.0", sources: [{
      id: "guide", name: "Guide", version: "1.0.0", digest: "example", entry: "guide.ts", files: [], permissions: [],
      features: { setup: { ui: { dashboard: { gateway: { editor } } } } },
    }],
  };
}

async function mount(editor: Editor) {
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const app = appFor(editor);
  const draw = (children: ReactNode, enabled = true, defaults?: ClientApp["defaults"]) => act(async () => {
    cache.setQueryData(["dashboard-ui", pin.digest, pin.app, pin.organization, session.member.id, session.user], { ...app, defaults });
    root.render(<QueryClientProvider client={cache}>
      <DashboardParts pin={pin} session={{ ...session, enabled }}>{children}</DashboardParts>
    </QueryClientProvider>);
  });
  const close = async () => {
    await act(async () => root.unmount());
    container.remove();
    cache.clear();
  };
  return { container, draw, close };
}

function typeInto(input: HTMLInputElement, value: string) {
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

test("editor guidance preserves the provider's access, validation, secret field and setup destination", async () => {
  const dashboard = await import("../app/(den)/dashboard/_providers/org-dashboard-provider");
  const providers = await import("../app/(den)/dashboard/_components/inference-provider-data");
  const catalog = await import("../app/(den)/dashboard/_components/llm-provider-data");
  const { MEMBER_SIGN_IN_DOC_URLS } = await import("../app/(den)/dashboard/_components/inference-provider-request");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { InferenceProviderEditorScreen } = await import("../app/(den)/dashboard/_components/inference-provider-editor-screen");
  const fields: object[] = [];
  const hint = [{ id: "tip", render: (props: object) => { fields.push(props); return <small>See the guide</small>; } }];
  const { container, draw, close } = await mount({
    credentials: { heading: { label: "Authentication" }, instructions: { label: "Open instructions", after: hint } },
    access: { heading: { after: hint } }, summary: { before: hint },
  });
  const noop = () => {};
  const editor = <AppRouterContext.Provider value={{ bfcacheId: "test", back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop }}>
    <InferenceProviderEditorScreen catalogProviderId="google-vertex" />
  </AppRouterContext.Provider>;
  const context = spyOn(dashboard, "useOrgDashboard").mockReturnValue({
    orgId: pin.organization, orgSlug: "private-slug",
    orgContext: { organization: { name: "Private team" }, features: { onboardingImprovement: true } },
  } as unknown as ReturnType<typeof dashboard.useOrgDashboard>);
  const list = spyOn(providers, "useOrgInferenceProviders").mockReturnValue({
    inferenceProviders: [], busy: false, error: null, reloadProviders: async () => {},
  });
  const detail = spyOn(catalog, "requestLlmProviderCatalogDetail").mockResolvedValue({
    id: "google-vertex", name: "Private provider", npm: "@ai-sdk/google-vertex", env: [], api: null, doc: null, modelCount: 1,
    config: { npm: "@ai-sdk/google-vertex" }, models: [{ id: "private-id", name: "Private model", config: {} }],
  });
  try {
    await draw(editor);
    expect(container.querySelector("#gateway-key-heading")?.textContent).toBe("Authentication");
    expect(container.querySelector("#gateway-access-heading")?.textContent).toBe("Who can use Private provider?");
    expect(container.querySelector("[data-den-action-bar]")?.textContent).toContain("All Private provider models · everyone");
    expect(container.querySelectorAll("small")).toHaveLength(2);
    expect(container.querySelector('[data-testid="gateway-provider-save"]')).toBeNull();
    const memberMode = container.querySelectorAll<HTMLButtonElement>('[aria-label="Credential mode"] button')[1];
    await act(async () => memberMode.click());
    const instructions = container.querySelector('a[target="_blank"]');
    expect(instructions?.textContent).toBe("Open instructions");
    expect(instructions?.getAttribute("href")).toBe(MEMBER_SIGN_IN_DOC_URLS.google);
    expect(instructions?.getAttribute("rel")).toBe("noopener noreferrer");
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="gateway-provider-save"]')?.click());
    expect(container.textContent).toContain("Google Cloud project is required.");
    const secret = container.querySelector<HTMLInputElement>('[data-testid="gateway-oauth-client-secret"]')!;
    await act(async () => typeInto(secret, "private-draft"));
    expect(fields).toContainEqual({ label: "Open instructions" });
    for (const props of fields) expect(props).toEqual("label" in props ? { label: "Open instructions" } : {});
    await draw(editor, false);
    expect(container.querySelectorAll("small")).toHaveLength(0);
    expect(container.querySelector("#gateway-key-heading")?.textContent).toBe("Key");
    expect(instructions?.textContent).toBe("Read setup instructions");
    expect(container.querySelector('[data-testid="gateway-oauth-client-secret"]')).toBe(secret);
    expect(document.activeElement).toBe(secret);
    expect(secret.type).toBe("password");
    expect(secret.value).toBe("private-draft");
    expect(memberMode.getAttribute("aria-checked")).toBe("true");
  } finally {
    detail.mockRestore();
    list.mockRestore();
    context.mockRestore();
    await close();
  }
});

function models(count: number): ModelListProps {
  const template = { id: "private-template", name: "Private template", settings: EMPTY_MODEL_SETTINGS };
  return {
    drafts: Array.from({ length: count }, (_, index) => ({
      key: "private-key-" + index, settings: { ...EMPTY_MODEL_SETTINGS, id: "private-model-" + index },
      origin: { kind: "listed" }, selected: index === 0, configured: index > 0, missing: false,
    })),
    expandedKey: null, highlight: null,
    templates: { busy: false, error: null, templates: [template], retry: mock() },
    onAddCustom: mock(), onAddTemplate: mock(), onSetUpManually: mock(), onApplyTemplate: mock(),
    onUpdate: mock(), onExpand: mock(), onSetAll: mock(), onToggle: mock(), onRemove: mock(),
  };
}

test("custom model edits restore one property at a time without resetting the filter or overriding disabled actions", async () => {
  const { CustomProviderModelList } = await import("../app/(den)/dashboard/_components/custom-provider-model-list");
  const fields: object[] = [];
  const { container, draw, close } = await mount({ customModels: {
    search: { placeholder: "Find deployment", icon: () => <i data-filter /> },
    summary: { after: [{ id: "tip", render: (props) => { fields.push(props); return <small>Selection guide</small>; } }] },
    noMatches: { label: "Try another deployment" }, manual: { label: "Configure manually" },
    addCustom: { label: "Create deployment", icon: () => <i data-add /> },
  } });
  const props = models(9);
  try {
    await draw(<CustomProviderModelList {...props} disabled />);
    const filter = container.querySelector<HTMLInputElement>('[data-testid="custom-model-filter"]')!;
    const add = container.querySelector<HTMLButtonElement>('[data-testid="custom-model-add-custom"]')!;
    const manual = container.querySelector<HTMLButtonElement>('[data-testid="custom-model-manual"]')!;
    expect(container.textContent).toContain("1 of 9 selected");
    expect(filter.getAttribute("aria-label")).toBe("Find deployment");
    expect(add.textContent).toBe("Create deployment");
    expect(add.querySelector("[data-add]")).toBeTruthy();
    expect(manual.textContent).toBe("Configure manually");
    expect(add.disabled && manual.disabled).toBe(true);
    await act(async () => { add.click(); manual.click(); });
    expect(props.onAddCustom).not.toHaveBeenCalled();
    expect(props.onSetUpManually).not.toHaveBeenCalled();
    await draw(<CustomProviderModelList {...props} />);
    await act(async () => manual.click());
    expect(props.onSetUpManually).toHaveBeenCalledTimes(1);
    expect(props.onSetUpManually).toHaveBeenCalledWith(props.drafts[0].key);
    await act(async () => typeInto(filter, "absent"));
    expect(container.querySelector("ul > li")?.textContent).toBe("Try another deployment");
    await draw(<CustomProviderModelList {...props} />, true, { choose: { "dashboard.gateway.editor.customModels.search.placeholder": "openwork" } });
    expect(filter.placeholder).toBe("Filter models");
    expect(container.querySelector("[data-filter]")).toBeTruthy();
    expect(container.textContent).toContain("Selection guide");
    expect(fields.at(-1)).toEqual({});
    expect(document.activeElement).toBe(filter);
    expect(filter.value).toBe("absent");
    await draw(<CustomProviderModelList {...props} />, false);
    expect(container.querySelector("[data-filter]")).toBeNull();
    expect(container.textContent).not.toContain("Selection guide");
    expect(container.textContent).toContain("No models match that filter.");
    expect(add.textContent).toBe("Add a custom model");
    expect(add.disabled).toBe(false);
    await act(async () => add.click());
    expect(props.onAddCustom).toHaveBeenCalledTimes(1);
  } finally { await close(); }
});

test("known-model keyboard selection stays in the native combobox and exposes only the search prompt", async () => {
  const { CustomProviderModelList } = await import("../app/(den)/dashboard/_components/custom-provider-model-list");
  const fields: object[] = [];
  const { container, draw, close } = await mount({ customModels: {
    empty: { render: () => <strong>Start with a known model</strong> },
    templateSearch: { placeholder: "Search templates", after: [{ id: "tip", render: (props) => { fields.push(props); return null; } }] },
  } });
  const props = models(0);
  try {
    await draw(<CustomProviderModelList {...props} />);
    expect(container.querySelector("ul > li > strong")?.textContent).toBe("Start with a known model");
    const input = container.querySelector<HTMLInputElement>('[role="combobox"]')!;
    expect(input.getAttribute("aria-label")).toBe("Add a known model");
    await act(async () => input.focus());
    expect(input.placeholder).toBe("Search templates");
    const press = (key: string) => act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    await press("ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBeTruthy();
    await press("Enter");
    expect(props.onAddTemplate).toHaveBeenCalledTimes(1);
    expect(props.onAddTemplate).toHaveBeenCalledWith(props.templates.templates[0]);
    await press("ArrowDown");
    await draw(<CustomProviderModelList {...props} />, false);
    expect(input.placeholder).toBe("Search models");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("No models yet.");
    await press("Escape");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(props.onAddTemplate).toHaveBeenCalledTimes(1);
    expect(fields.length).toBeGreaterThan(0);
    for (const props of fields) expect(props).toEqual({ placeholder: "Search templates" });
  } finally { await close(); }
});

test("runtime rejects replacement of protected controls, hidden summaries and redirected setup links", () => {
  for (const patch of [
    { credentials: { heading: { render: () => null } } }, { credentials: { instructions: { href: "/other" } } },
    { access: { heading: { label: "Public" } } }, { summary: { visible: false } },
    { customModels: { search: { wrap: () => null } } }, { customModels: { summary: { render: () => null } } },
    { customModels: { templateSearch: { options: [] } } }, { customModels: { manual: { action: () => {} } } },
    { customModels: { addCustom: { disabled: false } } },
  ]) {
    const editor = {};
    Object.assign(editor, patch);
    const app = appFor(editor);
    const plan = compose(app, { app, workspaceId: pin.organization, recording: false });
    expect(plan.parts.size).toBe(0);
    expect(plan.report.features[0]?.error).toBeTruthy();
  }
});

test("allowing Persistent on an existing OpenAI provider changes only the provider setting", async () => {
  const dashboard = await import("../app/(den)/dashboard/_providers/org-dashboard-provider");
  const providers = await import("../app/(den)/dashboard/_components/inference-provider-data");
  const catalog = await import("../app/(den)/dashboard/_components/llm-provider-data");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { InferenceProviderEditorScreen } = await import("../app/(den)/dashboard/_components/inference-provider-editor-screen");
  const { container, draw, close } = await mount({});
  const noop = () => {};
  const provider = { id: "existing", name: "OpenAI", providerId: "openai", credentialMode: "org", settings: {},
    modelIds: [], catalogModels: [], providerConfig: {}, credentialSets: [], modelGroups: [], accessGrants: [], models: [] };
  const context = spyOn(dashboard, "useOrgDashboard").mockReturnValue({
    orgId: pin.organization, orgSlug: "team", orgContext: { features: {} },
    runReauthableAction: (_key: string, run: () => Promise<void>) => run(),
  } as unknown as ReturnType<typeof dashboard.useOrgDashboard>);
  const list = spyOn(providers, "useOrgInferenceProviders").mockReturnValue({
    inferenceProviders: [], busy: false, error: null, reloadProviders: async () => {},
  });
  const detail = spyOn(catalog, "requestLlmProviderCatalogDetail").mockResolvedValue({
    id: "openai", name: "OpenAI", npm: "@ai-sdk/openai", env: [], api: null, doc: null, modelCount: 0,
    config: { npm: "@ai-sdk/openai" }, models: [],
  });
  const current = { provider, busy: false, error: null, reload: async () => {} } as unknown as ReturnType<typeof providers.useInferenceProvider>;
  const read = spyOn(providers, "useInferenceProvider").mockReturnValue(current);
  const save = spyOn(providers, "saveInferenceProvider").mockResolvedValue(current.provider!);
  try {
    const editor = () => <AppRouterContext.Provider value={{ bfcacheId: "test", back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop }}>
      <InferenceProviderEditorScreen inferenceProviderId="existing" />
    </AppRouterContext.Provider>;
    for (const value of ["enabled", "disabled"]) {
      await draw(editor(), false);
      const button = container.querySelector<HTMLButtonElement>('[data-testid="gateway-persistent"]')!;
      expect(button.textContent).toBe(value === "enabled" ? "Allow Persistent" : "Disable Persistent");
      await act(async () => button.click());
      expect(save.mock.calls.at(-1)?.[0].body).toEqual({ settings: { persistentReasoning: value } });
      provider.settings = { persistentReasoning: value };
    }
  } finally {
    save.mockRestore();
    read.mockRestore();
    detail.mockRestore();
    list.mockRestore();
    context.mockRestore();
    await close();
  }
});
