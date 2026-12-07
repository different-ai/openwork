import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { focusPaneComposerSoon } = await import("../src/react-app/domains/session/chat/workbench-pane-focus");
afterAll(async () => { await GlobalRegistrator.unregister(); });
const frames = (count: number) => new Promise<void>((resolve) => {
  let left = count;
  const tick = () => { left -= 1; if (left <= 0) resolve(); else requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
});

function editor() {
  const element = document.createElement("div");
  element.setAttribute("contenteditable", "true");
  element.setAttribute("data-composer-editor", "");
  return element;
}

test("a new side chat's composer gets the cursor once it mounts, not the main one", async () => {
  document.body.innerHTML = '<div data-workbench-pane="primary"></div><div data-workbench-pane="secondary" data-workbench-pane-focused="true"></div>';
  const main = editor();
  document.querySelector('[data-workbench-pane="primary"]')?.append(main);
  main.focus();

  focusPaneComposerSoon("secondary");
  await frames(3);
  const side = editor();
  document.querySelector('[data-workbench-pane="secondary"]')?.append(side);
  await frames(3);

  expect(document.activeElement).toBe(side);
});

test("cancelling leaves focus alone", async () => {
  document.body.innerHTML = '<div data-workbench-pane="secondary" data-workbench-pane-focused="true"></div>';
  const cancel = focusPaneComposerSoon("secondary");
  cancel();
  const side = editor();
  document.querySelector('[data-workbench-pane="secondary"]')?.append(side);
  await frames(3);
  expect(document.activeElement).not.toBe(side);
});

test("opening a side chat waits for the palette, including when the dialog stays mounted", async () => {
  document.body.innerHTML = '<div data-workbench-pane="secondary" data-workbench-pane-focused="true"></div><div role="dialog"><input /></div>';
  const side = editor();
  document.querySelector("[data-workbench-pane]")?.append(side);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  dialog.getClientRects = () => [new DOMRect(0, 0, 100, 100)];
  const search = document.querySelector("input")!;
  search.focus();
  const cancel = focusPaneComposerSoon("secondary");
  try {
    await frames(3);
    expect(document.activeElement === search).toBe(true);
    dialog.setAttribute("data-state", "closed");
    await frames(3);
    expect(document.activeElement === side).toBe(true);
  } finally { cancel(); }
});

test("opening a side chat preserves typing in another field", async () => {
  document.body.innerHTML = '<div data-workbench-pane="secondary" data-workbench-pane-focused="true"></div><textarea></textarea>';
  document.querySelector("[data-workbench-pane]")?.append(editor());
  const input = document.querySelector("textarea")!;
  input.focus();
  const cancel = focusPaneComposerSoon("secondary");
  try {
    await frames(3);
    expect(document.activeElement === input).toBe(true);
  } finally { cancel(); }
});

test("a pending side chat waits for its own editor even when another side chat is ready", async () => {
  document.body.innerHTML = '<div data-workbench-pane="secondary"></div><div data-workbench-pane="secondary" data-workbench-pane-focused="true"></div>';
  const [background, selected] = document.querySelectorAll("[data-workbench-pane]");
  const other = editor();
  background.append(other);
  const cancel = focusPaneComposerSoon("secondary");
  try {
    await frames(3);
    expect(document.activeElement === other).toBe(false);
    const target = editor();
    selected.append(target);
    await frames(3);
    expect(document.activeElement === target).toBe(true);
  } finally { cancel(); }
});
