/** @jsxImportSource react */
import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { MenuAction } from "../src/components/ui/action-menu-model";

const ownsDom = typeof window === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const { createRoot } = await import("react-dom/client");
const { ActionContextMenu } = await import("../src/components/ui/action-context-menu");
const { ActionMenuItems } = await import("../src/components/ui/action-menu-items");
const { serializeMenuActions } = await import("../src/components/ui/action-menu-model");
const { DropdownMenu, DropdownMenuContent } = await import("../src/components/ui/dropdown-menu");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");

let root: Root | undefined;
let container: HTMLElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  container.remove();
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const onRename = mock(() => {});
const actions: MenuAction[] = [
  { type: "item", id: "rename", label: "Rename", icon: <svg data-icon />, onSelect: onRename },
  { type: "item", id: "parent", label: "Return to parent", icon: <svg data-icon />, disabled: true, disabledReason: "The parent is archived" },
  { type: "item", id: "move", label: "Move to group", icon: <svg data-icon />, submenu: [{ type: "item", id: "sales", label: "Sales", icon: <svg data-icon /> }] },
  { type: "separator" },
  { type: "item", id: "delete", label: "Delete", icon: <svg data-icon />, variant: "destructive" },
];

async function render(children: React.ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<PlatformProvider value={{ ...createDefaultPlatform(), showContextMenu: undefined }}>{children}</PlatformProvider>));
}
const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const press = (target: Element, key: string, shiftKey = false) =>
  act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true })); });

test("the browser right-click menu has the desktop menu's rows and no icons", async () => {
  await render(<ActionContextMenu actions={actions} render={<button type="button" />}>Chat</ActionContextMenu>);
  await press(container.querySelector("button")!, "F10", true);
  const desktop = serializeMenuActions(actions).flatMap(item => item.type === "item" ? [{ label: item.label, enabled: item.enabled }] : []);
  expect(items().map(item => ({ label: item.textContent ?? "", enabled: item.getAttribute("aria-disabled") !== "true" }))).toEqual(desktop);
  expect(desktop[1]).toEqual({ label: "Return to parent (The parent is archived)", enabled: false });
  expect(document.querySelectorAll("[data-icon]").length).toBe(0);
  expect(document.querySelectorAll('[role="separator"]').length).toBe(1);
  expect(items()[2]?.getAttribute("aria-haspopup")).toBe("menu");
  await act(async () => items()[0]?.click());
  expect(onRename).toHaveBeenCalledTimes(1);
});

test("a button's menu keeps its icons and the reason below the row", async () => {
  await render(<DropdownMenu open><DropdownMenuContent><ActionMenuItems actions={actions} variant="dropdown" /></DropdownMenuContent></DropdownMenu>);
  expect(items().map(item => item.textContent)).toEqual(["Rename", "Return to parent", "Move to group", "Delete"]);
  expect(document.querySelectorAll("[data-icon]").length).toBe(4);
  expect(document.body.textContent).toContain("The parent is archived");
});
