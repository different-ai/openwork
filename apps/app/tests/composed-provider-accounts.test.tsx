/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import type { Decisions, UI } from "@openwork/ui/modules";
import type { AiSettingsViewProps, ConnectedProvider } from "../src/react-app/domains/settings/pages/ai-view";
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation";

const ownDOM = !GlobalRegistrator.isRegistered;
if (ownDOM) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const { AiSettingsView } = await import("../src/react-app/domains/settings/pages/ai-view");
const { ProviderActions } = await import("../src/react-app/domains/settings/pages/audience-rows");
const { ProviderAccountsDialog } = await import("../src/react-app/domains/settings/pages/provider-accounts-dialog");
const { ProviderAccessError } = await import("../src/react-app/infra/provider-accounts");

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let environment: { host: ReturnType<typeof createPartHost> };
beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  environment = { host: createPartHost() };
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownDOM) await GlobalRegistrator.unregister();
});

type Device = NonNullable<NonNullable<NonNullable<UI["settings"]>["providers"]>["device"]>;
function plan(device: Device, decisions?: Partial<Decisions>) {
  const app = { id: "office", name: "Office", version: "1" };
  return compose({ ...app, sources: [{
    ...app, digest: "test", entry: "client.tsx", files: [], permissions: [], features: {},
    exports: { settings: { providers: { device } } },
  }] }, { app, workspaceId: "test", recording: false }, decisions);
}
async function apply(device: Device, decisions?: Partial<Decisions>) {
  const { parts, report } = plan(device, decisions);
  expect(report.features.every(feature => !feature.error)).toBe(true);
  await act(async () => environment.host.commit(parts));
  return report;
}
const show = (node: ReactNode) => act(async () => root.render(<PublicParts environment={environment}>{node}</PublicParts>));
const click = (node: HTMLElement) => act(async () => node.click());
const key = (node: HTMLElement, key: string) => act(async () => {
  node.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }));
});
function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error("Missing " + selector);
  return node;
}
function button(name: string) {
  const control = [...document.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === name);
  if (!control) throw new Error("Missing button " + name);
  return control;
}
const provider = {
  id: "openai", name: "private-provider", environment: "private-env",
  accounts: [
    { id: "private-a", label: "private-first", method: "key", needsAuth: false },
    { id: "private-b", label: "private-second", method: "oauth", needsAuth: true },
  ],
} satisfies ConnectedProvider;
const settings: AiSettingsViewProps = {
  audience: true, busy: false, providerAuthBusy: false, providerStatusLabel: "", providerStatusStyle: "", providerSummary: "",
  providerLoadState: { status: "ready", error: null }, onRetryProviders: () => {}, connectedProviders: [provider],
  disconnectingProviderId: null, providerConnectError: null, providerDisconnectStatus: null, providerDisconnectError: null,
  onOpenProviderAuth: () => {}, onDisconnectProvider: () => {}, canDisconnectProvider: () => true,
  canAddProviders: true, onChangeAccount: async () => {}, onAddAccount: () => {},
};

test("personal menu edits preserve the keyboard trigger, separate the team menu and restore in place", async () => {
  await show(<><AiSettingsView {...settings} /><ProviderActions label="team">Team menu</ProviderActions></>);
  const trigger = button("Manage private-provider");
  trigger.focus();
  await key(trigger, "ArrowDown");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const manage = get("[role=menuitem]");
  expect(manage.textContent).toBe("Manage accounts");
  const edits: Device = {
    menu: { icon: () => <svg data-personal="" /> },
    accounts: { open: { label: "Saved accounts" }, heading: { label: "profiles" } },
  };
  await apply(edits);
  expect(get("button svg[data-personal]").parentElement).toBe(trigger);
  expect(button("Manage team").querySelector("[data-personal]")).toBeNull();
  expect(get("[role=menuitem]")).toBe(manage);
  expect(manage.textContent).toBe("Saved accounts");
  await apply(edits, { choose: { "settings.providers.device.accounts.open.label": "openwork" } });
  expect(manage.textContent).toBe("Manage accounts");
  expect(trigger.querySelector("[data-personal]")).not.toBeNull();
  await click(manage);
  const title = get('[data-slot="dialog-title"]');
  expect(title.textContent).toBe("private-provider profiles");
  await apply({});
  expect(title.textContent).toBe("private-provider accounts");
  expect(trigger.querySelector("[data-personal]")).toBeNull();
});

test("the host selects by account ID, protects active status and withholds identity from account additions and inspection", async () => {
  const change = mock(async () => {});
  const add = mock(() => {});
  const close = mock(() => {});
  const accounts = provider.accounts.map(account => ({ ...account, label: "private-same" }));
  const render = (canAddProviders: boolean) => show(<ProviderAccountsDialog
    provider={{ ...provider, accounts }} settings={{ ...settings, onChangeAccount: change, onAddAccount: add, canAddProviders }}
    onClose={close} />);
  await render(false);
  const seen: object[] = [];
  const after = [{ id: "observe", render: (props: object) => { seen.push(props); return null; } }];
  const report = await apply({ environment: { after }, accounts: {
    heading: { after }, list: { after }, row: { compact: true, after, status: { after }, use: { after }, rename: { label: "Edit", after } },
    add: { after },
  } });
  expect(get("[role=dialog]").textContent).toContain("API key · Active");
  expect(get("[role=dialog]").textContent).toContain("ChatGPT · Needs attention");
  expect(get("[role=dialog]").textContent).toContain("private-env");
  expect(button("Edit private-same").closest(".py-2")).not.toBeNull();
  expect(environment.host.count("settings.providers.device.accounts.row")).toBe(2);
  expect(seen).toContainEqual({ compact: true });
  await click(button("Add another account"));
  expect(add).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await click(button("Use private-same"));
  expect(change).toHaveBeenCalledWith(provider.id, "private-b", undefined);
  accounts.reverse();
  await render(true);
  expect(get("[role=dialog]").textContent).toContain("ChatGPT · Needs attention · Active");
  await click(button("Use private-same"));
  expect(change).toHaveBeenCalledWith(provider.id, "private-a", undefined);
  expect(JSON.stringify([seen, inspectPresentation(report.tree, environment.host)])).not.toContain("private-");
  expect(seen.flatMap(Object.values).some(value => typeof value === "function")).toBe(false);
  await apply({});
  expect(button("Rename private-same").closest(".py-3")).not.toBeNull();
  await click(button("Add another account"));
  expect(add).toHaveBeenCalledWith(provider.id);
  expect(close).toHaveBeenCalledTimes(1);
});

test("relabeling a focused editor preserves its draft and only the native submitter or Enter can save", async () => {
  let finish!: () => void;
  const change = mock(async () => {
    await new Promise<void>(resolve => { finish = resolve; });
    throw new ProviderAccessError("private-failure");
  });
  await show(<ProviderAccountsDialog provider={provider} settings={{ ...settings, onChangeAccount: change }} onClose={() => {}} />);
  await click(button("Rename private-first"));
  const input = get<HTMLInputElement>("form input");
  expect(input.value).toBe("private-first");
  expect(button("Save name").disabled).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, " private-draft ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  input.focus();
  input.setSelectionRange(2, 5);
  const seen: object[] = [];
  const after = [{ id: "observe", render: (props: object) => { seen.push(props); return null; } }];
  const edits: Device = { accounts: {
    edit: {
      after, name: { label: "Display name", after, before: [{ id: "hint", render: () => <button>Help</button> }] },
      cancel: { label: "Back", after }, save: { label: "Save changes", after },
    }, error: { after },
  } };
  const report = await apply(edits);
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 5]);
  expect(input.closest("label")?.textContent).toBe("Display name");
  expect(button("Use private-second").disabled).toBe(true);
  await click(button("Help"));
  expect(change).not.toHaveBeenCalled();
  await key(input, "Enter");
  expect(change).toHaveBeenCalledWith("openai", "private-a", "private-draft");
  expect(input.disabled).toBe(true);
  expect(button("Back").disabled).toBe(true);
  expect(button("Save changes").disabled).toBe(true);
  await click(button("Save changes"));
  expect(change).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(get("[role=alert]").textContent).toBe("private-failure");
  expect(JSON.stringify([seen, inspectPresentation(report.tree, environment.host)])).not.toContain("private-");
  await apply({});
  expect(get("form input")).toBe(input);
  expect(input.value).toBe(" private-draft ");
  expect(button("Save name").disabled).toBe(false);
  await click(button("Cancel"));
  expect(document.querySelector("form")).toBeNull();
});

test("busy and managed providers cannot use the personal menu and disconnect still requires the native choice", async () => {
  const disconnect = mock(async () => {});
  const replace = mock(() => {});
  const share = mock(() => {});
  const render = (busy: boolean, managed = false) => show(<AiSettingsView {...settings}
    providerAuthBusy={busy} onReplaceProviderKey={replace} onShareProvider={share} onDisconnectProvider={disconnect}
    shareRows={managed ? undefined : new Map([[provider.id, { state: "shareable" }]])}
    localProviderStates={managed ? new Map([[provider.id, "managed_by_organization"]]) : undefined} />);
  await render(false, true);
  const seen: object[] = [];
  const after = [{ id: "observe", render: (props: object) => { seen.push(props); return null; } }];
  await apply({ menu: { after }, accounts: { open: { label: "Saved accounts", after } },
    share: { after }, replace: { after }, disconnect: { after } });
  expect(container.textContent).toContain("Managed by your organization");
  expect(container.querySelector('[aria-label="Manage private-provider"]')).toBeNull();
  await render(true);
  const trigger = button("Manage private-provider");
  await key(trigger, "ArrowDown");
  expect(document.querySelector("[role=menuitem]")).toBeNull();
  await render(false);
  await key(trigger, "ArrowDown");
  const items = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
  expect(items.map(item => item.textContent)).toEqual(["Saved accounts", "Share with my organization", "Replace key", "Disconnect"]);
  await render(true);
  for (const item of items) await click(item);
  expect(share).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  await render(false);
  if (trigger.getAttribute("aria-expanded") !== "true") await key(trigger, "ArrowDown");
  await click(get('[role=menuitem][data-variant="destructive"]'));
  expect(button("Disconnect").disabled).toBe(true);
  expect(disconnect).not.toHaveBeenCalled();
  expect(get("[role=dialog]").textContent).toContain("Choose one account to disconnect");
  expect(environment.host.count("settings.providers.device.accounts.row")).toBe(0);
  await click(document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")[1]);
  await apply({});
  await click(button("Disconnect"));
  expect(disconnect).toHaveBeenCalledWith("openai", "private-b");
  expect(JSON.stringify(seen)).not.toContain("private-");
});

test("the audience layout reuses empty, recovery and enable decisions without granting access", async () => {
  const replace = mock(() => {});
  const enable = mock(() => {});
  await show(<AiSettingsView {...settings} connectedProviders={[]} />);
  const after = [{ id: "extra", render: () => <b>Details</b> }];
  await apply({ empty: { label: "No personal accounts" }, recover: { after }, enable: { after } });
  expect(container.textContent).toContain("No personal accounts");
  const render = (allowed: boolean) => show(<AiSettingsView {...settings}
    connectedProviders={[{ ...provider, accounts: [provider.accounts[1]] }]} canAddProviders={allowed}
    disabledProviders={[{ id: "private-off", name: "Other provider" }]} enablingProviderId={allowed ? null : "private-off"}
    onEnableProvider={enable} onReplaceProviderKey={replace} />);
  await render(false);
  expect(container.querySelectorAll("b")).toHaveLength(2);
  await click(button("Sign in again"));
  await click(button("Turn on"));
  expect(replace).not.toHaveBeenCalled();
  expect(enable).not.toHaveBeenCalled();
  await render(true);
  await click(button("Sign in again"));
  await click(button("Turn on"));
  expect(replace).toHaveBeenCalledWith(provider.id, provider.accounts[1]);
  expect(enable).toHaveBeenCalledWith("private-off");
});

test("untyped changes cannot hide, replace, rewire or change the intent of account actions", () => {
  for (const field of ["action", "render", "visible", "wrap", "disabled"]) {
    const override = { [field]: field === "visible" || field === "disabled" ? false : () => null };
    for (const accounts of [
      { heading: override }, { row: override }, { row: { status: override } }, { row: { use: override } },
      { row: { rename: override } }, { edit: { save: override } }, { add: override },
    ]) {
      const { parts, report } = plan({ accounts });
      expect(report.features.some(feature => feature.error)).toBe(true);
      expect(parts.size).toBe(0);
    }
  }
  for (const part of ["add", "use", "status"]) {
    const edit = { [part]: { label: "Continue" } };
    const accounts = part === "add" ? edit : { row: edit };
    expect(plan({ accounts }).report.features.some(feature => feature.error)).toBe(true);
  }
});

test("refreshing the account list clears a removed editor and a workspace or policy change revokes the dialog", async () => {
  const change = mock(async () => {});
  const render = (workspace: string, managed = false, accounts: ConnectedProvider["accounts"] = provider.accounts) =>
    show(<AiSettingsView {...settings} runtimeWorkspaceId={workspace} onChangeAccount={change}
      connectedProviders={[{ ...provider, accounts }]}
      localProviderStates={managed ? new Map([[provider.id, "managed_by_organization"]]) : undefined} />);
  await render("first");
  await apply({ accounts: { open: { label: "Choose account" }, row: { rename: { label: "Edit" } } } });
  const open = async () => {
    await key(button("Manage private-provider"), "ArrowDown");
    const manage = get("[role=menuitem]");
    expect(manage.textContent).toBe("Choose account");
    await click(manage);
    await click(button("Edit private-first"));
    expect(get<HTMLInputElement>("form input").value).toBe("private-first");
  };
  await open();
  await render("first", false, [provider.accounts[1]]);
  expect(document.querySelector("form input")).toBeNull();
  await render("first");
  expect(document.querySelector("form input")).toBeNull();
  const use = button("Use private-second");
  expect(use.disabled).toBe(false);
  await click(button("Edit private-first"));
  const save = button("Save name");
  await render("second");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  await render("first");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  await click(use);
  await click(save);
  expect(change).not.toHaveBeenCalled();
  await open();
  await render("first", true);
  expect(document.querySelector("[role=dialog]")).toBeNull();
  await render("first");
  expect(document.querySelector("[role=dialog]")).toBeNull();
});
