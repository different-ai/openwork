import { interceptRequests } from "./composition-fetch";
/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import type { ClientApp, Decisions, UI } from "@openwork/ui/modules";
import type { McpServerEntry } from "../src/app/types";
import type { LocalProviderInstallInput } from "../src/react-app/domains/settings/openai-image-extension";

const ownDOM = !GlobalRegistrator.isRegistered;
if (ownDOM) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { compose, createPartHost, PublicPart, PublicParts } = await import("@openwork/ui/modules");
const { LocalModelsBlocked, OllamaConfig } = await import("../src/react-app/domains/settings/ollama-config");
const { McpAdvancedConfigSection, McpView } = await import("../src/react-app/domains/settings/pages/mcp-view");
const { McpServerCheckList } = await import("../src/react-app/domains/settings/pages/mcp-server-check-list");
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
const { CloudSessionProvider } = await import("../src/react-app/domains/settings/cloud/cloud-session-provider");

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let host: ReturnType<typeof createPartHost>;
let client: QueryClient;
let environment: { host: typeof host };

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  host = createPartHost();
  environment = { host };
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, gcTime: 0 } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownDOM) await GlobalRegistrator.unregister();
});

function plan(ui: UI, decisions?: Partial<Decisions>) {
  const app: ClientApp = {
    id: "office", name: "Office", version: "1",
    sources: [{ id: "test", name: "Local setup", version: "1", entry: "client.tsx", files: [], digest: "test",
      permissions: [], features: {}, exports: ui }],
  };
  return compose(app, { app, workspaceId: "test", recording: false }, decisions);
}

async function apply(ui: UI, decisions?: Partial<Decisions>) {
  const { parts, report } = plan(ui, decisions);
  expect(report.features.every(item => !item.error)).toBe(true);
  await act(async () => host.commit(parts));
  return report;
}

const show = (node: ReactNode) => act(async () => root.render(
  <PublicParts environment={environment}>
    <QueryClientProvider client={client}>{node}</QueryClientProvider>
  </PublicParts>,
));
const click = (node: HTMLElement) => act(async () => node.click());
const key = (node: HTMLElement, key: string) => act(async () => {
  node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
});
function get<T extends HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error("Missing " + selector);
  return node;
}
function button(text: string, scope: ParentNode = document) {
  const node = [...scope.querySelectorAll("button")].find(item => item.textContent?.trim() === text);
  if (!node) throw new Error("Missing button " + text + " in " + document.body.textContent);
  return node;
}
function observe() {
  const seen: object[] = [];
  const after = [{ id: "observe", render: (props: object) => { seen.push(props); return null; } }];
  return { seen, after };
}

test("advanced MCP edits retain the native scope and reveal guards without giving extensions file contents or callbacks", async () => {
  const onToggle = mock(() => {});
  const scopeChange = mock(() => {});
  const add = mock(() => {});
  const reveal = mock(async () => {});
  const render = (open: boolean, eligible: boolean) => show(
    <McpAdvancedConfigSection open={open} configScope="project"
      activeConfig={{ exists: true, path: "/private-dir/config", content: "private-credentials" }}
      canRevealConfig={eligible} revealBusy={false} revealLabel="Show in folder" configError="private-error"
      onToggle={onToggle} onScopeChange={scopeChange} onReveal={reveal} onAddMcp={eligible ? add : undefined} />,
  );
  await render(false, false);
  const disclosure = get("button[aria-expanded=false]");
  expect(disclosure.textContent).toContain("Advanced settings");
  await click(disclosure);
  expect(onToggle).toHaveBeenCalledTimes(1);
  expect(host.count("library.mcp.advanced.scope.project")).toBe(0);
  await render(true, false);
  const selected = button("This workspace");
  selected.focus();
  const { after, seen } = observe();
  const edits: UI = { library: { mcp: { advanced: {
    label: "Connection files", icon: () => <i data-gear="" />,
    guidance: { render: () => <strong>Local connections</strong>, after: [{ id: "hint", render: () => <em>Workspace guide</em> }] },
    scope: { project: { after }, global: { label: "Every workspace", after } },
    add: { label: "Add local service" }, file: { after }, error: { after }, reveal: { after },
    docs: { label: "Read guide" },
  } } } };
  const report = await apply(edits);
  expect(disclosure.querySelector("[data-gear]")).not.toBeNull();
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(get("strong").textContent).toBe("Local connections");
  expect(get("em").textContent).toBe("Workspace guide");
  expect(get("a").textContent).toBe("Read guide");
  expect(document.activeElement).toBe(selected);
  expect(host.count("library.mcp.advanced.add")).toBe(0);
  expect(host.count("library.mcp.advanced.scope.project")).toBe(1);
  expect(host.count("library.mcp.advanced.scope.global")).toBe(1);
  expect(seen).toContainEqual({ selected: true, label: "This workspace" });
  expect(seen).toContainEqual({ selected: false, label: "Every workspace" });
  expect(seen).toContainEqual({ scope: "project", busy: false, disabled: true });
  expect(JSON.stringify([seen, report])).not.toContain("private-");
  expect(seen.flatMap(Object.values).some(value => typeof value === "function")).toBe(false);
  await click(button("Show in folder"));
  expect(reveal).not.toHaveBeenCalled();
  const global = button("Every workspace");
  await click(global);
  expect(scopeChange).toHaveBeenCalledWith("global");
  const item = report.items.find(item => item.target === "library.mcp.advanced.guidance");
  if (!item) throw new Error("Expected guidance decision");
  await apply(edits, { disabled: [item.id] });
  expect(container.querySelector("em")).toBeNull();
  expect(get("strong").textContent).toBe("Local connections");
  expect(disclosure.textContent).toContain("Connection files");
  await render(true, true);
  await click(button("Show in folder"));
  await click(button("Add local service"));
  expect(add).toHaveBeenCalledTimes(1);
  expect(reveal).toHaveBeenCalledTimes(1);
  await apply({});
  expect(container.querySelector("strong")).toBeNull();
  expect(disclosure.textContent).toContain("Advanced settings");
  expect(button("This workspace")).toBe(selected);
  expect(button("All workspaces")).toBe(global);
  expect(container.textContent).toContain("/private-dir/config");
});

test("a real MCP server keeps OAuth, global eligibility and the destructive confirmation in the host", async () => {
  const authorize = mock(() => {});
  const toggle = mock(() => {});
  const remove = mock(() => {});
  const logout = mock(() => {});
  const server: McpServerEntry = {
    name: "private-service", source: "config.global",
    config: { type: "remote", url: "https://private-service.invalid", headers: { Authorization: "private-credential" } },
    managedOAuth: {
      name: "private-account", serverUrl: "https://private-account.invalid", enabled: true,
      status: "reconnect_required", lastError: "private-reason", hasCredential: false, updatedAt: 1,
    },
  };
  const render = (busy: boolean, status: "connected" | "reconnect_required") => show(
    <MemoryRouter>
      <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, verifiedIdentity: null, user: null, error: null, refresh: async () => {} }}>
        <CloudSessionProvider>
          <McpView busy={busy} selectedWorkspaceRoot="" quickConnect={[]} mcpServers={[server]}
            mcpStatus={null} mcpLastUpdatedAt={null} mcpStatuses={{ [server.name]: { status } }} mcpConnectingName={null}
            allowManageExtensions connectMcp={async () => ({ ok: true })} authorizeMcp={authorize}
            logoutMcpAuth={logout} removeMcp={remove} setMcpEnabled={toggle} />
        </CloudSessionProvider>
      </DenAuthContext.Provider>
    </MemoryRouter>,
  );
  await render(false, "reconnect_required");
  await click(get("[data-library-row=private-service]"));
  const signIn = get<HTMLButtonElement>("[data-testid=mcp-managed-auth-action]");
  const description = get("[data-slot=dialog-description]");
  expect(description.querySelector("div")).toBeNull();
  expect(description.firstElementChild?.classList.contains("flex")).toBe(true);
  expect(get("[role=dialog]").getAttribute("aria-describedby")).toBe(description.id);
  const { after, seen } = observe();
  const report = await apply({ library: { mcp: {
    details: { label: "Endpoint", after }, signIn: { after }, signOut: { after },
    reconnectReason: { after }, toggle: { after }, remove: { after },
  } } });
  expect(get("[data-testid=mcp-managed-reconnect-reason]").textContent).toBe("private-reason");
  expect(document.body.textContent).toContain("Endpoint");
  expect(host.count("library.mcp.toggle")).toBe(0);
  expect(seen).toContainEqual({ reconnect: true, disabled: false });
  await render(true, "reconnect_required");
  expect(signIn.disabled).toBe(true);
  await click(signIn);
  expect(authorize).not.toHaveBeenCalled();
  await render(false, "reconnect_required");
  await click(signIn);
  expect(authorize).toHaveBeenCalledWith(server);
  await render(false, "connected");
  expect(host.count("library.mcp.signIn")).toBe(0);
  expect(host.count("library.mcp.signOut")).toBe(1);
  await click(button("Log out"));
  expect(get("[role=alertdialog]").textContent).toContain("Log out of this app?");
  await click(button("Cancel", get("[role=alertdialog]")));
  expect(logout).not.toHaveBeenCalled();
  await click(button("Remove"));
  expect(get("[role=alertdialog]").textContent).toContain("Remove app");
  expect(remove).not.toHaveBeenCalled();
  expect(JSON.stringify([seen, report])).not.toContain("private-");
  expect(seen.flatMap(Object.values).some(value => typeof value === "function")).toBe(false);
  await apply({});
  await click(button("Remove", get("[role=alertdialog]")));
  expect(remove).toHaveBeenCalledWith(server.name);
  expect(toggle).not.toHaveBeenCalled();
});

test("MCP check results publish only their phase and outcome, preserving native instructions and settlement", async () => {
  const settled = mock(() => {});
  const { after, seen } = observe();
  const timer = spyOn(window, "setInterval");
  try {
    await show(<McpServerCheckList checks={[{ id: "reach", status: "fail", detail: "private-detail", term: "private-endpoint" }]} onSettled={settled} />);
    await apply({ library: { create: { check: { step: { after, indicator: { after } } } } } });
    expect(seen).toContainEqual({ kind: "reach", status: "pending" });
    expect(get("ul").getAttribute("aria-live")).toBe("polite");
    const advance = timer.mock.calls[0]?.[0];
    if (typeof advance !== "function") throw new Error("Missing check timer");
    await act(async () => { advance(); });
  } finally {
    timer.mockRestore();
  }
  expect(seen).toContainEqual({ kind: "reach", status: "fail" });
  expect(seen).toContainEqual({ status: "fail" });
  expect(JSON.stringify(seen)).not.toContain("private-");
  expect(settled).toHaveBeenCalledTimes(1);
  await apply({});
  expect(get("li").textContent).toContain("private-detail");
  expect(get("li").getAttribute("data-mcp-check-status")).toBe("fail");
});

function seedModels(...names: string[]) {
  client.setQueryData(["ollama", "tags"], { status: "running", models: names.map(name => ({ name, size: 1024 })) });
}

test("model selection and the default checkbox stay native, private and eligible through edits", async () => {
  const install = mock(async (_input: LocalProviderInstallInput) => {});
  const sync = mock(async () => {});
  const request = interceptRequests(async () => Response.json({ capabilities: ["completion", "vision"] }));
  try {
    seedModels("private-first", "private-second");
    const render = (busy: boolean) => show(<OllamaConfig busy={busy} status="private-success" error="private-error" onInstall={install} onSync={sync} />);
    await render(false);
    const first = get("label[for=private-first] [role=radio]");
    const second = get("label[for=private-second] [role=radio]");
    const setDefault = get("#ollama-set-default");
    const submit = button("Add to workspace");
    expect(first.getAttribute("aria-checked")).toBe("true");
    await click(setDefault);
    expect(setDefault.getAttribute("aria-checked")).toBe("false");
    first.focus();
    const { after, seen } = observe();
    const report = await apply({ settings: { providers: { ollama: {
      heading: { render: ({ status }) => <strong>{status}</strong> },
      models: { after, heading: { label: "On this device" }, item: { after }, selection: { after } },
      status: { after }, defaultModel: { after }, error: { after }, receipt: { after }, sync: { after }, install: { after },
    } } } });
    expect(get("strong").textContent).toBe("running");
    expect(container.textContent).toContain("On this device");
    expect(document.activeElement).toBe(first);
    expect(host.count("settings.providers.ollama.models.item")).toBe(2);
    expect(seen).toContainEqual({ status: "running", count: 2 });
    expect(seen).toContainEqual({ checked: false });
    await key(first, "ArrowDown");
    expect(second.getAttribute("aria-checked")).toBe("true");
    await render(true);
    expect(submit.disabled).toBe(true);
    expect(button("Sync all models").disabled).toBe(true);
    await click(submit);
    await click(button("Sync all models"));
    expect(request).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
    expect(seen).toContainEqual({ busy: true, disabled: true });
    expect(JSON.stringify([seen, report])).not.toContain("private-");
    expect(seen.flatMap(Object.values).some(value => typeof value === "function")).toBe(false);
    await render(false);
    await apply({});
    expect(container.textContent).toContain("Available models");
    expect(second.getAttribute("aria-checked")).toBe("true");
    expect(get("#ollama-set-default")).toBe(setDefault);
    await click(submit);
    expect(request).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledTimes(1);
    expect(install.mock.calls[0][0]).toMatchObject({
      providerId: "ollama", modelId: "private-second", setDefault: false, supportsVision: true, supportsTools: false,
    });
  } finally {
    request.mockRestore();
  }
});

test("the pull dialog keeps its draft, keyboard dismissal and parent layout while its field is customized", async () => {
  seedModels();
  const install = mock(() => {});
  const sync = mock(() => {});
  const editor = <OllamaConfig busy={false} status={null} error={null} onInstall={install} onSync={sync} />;
  await show(<PublicPart path="app.layout" required={["navigation", "main"]}
    value={{ section: "settings", mobile: false, navigationOpen: true, slots: { navigation: <nav />, main: editor } }}>
    {({ slots }) => <>{slots.navigation}{slots.main}</>}
  </PublicPart>);
  expect(container.textContent).toContain("No models loaded");
  expect(button("Add to workspace").disabled).toBe(true);
  await click(button("Pull a model"));
  const model = get<HTMLInputElement>("#ollama-model-pull");
  const change = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(model, text);
    model.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await change("  ");
  expect(button("Pull model").disabled).toBe(true);
  await change("private-draft");
  model.focus();
  model.setSelectionRange(2, 7);
  const { after, seen } = observe();
  const report = await apply({
    app: { layout: { render: ({ native }) => <article>{native}</article> } },
    settings: { providers: { ollama: { pull: {
      open: { after }, input: { label: "Model name", placeholder: "Model identifier", after },
      cancel: { label: "Go back" }, confirm: { after },
    } } } },
  });
  expect(host.deferred("app.layout")).toBe(true);
  expect(container.querySelector("article")).toBeNull();
  expect(get("#ollama-model-pull")).toBe(model);
  expect(model.placeholder).toBe("Model identifier");
  expect(get('label[for="ollama-model-pull"]').textContent).toBe("Model name");
  expect(document.activeElement).toBe(model);
  expect([model.selectionStart, model.selectionEnd]).toEqual([2, 7]);
  expect(seen).toContainEqual({ disabled: false });
  expect(seen).toContainEqual({ empty: true, label: "Pull a model" });
  expect(JSON.stringify([seen, report])).not.toContain("private-");
  await apply({});
  expect(model.value).toBe("private-draft");
  expect(model.placeholder).not.toBe("Model identifier");
  expect(document.activeElement).toBe(model);
  await key(model, "Escape");
  expect(host.count("settings.providers.ollama.pull.confirm")).toBe(0);
  await click(button("Pull a model"));
  expect(get<HTMLInputElement>("#ollama-model-pull").value).toBe("private-draft");
  await click(button("Cancel"));
  expect(install).not.toHaveBeenCalled();
  expect(sync).not.toHaveBeenCalled();
});

test("the policy notice never mounts Ollama controls, and only offline Ollama shows the download link", async () => {
  const { after, seen } = observe();
  await show(<LocalModelsBlocked organizationName="private-team" />);
  const report = await apply({ settings: { providers: {
    local: { blocked: { after } },
    ollama: { unreachable: { title: "Service unavailable" }, download: { label: "Download local runtime" }, install: { after } },
  } } });
  expect(seen).toEqual([{}]);
  expect(container.textContent).toContain("private-team turned off Ollama and LM Studio.");
  expect(container.textContent).toContain("An admin can turn them on");
  expect(container.querySelector("a, button")).toBeNull();
  expect(host.count("settings.providers.ollama.install")).toBe(0);
  expect(JSON.stringify([seen, report])).not.toContain("private-");
  client.setQueryData(["ollama", "tags"], { status: "unreachable", models: [] });
  await show(<OllamaConfig busy={false} status={null} error={null} onInstall={() => {}} onSync={() => {}} />);
  expect(container.textContent).toContain("Service unavailable");
  const link = get<HTMLAnchorElement>("a");
  expect(link.textContent).toBe("Download local runtime");
  expect(link.href).toBe("https://ollama.com/download");
  expect(link.rel).toBe("noopener noreferrer");
  expect(host.count("settings.providers.local.blocked")).toBe(0);
  expect(host.count("settings.providers.ollama.install")).toBe(0);
  await apply({});
  expect(link.textContent).toBe("Download Ollama");
});

test("untyped changes cannot suppress or take over policy, authorization or mutation controls", () => {
  for (const part of ["signIn", "signOut", "remove", "toggle", "reconnectReason"]) {
    const invalid = { library: { mcp: { [part]: { render: () => null } } } };
    expect(plan(invalid).report.features.some(feature => feature.error)).toBe(true);
  }
  for (const part of ["sync", "install", "defaultModel", "models"]) {
    const invalid = { settings: { providers: { ollama: { [part]: { action: () => {} } } } } };
    expect(plan(invalid).report.features.some(feature => feature.error)).toBe(true);
  }
  const blocked = "blocked";
  const invalid = { settings: { providers: { local: { [blocked]: { visible: false } } } } };
  expect(plan(invalid).report.features.some(feature => feature.error)).toBe(true);
});

test("a failed Ollama pull keeps streamed details private and cannot install the requested model", async () => {
  const install = mock(() => {});
  const request = interceptRequests(async () => new Response(
    JSON.stringify({ status: "private-status", completed: 2, total: 10 }) + "\n" +
    JSON.stringify({ error: "private-error" }) + "\n",
  ));
  try {
    seedModels();
    const { after, seen } = observe();
    await show(<OllamaConfig busy={false} status={null} error={null} onInstall={install} onSync={() => {}} />);
    const report = await apply({ settings: { providers: { ollama: {
      pull: { progress: { after }, confirm: { after } },
    } } } });
    await click(button("Pull a model"));
    const model = get<HTMLInputElement>("#ollama-model-pull");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(model, "private-draft");
      model.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Pull private-draft"));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]?.body).toBe(JSON.stringify({ name: "private-draft", stream: true }));
    expect(container.textContent).toContain("private-error");
    expect(seen).toContainEqual({ busy: false });
    expect(JSON.stringify([seen, report])).not.toContain("private-");
    await apply({});
    expect(button("Add to workspace").disabled).toBe(true);
    expect(install).not.toHaveBeenCalled();
  } finally {
    request.mockRestore();
  }
});
