import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { compose, createPartHost, partDefinitions, PublicParts, type UI } from "@openwork/ui/modules";
import { remoteDeviceSchema } from "@openwork/types/den/remote-devices";
import type { ComputerStatus } from "@openwork/types/desktop-ipc";
import type { RemoteSessionAccessState } from "../src/app/lib/desktop";
import type { AutomationsDenContext } from "../src/react-app/domains/automations/use-automations";
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation";

const ownDom = typeof document === "undefined" && !GlobalRegistrator.isRegistered;
if (ownDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { createDenClient } = await import("../src/app/lib/den");
const { DevicesContent, DeviceDialog } = await import("../src/react-app/domains/settings/pages/devices-view");
const { ComputerUseSettings, RememberedFileSends } = await import("../src/react-app/domains/settings/pages/computer-use-view");
const { SessionAccessSection } = await import("../src/react-app/domains/devices/session-access-section");
const { RemoteAccessAsk } = await import("../src/react-app/domains/devices/remote-access-ask");
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
const previousBridge = Reflect.get(window, "__OPENWORK_ELECTRON__");
const previousAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
let root: Root;
let element: HTMLDivElement;
let client: InstanceType<typeof QueryClient>;

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  element = document.body.appendChild(document.createElement("div"));
  root = createRoot(element);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  client.clear();
  if (previousBridge === undefined) Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  else Reflect.set(window, "__OPENWORK_ELECTRON__", previousBridge);
  if (previousAgent) Object.defineProperty(navigator, "userAgent", previousAgent);
  else Reflect.deleteProperty(navigator, "userAgent");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
});
afterAll(async () => { if (ownDom) await GlobalRegistrator.unregister(); });

function plan(ui: UI) {
  const app = { id: "reviewed", version: "1", name: "Office" };
  return compose({ ...app, sources: [{ ...app, entry: "ui.tsx", digest: "v1", files: [], permissions: [], features: {
    audit: { ui },
  } }] }, { app, workspaceId: "sample", recording: false });
}

async function draw(children: ReactNode, ui: UI) {
  const { parts, report } = plan(ui);
  expect(report.features.some(feature => feature.error)).toBe(false);
  const host = createPartHost(parts);
  await act(async () => root.render(<QueryClientProvider client={client}>
    <PublicParts environment={{ host }} plan={parts}>{children}</PublicParts>
  </QueryClientProvider>));
  return { host, inspect: () => inspectPresentation(report.tree, host) };
}

async function until(condition: () => boolean) {
  for (let i = 0; i < 30 && !condition(); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  expect(condition()).toBe(true);
}

async function press(selector: string, text?: string) {
  const control = [...document.querySelectorAll<HTMLElement>(selector)].find(node => !text || node.textContent === text);
  if (!control) throw new Error("Missing " + selector + " " + text);
  await act(async () => control.click());
}

test("device settings reject changes that could replace, hide or take over a protected control", () => {
  const unavailable = [
    "settings.devices.inventory.row.manage.remove", "settings.devices.inventory.row.manage.disconnect",
    "settings.devices.dialog.submit", "settings.devices.dialog.share", "settings.devices.dialog.access.toggle",
    "settings.devices.dialog.access.policy", "settings.devices.dialog.access.save", "settings.devices.sharing.sources.toggle",
    "settings.devices.sharing.folders.stop", "settings.devices.sessionAccess.choices.option", "settings.devices.sessionAccess.confirm",
    "settings.devices.terminals.viewer", "settings.devices.terminals.viewer.end", "settings.devices.terminals.viewer.detach",
    "settings.computerUse.permissions.open", "settings.computerUse.permissions.reset", "settings.computerUse.permissions.status",
    "settings.permissions.fileSharing.remove", "settings.permissions.fileSends.remove", "settings.environment.privateValues.source",
    "composer.remoteAccess.allow", "composer.remoteAccess.decline", "composer.remoteAccess.level.option",
  ] as const;
  for (const path of unavailable) {
    expect(partDefinitions[path].preserve).toBe(true);
    expect(partDefinitions[path].fields).toEqual([]);
  }
  for (const field of ["action", "render", "wrap", "visible", "label", "disabled"]) {
    const untyped = { [field]: field === "label" ? "Continue" : field === "visible" || field === "disabled" ? false : () => null };
    const result = plan({ settings: { devices: { dialog: { submit: untyped } } } });
    expect(result.report.features[0].error).toBeDefined();
    expect(result.parts.size).toBe(0);
  }
});

function inventory() {
  const den = createDenClient({ baseUrl: "https://den.example.test", token: "fixture-token" });
  const context: AutomationsDenContext = { client: den, organizationId: "private-org", ready: true, queryRoot: ["den", "automations", "private-org"] };
  const device = remoteDeviceSchema.parse({
    id: "private-identifier", label: "Private machine", kind: "vm", provider: "daytona", source: "manual", platform: "linux",
    access: "mine", availability: "unknown", state: "unknown", statusDetail: "Private detail", lastSeenAt: null,
    createdAt: "2026-06-01T01:00:00Z", appVersion: null, computerId: null, workbotChat: null, canRename: false, canRemove: true,
  });
  spyOn(den, "listRemoteDevices").mockResolvedValue([device]);
  return { den, context, device };
}

test("an added button cannot submit the host mutation or take Enter from the native field", async () => {
  const { den, context, device } = inventory();
  const rename = spyOn(den, "renameRemoteDevice").mockResolvedValue(device);
  await draw(<DeviceDialog action={{ kind: "rename", device: { ...device, canRename: true } }} context={context} computersEnabled={false} onClose={() => root.render(null)} />, {
    settings: { devices: { dialog: { name: { after: [{ id: "help", render: () => <button>Naming guide</button> }] } } } },
  });
  await press("button", "Naming guide");
  expect(rename).not.toHaveBeenCalled();
  const field = document.querySelector<HTMLInputElement>("#device-label");
  if (!field) throw new Error("Missing name input");
  const enter = (isComposing: boolean) => act(async () => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing, bubbles: true, cancelable: true }));
  });
  await enter(true);
  expect(rename).not.toHaveBeenCalled();
  await enter(false);
  expect(rename).toHaveBeenCalledTimes(1);
  expect(rename).toHaveBeenCalledWith("private-org", "private-identifier", "Private machine");
  expect(document.querySelector("#device-label")).toBeNull();
});

test("the inventory can own a heading and symbol without exposing private rows or changing a destructive confirmation", async () => {
  const { den, context } = inventory();
  const remove = spyOn(den, "removeRemoteDevice").mockResolvedValue(undefined);
  const observed: object[] = [];
  function observe(props: object) { observed.push(props); return null; }
  const { host, inspect } = await draw(<DevicesContent computersEnabled={false} context={context} SharingSection={() => null} />, {
    settings: { devices: {
      add: { label: "Register VM" },
      inventory: { heading: { render: ({ kind, native }) => kind === "vm" ? <h3>Virtual fleet</h3> : native }, row: {
        after: [{ id: "row", render: observe }],
        symbol: { icon: () => <span data-testid="vm-symbol" /> },
        status: { after: [{ id: "status", render: observe }] },
      } },
      dialog: {
        form: { after: [{ id: "form", render: observe }] },
        submit: { before: [{ id: "no-submit", render: () => <button>Extra submit</button> }] },
      },
    } },
  });
  await until(() => !!element.querySelector('[data-testid="vm-symbol"]'));
  expect(element.textContent).toContain("Virtual fleet");
  expect(element.textContent).toContain("Your computers");
  expect(element.textContent).toContain("Register VM");
  expect(observed).toContainEqual({ kind: "vm" });
  await press('button[aria-label="Manage Private machine"]');
  expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
  await press('[role="menuitem"]', "Remove");
  await until(() => !!document.querySelector('[role="dialog"]'));
  expect(document.body.textContent).toContain("Remove Private machine?");
  expect(document.body.textContent).not.toContain("Extra submit");
  expect(host.inactive("settings.devices.dialog.submit")).toBe(1);
  expect(observed).toContainEqual({ operation: "remove", disabled: false });
  expect(observed.every(props => Object.keys(props).every(name => ["kind", "operation", "disabled"].includes(name)))).toBe(true);
  expect(JSON.stringify([observed, inspect()])).not.toMatch(/private-|Private (machine|detail)|fixture-token/);
  expect(remove).not.toHaveBeenCalled();
  const submit = document.querySelector('[role="dialog"] button[type="submit"]');
  await act(async () => host.commit(new Map()));
  expect(document.querySelector('[role="dialog"] button[type="submit"]')).toBe(submit);
  expect(element.textContent).toContain("Cloud computers");
  expect(element.textContent).toContain("Add a computer");
  await press('[role="dialog"] button[type="submit"]', "Remove device");
  expect(remove).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledWith("private-org", "private-identifier");
});

test("a reviewed permission note cannot select another computer or request access", async () => {
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" });
  const status: ComputerStatus = {
    enabled: true, placement: "local", entry: { name: "Private helper", ours: true }, targetId: "local",
    targets: [{ id: "local", label: "Private Mac", placement: "local" }],
    readiness: "setup-required", detail: "Private detail", permissions: { accessibility: true, screenRecording: false },
  };
  const calls: unknown[][] = [];
  Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop: async (command: string, ...args: unknown[]) => {
    calls.push([command, ...args]);
    return command === "computerStatus" ? status : { setupId: "test" };
  } });
  const observed: object[] = [];
  const { inspect } = await draw(<ComputerUseSettings enabled />, { settings: { computerUse: {
    summary: { after: [{ id: "summary", render: props => { observed.push(props); return null; } }] },
    permissions: {
      status: { after: [{ id: "states", render: props => { observed.push(props); return null; } }] },
      open: { after: [{ id: "note", render: props => { observed.push(props); return <span>Policy guide</span>; } }] },
    },
  } } });
  expect(element.textContent).toContain("Policy guide");
  expect(element.textContent).toContain("Private helper");
  expect(observed).toContainEqual({ permission: "screenRecording", disabled: false });
  expect(JSON.stringify([observed, inspect()])).not.toMatch(/Private (helper|Mac|detail)/);
  expect(calls.every(([command]) => command === "computerStatus")).toBe(true);
  await press("button", "Open Screen Recording");
  expect(calls.filter(([command]) => command === "computerSetup")).toEqual([["computerSetup", "screenRecording"]]);
  expect(element.textContent).toContain("Waiting for macOS");
});

test("a locked session option stays disabled and escalating access still requires native confirmation", async () => {
  let state: RemoteSessionAccessState = { mode: "off", ceiling: "created", effective: "off", connected: true, supported: true, optIn: true };
  const writes: string[] = [];
  Reflect.set(window, "__OPENWORK_ELECTRON__", { remoteSessionAccess: {
    get: async () => state,
    set: async (mode: RemoteSessionAccessState["effective"]) => { writes.push(mode); return state = { ...state, mode, effective: mode }; },
  } });
  const { host } = await draw(<SessionAccessSection />, { settings: { devices: { sessionAccess: {
    choices: { option: { after: [{ id: "locked", render: ({ mode, disabled }) => mode === "all" && disabled ? <span>Team limit</span> : null }] } },
    confirm: { after: [{ id: "review", render: () => <span>Review access</span> }] },
  } } } });
  await until(() => !!element.textContent?.includes("Team limit"));
  await press("#session-access-all");
  expect(writes).toEqual([]);
  expect(document.body.textContent).not.toContain("Allow all sessions");
  state = { ...state, ceiling: "all" };
  await act(async () => { await client.invalidateQueries(); });
  await until(() => !element.textContent?.includes("Team limit"));
  await press("#session-access-all");
  expect(writes).toEqual([]);
  expect(document.body.textContent).toContain("Let other devices reach all sessions?");
  expect(host.inactive("settings.devices.sessionAccess.confirm")).toBe(0);
  await press("button", "Allow all sessions");
  expect(writes).toEqual(["all"]);
});

test("no remote access contribution is mounted after the owner declines", async () => {
  const state: RemoteSessionAccessState = { mode: null, ceiling: "created", effective: "off", connected: true, supported: true, optIn: true };
  const writes: string[] = [];
  Reflect.set(window, "__OPENWORK_ELECTRON__", { remoteSessionAccess: {
    get: async () => state, set: async (mode: string) => { writes.push(mode); return { ...state, mode }; },
  } });
  const { host } = await draw(<RemoteAccessAsk />, { composer: { remoteAccess: {
    symbol: { icon: () => <span data-testid="device-mark" /> },
    allow: { after: [{ id: "hint", render: () => <span>Reviewed access</span> }] },
  } } });
  await until(() => !!element.querySelector('[data-testid="device-mark"]'));
  expect(element.textContent).toContain("Allow starting tasks");
  expect(element.textContent).toContain("Reviewed access");
  await press("button", "Keep it off");
  await until(() => host.count("composer.remoteAccess") === 0);
  expect(writes).toEqual(["off"]);
  expect(element.textContent).toBe("");
});

test("a file grant addition sees neither recipients nor paths, and only the native removal passes the grant ID", async () => {
  const removed: string[] = [];
  const grant = { id: "private-grant", kind: "drive_upload_file", account: "private-account", directory: "/private-folder", createdAt: "2026-06-01" };
  const files = {
    listFileSendGrants: async () => ({ enabled: true, grants: [grant] }),
    removeFileSendGrant: async (id: string) => { removed.push(id); return { enabled: true, grants: [] }; },
  };
  const observed: object[] = [];
  function observe(props: object) { observed.push(props); return null; }
  const { inspect } = await draw(<RememberedFileSends client={files} />, { settings: { permissions: {
    group: { row: { after: [{ id: "row", render: observe }], description: { after: [{ id: "description", render: observe }] } } },
    fileSends: { remove: { after: [{ id: "remove", render: observe }] } },
  } } });
  expect(element.textContent).toContain("private-account");
  expect(observed).toContainEqual({ group: "fileSends" });
  expect(observed).toContainEqual({ disabled: false });
  expect(JSON.stringify([observed, inspect()])).not.toContain("private-");
  expect(removed).toEqual([]);
  await press("button", "Remove");
  expect(removed).toEqual(["private-grant"]);
  expect(element.textContent).toBe("");
});
