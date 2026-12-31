/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, createRef, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { ClientApp, UI } from "@openwork/ui/modules";
import type { ProviderAuthModalProps } from "../src/react-app/domains/connections/provider-auth/provider-auth-modal";
import type { GatewayModelSelectionHandle } from "../src/react-app/domains/connections/provider-auth/gateway-model-access";
import type { GatewayConnectProvider } from "../src/react-app/domains/connections/provider-auth/cloud-provider-config";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const { default: ProviderAuthModal } = await import("../src/react-app/domains/connections/provider-auth/provider-auth-modal");
const { NativeOAuthPanel } = await import("../src/react-app/domains/connections/provider-auth/native-oauth-panel");
const { GatewayModelAccessProvider } = await import("../src/react-app/domains/connections/provider-auth/gateway-model-access");
const { pendingGatewayModelOptions } = await import("../src/react-app/domains/connections/provider-auth/cloud-provider-config");
const { AddMcpModal } = await import("../src/react-app/domains/connections/modals/add-mcp-modal");
const { McpAuthModal } = await import("../src/react-app/domains/connections/mcp-auth-modal");
const { OpencodeConnectionsImport } = await import("../src/react-app/domains/connections/opencode-connections-import");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");

let container: HTMLDivElement;
let root: Root;
let host: ReturnType<typeof createPartHost>;
beforeEach(() => {
  host = createPartHost();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

type Connections = NonNullable<UI["connections"]>;
function plan(connections: Connections) {
  const app: ClientApp = {
    id: "demo", name: "Demo", version: "1",
    sources: [{ id: "test", name: "Test", version: "1", entry: "client.tsx", files: [], digest: "test",
      permissions: [], features: {}, exports: { connections } }],
  };
  return compose(app, { app, workspaceId: "test", recording: false });
}
async function show(view: ReactNode) {
  await act(async () => root.render(<PublicParts environment={{ host }}>{view}</PublicParts>));
}
async function change(connections: Connections) {
  const { report, parts } = plan(connections);
  expect(report.features.every(item => !item.error)).toBe(true);
  await act(async () => host.commit(parts));
}
function input(selector: string) {
  const element = document.querySelector<HTMLInputElement>(selector);
  if (!element) throw new Error("Missing input " + selector);
  return element;
}
async function enter(element: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, text);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const provider: ProviderAuthModalProps = {
  open: true, submitting: false, loading: false, error: null, connectedProviderIds: [],
  providers: [{ id: "fixture", name: "Example provider", env: ["EXAMPLE_LOCAL_VALUE"] }],
  authMethods: { fixture: [{ type: "oauth", methodIndex: 0, label: "Sign in" }, { type: "api", methodIndex: 1, label: "API key" }] },
  onSelect: async () => { throw new Error("Unexpected OAuth"); },
  onSubmitApiKey: async () => { throw new Error("Unexpected submission"); },
  onSubmitOAuth: async () => { throw new Error("Unexpected submission"); },
  onClose: () => {},
};

test("picker changes preserve the focused search, keyboard navigation and native sign-in methods", async () => {
  await show(<ProviderAuthModal {...provider} organizationName="Example workspace" />);
  const search = input('input[type="search"]');
  search.focus();
  await enter(search, "unmatched-private-text");
  const seen: object[] = [];
  await change({ provider: {
    heading: { title: "Add a service" },
    picker: {
      search: { placeholder: "Find a service", icon: () => <i data-test="search" />, after: [{
        id: "observe", render(props) { seen.push(Object.keys(props).sort()); return <button type="button" data-test="help">Help</button>; },
      }] },
      empty: { render: ({ filtered }) => <b>{filtered ? "Try another filter" : "Empty"}</b> },
      available: { label: "Choose a service" },
    },
    detail: { methods: { label: "Choose a method", wrap: ({ children }) => <section data-test="methods">{children}</section> } },
  } });
  expect(document.activeElement).toBe(search);
  expect(document.querySelector('[data-slot="dialog-title"]')?.textContent).toBe("Add a service");
  expect(search.value).toBe("unmatched-private-text");
  expect(search.placeholder).toBe("Find a service");
  expect(seen.at(-1)).toEqual(["Icon", "disabled", "placeholder"]);
  expect(document.querySelector('[data-test="search"]')).not.toBeNull();
  expect(document.body.textContent).toContain("Try another filter");
  expect(document.body.textContent).toContain("Keys stay on this device.");
  await enter(search, "fixture");
  expect(document.getElementById("connect-provider-available")?.textContent).toBe("Choose a service");
  const help = document.querySelector('[data-test="help"]');
  if (!help) throw new Error("Missing picker addition");
  await act(async () => { help.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(input('input[type="search"]')).toBe(search);
  expect(document.querySelector('[data-test="methods"]')).toBeNull();
  await act(async () => { search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(document.querySelector('[data-test="methods"]')?.textContent).toBe("Choose a method");
  expect([...document.querySelectorAll('[role="group"] button')].map(button => button.textContent)).toEqual(["Sign in with Example provider", "Use an API key"]);
  await change({});
  expect(document.body.textContent).toContain("Choose how to connect");
  expect(document.querySelector('[data-slot="dialog-title"]')?.textContent).toBe("Connect Example provider");
});

test("a generic heading override cannot erase the personal scope of a provider", async () => {
  await show(<ProviderAuthModal {...provider} preferredProviderId="fixture" renderPicker={() => <div />} />);
  await change({ provider: { heading: { title: "Generic heading" } } });
  expect(document.querySelector('[data-slot="dialog-title"]')?.textContent).toBe("Connect Example provider");
  expect(document.querySelector('[data-testid="provider-scope"]')?.textContent).toContain("Only for you");
});

test("replacing a key keeps the warning, secret field and approval native across edits", async () => {
  const submit = mock(async () => {});
  await show(<ProviderAuthModal {...provider} replacing="Fixture account" preferredProviderId="fixture" onSubmitApiKey={submit} />);
  const field = input("#provider-auth-api-key");
  await enter(field, "synthetic-test-value");
  const received: object[] = [];
  await change({ provider: {
    heading: { title: "Generic heading" },
    detail: {
      apiKey: { after: [{ id: "tip", render(props) { received.push(props); return <b>Extra help</b>; } }] },
      environment: { after: [{ id: "note", render(props) { received.push(props); return null; } }] },
    },
  } });
  expect(received).toEqual([{ replacing: true }, {}]);
  expect(document.querySelector('[data-slot="dialog-title"]')?.textContent).toBe("Replace API key");
  expect(document.body.textContent).toContain("Replace Fixture account on this device. The previous key will be removed.");
  expect(document.body.textContent).toContain("Extra help");
  expect(document.body.textContent).toContain("EXAMPLE_LOCAL_VALUE");
  await change({});
  expect(input("#provider-auth-api-key")).toBe(field);
  expect(field.value).toBe("synthetic-test-value");
  expect(submit).not.toHaveBeenCalled();
});

test("browser sign-in publishes only its phase while provider instructions, codes and errors stay private", async () => {
  const received: object[] = [];
  const check = mock(async () => { throw new Error("Fixture error"); });
  await show(<NativeOAuthPanel name="Example provider"
    session={{ attemptID: "fixture-private", methodIndex: 1, authorization: {
      method: "code", url: "https://example.invalid/private", instructions: "Private instructions",
    } }}
    check={check} openBrowser={async () => {}} onBack={() => {}} onConnected={() => {}} />);
  await change({ signIn: { browser: { after: [{ id: "status", render(props) {
    received.push(props); return <b>{props.phase}</b>;
  } }] } } });
  const code = input("form input");
  await enter(code, "fixture-code");
  expect(document.querySelector("b")?.textContent).toBe("instructions");
  await act(async () => { code.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(check).toHaveBeenCalledWith("fixture-code");
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Fixture error");
  expect(document.querySelector("b")?.textContent).toBe("error");
  expect(received.every(props => Object.keys(props).join() === "phase")).toBe(true);
  await change({});
  expect(input("form input")).toBe(code);
  expect(code.value).toBe("fixture-code");
});

test("gateway status reveals no provider data and a late sign-in cannot select a model after switching workspaces", async () => {
  const selectionRef = createRef<GatewayModelSelectionHandle>();
  const service: GatewayConnectProvider = {
    cloudProviderId: "ipr_fixture", credentialSetId: "gcs_example", providerId: "ipr_fixture",
    name: "Example / Team", authUrl: "https://example.invalid/private",
    models: [{ id: "gwm_fixture_example", name: "Fixture model", upstreamModelId: "fixture", config: { id: "fixture" },
      credentialSetId: "gcs_example", credentialSetName: "Team", modelGroupId: "group", modelGroupName: "Group" }],
  };
  const environment = { host };
  const completed = Promise.withResolvers<boolean>();
  const commit = mock(() => {});
  const phases: object[] = [];
  const render = async (scopeKey: string) => {
    await act(async () => root.render(<PublicParts environment={environment}>
      <GatewayModelAccessProvider providers={[service]} selectionRef={selectionRef} scopeKey={scopeKey} login={() => completed.promise}>
        <div />
      </GatewayModelAccessProvider>
    </PublicParts>));
  };
  await render("first");
  await change({ signIn: { gateway: { after: [{ id: "help", render(props) { phases.push(props); return null; } }] } } });
  const [option] = pendingGatewayModelOptions([service]);
  await act(async () => { selectionRef.current?.select(option, commit, () => true); });
  expect(phases.at(-1)).toEqual({ phase: "required" });
  expect(document.body.textContent).toContain("Sign-in required");
  const signIn = [...document.querySelectorAll("button")].find(button => button.textContent === "Sign in");
  await act(async () => signIn?.click());
  expect(signIn?.disabled).toBe(true);
  expect(phases.at(-1)).toEqual({ phase: "waiting" });
  await render("second");
  await act(async () => completed.resolve(true));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.count("connections.signIn.gateway")).toBe(0);
  expect(commit).not.toHaveBeenCalled();
});

test("workspace connection changes keep the native secret warning, form and disabled submission", async () => {
  const add = mock(async () => ({ ok: true as const }));
  await show(<AddMcpModal open onClose={() => {}} onAdd={add} busy />);
  const name = input('[placeholder="github-copilot"]');
  await enter(name, "private-name");
  const advanced = [...document.querySelectorAll("button")].find(button => button.textContent?.includes("OAuth on this device"));
  await act(async () => advanced?.click());
  const secret = input("#add-mcp-oauth-client-secret");
  await enter(secret, "fixture-secret");
  const received: object[] = [];
  await change({ add: {
    heading: { title: "New connection" }, name: { placeholder: "Connection name" },
    oauth: { before: [{ id: "help", render(props) { received.push(props); return <b>Setup help</b>; } }] },
  } });
  expect(received).toEqual([{}]);
  expect(document.body.textContent).toContain("New connection");
  expect(document.body.textContent).toContain("Keep client secrets out of chats and source control.");
  expect(document.body.textContent).toContain("Setup help");
  expect(input('[placeholder="Connection name"]')).toBe(name);
  expect([...document.querySelectorAll("button")].find(button => button.textContent === "Add connector")?.disabled).toBe(true);
  await change({});
  expect(input("#add-mcp-oauth-client-secret")).toBe(secret);
  expect(secret.value).toBe("fixture-secret");
  expect(name.value).toBe("private-name");
  expect(add).not.toHaveBeenCalled();
});

test("MCP help is replaceable separately from the authorization and confirmation steps", async () => {
  await show(<McpAuthModal open client={null} entry={null} projectDir="" onClose={() => {}} onComplete={() => {}} />);
  await change({ signIn: { mcp: {
    after: [{ id: "phase", render: ({ phase }) => <b>{phase}</b> }],
    guidance: { label: "Follow your browser prompts" },
  } } });
  expect(document.querySelector("b")?.textContent).toBe("instructions");
  expect(document.body.textContent).toContain("Follow your browser prompts");
  expect(document.body.textContent).toContain("Sign in and approve access when prompted.");
  const buttons = [...document.querySelectorAll("button")];
  await change({});
  expect(document.body.textContent).toContain("Follow the authorization steps in the browser.");
  expect([...document.querySelectorAll("button")].every((button, i) => button === buttons[i])).toBe(true);
});

test("OpenCode import projects counts and blocked state without sharing names or removing the policy", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  const preview = { source: "found" as const, items: [
    { name: "available-example", status: "new" as const }, { name: "blocked-example", status: "blocked" as const },
  ] };
  client.setQueryData(["opencode-import", "connections", "workspace"], preview);
  await show(<QueryClientProvider client={client}><OpencodeConnectionsImport source={{
    workspaceId: "workspace", preview: async () => preview, importConnections: async () => [],
  }} stateOf={() => null} /></QueryClientProvider>);
  const seen: object[] = [];
  await change({ import: {
    preview: { after: [{ id: "counts", render(props) { seen.push(props); return null; } }] },
    row: { after: [{ id: "assist", render(props) { seen.push(props); return props.blocked ? <b>Contact support</b> : null; } }] },
  } });
  expect(seen).toEqual([{ available: 1, problems: 1, busy: false }, { blocked: true, attention: true }]);
  expect(document.body.textContent).toContain("Blocked by your organization");
  expect(document.body.textContent).toContain("Contact support");
  expect(document.querySelector("[data-testid=opencode-import-action]")?.textContent).toBe("Import from OpenCode");
});

test("the runtime rejects ownership and action requests on protected connections even from JavaScript", () => {
  for (const path of ["signIn.browser", "signIn.gateway", "signIn.mcp", "provider.detail.apiKey", "provider.picker.search", "add.oauth", "import.row"]) {
    for (const field of ["render", "wrap", "action"]) {
      const untyped = path.split(".").reduceRight<object>((child, key) => ({ [key]: child }), { [field]: () => null });
      const result = plan(untyped);
      expect(result.report.features[0]?.error).toBeTruthy();
      expect(result.parts.size).toBe(0);
    }
  }
});

test("a personal test is optional, sends only on click and leaves a failed key available for saving", async () => {
  const submit = mock(async () => {});
  const check = mock(async () => ({ outcome: "credit" as const }));
  await show(<ProviderAuthModal {...provider} replacing="Fixture account" preferredProviderId="fixture"
    onSubmitApiKey={submit} onTestProvider={check} />);
  const field = input("#provider-auth-api-key");
  await enter(field, "synthetic-test-value");
  await enter(input('[data-testid="personal-test-model"]'), "fixture-chat");
  await enter(input('[data-testid="personal-test-address"]'), "https://example.test/v1");
  expect(check).not.toHaveBeenCalled();
  await act(async () => input('[data-testid="personal-test-run"]').click());
  expect(check).toHaveBeenCalledTimes(1);
  expect(field.value).toBe("synthetic-test-value");
  expect(document.body.textContent).toContain("Add credit");
  expect(document.body.textContent).not.toContain("synthetic-test-value");
  await enter(field, "synthetic-replacement");
  expect(document.body.textContent).not.toContain("Add credit");
  await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "Replace key")?.click());
  expect(submit).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledTimes(1);
});

test("saving while a test is skipped never invokes a model", async () => {
  const submit = mock(async () => {});
  const check = mock(async () => ({ outcome: "working" as const }));
  await show(<ProviderAuthModal {...provider} replacing="Fixture account" preferredProviderId="fixture"
    onSubmitApiKey={submit} onTestProvider={check} />);
  await enter(input("#provider-auth-api-key"), "synthetic-test-value");
  await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "Replace key")?.click());
  expect(submit).toHaveBeenCalledTimes(1);
  expect(check).not.toHaveBeenCalled();
});

test("cancelling a slow local test discards its late reply", async () => {
  const { PersonalProviderTestFields } = await import("../src/react-app/design-system/personal-provider-test");
  const pending = Promise.withResolvers<{ outcome: "working" }>();
  const requests: AbortSignal[] = [];
  await show(<PersonalProviderTestFields provider="ollama" model="fixture" source="ollama"
    check={(_, signal) => { requests.push(signal); return pending.promise; }} />);
  await act(async () => input('[data-testid="personal-test-run"]').click());
  expect(document.body.textContent).toContain("Waiting for a reply");
  await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "Cancel")?.click());
  expect(requests).toHaveLength(1);
  expect(requests[0]?.aborted).toBe(true);
  await act(async () => pending.resolve({ outcome: "working" }));
  expect(document.body.textContent).toContain("Test cancelled");
  expect(document.body.textContent).not.toContain("Working");
});

test("a refused key requires separate confirmation and editing cancels that confirmation", async () => {
  const decisions: boolean[] = [];
  await show(<ProviderAuthModal {...provider} replacing="Fixture account" preferredProviderId="fixture"
    onTestProvider={async () => ({ outcome: "key" })}
    onSubmitApiKey={async (_, __, ___, ____, confirmed) => {
      decisions.push(Boolean(confirmed));
      if (!confirmed) throw Object.assign(new Error("Key refused"), { code: "provider_key_rejected" });
    }} />);
  const field = input("#provider-auth-api-key");
  const click = async (label: string) => act(async () => [...document.querySelectorAll("button")].find(item => item.textContent === label)?.click());
  await enter(field, "synthetic-one");
  await click("Replace key");
  expect(document.body.textContent).toContain("Save anyway");
  await enter(field, "synthetic-two");
  expect(document.body.textContent).not.toContain("Save anyway");
  await click("Replace key");
  await click("Save anyway");
  expect(decisions).toEqual([false, false, true]);
});

test("the Ollama extension and standalone settings share the optional test", async () => {
  const { isValidElement } = await import("react");
  await import("../src/react-app/domains/settings/ollama-config");
  const { getExtensionConfigSlot } = await import("../src/react-app/domains/settings/extension-registry");
  const check = mock(async () => ({ outcome: "working" as const }));
  const panel = getExtensionConfigSlot({ name: "ollama", description: "Local models", oauth: false }, {
    localProvider: { busy: false, status: null, error: null, onInstall: () => undefined, onSync: () => undefined, onTestProvider: check },
  });
  if (!isValidElement<{ onTestProvider?: unknown }>(panel)) throw new Error("Missing local model panel");
  expect(panel.props.onTestProvider).toBe(check);
  expect(check).not.toHaveBeenCalled();
});

test("save metrics cannot include custom URLs, model names or answers and never count an edited endpoint as verified", async () => {
  const { personalTestSummary } = await import("../src/react-app/design-system/personal-provider-test");
  expect(personalTestSummary("https://custom.invalid/private", { model: "private", outcome: "working", standard: false })).toEqual({
    provider_group: "custom", test_result: "skipped", failure: null,
  });
  expect(personalTestSummary("ollama", { model: "private", outcome: "credit", standard: true })).toEqual({
    provider_group: "ollama", test_result: "failed", failure: "credit",
  });
});
