/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import type { Decisions, UI } from "@openwork/ui/modules";
import type { PluginsExtensionsStore } from "../src/react-app/domains/settings/pages/plugins-view";
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation";

const ownDOM = !GlobalRegistrator.isRegistered;
if (ownDOM) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const { DropdownMenuItem } = await import("../src/components/ui/dropdown-menu");
const { LibraryAddControl } = await import("../src/react-app/domains/settings/pages/library-add-control");
const { LibraryRowMenu } = await import("../src/react-app/domains/settings/pages/library-row-menu");
const { AudienceRecipients, LibrarySharePage } = await import("../src/react-app/domains/settings/pages/library-share-page");
const { PluginsView } = await import("../src/react-app/domains/settings/pages/plugins-view");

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

type Library = NonNullable<UI["library"]>;
function plan(library: Library, decisions?: Partial<Decisions>) {
  const app = { id: "office", name: "Office", version: "1" };
  return compose({ ...app, sources: [{
    ...app, digest: "test", entry: "client.tsx", files: [], permissions: [], features: {}, exports: { library },
  }] }, { app, workspaceId: "test", recording: false }, decisions);
}
async function apply(library: Library, decisions?: Partial<Decisions>) {
  const { report, parts } = plan(library, decisions);
  expect(report.features.every(feature => !feature.error)).toBe(true);
  await act(async () => environment.host.commit(parts));
  return report;
}
const show = (node: ReactNode) => act(async () => root.render(<PublicParts environment={environment}>{node}</PublicParts>));
const click = (node: HTMLElement) => act(async () => node.click());
const key = (node: HTMLElement, key: string) => act(async () => {
  node.focus();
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
const menuItems = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
function observe() {
  const seen: object[] = [];
  const after = [{ id: "observe", render: (props: object) => { seen.push(props); return null; } }];
  function check(report: ReturnType<typeof plan>["report"]) {
    expect(seen.length).toBeGreaterThan(0);
    expect(JSON.stringify([seen, inspectPresentation(report.tree, environment.host)])).not.toMatch(/private-|example.invalid/);
    expect(seen.flatMap(Object.keys)).not.toContain("invoke");
  }
  return { after, seen, check };
}

test("direct Add keeps its accessible label, pending indicator and denied state through independent icon restore", async () => {
  const select = mock(() => {});
  const render = (pending = false, disabledReason?: string) => show(
    <LibraryAddControl iconOnly kinds={["skill"]} pending={pending} disabledReason={disabledReason} onSelect={select} />,
  );
  const { after, check } = observe();
  const change: Library = { add: { direct: { label: "New skill", icon: () => <svg data-add="" />, after } } };
  await render();
  const trigger = button("Create skill");
  await act(async () => trigger.focus());
  const report = await apply(change);
  expect(button("New skill")).toBe(trigger);
  expect(trigger.querySelector("[data-add]")).not.toBeNull();
  expect(trigger.textContent).toBe("");
  expect(document.activeElement).toBe(trigger);
  await render(true);
  expect(trigger.getAttribute("aria-busy")).toBe("true");
  expect(trigger.querySelector("[data-add]")).toBeNull();
  await click(trigger);
  await render(false, "private-policy");
  expect(trigger.getAttribute("aria-disabled")).toBe("true");
  await click(trigger);
  expect(select).not.toHaveBeenCalled();
  check(report);
  await render();
  await apply(change, { choose: { "library.add.direct.icon": "openwork" } });
  expect(button("New skill")).toBe(trigger);
  expect(trigger.querySelector("[data-add]")).toBeNull();
  await click(trigger);
  expect(select).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenCalledWith("skill");
  await apply({});
  expect(button("Create skill")).toBe(trigger);
  await show(<LibraryAddControl kinds={[]} onSelect={select} />);
  expect(container.querySelector("button")).toBeNull();
});

test("a picker stays open on restore, closes on access loss and cannot dispatch a stale selection", async () => {
  const select = mock(() => {});
  const render = (blocked = false) => show(<LibraryAddControl label="Add to Library" kinds={["skill", "plugin"]}
    disabledReason={blocked ? "private-policy" : undefined} onSelect={select} />);
  await render();
  const trigger = button("Add to Library");
  await apply({ add: { picker: { trigger: { icon: () => <svg data-picker="" /> }, continue: { label: "Next" } } } });
  expect(trigger.querySelector("[data-picker]")).not.toBeNull();
  await click(trigger);
  const plugin = get("[data-kind=plugin]");
  await click(plugin);
  plugin.focus();
  await apply({});
  expect(document.activeElement).toBe(plugin);
  expect(get("[data-kind=plugin]")).toBe(plugin);
  expect(plugin.getAttribute("aria-checked")).toBe("true");
  const submit = button("Continue");
  await render(true);
  await click(submit);
  await click(trigger);
  expect(select).not.toHaveBeenCalled();
  await render();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  await click(trigger);
  await click(get("[data-kind=plugin]"));
  await click(button("Continue"));
  expect(select).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenCalledWith("plugin");
});

test("a local skill offers sharing without cloud management actions, and a viewer can only copy the link", async () => {
  const share = mock(() => {});
  const copy = mock(() => {});
  await show(<LibraryRowMenu name="Local skill" readOnly canEdit={false} canDuplicate={false} shared={false}
    onAction={() => {}} onShare={share} />);
  await key(button("More for Local skill"), "ArrowDown");
  expect(menuItems().map(item => item.textContent)).toEqual(["Open", "Share…"]);
  await click(menuItems()[1]);
  expect(share).toHaveBeenCalledTimes(1);
  await show(<LibraryRowMenu name="Shared connector" readOnly canEdit={false} canDuplicate={false} shared={false}
    onAction={() => {}} onCopyLink={copy} />);
  await key(button("More for Shared connector"), "ArrowDown");
  expect(menuItems().map(item => item.textContent)).toEqual(["Open", "Copy link"]);
  await click(menuItems()[1]);
  expect(copy).toHaveBeenCalledTimes(1);
  expect(share).toHaveBeenCalledTimes(1);
});

test("menu edits retain portal items and the native deletion request as permissions change", async () => {
  const action = mock(() => {});
  const render = (allowed: boolean) => show(<LibraryRowMenu name="private-row" canEdit={allowed} canDuplicate={allowed}
    shared={allowed} onAction={action} />);
  const { after, check } = observe();
  const change: Library = { inventory: { entry: { menu: {
    trigger: { icon: () => <svg data-menu="" />, after }, open: { label: "View" }, edit: { label: "Modify" },
    share: { label: "Choose recipients" }, duplicate: { after }, stopSharing: { after }, delete: { after },
  } } } };
  await render(true);
  const trigger = button("More for private-row");
  await key(trigger, "ArrowDown");
  const [first, edit] = menuItems();
  expect(menuItems().map(item => item.textContent)).toEqual(["Open", "Edit", "Share…", "Duplicate", "Stop sharing", "Delete…"]);
  const report = await apply(change);
  expect(trigger.querySelector("[data-menu]")).not.toBeNull();
  expect(menuItems()[0]).toBe(first);
  expect(menuItems().map(item => item.textContent)).toEqual(["View", "Modify", "Choose recipients", "Duplicate", "Stop sharing", "Delete…"]);
  check(report);
  await apply(change, { choose: { "library.inventory.entry.menu.open.label": "openwork" } });
  expect(first.textContent).toBe("Open");
  expect(edit.textContent).toBe("Modify");
  await render(false);
  expect(menuItems().map(item => item.textContent)).toEqual(["Open", "Choose recipients", "Delete…"]);
  for (const path of ["edit", "duplicate", "stopSharing"]) expect(environment.host.count("library.inventory.entry.menu." + path)).toBe(0);
  await click(edit);
  expect(action).not.toHaveBeenCalled();
  await apply({});
  expect(button("More for private-row")).toBe(trigger);
  expect(menuItems()[0]).toBe(first);
  const remove = menuItems()[2];
  expect(remove.getAttribute("data-variant")).toBe("destructive");
  await click(remove);
  expect(action).toHaveBeenCalledTimes(1);
  expect(action).toHaveBeenCalledWith("delete");
});

test("keyboard activation of a renamed row command uses the original host command once", async () => {
  const action = mock(() => {});
  await show(<LibraryRowMenu name="Item" canEdit canDuplicate shared onAction={action} />);
  await apply({ inventory: { entry: { menu: { edit: { label: "Modify" } } } } });
  await key(button("More for Item"), "ArrowDown");
  const edit = menuItems()[1];
  expect(edit.textContent).toBe("Modify");
  await key(edit, "Enter");
  expect(action).toHaveBeenCalledTimes(1);
  expect(action).toHaveBeenCalledWith("edit");
});

test("a native menu addition participates in keyboard navigation and can be removed on its own", async () => {
  const action = mock(() => {});
  const local = mock(() => {});
  const change: Library = { inventory: { entry: { menu: {
    open: { label: "View", after: [{ id: "notes", render: () => <DropdownMenuItem onClick={local}>Notes</DropdownMenuItem> }] },
  } } } };
  await show(<LibraryRowMenu name="Item" canEdit={false} canDuplicate={false} shared={false} onAction={action} />);
  const report = await apply(change);
  const trigger = button("More for Item");
  await key(trigger, "ArrowDown");
  expect(menuItems().map(item => item.textContent)).toEqual(["View", "Notes", "Share…", "Delete…"]);
  const [view, notes] = menuItems();
  await key(view, "ArrowDown");
  expect(document.activeElement).toBe(notes);
  await key(notes, "Enter");
  expect(local).toHaveBeenCalledTimes(1);
  expect(action).not.toHaveBeenCalled();
  const added = report.items.find(item => item.target === "library.inventory.entry.menu.open" && item.id.endsWith("/notes"));
  if (!added) throw new Error("Missing Notes contribution");
  await apply(change, { disabled: [added.id] });
  await key(trigger, "ArrowDown");
  expect(menuItems().map(item => item.textContent)).toEqual(["View", "Share…", "Delete…"]);
});

const directory = {
  currentMemberId: "private-owner",
  members: [
    { id: "private-owner", name: "private-me", email: null },
    { id: "private-a", name: "private-name", email: "one@example.invalid" },
    { id: "private-b", name: "private-name", email: "two@example.invalid" },
  ],
  teams: [{ id: "private-team-id", name: "private-team", memberIds: ["private-b"] }],
};
const audience = { orgWide: false, teams: [], people: [] };

test("sharing keeps names, stable IDs and failures in the host, even when choices and recipients are extended", async () => {
  let finish!: () => void;
  const save = mock(async () => {
    await new Promise<void>(resolve => { finish = resolve; });
    throw new Error("private-error");
  });
  const { after, seen, check } = observe();
  await show(<LibrarySharePage name="private-item" description={null} taxonomy="skill" icon={null}
    directory={directory} initialAudience={audience} canShareOrgWide={false} onCancel={() => {}} onSave={save} />);
  await key(button("Add person"), "ArrowDown");
  const second = menuItems()[1];
  expect(second.textContent).toBe("private-name (two@example.invalid)");
  const report = await apply({ share: {
    picker: { choice: { after }, empty: { label: "No other recipients" } },
    recipient: { after }, error: { after: [{ id: "retry", render: () => <b>Try sharing again</b> }] },
  } });
  expect(menuItems()[1]).toBe(second);
  await click(second);
  await key(button("Add team"), "ArrowDown");
  await click(menuItems()[0]);
  expect(environment.host.count("library.share.recipient")).toBe(2);
  await key(button("Add team"), "ArrowDown");
  const empty = menuItems()[0];
  expect(empty.textContent).toBe("No other recipients");
  expect(empty.getAttribute("aria-disabled")).toBe("true");
  await key(empty, "Escape");
  await click(button("Remove private-team"));
  expect(environment.host.count("library.share.recipient")).toBe(1);
  await click(button("Share with private-name (two@example.invalid)"));
  expect(save).toHaveBeenCalledWith([{ kind: "person", id: "private-b" }], {
    ...audience, people: [{ id: "private-b", name: "private-name (two@example.invalid)", grantId: null }],
  });
  expect(button("Remove private-name (two@example.invalid)").disabled).toBe(true);
  expect(seen).toContainEqual({ kind: "person", disabled: true });
  await act(async () => finish());
  expect(get("[role=alert]").textContent).toBe("private-error");
  expect(get("b").textContent).toBe("Try sharing again");
  expect(seen).toContainEqual({ kind: "team", disabled: false });
  check(report);
  await apply({});
  expect(container.querySelector("b")).toBeNull();
  expect(get("[role=alert]").textContent).toBe("private-error");
  expect(button("Remove private-name (two@example.invalid)")).toBeDefined();
});

test("recipient choices stay native in the provider picker and stop dispatching if it becomes busy", async () => {
  const update = mock(() => {});
  const render = (busy: boolean) => show(
    <AudienceRecipients directory={directory} audience={audience} includeSelf busy={busy} setAudience={update} />,
  );
  await render(false);
  await apply({ share: { picker: { choice: { after: [{ id: "extra", render: () => <b>Library only</b> }] } } } });
  await key(button("Add person"), "ArrowDown");
  expect(menuItems()).toHaveLength(3);
  expect(environment.host.inactive("library.share.picker.choice")).toBe(3);
  expect(document.body.textContent).not.toContain("Library only");
  const choice = menuItems()[1];
  await render(true);
  await click(choice);
  expect(update).not.toHaveBeenCalled();
});

test("plugins retain focused package drafts, scope checks and write permissions across composition changes", async () => {
  let draft = "private-draft";
  let guide: string | null = null;
  const add = mock((_name?: string) => {});
  const remove = mock((_name: string) => {});
  const refresh = mock((_scope?: "project" | "global") => {});
  const scope = mock((_scope: "project" | "global") => {});
  const extensions: PluginsExtensionsStore = {
    pluginScope: "project", setPluginScope: scope, refreshPlugins: refresh,
    pluginConfig: () => null, pluginConfigPath: () => "/private-folder/private-config",
    pluginList: () => [
      { name: "private-locked", source: "dir.project", removable: false },
      { name: "private-removable", source: "config", removable: true },
    ],
    pluginInput: () => draft, setPluginInput: value => { draft = value; }, pluginStatus: () => "private-status",
    addPlugin: add, removePlugin: remove, isPluginInstalledByName: pkg => pkg === "private-installed",
    activePluginGuide: () => guide, setActivePluginGuide: name => { guide = name; },
  };
  const render = (allowed: boolean, busy = false, workspace = "/private-root") => show(
    <PluginsView extensions={extensions} selectedWorkspaceRoot={workspace} busy={busy} canEditPlugins={allowed}
      canUseGlobalScope={allowed} accessHint="private-policy" suggestedPlugins={[
        { packageName: "private-suggestion", name: "private-guide", description: "private-desc", tags: [],
          installMode: "guided", steps: [{ title: "private-setup", description: "private-info", command: "private-command",
            url: "https://example.invalid/secret", path: "/private-path" }] },
        { packageName: "private-installed", name: "private-installed", description: "private-info", tags: [] },
      ]} />,
  );
  await render(false);
  const { after, seen, check } = observe();
  const input = get<HTMLInputElement>("input");
  input.focus();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "private-edited");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await render(false);
  input.setSelectionRange(2, 5);
  const change: Library = { plugins: {
    heading: { label: "Workspace plugins" }, config: { label: "Configuration", after }, status: { after },
    scope: { project: { label: "This workspace" }, global: { label: "All workspaces", after } },
    refresh: { label: "Reload" }, suggested: { heading: { label: "Suggested" }, guide: { label: "Setup guide", after }, add: { after } },
    installed: { icon: () => <svg data-installed="" />, after, remove: { after } },
    package: { label: "Package", placeholder: "Package name", after }, add: { after },
  } };
  const report = await apply(change);
  expect(get("input")).toBe(input);
  expect(input.placeholder).toBe("Package name");
  expect(input.value).toBe("private-edited");
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 5]);
  expect(document.activeElement).toBe(input);
  expect(container.querySelectorAll("[data-installed]")).toHaveLength(2);
  expect(environment.host.count("library.plugins.installed.remove")).toBe(1);
  expect(button("This workspace").getAttribute("aria-pressed")).toBe("true");
  const global = button("All workspaces");
  const [suggestion, manual] = [...container.querySelectorAll("button")].filter(item => item.textContent === "Add");
  for (const control of [global, suggestion, manual, button("Added"), button("Remove")]) {
    expect(control.disabled).toBe(true);
    await click(control);
  }
  expect(add).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(scope).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  await click(button("Setup guide"));
  expect(extensions.activePluginGuide()).toBe("private-suggestion");
  await render(true, false, "");
  expect(container.textContent).toContain("private-command");
  expect(button("Setup guide").getAttribute("aria-expanded")).toBe("true");
  expect(suggestion.disabled).toBe(true);
  await render(true, true);
  expect(manual.disabled).toBe(true);
  expect(button("Remove").disabled).toBe(true);
  await render(true);
  expect(button("Added").disabled).toBe(true);
  await click(global);
  expect(scope).toHaveBeenCalledWith("global");
  expect(refresh).toHaveBeenCalledWith("global");
  await click(suggestion);
  await click(manual);
  await click(button("Remove"));
  expect(add.mock.calls).toEqual([["private-suggestion"], []]);
  expect(remove.mock.calls).toEqual([["private-removable"]]);
  expect(seen).toContainEqual({ scope: "project", installed: true, disabled: true });
  check(report);
  await apply({});
  expect(input.placeholder).toBe("opencode-wakatime");
  expect(get("input")).toBe(input);
  expect(input.value).toBe("private-edited");
  expect(button("Hide setup").getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector("[data-installed]")).toBeNull();
});

test("untyped edits cannot replace menu writes, rename destructive actions or override access checks", () => {
  for (const part of ["delete", "duplicate", "stopSharing"]) {
    for (const edit of [{ label: "View" }, { action: () => {} }, { visible: false }, { render: () => null }]) {
      const result = plan({ inventory: { entry: { menu: { [part]: edit } } } });
      expect(result.report.features.some(item => item.error)).toBe(true);
    }
  }
  for (const part of ["add", "package"]) {
    const change = { plugins: { [part]: { disabled: false } } };
    expect(plan(change).report.features.some(item => item.error)).toBe(true);
  }
});
