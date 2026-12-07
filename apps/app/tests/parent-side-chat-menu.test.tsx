/** @jsxImportSource react */
import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";

const ownsDom = typeof window === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });
const { ParentSideChatMenu } = await import("../src/react-app/domains/session/chat/parent-side-chat-menu");
const { WorkbenchPaneHeader } = await import("../src/react-app/domains/session/chat/workbench-pane-header");
const { buildSessionMenuActions } = await import("../src/react-app/domains/session/sidebar/session-menu-actions");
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

test.each([
  { state: "empty", count: 0, statuses: {}, open: [] },
  { state: "idle", count: 2, statuses: { b: "error" }, open: [] },
  { state: "open", count: 2, statuses: { a: "waiting" }, open: ["a"] },
  { state: "working", count: 2, statuses: { b: "thinking", a: "error" }, open: [] },
  { state: "waiting", count: 2, statuses: { a: "thinking", b: "waiting" }, open: [] },
])("the utility trigger renders $state without duplicating visible-pane signals", async ({ state, statuses, open, count }) => {
  const onCreate = mock(() => {});
  const chats = [{ id: "a", title: "Research" }, { id: "b", title: "Notes" }].slice(0, count);
  await render(<ParentSideChatMenu chats={chats} statuses={statuses} openIds={new Set(open)}
    onUse={() => {}} onOpen={() => {}} onCreate={onCreate} />);
  const trigger = document.querySelector<HTMLButtonElement>(`[data-parent-side-chat-menu="${state}"]`);
  expect(trigger).not.toBeNull();
  if (!trigger) throw new Error("Missing trigger");
  expect(Boolean(trigger.querySelector('.bg-warning'))).toBe(state === "waiting");
  expect(Boolean(trigger.querySelector("[role=status]"))).toBe(state === "working");
  expect(Boolean(trigger.querySelector(".tabular-nums"))).toBe(count > 0);
  if (!count) {
    await act(async () => trigger.click());
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-slot=popover-content]")).toBeNull();
  }
});

test("the popover uses sibling buttons, retains idle archive, supports arrow navigation, and closes after the last row", async () => {
  const { useState } = await import("react");
  const b = { id: "b", title: "Open notes" };
  const draft = { id: "draft", title: "Draft", draft: true };
  const open = mock(() => {});
  const use = mock(() => {});
  const create = mock(() => {});
  const archived = mock(() => {});
  const discarded = mock(() => {});
  function Fixture() {
    const [chats, setChats] = useState([b, draft]);
    return <ParentSideChatMenu chats={chats} statuses={{ a: "waiting" }} openIds={new Set(["b", "draft"])} onUse={use}
      onOpen={open} onCreate={create}
      onArchive={id => { archived(id); setChats(items => items.filter(item => item.id !== id)); }}
      onDiscard={id => { discarded(id); setChats(items => items.filter(item => item.id !== id)); }} />;
  }
  await render(<Fixture />);
  expect(use).not.toHaveBeenCalled();
  await press("[data-parent-side-chat-menu]", "2 side chats");
  const popup = () => document.querySelector("[data-slot=popover-content]");
  expect(popup()?.querySelector('[role=listitem]')?.textContent).toContain("Open");
  expect(popup()?.querySelector("button button")).toBeNull();
  expect(popup()?.querySelector('[data-side-chat-row-action]')?.className).toContain("group-focus-within/row:opacity-100");
  expect(use).toHaveBeenCalledTimes(1);
  await press("[data-side-chat-row-select]", "Open notes", "ArrowDown");
  expect(document.activeElement?.getAttribute("aria-label")).toContain("Draft side chat");
  await press("[data-side-chat-row-select]", "Draft side chat", "ArrowDown");
  expect(document.activeElement?.hasAttribute("data-side-chat-new")).toBe(true);
  await press("[data-side-chat-row-action]", "Archive Open notes");
  expect(archived).toHaveBeenCalledWith("b");
  expect(popup()).not.toBeNull();
  await press("[data-side-chat-row-action]", "Discard draft side chat");
  expect(discarded).toHaveBeenCalledWith("draft");
  expect(popup()).toBeNull();
});

test("popovers close on selection, on an archive requiring a guard, and on Escape", async () => {
  const chat = { id: "side", title: "Waiting notes" };
  const onOpen = mock(() => {});
  const onArchive = mock(() => {});
  await render(<ParentSideChatMenu chats={[chat]} statuses={{ side: "waiting" }} openIds={new Set()}
    onUse={() => {}} onOpen={onOpen} onCreate={() => {}} onArchive={onArchive} />);
  const popup = () => document.querySelector("[data-slot=popover-content]");
  await press("[data-parent-side-chat-menu]");
  await press("[data-side-chat-row-select]", "Waiting notes", "Escape");
  expect(popup()).toBeNull();
  expect(document.activeElement?.hasAttribute("data-parent-side-chat-menu")).toBe(true);
  await press("[data-parent-side-chat-menu]");
  await press("[data-side-chat-row-select]", "Waiting notes");
  expect(onOpen).toHaveBeenCalledWith(chat);
  expect(popup()).toBeNull();
  await press("[data-parent-side-chat-menu]");
  await press("[data-side-chat-row-action]", "Archive Waiting notes");
  expect(onArchive).toHaveBeenCalledWith("side");
  expect(popup()).toBeNull();
});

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
    onArchive, onMoveToSidebar: moveToSidebar, onOpenAsMain: openAsMain,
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
  await press("[role=menuitem]", "Move to sidebar");
  expect(moveToSidebar).toHaveBeenCalledTimes(1);
  expect(openAsMain).not.toHaveBeenCalled();
  await openMenu();
  await press("[role=menuitem]", "Open as main chat");
  await press("button", "Open as main chat");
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
  expect(document.querySelector('[aria-label="Open as main chat"]')).toHaveProperty("disabled", true);
});
