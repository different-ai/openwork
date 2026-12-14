/** @jsxImportSource react */
import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";

const ownsDom = typeof window === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });
const { WorkbenchPaneHeader } = await import("../src/react-app/domains/session/chat/workbench-pane-header");
const { buildOwnedSideChatMenuActions, buildSessionMenuActions } = await import("../src/react-app/domains/session/sidebar/session-menu-actions");
const { useSessionFindStore } = await import("../src/react-app/domains/session/surface/find-store");

let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
  useSessionFindStore.getState().closeFind();
  await act(async () => root?.unmount());
  document.body.replaceChildren();
});

async function render(node: React.ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(node));
}

async function press(selector: string, name?: string, key?: string) {
  const element = [...document.querySelectorAll<HTMLElement>(selector)].find(node => !name
    || (node.getAttribute("aria-label") ?? node.textContent ?? "").includes(name));
  if (!element) throw new Error(`Missing ${selector}: ${name}`);
  await act(async () => {
    if (key) {
      element.focus();
      element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    } else element.click();
  });
}

test("the side title and quick controls invoke side actions, never the main chat's", async () => {
  const target = { workspaceId: "other", sessionId: "side", title: "Side notes" };
  const archive = mock((_sessionId: string, _workspaceId: string) => {});
  const rename = mock((_sessionId: string, _workspaceId: string) => {});
  const remove = mock((_sessionId: string, _workspaceId: string) => {});
  const moveToSidebar = mock(() => {});
  const openAsMain = mock(() => {});
  const close = mock(() => {});
  const onArchive = () => archive(target.sessionId, target.workspaceId);
  const actions = buildSessionMenuActions({
    isPinned: false, isArchived: false, groups: [], assignedGroupId: null, onAssignGroup: () => {}, onTogglePin: () => {},
    onRename: () => rename(target.sessionId, target.workspaceId), onDelete: () => remove(target.sessionId, target.workspaceId),
    onArchive, onMoveToSidebar: moveToSidebar, onOpenAsMain: openAsMain, openAsMainLabel: "Open full screen",
  });
  await render(<WorkbenchPaneHeader pane="secondary" session={target} workspaceTitle="Other" showWorkspace={false} focused canFind
    actions={actions} parentSideChats onArchive={onArchive} onFocus={() => {}} onClose={close} onExpand={openAsMain} />);
  const openMenu = () => press("button", "Side notes: Session menu");
  await openMenu();
  await press("[role=menuitem]", "Find in conversation");
  expect(useSessionFindStore.getState().sessionId).toBe("side");
  await openMenu();
  await press("[role=menuitem]", "Rename");
  expect(rename).toHaveBeenCalledWith("side", "other");
  await openMenu();
  await press("[role=menuitem]", "Delete");
  expect(remove).toHaveBeenCalledWith("side", "other");
  await openMenu();
  await press("[role=menuitem]", "Make top-level chat");
  expect(moveToSidebar).toHaveBeenCalledTimes(1);
  expect(openAsMain).not.toHaveBeenCalled();
  await openMenu();
  await press("[role=menuitem]", "Open full screen");
  await press("button", "Open full screen");
  expect(openAsMain).toHaveBeenCalledTimes(2);
  await press("button", "Archive session");
  expect(archive).toHaveBeenCalledWith("side", "other");
  await press("button", "Close pane");
  expect(close).toHaveBeenCalledTimes(1);
});

test("a draft has no archive or title menu and cannot be opened as main", async () => {
  await render(<WorkbenchPaneHeader pane="secondary" session={{ sessionId: "draft", title: "Draft" }} workspaceTitle="Main"
    showWorkspace={false} focused onFocus={() => {}} onClose={() => {}} parentSideChats />);
  expect(document.querySelector('[aria-label="Archive session"]')).toBeNull();
  expect(document.querySelector('[aria-haspopup="menu"]')).toBeNull();
  expect(document.querySelector('[aria-label="Open full screen"]')).toHaveProperty("disabled", true);
});


test("owned sub-row menu exposes the useful pane actions without pinning or grouping", () => {
  const action = () => {};
  const items = buildOwnedSideChatMenuActions({ onOpenAdditionalPane: action, onCloseSidePane: action, onOpenAsMain: action,
    onMoveToSidebar: action, onRename: action, onArchive: action, onDelete: action }).filter(item => item.type === "item");
  expect(items.map(item => item.id)).toEqual(["open-additional-pane", "close-split", "open-as-main", "move-to-sidebar", "rename", "archive", "delete"]);
  expect(items.find(item => item.id === "open-as-main")?.label).toBe("Open full screen");
  expect(items[0]?.shortcutHint).toMatch(/^(⌥|Alt)$/);
});
