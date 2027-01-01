/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import type { ClientApp, Decisions, UI } from "@openwork/ui/modules";
import type { AiSettingsViewProps } from "../src/react-app/domains/settings/pages/ai-view";
import type { CloudProviderRow } from "../src/react-app/domains/settings/cloud/sections";
import type { MemberRequests } from "../src/react-app/domains/settings/use-connector-requests";

const ownDOM = !GlobalRegistrator.isRegistered;
if (ownDOM) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const { AiSettingsView, GatewayConnectRow } = await import("../src/react-app/domains/settings/pages/ai-view");
const { ConnectorAccessRequest } = await import("../src/react-app/domains/settings/pages/connector-access-request");
const { CloudProvidersSection, OrganizationShareEmpty } = await import("../src/react-app/domains/settings/cloud/sections");
const { CloudSessionProvider, useCloudSession } = await import("../src/react-app/domains/settings/cloud/cloud-session-provider");

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let host: ReturnType<typeof createPartHost>;
let environment: { host: typeof host };
beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  host = createPartHost();
  environment = { host };
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownDOM) await GlobalRegistrator.unregister();
});

function plan(ui: UI, decisions?: Partial<Decisions>) {
  const app: ClientApp = {
    id: "office", name: "Office", version: "1",
    sources: [{ id: "test", name: "Connection controls", version: "1", entry: "client.tsx", files: [], digest: "test",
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
const show = (node: ReactNode) => act(async () => root.render(<PublicParts environment={environment}>{node}</PublicParts>));
const click = (node: HTMLElement) => act(async () => node.click());
const key = (node: HTMLElement, key: string) => act(async () => {
  node.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }));
});
function get<T extends HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error("Missing " + selector);
  return node;
}
function button(text: string, scope: ParentNode = document) {
  const node = [...scope.querySelectorAll("button")].find(item => item.textContent?.trim() === text);
  if (!node) throw new Error("Missing button " + text);
  return node;
}
function observe() {
  const seen: object[] = [];
  const after = [{ id: "observe", render: (props: object) => { seen.push(props); return null; } }];
  return { seen, after, assertPrivate(report: object) {
    expect(JSON.stringify([seen, report])).not.toContain("private-");
    expect(seen.flatMap(Object.values).some(value => typeof value === "function")).toBe(false);
  } };
}

const device: AiSettingsViewProps = {
  busy: false, providerAuthBusy: false, providerStatusLabel: "", providerStatusStyle: "", providerSummary: "",
  providerLoadState: { status: "ready", error: null }, onRetryProviders: () => {},
  connectedProviders: [], disconnectingProviderId: null, providerConnectError: null, providerDisconnectStatus: null,
  providerDisconnectError: null, onOpenProviderAuth: () => {}, onDisconnectProvider: () => {},
  canDisconnectProvider: () => true, canAddProviders: true, organizationName: "private-team",
};

test("provider diagnostics and counts compose independently while retry and policy stay host owned", async () => {
  const retry = mock(() => {});
  const render = (loading: boolean) => show(<AiSettingsView {...device} canAddProviders={false}
    providerLoadState={{ status: loading ? "loading" : "ready", error: "private-failure" }} onRetryProviders={retry} />);
  await render(false);
  const native = container.innerHTML;
  const { after, seen, assertPrivate } = observe();
  const edits: UI = { settings: { providers: {
    description: { after }, policy: { after }, loading: { after },
    loadError: { after, retry: { label: "Try again", after } },
    device: {
      empty: { label: "No services", after: [{ id: "extra", render: () => <b>Setup</b> }] },
      count: { render: ({ count }) => <strong>{count} devices</strong> }, guidance: { after },
    },
  } } };
  const report = await apply(edits);
  const retryButton = button("Try again");
  retryButton.focus();
  expect(get("strong").textContent).toBe("0 devices");
  expect(get("b").textContent).toBe("Setup");
  expect(container.textContent).toContain("No services");
  expect(container.textContent).toContain("Provider connections are managed");
  expect(button("Connect a provider").disabled).toBe(true);
  const item = report.items.find(item => item.target === "settings.providers.device.empty");
  if (!item) throw new Error("Missing empty addition");
  await apply(edits, { disabled: [item.id] });
  expect(document.activeElement).toBe(retryButton);
  expect(container.querySelector("b")).toBeNull();
  expect(get("strong").textContent).toBe("0 devices");
  await click(retryButton);
  expect(retry).toHaveBeenCalledTimes(1);
  await render(true);
  expect(retryButton.getAttribute("aria-busy")).toBe("true");
  expect(retryButton.disabled).toBe(true);
  await click(retryButton);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(seen).toContainEqual({ scope: "device" });
  assertPrivate(report);
  await render(false);
  await apply({});
  expect(container.innerHTML).toBe(native);
});

test("gateway waiting, cancellation and the original sign-in target survive status edits", async () => {
  const connect = mock(() => {});
  const cancel = mock(() => {});
  const provider = {
    providerId: "private-provider", cloudProviderId: "private-connection", credentialSetId: "private-credential",
    name: "private-name", authUrl: "https://private-endpoint.invalid",
  };
  const render = (busy: boolean, eligible: boolean) => show(
    <GatewayConnectRow provider={provider} busy={busy} onConnect={eligible ? connect : undefined} onCancel={cancel} />,
  );
  await render(false, false);
  const { after, seen, assertPrivate } = observe();
  const report = await apply({ settings: { providers: { gateway: {
    signIn: { after }, status: { after }, cancel: { label: "Cancel sign-in", after },
  } } } });
  const signIn = button("Sign in");
  expect(signIn.disabled).toBe(true);
  await click(signIn);
  expect(connect).not.toHaveBeenCalled();
  await render(false, true);
  await click(signIn);
  expect(connect).toHaveBeenCalledWith(provider);
  await render(true, true);
  expect(button("Waiting for sign-in…").disabled).toBe(true);
  expect(seen).toContainEqual({ busy: true, disabled: true });
  expect(seen).toContainEqual({ ready: false });
  await click(button("Cancel sign-in"));
  expect(cancel).toHaveBeenCalledTimes(1);
  assertPrivate(report);
  await apply({});
  expect(button("Stop waiting")).toBeDefined();
});

test("device recovery, sharing, key replacement and disconnect keep their original eligibility and account", async () => {
  const disconnect = mock(async () => {});
  const share = mock(() => {});
  const replace = mock(() => {});
  const account = { id: "private-account", label: "private-alias", method: "key" as const, needsAuth: false };
  const provider = { id: "openai", name: "private-provider", accounts: [account] };
  const render = (eligible: boolean, recover: boolean) => show(
    <AiSettingsView {...device} connectedProviders={[{ ...provider, accounts: [{ ...account, needsAuth: recover }] }]}
      canAddProviders={eligible} onShareProvider={share} onReplaceProviderKey={replace} onDisconnectProvider={disconnect}
      shareRows={eligible ? new Map([["openai", { state: "shareable" }]]) : undefined} canDisconnectProvider={() => eligible} />,
  );
  const { after, seen, assertPrivate } = observe();
  await render(false, true);
  const report = await apply({ settings: { providers: { device: {
    recover: { after }, replace: { after }, share: { after }, disconnect: { after },
  } } } });
  expect(seen).toContainEqual({ method: "key", disabled: true });
  expect(button("Replace key").disabled).toBe(true);
  await click(button("Replace key"));
  expect(replace).not.toHaveBeenCalled();
  expect(host.count("settings.providers.device.disconnect")).toBe(0);
  await render(false, false);
  expect(host.count("settings.providers.device.replace")).toBe(0);
  expect(host.count("settings.providers.device.share")).toBe(0);
  expect(seen).toContainEqual({ agent: false, disabled: true });
  await render(true, false);
  await click(button("Share"));
  expect(share).toHaveBeenCalledWith({ id: provider.id, name: provider.name });
  await click(button("Replace key"));
  expect(replace).toHaveBeenCalledWith(provider.id, account);
  await click(button("Disconnect"));
  expect(disconnect).not.toHaveBeenCalled();
  expect(get("[role=dialog]").textContent).toContain("private-alias");
  assertPrivate(report);
  await apply({});
  await click(button("Disconnect", get("[role=dialog]")));
  expect(disconnect).toHaveBeenCalledWith(provider.id, account.id);
});

const requestItem: MemberRequests["items"][number] = {
  id: "private-id", requesterMemberId: "private-member", requesterName: "private-person", presetId: "custom",
  name: "private-connector", status: "pending", createdAt: "2026-01-01T00:00:00Z",
};
const context = { organization: "private-organization", baseUrl: "https://private-den.invalid", ownerName: "private-owner" };

test("same-name organizations, account changes and revoked eligibility invalidate open access requests", async () => {
  const submit = mock(async () => requestItem);
  const requests = { submit, retry: () => {}, items: [], busy: false, failed: false };
  const render = (organizationId: string, principalId: string, canRequest = true) => {
    const scoped = { ...context, scope: { baseUrl: context.baseUrl, organizationId, principalId, canRequest }, requests };
    return show(<ConnectorAccessRequest context={scoped} />);
  };
  await render("private-a", "private-first");
  const { after, seen, assertPrivate } = observe();
  const report = await apply({ library: { accessRequest: {
    after, open: { after }, header: { after }, form: { after }, name: { after }, send: { after },
  } } });
  for (const [org, account, allowed] of [
    ["private-b", "private-first", true],
    ["private-b", "private-second", true],
    ["private-b", "private-second", false],
  ] as const) {
    await click(button("Request access"));
    const input = get<HTMLInputElement>("input[placeholder]");
    expect(input.value).toBe("");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "private-draft");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const send = button("Send request");
    expect(send.disabled).toBe(false);
    await render(org, account, allowed);
    expect(Boolean(document.querySelector("[role=dialog]"))).toBe(false);
    expect(send.isConnected).toBe(false);
    await click(send);
    await key(input, "Enter");
    expect(submit).not.toHaveBeenCalled();
  }
  await click(button("Request access"));
  expect(get("textarea")).toBeDefined();
  expect(document.querySelector("input[placeholder]")).toBeNull();
  expect(seen).toContainEqual({ mode: "copy" });
  assertPrivate({ report, samples: host.samples("library.accessRequest", 5) });
});

test("same-name copy handoffs never retain another organization's or account's message", async () => {
  const render = (organizationId: string, principalId: string) => {
    const scoped = { ...context, scope: { baseUrl: context.baseUrl, organizationId, principalId, canRequest: true } };
    return show(<ConnectorAccessRequest context={scoped} />);
  };
  await render("private-a", "private-first");
  const { after, assertPrivate } = observe();
  const report = await apply({ library: { accessRequest: { after, message: { after }, copy: { after } } } });
  const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  try {
    for (const [org, account] of [["private-b", "private-first"], ["private-b", "private-second"]] as const) {
      await click(button("Request access"));
      const message = get<HTMLTextAreaElement>("textarea");
      expect(message.value).not.toContain("private-draft");
      message.value = "private-draft";
      const stale = button("Copy request");
      await render(org, account);
      expect(Boolean(document.querySelector("[role=dialog]"))).toBe(false);
      expect(stale.isConnected).toBe(false);
      await click(stale);
      expect(copy).not.toHaveBeenCalled();
    }
    assertPrivate(report);
  } finally {
    copy.mockRestore();
  }
});

test("additional buttons cannot send access requests, and Enter still invokes the native submit exactly once", async () => {
  const retry = mock(() => {});
  const submit = mock(async () => requestItem);
  const render = (busy: boolean, failed: boolean, items: MemberRequests["items"] = []) => show(
    <ConnectorAccessRequest context={{
      ...context,
      scope: { baseUrl: context.baseUrl, organizationId: "private-org", principalId: "private-user", canRequest: true },
      requests: { submit, retry, items, busy, failed },
    }} />,
  );
  await render(false, false);
  await click(button("Request access"));
  const input = get<HTMLInputElement>("input[placeholder]");
  const change = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(button("Send request").disabled).toBe(true);
  await change(" private-connector ");
  input.focus();
  input.setSelectionRange(2, 5);
  const { after, seen, assertPrivate } = observe();
  const report = await apply({ library: { accessRequest: {
    after, header: { after }, form: { after }, name: { placeholder: "Tool", before: [{ id: "more", render: () => <button>Details</button> }] },
    send: { after }, status: { after }, cancel: { label: "Back" }, retry: { label: "Recheck" },
  } } });
  expect(input.placeholder).toBe("Tool");
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 5]);
  await click(button("Details"));
  expect(submit).not.toHaveBeenCalled();
  await render(true, false);
  expect(button("Back").disabled).toBe(true);
  expect(button("Send request").disabled).toBe(true);
  await key(input, "Enter");
  expect(submit).not.toHaveBeenCalled();
  await render(false, true);
  expect(button("Send request").disabled).toBe(true);
  await click(button("Recheck"));
  expect(retry).toHaveBeenCalledTimes(1);
  await render(false, false, [requestItem]);
  expect(get("[role=status]").textContent).toBe("Requested");
  expect(button("Send request").disabled).toBe(true);
  expect(seen).toContainEqual({ status: "pending" });
  await render(false, false);
  expect(get("input[placeholder]")).toBe(input);
  await key(input, "Enter");
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledWith({ name: "private-connector", presetId: "custom" });
  assertPrivate(report);
  await apply({});
  expect(container.querySelector("button")).not.toBeNull();
});

test("a request decision never exposes a sign-in action or request identity", async () => {
  const submit = mock(async () => requestItem);
  const { after, seen, assertPrivate } = observe();
  const render = (status: MemberRequests["items"][number]["status"]) => show(
    <ConnectorAccessRequest name={requestItem.name} context={{ ...context, requests: {
      submit, retry: () => {}, items: [{ ...requestItem, status }], busy: false, failed: false,
    } }} />,
  );
  await render("pending");
  const report = await apply({ library: { accessRequest: { status: { after } } } });
  for (const status of ["approved", "declined"] as const) {
    await render(status);
    expect(seen).toContainEqual({ status });
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).not.toContain("Connected");
  }
  assertPrivate(report);
  expect(submit).not.toHaveBeenCalled();
});

test("copy handoff reads the host textarea only and discards a previous organization's draft", async () => {
  const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  try {
    const render = (organization: string) => show(<ConnectorAccessRequest name="private-connector" context={{ ...context, organization }} />);
    await render("private-first");
    await click(button("Request access"));
    const message = get<HTMLTextAreaElement>("textarea");
    message.value = "private-custom-request";
    message.focus();
    const { after, assertPrivate } = observe();
    const report = await apply({ library: { accessRequest: {
      open: { after }, header: { after }, copy: { after }, cancel: { label: "Close form" },
      message: { after, before: [{ id: "more", render: () => <><input name="message" defaultValue="unrelated" /><button>Details</button></> }] },
    } } });
    expect(get("textarea")).toBe(message);
    expect(document.activeElement).toBe(message);
    await click(button("Details"));
    expect(copy).not.toHaveBeenCalled();
    await click(button("Copy request"));
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy).toHaveBeenCalledWith("private-custom-request");
    await click(button("Request access"));
    get<HTMLTextAreaElement>("textarea").value = "private-stale";
    await render("private-second");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await click(button("Request access"));
    const next = get<HTMLTextAreaElement>("textarea");
    expect(next.value).toContain("private-second");
    expect(next.value).not.toContain("private-stale");
    expect(next.value).not.toContain("private-first");
    assertPrivate(report);
    await apply({});
    expect(get("textarea")).toBe(next);
    await click(button("Cancel"));
    expect(copy).toHaveBeenCalledTimes(1);
  } finally {
    copy.mockRestore();
  }
});

function SelectOrganization() {
  const { setActiveOrganization } = useCloudSession();
  return <button onClick={() => setActiveOrganization({ id: "private-id", name: "private-team", role: "member", slug: "private-org" })}>Choose team</button>;
}

const row: CloudProviderRow = {
  key: "private-row", name: "private-provider", detail: "private-detail", cloudProviderId: "ipr_private-connection",
  status: "error", imported: null, provider: {
    id: "private-id", name: "private-provider", providerId: "openai", source: "custom", hasApiKey: true,
    providerConfig: { url: "https://private-service.invalid", apiKey: "private-key" }, models: [], createdAt: null, updatedAt: null,
  },
};

test("cloud provider menus preserve keyboard navigation, access eligibility and retry targeting", async () => {
  const refresh = mock(() => {});
  const retry = mock(() => {});
  const manage = mock(() => {});
  const gateway = mock(() => {});
  const connections = mock(() => {});
  const render = (eligible: boolean, busy: boolean) => show(
    <CloudSessionProvider>
      <SelectOrganization />
      <CloudProvidersSection rows={[row]} actionId={busy ? row.cloudProviderId : null} actionError="private-error"
        busy={busy} audience onRetry={retry} onRefresh={refresh} onManageProvider={manage} onManageGateway={gateway}
        onOpenDen={eligible ? () => {} : undefined} onOpenModelConnections={connections} openWorkModelsToggle={{ managed: true }} />
    </CloudSessionProvider>,
  );
  await render(false, true);
  expect(button("Retry").disabled).toBe(true);
  await click(button("Retry"));
  expect(retry).not.toHaveBeenCalled();
  expect(document.querySelector('[aria-label="Manage private-provider"]')).toBeNull();
  const menu = get('button[aria-label="Manage organization providers"]');
  const items = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
  menu.focus();
  await key(menu, "ArrowDown");
  expect(menu.getAttribute("aria-expanded")).toBe("true");
  const [sync, mine] = items();
  expect(items().map(item => item.textContent)).toEqual(["Sync now", "My model connections"]);
  const { seen, after, assertPrivate } = observe();
  const report = await apply({ settings: { providers: { cloud: {
    connections: { label: "My providers", after }, gateway: { label: "Gateway settings", after }, access: { label: "Team access", after },
    status: { after }, retry: { after }, sync: { after }, toggle: { after }, error: { after },
  } } } });
  expect(items()[1]).toBe(mine);
  expect(mine.textContent).toBe("My providers");
  expect(sync.getAttribute("aria-disabled")).toBe("true");
  expect(host.count("settings.providers.cloud.toggle")).toBe(0);
  await click(sync);
  expect(refresh).not.toHaveBeenCalled();
  await click(mine);
  expect(connections).toHaveBeenCalledTimes(1);
  await render(true, false);
  await click(button("Choose team"));
  await click(button("Retry"));
  expect(retry).toHaveBeenCalledWith("ipr_private-connection");
  await key(menu, "ArrowDown");
  expect(items().map(item => item.textContent)).toEqual(["Sync now", "My providers", "Gateway settings"]);
  expect(items()[0].getAttribute("aria-disabled")).not.toBe("true");
  await click(items()[0]);
  expect(refresh).toHaveBeenCalledTimes(1);
  const rowMenu = get('button[aria-label="Manage private-provider"]');
  await key(rowMenu, "ArrowDown");
  expect(items().map(item => item.textContent)).toEqual(["Team access"]);
  const access = items()[0];
  await apply({});
  expect(items()[0]).toBe(access);
  expect(access.textContent).toBe("Manage models and access");
  await click(access);
  expect(manage).toHaveBeenCalledWith(row.cloudProviderId);
  expect(gateway).not.toHaveBeenCalled();
  expect(seen).toContainEqual({ status: "error", audience: true });
  expect(seen).toContainEqual({ menu: true, busy: true, disabled: true });
  assertPrivate(report);
});

test("standard organization rows retain managed status, blocked key actions and scope-specific sync", async () => {
  const refresh = mock(() => {});
  const toggle = mock(() => {});
  const open = mock(() => {});
  const provider = row.provider;
  if (!provider) throw new Error("Expected cloud provider");
  const render = (managed: boolean, busy: boolean) => show(<CloudSessionProvider>
    <SelectOrganization />
    <CloudProvidersSection rows={[
      { ...row, status: "credential_rejected" },
      { ...row, key: "openwork", cloudProviderId: "openwork", provider: { ...provider, source: "openwork" }, status: "connected" },
    ]} actionError={null} busy={busy} actionId={null} onRefresh={refresh} onRetry={() => {}} onOpenDen={open}
      openWorkModelsToggle={managed ? { managed: true } : { busy, turnedOff: true, onToggle: toggle }} />
  </CloudSessionProvider>);
  await render(true, false);
  const { after, seen, assertPrivate } = observe();
  const report = await apply({ settings: { providers: { cloud: {
    rejected: { after }, managed: { after }, toggle: { after }, status: { after }, summary: { after },
    sync: { after }, open: { label: "Provider dashboard" },
  } } } });
  expect(host.count("settings.providers.cloud.toggle")).toBe(0);
  expect(container.textContent).toContain("Contact your admin");
  expect(button("Sync now").disabled).toBe(true);
  await click(button("Provider dashboard"));
  expect(open).toHaveBeenCalledTimes(1);
  await click(button("Choose team"));
  await render(false, true);
  expect(button("Turn on").disabled).toBe(true);
  await click(button("Turn on"));
  expect(toggle).not.toHaveBeenCalled();
  await render(false, false);
  await click(button("Turn on"));
  expect(toggle).toHaveBeenCalledWith(true);
  await click(button("Sync now"));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(seen).toContainEqual({ audience: false, status: "credential_rejected" });
  expect(seen).toContainEqual({ audience: false, status: "off" });
  expect(seen).toContainEqual({ verified: false, providerCount: 2, credentialCount: 0 });
  assertPrivate(report);
  await apply({});
  expect(button("Manage in AI Gateway")).toBeDefined();
});

test("the empty provider state offers Add only when the host supplies that role", async () => {
  const add = mock(() => {});
  const { after, seen, assertPrivate } = observe();
  await show(<OrganizationShareEmpty state={{ kind: "locked", managerName: "private-manager" }} organizationName="private-team" onOpenDen={add} />);
  const report = await apply({ settings: { providers: { cloud: {
    empty: { after, add: { label: "Configure provider" } },
  } } } });
  expect(container.textContent).toContain("private-manager");
  expect(container.querySelector("button")).toBeNull();
  expect(seen).toContainEqual({ audience: false, state: "locked" });
  await show(<OrganizationShareEmpty state={{ kind: "add" }} organizationName="private-team" />);
  expect(container.querySelector("button")).toBeNull();
  await show(<OrganizationShareEmpty state={{ kind: "add" }} organizationName="private-team" onOpenDen={add} />);
  await click(button("Configure provider"));
  expect(add).toHaveBeenCalledTimes(1);
  assertPrivate(report);
});

test("untyped renderer and action overrides cannot replace policy or exercise protected controls", () => {
  for (const part of ["disconnect", "share", "recover", "replace", "enable"]) {
    const invalid = { settings: { providers: { device: { [part]: { action: () => {} } } } } };
    expect(plan(invalid).report.features.some(feature => feature.error)).toBe(true);
  }
  for (const part of ["access", "toggle", "retry", "status", "rejected", "sync"]) {
    const invalid = { settings: { providers: { cloud: { [part]: { render: () => null } } } } };
    expect(plan(invalid).report.features.some(feature => feature.error)).toBe(true);
  }
  for (const part of ["send", "copy", "message", "status", "name"]) {
    const invalid = { library: { accessRequest: { [part]: { visible: false } } } };
    expect(plan(invalid).report.features.some(feature => feature.error)).toBe(true);
  }
});
