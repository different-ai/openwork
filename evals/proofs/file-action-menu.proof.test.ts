import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { fileActionMenuWorld, fileLink, fileName, namedEditor, prompt, remoteFileActionMenuWorld } from "../worlds/file-action-menu.ts";

const test = spec.world(fileActionMenuWorld, {
  resources: { surfaces: ["desktop"], services: ["den", "mock"], nativeReason: "Only Electron has a native browser layer, installed app associations and the local file save flow." },
  needs: { placement: "local", platform: "linux" },
  timeout: 480_000,
});

const link = { role: "link", text: fileLink } as const;
const actions = { role: "button", label: `File actions for ${fileName}` } as const;
const menuItem = (label: string) => ({ role: "menuitem", label } as const);
const openWith = menuItem("Open with");
const copy = menuItem("Save a copy…");
const editor = menuItem(namedEditor);

function tabIdFrom(result: unknown) {
  if (result && typeof result === "object" && "tab_id" in result && typeof result.tab_id === "string") return result.tab_id;
  throw new Error("The native browser did not open a tab.");
}

function pointOrFail(point: { x: number; y: number } | null) {
  if (point) return point;
  throw new Error("The workspace tree is not visible.");
}

test("a desktop user can act on a workspace file without losing the browser or opening the wrong app", async ({ world, user, agent, probe, step, evidence }) => {
  let tabId = "";
  const nativeView = async () => (await probe.browserState()).nativeViews.find(view => view.tabId === tabId);

  await step("when the workspace brief and the built-in browser are both open", async () => {
    await agent.run("session.open", { sessionId: world.session.sessionId });
    if (await probe.has("Not now")) await user.click({ role: "button", label: "Not now" });
    await user.see("composer", { timeoutMs: 60_000 });
    await agent.send(prompt);
    await user.see(link, { timeoutMs: 60_000 });
    tabId = tabIdFrom(await agent.run("browser.open_url", { url: world.browserUrl, provider: "builtin" }));
    await user.see({ placeholder: "Enter URL..." }, { timeoutMs: 30_000 });
    const view = await probe.eventually(nativeView, { within: 10_000, label: "the native page is above the app", until: value => value?.attached === true && value.visible && value.aboveApp });
    evidence.recordAssertionEvidence("The built-in page starts above the app", `Native page bounds: ${view?.bounds.width} × ${view?.bounds.height}.`, view?.visible === true);
    await user.screenshot();
  });

  await step("after: the file menu is usable where it overlaps the built-in browser", async () => {
    await user.rightClick(link);
    await user.see(copy);
    const area = await probe.eventually(world.menuOverlap, { within: 5000, label: "the menu crosses the native page", until: areas => (areas[0] ?? 0) > 0 });
    const state = await probe.eventually(nativeView, { within: 5000, label: "the native layer yields without closing the tab", until: value => Boolean(value && (!value.visible || !value.aboveApp)) });
    evidence.recordAssertionEvidence("The menu covers part of the same page without closing it", `Overlap: ${Math.round(area[0] ?? 0)} square pixels; browser tab still present: ${Boolean(state)}.`, Boolean(state));
    await user.screenshot();
  });

  await step("after: Arrow keys enter and leave Open with without dismissing the file menu", async () => {
    await user.see(openWith);
    await user.press("Home");
    await user.press("ArrowDown");
    await user.press("ArrowDown");
    await user.press("ArrowRight");
    await user.see(editor);
    const area = await probe.eventually(world.menuOverlap, { within: 5000, label: "the submenu also crosses the native page", until: areas => areas.length === 2 && areas.every(area => area > 0) });
    await user.screenshot();
    await user.press("ArrowLeft");
    await user.notSee(editor, { timeoutMs: 3000 });
    await user.see(openWith);
    evidence.recordAssertionEvidence("Both levels sit above the page and keyboard back leaves the file menu open", `Menu overlap: ${area.map(value => Math.round(value)).join(" and ")} square pixels.`, area.length === 2 && area.every(value => value > 0));
    await user.press("Escape");
    await user.notSee(copy, { timeoutMs: 3000 });
    await probe.eventually(nativeView, { within: 5000, label: "the same native page is visible again", until: value => value?.visible === true && value.aboveApp });
  });

  await step("after: Save a copy writes the exact local file bytes", async () => {
    await user.click(actions);
    await user.click(copy);
    const saved = await probe.eventually(world.readCopy, { within: 10_000, label: "the downloaded copy is complete", until: value => value?.identical === true });
    evidence.recordAssertionEvidence("The saved copy matches the local brief byte for byte", `${saved?.bytes} bytes, including the original line endings. The test supplies the save destination.`, saved?.identical === true);
    expect(saved?.identical).toBe(true);
  });

  await step("after: failure names the chosen editor and does not launch the default app or reveal the file", async () => {
    await user.click(actions);
    await user.hover(openWith);
    await user.see(editor);
    await world.removeNamedEditor();
    await user.click(editor);
    await user.see({ text: `Couldn't open ${fileName} with ${namedEditor}` });
    const failed = await world.readLaunches();
    expect(failed.named).toHaveLength(1);
    expect(failed.named[0]).toContain("proof-editor.desktop");
    expect(failed.fallbacks).toEqual([]);
    await user.screenshot();
    await user.click(actions);
    await user.click(menuItem("Open in default app"));
    const defaultLaunch = await probe.eventually(world.readLaunches, { within: 5000, label: "explicit default open reaches the fixture opener", until: value => value.fallbacks.length > 0 });
    expect(defaultLaunch.fallbacks).toHaveLength(1);
    evidence.recordAssertionEvidence("No other app was called until the user explicitly chose the default", `Chosen editor attempts: ${failed.named.length}; fallback calls after failure: ${failed.fallbacks.length}; calls after explicitly choosing default: ${defaultLaunch.fallbacks.length}.`, failed.named.length === 1 && failed.fallbacks.length === 0 && defaultLaunch.fallbacks.length === 1);
  });

  await step("after: Escape restores the exact workspace row and scrolling dismisses its file menu", async () => {
    await user.click(actions);
    await user.click(menuItem("Open in panel"));
    await user.click({ role: "button", label: "Show workspace files" });
    const opened = await probe.eventually(world.treeFocus, { within: 10_000, label: "the file row is visible", until: value => value.rowPoint !== null });
    await user.rightClickAt(pointOrFail(opened.rowPoint));
    await user.see(copy);
    await user.screenshot();
    await user.press("Escape");
    await user.notSee(copy, { timeoutMs: 3000 });
    const restored = await probe.eventually(world.treeFocus, { within: 5000, label: "focus returns to the same file row", until: value => value.active && value.tabIndex === "0" });
    await user.rightClickAt(pointOrFail(restored.rowPoint));
    await user.see(copy);
    const menuVisibleAt = performance.now();
    await probe.eventually(async () => performance.now() - menuVisibleAt, {
      within: 2000, label: "the tree has finished its opening focus scroll", until: elapsed => elapsed >= 100,
    });
    await user.wheelAt({ ...pointOrFail(restored.wheel), deltaY: 320 });
    await user.notSee(copy, { timeoutMs: 3000 });
    const scrolled = await probe.eventually(world.treeFocus, { within: 5000, label: "the workspace list scrolls", until: value => (value.scrollTop ?? 0) > (restored.scrollTop ?? 0) });
    evidence.recordAssertionEvidence("Escape restores the file row and scrolling closes its menu", `Row keyboard tab index: ${restored.tabIndex}; scroll moved from ${restored.scrollTop} to ${scrolled.scrollTop}.`, restored.active && restored.tabIndex === "0");
  });
});

const testRemote = spec.world(remoteFileActionMenuWorld, {
  resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
  needs: { placement: "local" },
  timeout: 240_000,
});

testRemote("a web user downloads the hosted workspace file without any desktop-only actions", async ({ world, user, agent, probe, step, evidence }) => {
  const download = menuItem("Download");
  await step("when the hosted workspace file is linked in chat", async () => {
    await agent.run("session.open", { sessionId: world.session.sessionId });
    await user.see("composer", { timeoutMs: 60_000 });
    await agent.send(prompt);
    await user.see(link, { timeoutMs: 60_000 });
    const existing = await world.readCopy();
    expect(existing).toBeNull();
    evidence.recordAssertionEvidence("The brief is linked but not downloaded yet", "No copy exists before using the file menu.", existing === null);
  });
  await step("then the browser menu offers Download instead of local desktop actions", async () => {
    await user.click(actions);
    await user.see(download);
    const localActions = await probe.dom('[role="menuitem"][aria-label="Save a copy…"], [role="menuitem"][aria-label="Open in default app"], [role="menuitem"][aria-label="Open with"]');
    expect(localActions.elements).toHaveLength(0);
    evidence.recordAssertionEvidence("The hosted file offers Download and no desktop-only actions", `Desktop-only menu items: ${localActions.elements.length}.`, localActions.elements.length === 0);
    await user.screenshot();
  });
  await step("after: Download saves the exact hosted workspace file bytes", async () => {
    await user.click(download);
    const saved = await probe.eventually(world.readCopy, { within: 10_000, label: "the browser has downloaded the complete brief", until: value => value?.identical === true });
    expect(saved?.identical).toBe(true);
    evidence.recordAssertionEvidence("The downloaded copy matches the hosted brief byte for byte", `${saved?.bytes} bytes, including the original line endings.`, saved?.identical === true);
  });
});
