import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { compose, type ClientApp, type UI } from "@openwork/ui/modules";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cloneElement, type ReactElement } from "react";
import { DashboardParts } from "../app/(den)/dashboard/_providers/dashboard-parts";
import type { useOrgDashboard } from "../app/(den)/dashboard/_providers/org-dashboard-provider";

const ownsDom = !GlobalRegistrator.isRegistered;
const actMode = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/dashboard/org-settings" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actMode);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const pin = { organization: "private-org", digest: "approved", app: "desk" };
const member = { id: "private-member", userId: "private-user" };
type Organization = NonNullable<UI["dashboard"]>["organization"];
type Dashboard = ReturnType<typeof useOrgDashboard>;

function appFor(organization: Organization): ClientApp {
  return {
    id: pin.app, version: "1.0.0", name: "Desk", sources: [{
      id: "help", name: "Help", version: "1.0.0", digest: "example", entry: "help.ts", files: [], permissions: [],
      features: { guide: { ui: { dashboard: { organization } } } },
    }],
  };
}

function org(permissions: string[] = ["organization.update", "branding.update"], id = pin.organization) {
  const organization = {
    id, slug: "private-slug", name: "Private name", allowedEmailDomains: ["private.test"],
    metadata: JSON.stringify({ brandAppName: "Private app", brandLogoUrl: "https://private.test/logo.png" }),
  };
  return {
    orgId: id, activeOrg: organization, orgSlug: organization.slug,
    orgContext: {
      organization, currentMember: { ...member, role: "member", isOwner: false, permissions },
      deploymentCapabilities: { version: 1, aiGateway: true, deployment: "self_hosted" },
      features: { onboardingImprovement: true, orgSettingsNavigation: true, computers: true },
      entitlements: { orgControls: true, desktopPolicies: true }, capabilities: {},
    },
    clearOrgSettingsCompletion() {},
  } as unknown as Dashboard;
}

async function mount(organization: Organization) {
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const dashboard = await import("../app/(den)/dashboard/_providers/org-dashboard-provider");
  const flow = await import("../app/(den)/_lib/den-flow");
  const request = spyOn(flow, "requestJson").mockImplementation(async (path) => {
    const payload = path === "/v1/app-version"
      ? { minAppVersion: "1.0.0", latestAppVersion: "2.0.0", publishedDesktopVersions: ["1.0.0", "2.0.0", "3.0.0"] }
      : path === "/v1/org/gateway-ip-notifications" ? { notifyAdmins: true, contacts: [] }
      : path === "/v1/org/drive" ? { connection: null }
      : { version: "private-version" };
    return { response: new Response(), payload, text: JSON.stringify(payload) };
  });
  const writes = mock(async (_input: object) => {});
  const remove = mock(async () => {});
  const context = spyOn(dashboard, "useOrgDashboard");
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const app = appFor(organization);
  const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const location = window.location.href;
  const initial = org();
  const draw = (children: ReactElement, state = initial, enabled = true, defaults?: ClientApp["defaults"]) => act(async () => {
    context.mockReturnValue({ ...state, updateOrganizationSettings: writes, deleteOrganization: remove });
    cache.setQueryData(["dashboard-ui", pin.digest, pin.app, pin.organization, member.id, member.userId], { ...app, defaults });
    const session = {
      enabled, changing: state.mutationBusy === "switch-organization", user: member.userId, member: state.orgContext?.currentMember,
      activeOrg: state.activeOrg?.id, organization: state.orgContext?.organization.id,
    };
    root.render(<QueryClientProvider client={cache}>
      <AppRouterContext.Provider value={router}>
        <DashboardParts pin={pin} session={session}>{cloneElement(children)}</DashboardParts>
      </AppRouterContext.Provider>
    </QueryClientProvider>);
  });
  function button(label: string) {
    const match = Array.from(container.querySelectorAll("button")).find(el => el.textContent === label);
    if (!match) throw new Error("Missing button " + label);
    return match;
  }
  const close = async () => {
    await act(async () => root.unmount());
    request.mockRestore();
    context.mockRestore();
    cache.clear();
    container.remove();
    window.history.replaceState(null, "", location);
  };
  return { container, draw, close, writes, remove, initial, button };
}

function edit(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  input.focus();
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

test("settings preserve drafts, native submission, clipboard and focused controls across selective restore", async () => {
  const { OrgSettingsScreen } = await import("../app/(den)/dashboard/_components/org-settings-screen");
  const fields: object[] = [];
  const sample = [{ id: "hint", render: (props: object) => { fields.push(props); return null; } }];
  const { container, initial, button, draw, close, writes } = await mount({
    heading: { title: "Workspace" },
    identity: {
      title: "Basics",
      name: { label: "Workspace name", after: [...sample, { id: "extra", render: () => <><button>Extra</button><input required /></> }] },
      identifier: { after: sample, copy: { label: "Copy ID", icon: () => <i data-copy />, after: sample } },
    },
    domains: {
      title: "Membership domains", edit: { label: "Change domains", icon: () => <i data-edit /> },
      restriction: { after: sample }, editor: { label: "Domains", placeholder: "example.test", after: sample },
    },
    changes: { save: { after: sample }, discard: { after: sample } },
  });
  const clipboard = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const screen = <OrgSettingsScreen />;
  try {
    await draw(screen);
    expect(container.querySelector("h1")?.textContent).toBe("Workspace");
    expect(container.querySelector("h2")?.textContent).toBe("Basics");
    expect(container.querySelector("#domains")?.getAttribute("aria-label")).toBe("Membership domains");
    expect(button("Copy ID").querySelector("[data-copy]")).toBeTruthy();
    await act(async () => button("Copy ID").click());
    expect(clipboard).toHaveBeenCalledWith(pin.organization);
    expect(button("Copied").querySelector("[data-copy]")).toBeNull();
    const name = container.querySelector<HTMLInputElement>('#identity input[type="text"]')!;
    expect(name.value).toBe("Private name");
    expect(name.closest("label")?.textContent).toBe("Workspace name");
    await act(async () => edit(name, ""));
    expect(name.checkValidity()).toBe(false);
    await act(async () => button("Save changes").click());
    expect(writes).not.toHaveBeenCalled();
    await act(async () => edit(name, "Private draft"));
    expect(name.checkValidity()).toBe(true);
    expect(button("Change domains").querySelector("[data-edit]")).toBeTruthy();
    await act(async () => button("Change domains").click());
    const editor = container.querySelector("textarea")!;
    expect(editor.value).toBe("private.test");
    expect(editor.placeholder).toBe("example.test");
    await act(async () => edit(editor, "private.test, Private-draft.test"));
    expect(button("Extra").form).toBeNull();
    await act(async () => button("Extra").click());
    expect(writes).not.toHaveBeenCalled();
    expect(name.form).toBe(button("Save changes").form);
    expect(editor.form).toBe(name.form);
    expect(fields).toContainEqual({ label: "Domains", disabled: false, placeholder: "example.test" });
    expect(fields).toContainEqual({});
    expect(JSON.stringify(fields).toLowerCase()).not.toContain("private");
    expect(fields.every(props => Object.keys(props).every(field => ["label", "placeholder", "Icon", "disabled"].includes(field)))).toBe(true);
    await draw(screen, initial, true, { choose: { "dashboard.organization.domains.editor.placeholder": "openwork" } });
    expect(editor.placeholder).toBe("company.com\npartner.org");
    expect(editor.closest("label")?.textContent).toStartWith("Domains");
    expect(document.activeElement).toBe(editor);
    await draw(screen, initial, false);
    expect(document.activeElement).toBe(editor);
    expect(name.value).toBe("Private draft");
    expect(name.closest("label")?.textContent).toBe("Name");
    expect(container.querySelector("h1")?.textContent).toBe("Organization settings");
    expect(editor.value).toBe("private.test, Private-draft.test");
    expect(container.textContent).not.toContain("Extra");
    await draw(screen, { ...initial, mutationBusy: "update-organization-settings" });
    expect(button("Save changes").disabled).toBe(true);
    expect(button("Discard").disabled).toBe(true);
    await act(async () => button("Save changes").click());
    expect(writes).not.toHaveBeenCalled();
    await draw(screen);
    await act(async () => button("Save changes").click());
    expect(writes).toHaveBeenCalledTimes(1);
    expect(writes).toHaveBeenCalledWith({ name: "Private draft", allowedEmailDomains: ["private.test", "private-draft.test"], allowedDesktopVersions: null });
    await act(async () => button("Discard").click());
    expect(name.value).toBe("Private name");
    expect(container.querySelector('[data-testid="org-settings-save-bar"]')).toBeNull();
  } finally {
    clipboard.mockRestore();
    await close();
  }
});

test("tenant and role changes keep organization data, policies and owner confirmation under host control", async () => {
  const { OrgSettingsScreen } = await import("../app/(den)/dashboard/_components/org-settings-screen");
  const fields: object[] = [];
  const { container, button, draw, close, writes, remove } = await mount({
    heading: { title: "Workspace" },
    navigation: { after: [{ id: "topic", render: (props) => { fields.push(props); return null; } }] },
    identity: { name: { label: "Workspace name" } }, domains: { edit: { label: "Change domains" } },
    webOrigins: { after: [{ id: "origins", render: () => <small>Origins help</small> }] },
  });
  const screen = <OrgSettingsScreen />;
  try {
    const restricted = org([]);
    await draw(screen, restricted);
    const input = container.querySelector<HTMLInputElement>('#identity input[type="text"]')!;
    expect(input.disabled).toBe(true);
    expect(container.textContent).toContain("Read only.");
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Restrict allowed email domains"]')?.disabled).toBe(true);
    expect(container.textContent).not.toContain("Change domains");
    expect(container.textContent).not.toContain("Delete organization");
    expect(fields.at(-1)).toEqual({ selected: "organization" });
    await draw(screen);
    await act(async () => edit(input, "Private unsaved name"));
    const nextMember = org();
    nextMember.orgContext!.currentMember.id = "private-new-member";
    nextMember.orgContext!.currentMember.userId = "private-new-user";
    await draw(screen, nextMember);
    expect(container.querySelector("h1")?.textContent).toBe("Organization settings");
    expect(container.querySelector<HTMLInputElement>('#identity input[type="text"]')?.value).toBe("Private name");
    expect(container.querySelector('[data-testid="org-settings-save-bar"]')).toBeNull();
    const other = org([], "private-other");
    await draw(screen, { ...other, orgContext: restricted.orgContext, mutationBusy: "switch-organization" });
    expect(container.querySelector("#identity")).toBeNull();
    expect(container.textContent).not.toContain("Workspace");
    await draw(screen, other);
    expect(container.querySelector("h1")?.textContent).toBe("Organization settings");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Organization ID"]')?.value).toBe("private-other");
    expect(container.querySelector<HTMLInputElement>('#identity input[type="text"]')?.value).toBe("Private name");
    expect(container.querySelector('[data-testid="org-settings-save-bar"]')).toBeNull();

    const owner = org();
    owner.orgContext!.currentMember.isOwner = true;
    window.history.replaceState(null, "", "#owner");
    await draw(screen, owner);
    expect(fields.at(-1)).toEqual({ selected: "advanced" });
    expect(container.textContent).toContain("Origins help");
    await act(async () => button("Delete organization").click());
    const confirmation = container.querySelector<HTMLFormElement>('[role="alertdialog"]')!;
    expect(confirmation.textContent).toContain("Delete Private name?");
    const confirm = confirmation.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(confirm.disabled).toBe(true);
    await act(async () => edit(confirmation.querySelector("input")!, "Private name"));
    expect(confirm.disabled).toBe(false);
    await draw(screen, restricted);
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(container.textContent).not.toContain("Origins help");
    expect(container.textContent).not.toContain("Delete organization");
    await draw(screen, owner);
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(remove).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

test("Gateway IP additions follow the cloud deployment and organization update permission", async () => {
  const { OrgSettingsScreen } = await import("../app/(den)/dashboard/_components/org-settings-screen");
  const { container, draw, close } = await mount({
    ipNotifications: { after: [{ id: "help", render: () => <span data-ip-help /> }] },
  });
  const screen = <OrgSettingsScreen />;
  const shown = () => !!container.querySelector("[data-ip-help]");
  try {
    await draw(screen);
    expect(shown()).toBe(false);
    const cloud = org();
    cloud.orgContext!.deploymentCapabilities.deployment = "cloud";
    await draw(screen, cloud);
    expect(shown()).toBe(true);
    expect(container.querySelector('[data-testid="gateway-ip-contacts"]')).toBeTruthy();
    await draw(screen, cloud, false);
    expect(shown()).toBe(false);
    expect(container.querySelector('[data-testid="gateway-ip-contacts"]')).toBeTruthy();
    const readOnly = org([]);
    readOnly.orgContext!.deploymentCapabilities.deployment = "cloud";
    await draw(screen, readOnly);
    expect(shown()).toBe(false);
    expect(container.querySelector('[data-testid="gateway-ip-notifications"]')).toBeNull();
  } finally {
    await close();
  }
});

test("Drive additions cannot access credentials or submit storage settings, and revocation clears the draft", async () => {
  const { OrgSettingsScreen } = await import("../app/(den)/dashboard/_components/org-settings-screen");
  const fields: object[] = [];
  const { container, button, initial, draw, close } = await mount({
    drives: {
      title: "File storage",
      editor: { secretKey: { after: [{ id: "help", render: props => {
        fields.push(props);
        return <button>Storage help</button>;
      } }] } },
    },
  });
  const screen = <OrgSettingsScreen />;
  const secret = () => container.querySelector<HTMLInputElement>("#drive-secret-key");
  try {
    await draw(screen);
    expect(container.querySelector("#personal-drives")).toBeNull();
    if (!initial.orgContext) throw new Error("Missing organization");
    initial.orgContext.features.personalDrives = true;
    await draw(screen);
    expect(container.querySelector("#personal-drives")?.textContent).toContain("File storage");
    await act(async () => button("Connect storage").click());
    const input = secret();
    if (!input) throw new Error("Missing storage key");
    await act(async () => edit(input, "example-draft"));
    expect(input.value).toBe("example-draft");
    expect(input.form).toBeTruthy();
    expect(input.form).toBe(button("Test and save").form);
    expect(button("Storage help").form).toBeNull();
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.every(props => Object.keys(props).length === 0)).toBe(true);
    await draw(screen, initial, false);
    expect(secret()).toBe(input);
    expect(input.value).toBe("example-draft");
    expect(container.textContent).not.toContain("Storage help");
    const readOnly = org([]);
    if (!readOnly.orgContext) throw new Error("Missing organization");
    readOnly.orgContext.features.personalDrives = true;
    await draw(screen, readOnly);
    expect(secret()).toBeNull();
    expect(container.textContent).not.toContain("Connect storage");
    await draw(screen);
    await act(async () => button("Connect storage").click());
    expect(secret()?.value).toBe("");
  } finally {
    await close();
  }
});

test("computer, version and model presentation never grant policy or destination access", async () => {
  const { OrgSettingsScreen } = await import("../app/(den)/dashboard/_components/org-settings-screen");
  const fields: object[] = [];
  const sample = [{ id: "values", render: (props: object) => { fields.push(props); return null; } }];
  const { container, draw, close, writes } = await mount({
    desktop: {
      title: "Updates", updates: { after: sample },
      versions: { label: "Supported releases", option: { after: sample } },
    },
    computers: { open: { label: "Remote settings" } },
    models: {
      title: "Catalog", providers: { label: "Connections", icon: () => <i data-connection /> },
      defaultModel: { after: [{ id: "guide", render: () => <small>Model guide</small> }] },
    },
  });
  const screen = <OrgSettingsScreen />;
  try {
    window.history.replaceState(null, "", "#computers");
    const access = org(["computers.view", "organization.update"]);
    await draw(screen, access);
    const link = container.querySelector('a[href="/dashboard/computers?tab=settings"]');
    expect(link?.textContent).toBe("Remote settings");
    expect(container.querySelector("h2")?.textContent).toBe("Updates");
    expect(container.querySelector("summary")?.textContent).toContain("Supported releases");
    expect(container.querySelector<HTMLButtonElement>('[aria-label="IT-managed updates"]')?.disabled).toBe(true);
    expect(container.textContent).toContain("Only admins can change how updates are distributed.");
    const checkbox = (version: string) => container.querySelector<HTMLElement>(`[data-desktop-version="${version}"] [role="checkbox"]`)!;
    expect(checkbox("3.0.0").hasAttribute("data-disabled")).toBe(true);
    expect(checkbox("2.0.0").hasAttribute("data-disabled")).toBe(false);
    await act(async () => checkbox("3.0.0").click());
    expect(container.querySelector('[data-testid="org-settings-save-bar"]')).toBeNull();
    expect(fields).toContainEqual({ disabled: false });
    expect(fields).toContainEqual({ disabled: true });
    expect(fields.every(props => Object.keys(props).join() === "disabled")).toBe(true);
    await draw(screen, org(["computers.view"]));
    expect(checkbox("2.0.0").hasAttribute("data-disabled")).toBe(true);
    window.history.replaceState(null, "", "#models");
    await draw(screen, org(["inference.view", "gateway_providers.view"]));
    expect(container.querySelector("#models h2")?.textContent).toBe("Catalog");
    const providers = container.querySelector("[data-connection]")?.closest("a");
    expect(providers?.textContent?.trim()).toBe("Connections");
    expect(providers?.getAttribute("href")).toEndWith("?tab=ai-providers");
    expect(container.textContent).toContain("Model guide");
    await draw(screen, org(["inference.view"]));
    expect(container.querySelector("[data-connection]")).toBeNull();
    expect(container.textContent).toContain("Model guide");
    await draw(screen, org([]));
    expect(container.querySelector("#models")).toBeNull();
    expect(container.textContent).not.toContain("Model guide");
    expect(writes).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

test("brand additions cannot inspect previews, form values or file metadata, and restore preserves native inputs", async () => {
  const { BrandAppearanceScreen } = await import("../app/(den)/dashboard/_components/brand-appearance-screen");
  const fields: object[] = [];
  const sample = [{ id: "check", render: (props: object) => { fields.push(props); return null; } }];
  const { container, initial, draw, button, close, writes } = await mount({
    appearance: {
      heading: { render: ({ native }) => <div data-heading>{native}</div> },
      name: { label: "App name", placeholder: "Desktop app", after: sample },
      accent: { label: "Theme", after: sample },
      asset: {
        after: sample, choose: { icon: () => <i data-upload />, after: sample },
        clear: { icon: () => <i data-clear />, after: sample },
      },
      save: { before: [{ id: "extra", render: () => <button>More help</button> }], after: sample },
    },
  });
  const screen = <BrandAppearanceScreen />;
  try {
    await draw(screen);
    expect(container.querySelector("[data-heading] h2")?.textContent).toBe("Desktop identity");
    const name = container.querySelector<HTMLInputElement>('[data-testid="brand-identity-fields"] input')!;
    expect(name.value).toBe("Private app");
    expect(name.placeholder).toBe("Desktop app");
    expect(name.form).toBe(button("Save brand appearance").form);
    expect(container.querySelector("select")?.closest("label")?.textContent).toStartWith("Theme");
    expect(container.querySelectorAll("[data-upload]")).toHaveLength(2);
    expect(container.querySelectorAll("[data-clear]")).toHaveLength(2);
    const logo = container.querySelector<HTMLInputElement>("#brand-logo-upload")!;
    expect(logo.accept).toBe("image/png,image/jpeg");
    expect(container.querySelector('[data-testid="brand-logo-preview"]')?.getAttribute("src")).toBe("https://private.test/logo.png");
    expect(container.querySelector<HTMLButtonElement>('[data-testid="brand-icon-asset-field"] button')?.disabled).toBe(true);
    await act(async () => button("More help").click());
    expect(writes).not.toHaveBeenCalled();
    const invalid = new File(["invalid"], "private-file.txt", { type: "text/plain" });
    Object.defineProperty(logo, "files", { configurable: true, value: { item: () => invalid } });
    await act(async () => { logo.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(container.textContent).toContain("Use a PNG or JPEG image.");
    await act(async () => edit(name, "Private draft"));
    expect(fields).toContainEqual({ kind: "logo", title: "Wordmark", disabled: false });
    expect(fields).toContainEqual({ kind: "icon", title: "Square app icon", disabled: false });
    expect(fields.every(props => Object.keys(props).every(field => ["label", "placeholder", "disabled", "kind", "title", "Icon"].includes(field)))).toBe(true);
    expect(JSON.stringify(fields).toLowerCase()).not.toContain("private");
    await draw(screen, initial, true, { choose: { "dashboard.organization.appearance.heading.render": "openwork" } });
    expect(container.querySelector("[data-heading]")).toBeNull();
    expect(container.querySelectorAll("[data-upload]")).toHaveLength(2);
    await draw(screen, initial, false);
    expect(document.activeElement).toBe(name);
    expect(name.placeholder).toBe("OpenWork");
    expect(name.value).toBe("Private draft");
    expect(container.querySelector("#brand-logo-upload")).toBe(logo);
    expect(container.querySelectorAll("[data-upload]")).toHaveLength(0);
    await draw(screen, { ...initial, mutationBusy: "update-organization-settings" });
    expect(logo.disabled).toBe(true);
    expect(button("Save brand appearance").disabled).toBe(true);
    await draw(screen);
    await act(async () => button("Save brand appearance").click());
    expect(writes).toHaveBeenCalledTimes(1);
    expect(writes).toHaveBeenCalledWith({ brandAppName: "Private draft", brandAccentColor: null });
    await draw(screen, org([]));
    expect(name.disabled).toBe(true);
    expect(logo.disabled).toBe(true);
    expect(container.querySelector("select")?.disabled).toBe(true);
    expect(button("Save brand appearance").disabled).toBe(true);
    expect(container.textContent).toContain("Read only.");
    const locked = org();
    locked.orgContext!.entitlements.desktopPolicies = false;
    await draw(screen, locked);
    expect(container.querySelector('[data-testid="enterprise-plan-notice"]')).toBeTruthy();
    expect(container.querySelector("[data-heading]")).toBeNull();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    await draw(screen, org([], "private-other"));
    expect(container.querySelector("#brand-logo-upload")).not.toBe(logo);
    expect(container.querySelector("[data-heading]")).toBeNull();
  } finally {
    await close();
  }
});

test("untyped features cannot replace native identity, policy, branding or save decisions", () => {
  for (const patch of [
    { identity: { name: { render: () => null } } }, { identity: { identifier: { copy: { action: () => {} } } } },
    { drives: { editor: { save: { action: () => {} } } } }, { drives: { editor: { accessKey: { render: () => null } } } },
    { domains: { restriction: { visible: false } } }, { domains: { editor: { disabled: false } } },
    { desktop: { updates: { wrap: () => null } } }, { desktop: { versions: { option: { visible: false } } } },
    { models: { providers: { action: () => {} } } }, { webOrigins: { visible: false } },
    { changes: { save: { label: "Close" } } }, { changes: { discard: { action: () => {} } } },
    { appearance: { name: { render: () => null } } }, { appearance: { asset: { choose: { action: () => {} } } } },
    { appearance: { asset: { clear: { visible: false } } } }, { appearance: { save: { action: () => {} } } },
  ]) {
    const organization = {};
    Object.assign(organization, patch);
    const app = appFor(organization);
    const result = compose(app, { app, workspaceId: pin.organization, recording: false });
    expect(result.parts.size).toBe(0);
    expect(result.report.features[0]?.error).toBeTruthy();
  }
});
