import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { UI } from "@openwork/ui/modules";
import type { OpenworkServerClient } from "../src/app/lib/openwork-server";

const ownDom = !GlobalRegistrator.isRegistered;
if (ownDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { EnvironmentView, EnvironmentEditorFields } = await import("../src/react-app/domains/settings/pages/environment-view");
const { PrivateValueAsk, PrivateValueSecretRow, PrivateValueActivityRow } = await import("../src/react-app/domains/settings/pages/private-values-settings");
const { AuthorizedFoldersPanel } = await import("../src/react-app/domains/settings/panels/authorized-folders-panel");

let container: HTMLDivElement;
let root: Root;
let queries: InstanceType<typeof QueryClient>;
beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  queries.clear();
  container.remove();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownDom) await GlobalRegistrator.unregister();
});

function plan(settings: UI["settings"] = {}) {
  const app = { id: "test", name: "Test", version: "1" };
  return compose({ ...app, sources: [{
    id: "reviewed", name: "Reviewed", version: "1", digest: "test", files: [], entry: "client.tsx", permissions: [],
    features: { notes: { ui: { settings } } },
  }] }, { app, workspaceId: "workspace", recording: false });
}

async function mount(children: ReactNode) {
  let holds = 0;
  const host = createPartHost(undefined, undefined, () => {
    holds++;
    return () => { holds--; };
  });
  const environment = { host };
  const platform = createDefaultPlatform();
  platform.capabilities.nativeFilePicker = true;
  const draw = (view: ReactNode) => act(async () => root.render(
    <PublicParts environment={environment}>
      <QueryClientProvider client={queries}><PlatformProvider value={platform}>{view}</PlatformProvider></QueryClientProvider>
    </PublicParts>,
  ));
  await draw(children);
  return {
    host, draw, holds: () => holds,
    async apply(settings?: UI["settings"]) {
      const { parts, report } = plan(settings);
      expect(report.features[0]?.error).toBeUndefined();
      await act(async () => host.commit(parts));
      return report;
    },
  };
}

async function until(ready: () => boolean) {
  for (let i = 0; i < 80 && !ready(); i++) await act(async () => { await Bun.sleep(5); });
  expect(ready()).toBe(true);
}

function button(name: string, parent: ParentNode = document) {
  const match = [...parent.querySelectorAll("button")].find(item =>
    item.getAttribute("aria-label") === name || item.textContent.trim() === name);
  if (!match) throw new Error("Missing button " + name);
  return match;
}

function observations() {
  const inputs: object[] = [];
  const probe = { after: [{ id: "observe", render: (props: object) => { inputs.push(props); return null; } }] };
  return { inputs, probe };
}

function variableClient() {
  const item = { key: "HIDDEN_KEY", hasValue: true, updatedAt: 1000 };
  const runtimeKey = "hidden-runtime";
  return {
    ...createOpenworkServerClient({ baseUrl: "https://example.invalid" }),
    listUserEnv: async () => ({ items: [item] }),
    getUserEnvStatus: async () => ({ runtimeKey, pendingChanges: true }),
    getUserEnv: mock(async (key: string) => ({ item: { ...item, key, value: "hidden-value" } })),
    deleteUserEnv: mock(async () => ({ ok: true as const })),
    upsertUserEnv: mock(async () => ({ ok: true as const, count: 1 })),
    setUserEnvPendingChanges: async (pendingChanges: boolean) => ({ runtimeKey, pendingChanges }),
  } satisfies OpenworkServerClient;
}

test("live environment edits leave reveal, deletion confirmation and restart blocking with the host", async () => {
  const client = variableClient();
  const restart = mock(async () => {});
  const { apply, host } = await mount(<EnvironmentView client={client} runtimeKey="hidden-runtime"
    onApplyChanges={restart} applyBlocked applyBlockedReason="hidden-blocked-reason" />);
  await until(() => Boolean(container.querySelector("tbody tr") && container.querySelector('[role="alert"]')));
  const reveal = button("Reveal");
  const { inputs, probe } = observations();
  const report = await apply({ environment: {
    ...probe, heading: { label: "Local credentials" },
    pending: { ...probe, apply: probe },
    table: { ...probe, keyHeading: { label: "Name" }, confirmRemoval: probe,
      row: { name: probe, reveal: probe, value: probe, updated: probe, edit: { icon: () => <i /> }, remove: probe } },
  } });
  expect(container.querySelector("h3")?.textContent).toBe("Local credentials");
  expect(container.querySelector("th")?.textContent).toBe("Name");
  expect(container.textContent).toContain("Secrets stay on this device");
  expect(button("Edit").querySelector("i")).toBeTruthy();
  expect(button("Apply changes").disabled).toBe(true);
  expect(button("Apply changes").title).toBe("hidden-blocked-reason");
  expect(container.textContent).toContain("••••••••");
  expect(client.getUserEnv).not.toHaveBeenCalled();
  await act(async () => reveal.click());
  await until(() => container.querySelector("code")?.textContent === "hidden-value");
  expect(client.getUserEnv).toHaveBeenCalledWith("HIDDEN_KEY");
  expect(button("Hide")).toBe(reveal);
  await act(async () => button("Delete", container).click());
  await until(() => Boolean(document.querySelector('[role="alertdialog"]')));
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Delete HIDDEN_KEY?");
  expect(host.count("settings.environment.table.confirmRemoval")).toBe(1);
  expect(inputs.length).toBeGreaterThan(8);
  for (const props of inputs) expect(Object.values(props).every(value => typeof value === "boolean")).toBe(true);
  expect(JSON.stringify([report, host.samples("settings.environment.table.row.value", 5)])).not.toMatch(/hidden/i);
  await apply();
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Delete HIDDEN_KEY?");
  await act(async () => button("Cancel").click());
  expect(button("Hide")).toBe(reveal);
  expect(container.querySelector("h3")?.textContent).toBe("Environment variables");
  expect(container.querySelector("th")?.textContent).toBe("Key");
  expect(button("Edit").querySelector("i")).toBeNull();
  await act(async () => reveal.click());
  expect(container.textContent).not.toContain("hidden-value");
  expect(client.deleteUserEnv).not.toHaveBeenCalled();
  expect(client.upsertUserEnv).not.toHaveBeenCalled();
  expect(restart).not.toHaveBeenCalled();
});

test("field labels change in place and restore without leaking validation, placeholders or a focused draft", async () => {
  const { apply } = await mount(<EnvironmentEditorFields editor={{ mode: "edit", key: "HIDDEN_KEY", value: "hidden-value" }}
    error={new Error("hidden-error")} keyPlaceholder="hidden-key-hint" valuePlaceholder="hidden-value-hint" onChange={() => {}} />);
  const textarea = container.querySelector("textarea");
  const key = container.querySelector("input");
  if (!textarea || !key) throw new Error("Missing editor");
  const native = container.innerHTML;
  textarea.focus();
  textarea.setSelectionRange(1, 5);
  const { inputs, probe } = observations();
  await apply({ environment: { editor: { ...probe, keyField: { ...probe, label: "Name" }, keyHint: probe,
    valueField: { ...probe, label: "Credential" }, validation: probe } } });
  expect(inputs).toEqual([{ label: "Name", disabled: true }, {}, { label: "Credential", disabled: false }, {}, { mode: "edit" }]);
  expect(key.disabled).toBe(true);
  expect(textarea.getAttribute("aria-invalid")).toBe("true");
  expect(container.textContent).toContain("hidden-error");
  expect([...container.querySelectorAll("label")].map(label => [label.htmlFor, label.textContent])).toEqual([
    [key.id, "Name"], [textarea.id, "Credential"],
  ]);
  expect(document.activeElement).toBe(textarea);
  await apply();
  expect(container.innerHTML).toBe(native);
  expect(document.activeElement).toBe(textarea);
  expect([textarea.value, textarea.selectionStart, textarea.selectionEnd]).toEqual(["hidden-value", 1, 5]);
});

test("a live add dialog holds layout changes and leaves the invalid draft editable after restore", async () => {
  const client = variableClient();
  const { apply, holds } = await mount(<EnvironmentView client={client} />);
  await until(() => Boolean(container.querySelector("tbody tr")));
  const { probe, inputs } = observations();
  await apply({ environment: { add: { label: "New variable", icon: () => <i /> }, editor: { validation: probe, save: probe } } });
  expect(button("New variable").querySelector("i")).toBeTruthy();
  await act(async () => button("New variable").click());
  await until(() => Boolean(document.querySelector('[role="dialog"] textarea')));
  const value = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
  if (!value) throw new Error("Missing draft");
  expect(holds()).toBe(1);
  await act(async () => {
    value.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(value, "hidden-draft");
    value.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Save").click());
  await until(() => Boolean(document.body.textContent?.includes("Name is required.")));
  expect(client.upsertUserEnv).not.toHaveBeenCalled();
  expect(inputs).toContainEqual({});
  expect(JSON.stringify(inputs)).not.toContain("hidden-draft");
  await apply();
  expect(document.querySelector("textarea")).toBe(value);
  expect(value.value).toBe("hidden-draft");
  expect(holds()).toBe(1);
  await act(async () => button("Cancel").click());
  await until(() => holds() === 0);
  expect(button("Add variable").querySelector("i")).toBeNull();
});

test("private value additions keep policy, attribution, grant identifiers and commands native", async () => {
  const choose = mock(() => {});
  const remove = mock((_kind: string, _id: string) => {});
  const { apply } = await mount(<>
    <PrivateValueAsk busy={false} onChoose={choose} ask={{ dial: "remember", max: "per_chat", lockedReason: "Hidden policy reason" }} />
    <ul>
      <PrivateValueSecretRow changing={null} remove={remove}
        secret={{ id: "hidden-id", name: "HIDDEN_KEY", source: "hidden-source", askAnyway: true, uses: [
          { id: "hidden-org", kind: "organization", place: "hidden-site", by: "hidden-org", removable: false, blocked: false },
          { id: "hidden-grant", kind: "always", place: "hidden-site", by: "hidden-person", removable: true, blocked: true },
        ] }} />
      <PrivateValueActivityRow entry={{ id: "hidden-event", sessionId: "hidden-session", at: 1000,
        secret: "HIDDEN_KEY", place: "hidden-site", by: "hidden-person", result: "used", automatic: true }} />
    </ul>
  </>);
  const { probe, inputs } = observations();
  const native = container.innerHTML;
  const report = await apply({ environment: { privateValues: {
    ask: { ...probe, policy: probe }, secret: { ...probe, use: probe, remove: probe, stopAsking: probe },
    activity: { ...probe, before: [{ id: "note", render: () => <small>Check recent activity</small> }] },
  } } });
  expect(container.textContent).toContain("Check recent activity");
  expect(container.textContent).toContain("Hidden policy reason");
  expect(container.textContent).toContain("hidden-person allowed this");
  expect(container.textContent).toContain("Not in force: blocked by your organization");
  expect(container.querySelector('[data-kind="organization"] button')).toBeNull();
  const locked = button("Ask once, then remember");
  expect(locked.hasAttribute("data-disabled")).toBe(true);
  await act(async () => locked.click());
  expect(choose).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(inputs.length).toBeGreaterThanOrEqual(8);
  for (const props of inputs) expect([{}, { disabled: false }]).toContainEqual(props);
  expect(JSON.stringify(report)).not.toMatch(/hidden/i);
  const stop = button("Stop allowing HIDDEN_KEY for hidden-site");
  await apply();
  expect(container.innerHTML).toBe(native);
  expect(button("Stop allowing HIDDEN_KEY for hidden-site")).toBe(stop);
  await act(async () => stop.click());
  expect(remove.mock.calls).toEqual([["grant", "hidden-grant"]]);
});

test("same-named folders retain distinct native removals, root protection and read-only controls", async () => {
  const workspaceRoot = "/hidden-root";
  const folders = ["/hidden-a/Shared", "/hidden-b/Shared"];
  const write = mock(async (_workspace: string, folders: string[]) => ({ folders, hiddenCount: 1, updatedAt: 1000 }));
  const client = {
    ...createOpenworkServerClient({ baseUrl: "https://example.invalid" }),
    listAuthorizedFolders: async () => ({ workspaceRoot, folders, hiddenCount: 1 }),
    setAuthorizedFolders: write,
  };
  const off = { read: false, write: false };
  const panel = (writable: boolean) => <AuthorizedFoldersPanel
    workspaceState="connected" openworkServerClient={client} runtimeWorkspaceId="hidden-workspace"
    openworkServerCapabilities={{ skills: { ...off, source: "openwork" }, plugins: off, mcp: off, commands: off, config: { read: true, write: writable } }}
    selectedWorkspaceRoot={workspaceRoot} onRetryDiscovery={() => {}} onConfigUpdated={() => {}} />;
  const { apply, draw, host } = await mount(panel(false));
  await until(() => Boolean(container.querySelector('[data-ready="true"]')));
  const { inputs, probe } = observations();
  const report = await apply({ folders: {
    ...probe, heading: { label: "Available directories" }, description: probe, picker: { ...probe, icon: () => <i /> },
    list: probe, row: { ...probe, icon: () => <i />, remove: probe, rootNotice: probe }, status: probe,
  } });
  expect(container.querySelector("h4")?.textContent).toBe("Available directories");
  expect(container.textContent).toContain("Grant this workspace access to read and edit files");
  expect(container.textContent).toContain("Workspace root");
  expect(container.querySelector("li:first-child button")).toBeNull();
  expect(container.querySelectorAll("li i")).toHaveLength(3);
  const matches = () => [...container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove Shared"]')];
  expect(host.count("settings.folders.row")).toBe(3);
  expect(matches().map(el => el.disabled)).toEqual([true, true]);
  expect(button("Add folder").disabled).toBe(true);
  await act(async () => matches()[1]?.click());
  expect(write).not.toHaveBeenCalled();
  await draw(panel(true));
  expect(matches().map(el => el.disabled)).toEqual([false, false]);
  expect(button("Add folder").disabled).toBe(false);
  for (const props of inputs) {
    expect(Object.keys(props).every(key => ["root", "Icon", "placement", "disabled", "loading", "writable", "saving"].includes(key))).toBe(true);
  }
  expect(JSON.stringify([inputs, report, host.samples("settings.folders.row", 5)])).not.toMatch(/hidden|Shared/i);
  await act(async () => matches()[1]?.click());
  expect(write.mock.calls).toEqual([["hidden-workspace", [folders[0]]]]);
  expect(container.textContent).toContain(folders[0]);
  expect(container.textContent).not.toContain(folders[1]);
  const remaining = matches()[0];
  await apply();
  expect(container.querySelector("h4")?.textContent).toBe("Authorized folders");
  expect(container.querySelectorAll("li i")).toHaveLength(0);
  expect(matches()[0]).toBe(remaining);
  expect(write).toHaveBeenCalledTimes(1);
});

test("an owned empty state cannot create write access and restart still requires the native confirmation", async () => {
  const client = { ...variableClient(), listUserEnv: async () => ({ items: [] }) };
  const restart = mock(async () => {});
  const { apply, draw, host } = await mount(<EnvironmentView client={null} />);
  await apply({ environment: {
    add: { label: "New key" },
    empty: { heading: { render: () => <strong>No keys configured</strong> } },
    pending: { confirm: { after: [{ id: "policy", render: () => <small>Check running work</small> }] } },
  } });
  expect(container.textContent).toContain("No keys configured");
  expect(host.count("settings.environment.add")).toBe(0);
  expect(container.querySelector("button")).toBeNull();
  await draw(<EnvironmentView client={client} onApplyChanges={restart} />);
  await until(() => host.count("settings.environment.add") === 2 && Boolean(container.querySelector('[role="alert"]')));
  expect([...container.querySelectorAll("button")].filter(button => button.textContent === "New key")).toHaveLength(2);
  await act(async () => button("Apply changes", container).click());
  await until(() => Boolean(document.querySelector('[role="alertdialog"]')));
  const dialog = document.querySelector('[role="alertdialog"]');
  if (!dialog) throw new Error("Missing confirmation");
  expect(dialog.textContent).toContain("Running local tasks may stop.");
  expect(dialog.textContent).toContain("Check running work");
  expect(restart).not.toHaveBeenCalled();
  await apply();
  expect(dialog.textContent).not.toContain("Check running work");
  expect(dialog.textContent).toContain("Running local tasks may stop.");
  expect(container.textContent).toContain("No environment variables yet");
  await act(async () => button("Apply changes", dialog).click());
  await until(() => restart.mock.calls.length === 1);
  expect(client.upsertUserEnv).not.toHaveBeenCalled();
});

test("folder retry labels preserve discovery and list recovery without enabling the picker", async () => {
  const discover = mock(() => {});
  let attempts = 0;
  const client = {
    ...createOpenworkServerClient({ baseUrl: "https://example.invalid" }),
    listAuthorizedFolders: async () => {
      if (++attempts === 1) throw new Error("hidden failure");
      return { workspaceRoot: "", folders: [], hiddenCount: 0 };
    },
  };
  const off = { read: false, write: false };
  const panel = (workspaceState: "timed-out" | "connected", read: boolean) => <AuthorizedFoldersPanel
    workspaceState={workspaceState} openworkServerClient={client} runtimeWorkspaceId="hidden-workspace"
    openworkServerCapabilities={{ skills: { ...off, source: "openwork" }, plugins: off, mcp: off, commands: off, config: { read, write: false } }}
    selectedWorkspaceRoot="" onRetryDiscovery={discover} onConfigUpdated={() => {}} />;
  const { apply, draw, host } = await mount(panel("timed-out", false));
  const { inputs, probe } = observations();
  await apply({ folders: { retry: { label: "Check again", ...probe }, access: probe, empty: { heading: { label: "No folders" } } } });
  await act(async () => button("Check again").click());
  expect(discover).toHaveBeenCalledTimes(1);
  await draw(panel("connected", false));
  expect(container.textContent).toContain("config access is unavailable");
  expect(attempts).toBe(0);
  await draw(panel("connected", true));
  await until(() => Boolean(container.textContent?.includes("Couldn't load authorized folders.")));
  expect(button("Add folder").disabled).toBe(true);
  await act(async () => button("Check again").click());
  await until(() => host.count("settings.folders.picker") === 2);
  expect(attempts).toBe(2);
  expect(discover).toHaveBeenCalledTimes(1);
  expect(inputs).toContainEqual({ label: "Check again", scope: "discovery" });
  expect(inputs).toContainEqual({ label: "Check again", scope: "list" });
  expect(container.textContent).toContain("No folders");
  expect([...container.querySelectorAll("button")].every(button => button.disabled)).toBe(true);
  await apply();
  expect(container.textContent).toContain("No external folders authorized");
});

test("the resolver rejects attempts to replace sensitive UI or override a privileged action", () => {
  for (const settings of [
    { environment: { table: { row: { reveal: { action: () => {} } } } } },
    { environment: { table: { row: { value: { render: () => null } } } } },
    { environment: { table: { confirmRemoval: { wrap: () => null } } } },
    { environment: { editor: { save: { action: () => {} } } } },
    { environment: { privateValues: { secret: { remove: { action: () => {} } } } } },
    { folders: { row: { remove: { action: () => {} } } } },
    { folders: { description: { label: "Safe" } } },
    { folders: { picker: { action: () => {} } } },
  ]) {
    const untyped: UI["settings"] = {};
    Object.assign(untyped, settings);
    const result = plan(untyped);
    expect(result.report.features[0]?.error).toBeTruthy();
    expect(result.parts.size).toBe(0);
  }
});
