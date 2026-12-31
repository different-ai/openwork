/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { credentialHealthKey, useProviderCredentialHealth, type ProviderCredentialHealth } from "../src/react-app/domains/connections/provider-auth/credential-health";
import { AiSettingsView, type AiSettingsViewProps } from "../src/react-app/domains/settings/pages/ai-view";
import { LocalProviderStatus } from "../src/react-app/domains/settings/pages/provider-rows";
import { resolveCloudProviderRowStatus, type CloudProviderRowStateInput } from "../src/react-app/domains/settings/pages/cloud-providers-view";

const available: CloudProviderRowStateInput = {
  imported: true,
  outOfSync: false,
  allowed: true,
  importsUnavailable: false,
  needsCredential: false,
  needsServer: false,
  syncError: null,
};

test("local credential status is opt-in and unverified is neutral", () => {
  expect(renderToStaticMarkup(<LocalProviderStatus />)).toContain("Ready to use");
  const unchecked = renderToStaticMarkup(<LocalProviderStatus credentialHealth="unverified" />);
  expect(unchecked).toContain("Not checked yet");
  expect(unchecked).toContain("text-muted-foreground");
  expect(unchecked).not.toContain("Ready to use");
  expect(renderToStaticMarkup(<LocalProviderStatus credentialHealth="verified" />)).toContain("Ready to use");
  const rejected = renderToStaticMarkup(<LocalProviderStatus credentialHealth="rejected" />);
  expect(rejected).toContain("Key not accepted");
  expect(rejected).toContain("text-amber-11");
});

test("engine availability and policy stay above credential health", () => {
  const healthStates: ProviderCredentialHealth[] = ["unverified", "verified", "rejected"];
  for (const credentialHealth of healthStates) {
    const locked = renderToStaticMarkup(<LocalProviderStatus state="managed_by_organization" credentialHealth={credentialHealth} />);
    expect(locked).toContain("Your organization manages AI providers");
    expect(locked).not.toContain("Key not accepted");
    const unavailable = renderToStaticMarkup(<LocalProviderStatus state="not_on_engine" credentialHealth={credentialHealth} />);
    expect(unavailable).toContain("Not available on the new engine yet");
    expect(unavailable).not.toContain("Ready to use");
  }
});

test("organization credential evidence changes status only when supplied", () => {
  expect(resolveCloudProviderRowStatus(available)).toBe("connected");
  expect(resolveCloudProviderRowStatus({ ...available, credentialHealth: "unverified" })).toBe("credential_unverified");
  expect(resolveCloudProviderRowStatus({ ...available, credentialHealth: "verified" })).toBe("connected");
  expect(resolveCloudProviderRowStatus({ ...available, credentialHealth: "rejected" })).toBe("credential_rejected");
});

test("organization access, unavailable engine and pending sync keep their priority", () => {
  const rejected = { ...available, credentialHealth: "rejected" } satisfies CloudProviderRowStateInput;
  expect(resolveCloudProviderRowStatus({ ...rejected, allowed: false })).toBe("blocked");
  expect(resolveCloudProviderRowStatus({ ...rejected, importsUnavailable: true })).toBe("unavailable");
  expect(resolveCloudProviderRowStatus({ ...rejected, needsServer: true })).toBe("needs_server");
  expect(resolveCloudProviderRowStatus({ ...rejected, skippedByServer: true })).toBe("needs_credential");
  expect(resolveCloudProviderRowStatus({ ...rejected, reloadPending: true })).toBe("syncing");
  expect(resolveCloudProviderRowStatus({ ...rejected, imported: false })).toBe("syncing");
});

const localView: AiSettingsViewProps = {
  busy: false,
  runtimeWorkspaceId: "workspace-test",
  providerAuthBusy: false,
  providerStatusLabel: "",
  providerStatusStyle: "",
  providerSummary: "",
  providerLoadState: { status: "ready", error: null },
  onRetryProviders: () => {},
  connectedProviders: [{ id: "provider-test", name: "Test provider", source: "api" }],
  disconnectingProviderId: null,
  providerConnectError: null,
  providerDisconnectStatus: null,
  providerDisconnectError: null,
  onOpenProviderAuth: () => {},
  onReplaceProviderKey: () => {},
  onDisconnectProvider: () => {},
  canDisconnectProvider: () => true,
  canAddProviders: true,
  autoSwitchedOff: true,
};

test("audience settings show personal sources without built-in models, unverified claims or inline disconnect", () => {
  const markup = renderToStaticMarkup(<AiSettingsView {...localView} audience autoSwitchedOff={false}
    connectedProviders={[...localView.connectedProviders, { id: "openwork", name: "OpenWork Models" }, { id: "openwork-free", name: "Auto" }]} />);
  expect(markup).toContain("Add provider");
  expect(markup).toContain("Just for me");
  expect(markup).toContain("API key saved on this device");
  expect(markup).toContain("Manage Test provider");
  expect(markup).not.toMatch(/OpenWork Models|Not checked yet|Ready to use|Disconnect/);
});

test("local rejected key recovery is scoped to this runtime workspace", () => {
  const initialState = useProviderCredentialHealth.getInitialState();
  const key = credentialHealthKey("workspace-test", "provider-test");
  const previous = initialState.entries[key];
  // Server rendering reads Zustand's initial snapshot, not its current snapshot.
  initialState.entries[key] = { status: "rejected", revision: 0, observedAt: 0 };
  try {
    const rejected = renderToStaticMarkup(<AiSettingsView {...localView} />);
    expect(rejected).toContain("Key not accepted");
    expect(rejected).toContain("Replace key");
    const otherWorkspace = renderToStaticMarkup(<AiSettingsView {...localView} runtimeWorkspaceId="other-workspace" />);
    expect(otherWorkspace).toContain("Not checked yet");
    expect(otherWorkspace).not.toContain("Replace key");
    const environment = renderToStaticMarkup(<AiSettingsView {...localView} connectedProviders={[{ id: "provider-test", name: "Test provider", source: "env" }]} canDisconnectProvider={() => false} />);
    expect(environment).toContain("Update the environment credential");
    expect(environment).not.toContain("Replace key");
  } finally {
    if (previous) initialState.entries[key] = previous;
    else delete initialState.entries[key];
  }
});

test("organization rejection directs the member to an admin rather than a personal key editor", () => {
  const initialState = useProviderCredentialHealth.getInitialState();
  const key = credentialHealthKey("workspace-test", "ipr_fixture");
  const previous = initialState.entries[key];
  initialState.entries[key] = { status: "rejected", revision: 0, observedAt: 0 };
  try {
    const markup = renderToStaticMarkup(<AiSettingsView {...localView}
      signedIn organizationName="Acme"
      connectedProviders={[{ id: "ipr_fixture", name: "Team provider" }]}
      gatewayProviderIds={new Set(["ipr_fixture"])}
    />);
    expect(markup).toContain("Key not accepted");
    expect(markup).toContain("Contact your admin");
    expect(markup).not.toContain("Replace key");
    expect(markup).not.toContain("Ready to use");
  } finally {
    if (previous) initialState.entries[key] = previous;
    else delete initialState.entries[key];
  }
});

test("personal rows use the active sign-in instead of guessing from the provider", () => {
  const render = (method: "oauth" | "key", needsAuth = false) => renderToStaticMarkup(
    <AiSettingsView {...localView} audience connectedProviders={[{ id: "openai", name: "OpenAI", source: "custom",
      accounts: [{ id: "cred_login", label: "Personal", method, needsAuth }] }]} />,
  );
  expect(render("oauth")).toContain("ChatGPT");
  expect(render("key")).toContain("API key saved");
  expect(render("oauth", true)).toContain("Sign in again");
  expect(render("oauth", true)).not.toContain("Replace key");
});

test("the account picker keeps only connection metadata in engine order", async () => {
  const { providerAccounts, disconnectError } = await import("@/react-app/infra/provider-accounts");
  const accounts = providerAccounts([{ id: "openai", connections: [
    { type: "credential", id: "login", method: "oauth", label: "Personal", status: { status: "needs_auth" }, token: "private" },
    { type: "credential", id: "key", method: "key", label: "Work", key: "private" },
    { type: "env", name: "OPENAI_API_KEY" },
  ] }]);
  expect(accounts.get("openai")).toEqual({ accounts: [
    { id: "login", method: "oauth", label: "Personal", needsAuth: true },
    { id: "key", method: "key", label: "Work", needsAuth: false },
  ], environment: "OPENAI_API_KEY" });
  expect(disconnectError(403)).toContain("workspace owner");
  expect(disconnectError(503)).toContain("reach");
});

test("a native sign-in takes precedence over a skipped legacy sign-in, never over policy", () => {
  const render = (state: "not_on_engine" | "managed_by_organization") => renderToStaticMarkup(
    <AiSettingsView {...localView} audience localProviderStates={new Map([["openai", state]])}
      connectedProviders={[{ id: "openai", name: "OpenAI", accounts: [
        { id: "active", label: "Personal", method: "oauth", needsAuth: false },
        { id: "other", label: "Work", method: "key", needsAuth: false },
      ] }]} />,
  );
  expect(render("not_on_engine")).toContain("Personal · ChatGPT · 2 accounts");
  expect(render("managed_by_organization")).not.toContain("Personal · ChatGPT");
});

test("a personal key is saved without a working claim until the connection has replied", () => {
  const initial = useProviderCredentialHealth.getInitialState();
  const key = credentialHealthKey("workspace-test", "provider-test");
  const previous = initial.entries[key];
  const render = () => renderToStaticMarkup(<AiSettingsView {...localView} audience testProvider={async () => ({ outcome: "working" })} />);
  try {
    delete initial.entries[key];
    expect(render()).toContain("Saved, not tested");
    initial.entries[key] = { status: "verified", revision: 1, observedAt: 2 };
    expect(render()).toContain("Working");
    initial.entries[key] = { status: "rejected", revision: 1, observedAt: 3 };
    expect(render()).toContain("Key not accepted");
  } finally {
    if (previous) initial.entries[key] = previous;
    else delete initial.entries[key];
  }
});
