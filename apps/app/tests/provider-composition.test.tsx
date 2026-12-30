import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { compose, createPartHost, PublicParts, type ClientApp, type Decisions, type PartProps, type UI } from "@openwork/ui/modules";
import { AiSettingsView, GatewayConnectRow, type AiSettingsViewProps } from "../src/react-app/domains/settings/pages/ai-view";
import { CloudSessionProvider } from "../src/react-app/domains/settings/cloud/cloud-session-provider";
import { CloudProvidersSection } from "../src/react-app/domains/settings/cloud/sections";
import type { GatewayConnectProvider } from "../src/react-app/domains/connections/provider-auth/cloud-provider-config";

type ProviderParts = NonNullable<NonNullable<UI["settings"]>["providers"]>;
type Usage = PartProps<"settings.providers.row.usage">;

const gateway: GatewayConnectProvider = {
  providerId: "ipr_gateway", sourceProviderId: "openai", cloudProviderId: "ipr_gateway", credentialSetId: "gcs_member",
  name: "Same name", authUrl: "https://example.invalid/auth",
  models: [{ id: "gwm_model", config: { id: "gwm_model" }, name: "Example model", upstreamModelId: "model",
    modelGroupId: "group", modelGroupName: "Group", credentialSetId: "gcs_member", credentialSetName: "Member" }],
};

function plan(providers: ProviderParts, decisions?: Partial<Decisions>) {
  const app: ClientApp = {
    id: "test", version: "1", name: "Test",
    sources: [{ id: "source", name: "Source", version: "1", digest: "test", files: [], permissions: [],
      entry: "client.tsx", features: {}, exports: { settings: { providers } } }],
  };
  const result = compose(app, { app, workspaceId: "test", recording: false }, decisions);
  expect(result.report.features.every(feature => !feature.error)).toBe(true);
  return result;
}

function render(children: ReactNode, providers: ProviderParts) {
  const { parts } = plan(providers);
  return renderToStaticMarkup(<PublicParts environment={{ host: createPartHost(parts) }} plan={parts}>{children}</PublicParts>);
}

const settings: AiSettingsViewProps = {
  busy: false, providerAuthBusy: false, providerStatusLabel: "", providerStatusStyle: "", providerSummary: "",
  providerLoadState: { status: "ready", error: null }, onRetryProviders: () => {},
  connectedProviders: [
    { id: "openai", name: "Same name", accounts: [{ id: "active", label: "Account", method: "oauth", needsAuth: false }] },
    { id: "openwork-free", name: "Auto" },
  ],
  disconnectingProviderId: null, providerConnectError: null, providerDisconnectStatus: null, providerDisconnectError: null,
  onOpenProviderAuth: () => {}, onDisconnectProvider: () => {}, canDisconnectProvider: () => true,
  canAddProviders: false, onSetAutoEnabled: () => {}, gatewayConnectProviders: [gateway],
};

test.each(["standard", "audience"])("provider identities come from each caller in the %s layout", layout => {
  const audience = layout === "audience";
  const seen: Usage[] = [];
  const view = <AiSettingsView {...settings} audience={audience} />;
  const native = renderToStaticMarkup(view);
  const html = render(view, {
    row: { usage: { after: [{ id: "observe", render(props) { seen.push(props); return null; } }] } },
  });
  expect(html).toBe(native);
  expect(seen).toEqual([
    { providerId: "openwork-free", scope: "device", connectionId: null, modelCount: null, synthetic: true },
    { providerId: "openai", scope: "device", connectionId: "active", modelCount: null, synthetic: false },
    { providerId: "openai", scope: "organization", connectionId: "ipr_gateway:gcs_member", modelCount: 1, synthetic: false },
  ]);
  expect(html).not.toContain("https://example.invalid/auth");
  expect(html).toContain("Provider connections are managed");
  if (audience) expect(html).toContain("Manage Same name");
  else expect(html).toContain("Not checked yet");
});

test.each(["standard", "audience"])("organization rows preserve policy status with additions in the %s layout", layout => {
  const audience = layout === "audience";
  const seen: Usage[] = [];
  const html = render(<CloudSessionProvider>
    <CloudProvidersSection audience={audience} rows={[{
      key: "live", cloudProviderId: "ipr_org", sourceProviderId: "openai", name: "Team provider",
      imported: null, provider: null, detail: "AI Gateway", status: "credential_rejected", modelCount: 2,
    }]} busy={false} actionId={null} actionError={null} onRefresh={() => {}} onRetry={() => {}} onOpenDen={() => {}} />
  </CloudSessionProvider>, {
    row: { usage: { after: [{ id: "observe", render(props) { seen.push(props); return <b>Extra</b>; } }] } },
  });
  expect(seen).toEqual([{ providerId: "openai", scope: "organization", connectionId: "ipr_org", modelCount: 2, synthetic: false }]);
  expect(html).toContain("Key not accepted");
  expect(html).toContain("<b>Extra</b>");
  expect(html).toContain(audience ? "Manage Team provider" : "Contact your admin");
});

test("the tile size can change on its own without changing the provider or its controls", () => {
  const row = <GatewayConnectRow provider={gateway} busy={false} onConnect={() => {}} />;
  const native = renderToStaticMarkup(row);
  const compact = render(row, { row: { tile: { compact: true } } });
  expect(native).toContain('width="20"');
  expect(compact).toContain('width="18"');
  expect(compact).toContain("Needs your sign-in");
  expect(compact).toContain("Sign in to Same name");
  expect(compact).toContain("1 model");
});

test("organization policy suppresses a saved personal connection on the device row", () => {
  const eligible: ProviderParts = { row: { usage: { after: [{
    id: "personal", render: ({ connectionId, scope }) => scope === "device" && connectionId ? <b>Personal</b> : null,
  }] } } };
  expect(render(<AiSettingsView {...settings} />, eligible)).toContain("<b>Personal</b>");
  const managed = render(<AiSettingsView {...settings} localProviderStates={new Map([["openai", "managed_by_organization"]])} />, eligible);
  expect(managed).not.toContain("<b>Personal</b>");
  expect(managed).toContain("Your organization manages AI providers");
});

test("a row renderer can keep independently composed children and resolve a new label", () => {
  const html = render(<GatewayConnectRow provider={gateway} busy onCancel={() => {}} />, {
    row: {
      label: "Reviewed",
      render: ({ label, slots }) => <article>{slots.tile}{label}{slots.status}{slots.usage}{slots.meta}{slots.aside}{slots.actions}</article>,
      tile: { render: () => <i>Custom tile</i> },
      usage: { after: [{ id: "count", render: ({ modelCount }) => <b>{modelCount} available</b> }] },
    },
  });
  expect(html).toContain("<article><i>Custom tile</i>Reviewed");
  expect(html).toContain("Needs your sign-in");
  expect(html).toContain("1 available");
  expect(html).toContain("Example model");
  expect(html).toContain("1 model");
  expect(html).toContain("Stop waiting");
  expect(html).toContain("Waiting for sign-in");
});

test("usage is visible beside status and can be removed without remounting the sign-in button", async () => {
  const ownedDom = !GlobalRegistrator.isRegistered;
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const connect = mock(() => {});
  const host = createPartHost();
  const change: ProviderParts = { row: { label: "Renamed", usage: { after: [{ id: "badge", render: () => <b>Badge</b> }] } } };
  try {
    await act(async () => root.render(<PublicParts environment={{ host }}>
      <GatewayConnectRow provider={gateway} busy={false} onConnect={connect} />
    </PublicParts>));
    const native = container.innerHTML;
    const button = container.querySelector("button");
    if (!button) throw new Error("Missing sign-in button");
    const { parts, report } = plan(change);
    await act(async () => host.commit(parts));
    const badge = container.querySelector("b");
    if (!badge) throw new Error("Missing usage addition");
    expect(badge.previousElementSibling?.textContent).toBe("Needs your sign-in");
    expect(badge.closest(".hidden")).toBeNull();
    expect(container.querySelector(".hidden")?.textContent).toBe("1 model");
    const item = report.items.find(item => item.target === "settings.providers.row.usage");
    if (!item) throw new Error("Missing usage decision");
    await act(async () => host.commit(plan(change, { disabled: [item.id] }).parts));
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain("Renamed");
    expect(container.querySelector("button")).toBe(button);
    await act(async () => button.click());
    expect(connect).toHaveBeenCalledWith(gateway);
    await act(async () => host.commit(new Map()));
    expect(container.innerHTML).toBe(native);
  } finally {
    await act(async () => root.unmount());
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
    if (ownedDom) await GlobalRegistrator.unregister();
  }
});
