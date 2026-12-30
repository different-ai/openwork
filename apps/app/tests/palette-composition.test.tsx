import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ReactNode } from "react";
import type { ClientExports } from "@openwork/ui/modules";

const ownsDom = typeof window === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
const config = await import("../src/react-app/domains/cloud/desktop-config-provider");
const { CommandPalette } = await import("../src/react-app/shell/command-palette");
const { COMMAND_PALETTE_RECENTS_KEY, loadPaletteRecents } = await import("../src/react-app/shell/command-palette-recents");
const { SessionSearchDialog } = await import("../src/react-app/shell/session-search-dialog");
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const noop = () => {};
function composition(changes: ClientExports) {
  const app = { id: "desk", name: "Desk", version: "1" };
  return compose({
    ...app,
    sources: [{ ...app, files: [], permissions: [], digest: "fixture", entry: "ui.tsx", features: {}, exports: changes }],
  }, { app, workspaceId: "test", recording: false });
}

function dialog() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const platform = createDefaultPlatform();
  const host = createPartHost();
  const environment = { host };
  cleanups.push(async () => { await act(async () => root.unmount()); container.remove(); });
  const draw = async (children: ReactNode, changes: ClientExports = {}) => {
    const { parts, report } = composition(changes);
    expect(report.features.some(feature => feature.error)).toBe(false);
    await act(async () => root.render(
      <PlatformProvider value={platform}>
        <PublicParts environment={environment} plan={parts}>{children}</PublicParts>
      </PlatformProvider>,
    ));
    return report;
  };
  return { draw, host };
}

function element<T extends HTMLElement = HTMLElement>(selector: string) {
  const result = document.querySelector<T>('[data-slot="command-dialog-popup"] ' + selector);
  if (!result) throw new Error("Missing dialog element " + selector);
  return result;
}
const input = () => element<HTMLInputElement>("input");
const type = async (value: string) => {
  const field = input();
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const key = async (key: string) => {
  await act(async () => { input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
};

test("runtime rejects attempts to replace preserved inputs, private labels or load actions", () => {
  const replace = { order: 1, render: () => null };
  const takeOver = { label: "Earlier chats", action: noop };
  const changes: ClientExports[] = [
    { palette: { input: replace } },
    { palette: { item: { name: replace } } },
    { search: { input: replace } },
    { search: { result: { workspace: replace } } },
    { search: { footer: { more: takeOver } } },
  ];
  for (const change of changes) {
    const { report, parts } = composition(change);
    expect(report.features[0].error).toBeTruthy();
    expect(parts.size).toBe(0);
  }
});

test("palette edits preserve native commands, disabled rows, back navigation and focused query on restore", async () => {
  const restrictions = spyOn(config, "useCheckDesktopRestriction").mockReturnValue(() => false);
  const recents = localStorage.getItem(COMMAND_PALETTE_RECENTS_KEY);
  localStorage.removeItem(COMMAND_PALETTE_RECENTS_KEY);
  cleanups.push(async () => {
    restrictions.mockRestore();
    if (recents === null) localStorage.removeItem(COMMAND_PALETTE_RECENTS_KEY);
    else localStorage.setItem(COMMAND_PALETTE_RECENTS_KEY, recents);
  });
  const { draw, host } = dialog();
  const close = mock(noop);
  const run = mock(noop);
  const blocked = mock(noop);
  const palette = <CommandPalette open developerMode={false} sessions={[]} onOpenSession={noop}
    onOpenExtensions={noop} onOpenSettings={noop} onCreateNewSession={noop} onClose={close}
    accessibleTargets={[{ id: "private-id", name: "private-name", kind: "file", value: "/private-path", preview: "private-preview" }]}
    extraItems={[
      { id: "run", title: "private-command", detail: "private-detail", searchText: "private-prompt", meta: "private-meta", action: run },
      { id: "locked", title: "Unavailable", disabled: true, action: blocked },
    ]} />;
  const observed: object[] = [];
  const change: ClientExports = { palette: {
    heading: { label: "Quick actions" },
    input: { placeholder: "Find actions", icon: () => <i data-lens /> },
    back: { label: "Go back", icon: () => <i data-back /> },
    group: { heading: { render: ({ group, native }) => group === "actions" ? "Commands" : native } },
    item: {
      name: { after: [{ id: "state", render: props => { observed.push(props); return props.disabled ? <i data-blocked /> : null; } }] },
      detail: { after: [{ id: "info", render: props => { observed.push(props); return null; } }] },
      hint: { after: [{ id: "meta", render: props => { observed.push(props); return null; } }] },
    },
    footer: { run: { label: "Activate" } },
  } };
  const report = await draw(palette, change);
  expect(element("h2").textContent).toBe("Quick actions");
  expect(input().placeholder).toBe("Find actions");
  expect(element("[data-lens]")).toBeTruthy();
  expect(element('[data-slot="command-group-label"]').textContent).toBe("Commands");
  expect(element('[data-slot="command-footer"]').textContent).toContain("Activate");
  await act(async () => element('[data-command-palette-item="locked"] [data-blocked]').click());
  expect(blocked).not.toHaveBeenCalled();
  expect(loadPaletteRecents()).toEqual([]);
  const openTargets = () => act(async () => element('[data-command-palette-item="accessible-items"]').click());
  await openTargets();
  expect(element("button").textContent).toBe("Go back");
  expect(element("[data-back]")).toBeTruthy();
  expect(element('[data-slot="command-item-detail"]').textContent).toContain("/private-path");
  await key("Backspace");
  await openTargets();
  await key("Escape");
  expect(close).not.toHaveBeenCalled();
  await type("private-prompt");
  const field = input();
  const row = element('[data-command-palette-item="run"]');
  expect(row.textContent).toContain("private-command");
  expect(observed.length).toBeGreaterThan(0);
  expect([...new Set(observed.flatMap(value => Object.keys(value)))].sort()).toEqual(["breadcrumb", "disabled", "group", "mode", "shortcut"]);
  expect(JSON.stringify([observed, report, host.samples("palette.item.name", 100)])).not.toContain("private-");
  await draw(palette);
  expect(input()).toBe(field);
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("private-prompt");
  expect(field.placeholder).toBe("Search actions and settings…");
  expect(document.querySelector("[data-lens]")).toBeNull();
  expect(element('[data-command-palette-item="run"]')).toBe(row);
  await act(async () => row.click());
  expect(run).toHaveBeenCalledTimes(1);
  expect(loadPaletteRecents()[0]).toBe("run");
});

test("session search preserves scoped results, Enter and focus while restoring individual parts", async () => {
  const { draw, host } = dialog();
  const close = mock(noop);
  const open = mock((_workspaceId: string, _sessionId: string) => {});
  const sessions = [
    { workspaceId: "private-a", sessionId: "private-id", title: "private-notes", workspaceTitle: "private-west", updatedAt: 20 },
    { workspaceId: "private-b", sessionId: "private-id", title: "private-notes", workspaceTitle: "private-east", updatedAt: 10 },
  ];
  const search = <SessionSearchDialog open sessions={sessions} onClose={close} onOpenSession={open} />;
  const observed: object[] = [];
  const change: ClientExports = { search: {
    heading: { label: "Find chats" },
    input: { placeholder: "Filter", icon: () => <i data-lens /> },
    group: { count: { render: ({ count }) => <i data-count={count} /> } },
    result: {
      symbol: { icon: () => <i data-mark /> },
      name: { after: [{ id: "kind", render: props => { observed.push(props); return <i data-kind={props.kind} />; } }] },
      workspace: { after: [{ id: "scope", render: props => { observed.push(props); return null; } }] },
      updated: { after: [{ id: "time", render: props => { observed.push(props); return null; } }] },
    },
    footer: { hint: { label: "Open with Enter" } },
  } };
  const report = await draw(search, change);
  expect(input().placeholder).toBe("Filter");
  expect(host.count("search.result.symbol")).toBe(2);
  expect(document.querySelectorAll('[data-kind="recent"]')).toHaveLength(2);
  expect(document.querySelectorAll("[data-mark]")).toHaveLength(2);
  expect(element("h2").textContent).toBe("Find chats");
  expect(element("[data-lens]")).toBeTruthy();
  await type("private-east");
  const field = input();
  expect(element("[data-count]").dataset.count).toBe("1");
  expect(element("[data-kind]").dataset.kind).toBe("title");
  expect(element('[data-slot="command-item"]').textContent).toContain("private-east");
  expect(observed.length).toBeGreaterThan(0);
  expect(observed.every(value => Object.keys(value).join() === "kind")).toBe(true);
  expect(JSON.stringify([observed, report, host.samples("search.result.name", 5)])).not.toContain("private-");
  await draw(search, { search: { footer: { hint: { label: "Open with Enter" } } } });
  expect(document.querySelector("[data-mark]")).toBeNull();
  expect(element('[data-slot="command-footer"]').textContent).toContain("Open with Enter");
  expect(input()).toBe(field);
  expect(field.placeholder).toBe("Search session titles…");
  expect(field.value).toBe("private-east");
  expect(document.activeElement).toBe(field);
  await key("Enter");
  expect(close).toHaveBeenCalledTimes(1);
  expect(open.mock.calls).toEqual([["private-b", "private-id"]]);
});

test("search loading and pagination stay host-controlled while changing the footer and empty state", async () => {
  const { draw } = dialog();
  const load = mock(noop);
  const search = (loading: boolean) => <SessionSearchDialog open sessions={[]} onClose={noop} onOpenSession={noop}
    loading={loading} onLoadMore={load} />;
  const change: ClientExports = { search: {
    empty: { render: ({ loading, native }) => loading ? "Checking history" : native },
    footer: { more: { label: "Earlier chats" } },
  } };
  await draw(search(true), change);
  expect(element('[data-slot="command-empty"]').textContent).toContain("Checking history");
  const more = element<HTMLButtonElement>("button");
  expect(more.textContent).toBe("Earlier chats");
  expect(more.disabled).toBe(true);
  await act(async () => more.click());
  expect(load).not.toHaveBeenCalled();
  await draw(search(false));
  expect(element("button")).toBe(more);
  expect(more.textContent).toBe("Search older chats");
  expect(element('[data-slot="command-empty"]').textContent).toContain("No matches in loaded sessions.");
  await act(async () => more.click());
  expect(load).toHaveBeenCalledTimes(1);
});
