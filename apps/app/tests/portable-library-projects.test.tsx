/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import type { ClientApp, ClientFeatures, ClientSource, UI } from "@openwork/ui/modules";

const ownDOM = !GlobalRegistrator.isRegistered;
if (ownDOM) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const { LibraryCategories, LibraryToolbar } = await import("../src/react-app/domains/settings/pages/library-toolbar");
const { ExtensionCard } = await import("../src/react-app/design-system/extension-card");
const { SidebarProvider } = await import("../src/components/ui/sidebar");
const { SidebarContext } = await import("../src/react-app/domains/session/sidebar/app-sidebar-provider");
const { ChatGroupsSection } = await import("../src/react-app/domains/session/sidebar/chat-groups-section");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
const { chatGroupIndex, matchSections } = await import("../src/react-app/domains/session/sidebar/chat-groups");

let folder: string;
const copies: ClientSource[] = [];
async function copySource(target: string, change?: (dir: string) => Promise<void>): Promise<ClientSource> {
  const cli = fileURLToPath(new URL("../../../packages/module-host/source/cli.mjs", import.meta.url));
  const dir = join(folder, change ? "edited-" + target : target);
  await promisify(execFile)(process.execPath, [cli, "eject", target, dir]);
  if (change) await change(dir);
  const spec = JSON.parse(await readFile(join(dir, "openwork.json"), "utf8"));
  const { default: features }: { default: ClientFeatures } = await import(join(dir, spec.client));
  return { ...spec, entry: spec.client, features, files: [], digest: "fixture" };
}
beforeAll(async () => {
  folder = await mkdtemp(fileURLToPath(new URL("./.portable-children-", import.meta.url)));
  for (const target of ["library.toolbar.categories.item", "library.inventory.entry", "sidebar.projects.groups.heading"]) {
    copies.push(await copySource(target));
  }
});
afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownDOM) await GlobalRegistrator.unregister();
});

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
const show = (node: ReactNode) => act(async () => root.render(<PublicParts environment={environment}>{node}</PublicParts>));
const click = (button: HTMLElement) => act(async () => button.click());
const noop = () => {};
function get(selector: string) {
  const node = container.querySelector<HTMLElement>(selector);
  if (!node) throw new Error("Missing " + selector);
  return node;
}
async function apply(sources: ClientSource[], edits?: UI) {
  const app: ClientApp = { id: "office", name: "Office", version: "1", sources: edits ? [
    ...sources, { id: "another", name: "Another", version: "1", digest: "test", permissions: [], entry: "extra.tsx", files: [], features: {}, exports: edits },
  ] : sources };
  const { parts, report } = compose(app, { app, workspaceId: "test", recording: false });
  expect(report.features.every(item => !item.error)).toBe(true);
  await act(async () => host.commit(parts));
  return report;
}

test("the ejected category is the guided and plain filter button, leaving native search focus and selection alone", async () => {
  const onFilter = mock(noop);
  const toolbar = (filter: "all" | "skill") => show(
    <LibraryToolbar filter={filter} models={false} onFilter={onFilter} needsSignIn={1} onlyNeedsSignIn={false}
      toggleSignIn={noop} browsing={false} restricted query="calendar" onSearch={noop}
      onAdd={noop} onBrowse={noop} onBack={noop} busy={false} warning={null} />,
  );
  const skills = () => {
    const node = [...container.querySelectorAll("button")].find(item => item.textContent === "Skills");
    if (!node) throw new Error("Missing skills filter");
    return node;
  };
  await toolbar("all");
  const input = container.querySelector("input");
  if (!input) throw new Error("Missing search input");
  input.focus();
  input.setSelectionRange(1, 4);
  const native = skills().outerHTML;
  await apply(copies);
  expect(host.read("library.toolbar.categories.item")?.render?.owner).toBe("my-library-category/layout");
  expect(skills().outerHTML).toBe(native);
  expect(skills().className).toContain("rounded-md");
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([1, 4]);
  const owned = skills();
  owned.focus();
  await click(owned);
  expect(onFilter).toHaveBeenCalledWith("skill");
  await toolbar("skill");
  expect(skills()).toBe(owned);
  expect(document.activeElement).toBe(owned);
  expect(owned.getAttribute("aria-pressed")).toBe("true");
  await apply([]);
  expect(skills().getAttribute("aria-pressed")).toBe("true");
  expect(get("input")).toBe(input);
  await show(<LibraryCategories filter="skill" models={false} onFilter={onFilter} />);
  const plain = skills().outerHTML;
  await apply(copies);
  expect(skills().outerHTML).toBe(plain);
  expect(skills().className).toContain("rounded-full");
  expect(skills().className).toContain("bg-foreground");
});

test("editing and then removing only the copied category leaves another owned row mounted and focused", async () => {
  const edited = await copySource("library.toolbar.categories.item", async dir => {
    const file = join(dir, "LibraryCategory.tsx");
    const source = await readFile(file, "utf8");
    await writeFile(file, source.replace("{label}", "{label}{selected && <strong aria-hidden> ✓</strong>}"));
  });
  const onFilter = mock(noop);
  await show(<>
    <LibraryCategories filter="skill" models={false} onFilter={onFilter} />
    <ExtensionCard name="Tool" description="Summary" onClick={noop} />
  </>);
  const others = copies.filter(item => item.id !== edited.id);
  await apply(others);
  const original = get("button[aria-pressed=true]").outerHTML;
  const details = get("[data-library-row]");
  details.focus();
  await apply([...others, edited]);
  expect(get("button[aria-pressed=true] strong").textContent).toBe(" ✓");
  expect(document.activeElement).toBe(details);
  await click(get("button[aria-pressed=true]"));
  expect(onFilter).toHaveBeenCalledWith("skill");
  await apply(others);
  expect(get("button[aria-pressed=true]").outerHTML).toBe(original);
  expect(get("[data-library-row]")).toBe(details);
  expect(host.read("library.inventory.entry")?.render?.owner).toBe("my-library-entry/layout");
});

test("the ejected Library row keeps host actions, eligibility and protected status exactly once", async () => {
  const details = mock(noop);
  const connect = mock(noop);
  const row = (connecting = false) => show(<ExtensionCard name="Private item" description="Private description"
    connecting={connecting} onClick={details} nextActionLabel="Continue" onNextAction={connect}
    statusChip={{ label: "Needs setup", tone: "setup" }} />);
  await row();
  const markup = () => container.innerHTML.replace(/id="base-ui-_r_[a-z0-9]+_"/g, 'id="base-ui-generated"');
  const native = markup();
  const report = await apply(copies);
  expect(host.read("library.inventory.entry")?.render?.owner).toBe("my-library-entry/layout");
  expect(markup()).toBe(native);
  expect(JSON.stringify(report)).not.toContain("Private");
  await click(get("[data-library-row]"));
  await click(get("[aria-label=Continue]"));
  expect(details).toHaveBeenCalledTimes(1);
  expect(connect).toHaveBeenCalledTimes(1);
  await row(true);
  expect(get("[data-library-row]").hasAttribute("disabled")).toBe(true);
  expect(container.querySelector("[aria-label=Continue]")).toBeNull();
  await row();
  await apply([], { library: { inventory: { entry: { render: ({ slots }) => <aside>{slots.details}{slots.badge}</aside> } } } });
  expect(host.errors("library.inventory.entry")).toBe(1);
  expect(markup()).toBe(native);
  await apply([], { library: { inventory: { entry: { render: ({ slots }) => (
    <aside>{slots.details}{slots.badge}<div>{slots.badge}</div>{slots.actions}</aside>
  ) } } } });
  expect(host.errors("library.inventory.entry")).toBe(1);
  expect(container.querySelectorAll("[data-library-status]")).toHaveLength(1);
  expect(markup()).toBe(native);
  await apply([]);
  expect(host.errors("library.inventory.entry")).toBe(0);
  await click(get("[aria-label=Continue]"));
  expect(connect).toHaveBeenCalledTimes(2);
});

test("the copied project heading preserves disclosure, focus and the native sibling controls", async () => {
  const index = chatGroupIndex([], {}, undefined, [{ id: "private-id", label: "Private project", links: [] }]);
  const controls = { scope: "private-scope", targets: null, select: noop };
  await show(<PlatformProvider value={createDefaultPlatform()}><SidebarProvider>
    <SidebarContext.Provider value={{
      projects: true, selectedWorkspaceId: "test", selectedSessionId: null, developerMode: false, newTaskDisabled: false,
      connectingWorkspaceId: null, workspaceConnectionStateById: {}, onSelectWorkspace: noop, onOpenSession: noop,
      onCreateTaskInWorkspace: noop, onCreateSplitTaskInWorkspace: noop, onOpenRenameWorkspace: noop,
      onRevealWorkspace: noop, onForgetWorkspace: noop, isSessionArchived: () => false, expandWorkspace: noop,
      toggleWorkspaceExpanded: noop, expandedWorkspaceIds: new Set(), sessionNumberShortcutOs: "macos",
      sessionNumberShortcutByTarget: new Map(),
    }}>
      <ChatGroupsSection index={{ ...index, key: "private-key", readable: true, sections: matchSections(index.groups) }}
        entries={[]} renderChat={() => null} renderSideChat={() => null}
        controls={{ ...controls, homeId: "test" }} editor={null} setEditor={noop} renderActions={() => null} renderDraft={() => null} />
    </SidebarContext.Provider>
  </SidebarProvider></PlatformProvider>);
  const selector = "[data-chat-groups] > div:first-child > button";
  const title = { sidebar: { projects: { groups: { heading: { label: "Sections" } } } } };
  expect(container.querySelector(selector)).toBeNull();
  const clean = get("[data-chat-groups]").cloneNode(true);
  await apply([], title);
  const native = get(selector).outerHTML;
  const sibling = get("[data-chat-section] button:last-child");
  sibling.focus();
  const report = await apply(copies, title);
  expect(host.read("sidebar.projects.groups.heading")?.render?.owner).toBe("my-project-groups-heading/layout");
  expect(JSON.stringify(report)).not.toContain("private-");
  expect(get(selector).outerHTML).toBe(native);
  expect(document.activeElement).toBe(sibling);
  const toggle = get(selector);
  toggle.focus();
  await click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(toggle);
  await apply(copies, { sidebar: { projects: { groups: { heading: {
    label: "Collections", icon: () => <i data-custom-icon />,
  } } } } });
  expect(get(selector)).toBe(toggle);
  expect(toggle.textContent).toBe("Collections");
  expect(toggle.querySelector("[data-custom-icon]")).not.toBeNull();
  await click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("Private project");
  const section = get("[data-chat-section]");
  expect(section.textContent).toBe("Private project");
  await apply(copies, { sidebar: { projects: { groups: { item: { empty: { label: "Drop a chat" } } } } } });
  expect(section.textContent).toBe("Private projectDrop a chat");
  await apply([]);
  expect(get("[data-chat-groups]").isEqualNode(clean)).toBe(true);
  expect(get("[data-chat-section] button:last-child")).toBe(sibling);
});
