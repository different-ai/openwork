import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { composerComputerPickerWorld } from "../worlds/composer-computer-picker.ts";

const test = spec.world(composerComputerPickerWorld, { timeout: 300_000, resources: { surfaces: ["appWeb"], services: ["den"] } });
const headerButton = { testId: "composer-computer-picker" };
const buttonSelector = `[data-testid="${headerButton.testId}"]`;
const headerButtonSelector = `[data-session-header] [data-session-header-computer-slot="primary"] ${buttonSelector}`;
const menuSelector = "[data-composer-computer-menu]";
const optionTestId = "composer-computer-option";
const optionSelector = `[data-testid="${optionTestId}"]`;
const optionWithId = (id: string) => `${optionSelector}[data-computer-id="${id}"]`;
const localId = "this-computer";
const localName = "Studio Mac";
const buildName = "Build box";
const scratchName = "Scratch VM";

test("a workspace member can choose which computer runs their chat from the header", async ({ world, user, probe, step, evidence }) => {
  const inactiveHeading = { testId: "composer-computer-group-inactive" };
  const visibleRows = async (selector: string) => (await probe.dom(selector)).elements.filter(({ rect }) => rect.width > 0 && rect.height > 0);
  const seeHeaderSelection = async (id: string, name: string) => {
    const label = new RegExp(`^Where this chat runs: ${name}\\. OpenWork is (?:not )?connected\\.$`);
    await user.see({ ...headerButton, role: "button", label }, { timeoutMs: 20_000 });
    const buttons = await visibleRows(`${headerButtonSelector}[data-computer-selected="${id}"][aria-label^="Where this chat runs: ${name}."]`);
    expect(buttons.map(button => button.text)).toEqual([""]);
  };
  const clickComputer = async (id: string) => {
    const [target] = await visibleRows(optionWithId(id));
    const rows = await visibleRows(optionSelector);
    const index = target ? rows.findIndex(row => row.rect.top === target.rect.top && row.rect.left === target.rect.left) : -1;
    expect(index).toBeGreaterThanOrEqual(0);
    await user.click({ testId: optionTestId, nth: index });
  };

  const before = await step("before: the header button shows where this chat runs", async () => {
    await user.resizeViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
    await user.click({ testId: `sidebar-session-${world.chat.sessionId}` });
    await user.see("composer");
    const state = await world.computerState();
    expect(state.status, `Chat server returned HTTP ${state.httpStatus}: ${JSON.stringify({ status: state.status, selectedId: state.selectedId, lockedReason: state.lockedReason })}`).toBe("enabled");
    expect(state.selectedId).toBe(localId);
    expect(state.computers.find(computer => computer.id === localId)?.name).toBe(localName);
    await seeHeaderSelection(localId, localName);
    const composerButtons = (await probe.dom(`[data-composer-root] ${buttonSelector}`)).elements.length;
    evidence.recordAssertionEvidence("The icon-only header button names the current computer for screen readers", `${localName}; ${composerButtons} picker buttons in the message box.`, composerButtons === 0);
    expect(composerButtons).toBe(0);
    await user.screenshot();
    return state;
  });

  await step("the menu opens below the header button with recently active computers first", async () => {
    await user.click(headerButton);
    await user.see({ testId: "composer-computer-group-recent" }, { text: "Recently active" });
    await user.see(inactiveHeading, { text: "Not recently active" });
    const [button] = await visibleRows(headerButtonSelector);
    const [menu] = await visibleRows(menuSelector);
    const opensBelow = Boolean(button && menu && menu.rect.top >= button.rect.bottom);
    expect(opensBelow).toBe(true);
    expect(await visibleRows(`${optionWithId(localId)}[aria-checked="true"]`)).toHaveLength(1);
    const groups: Array<"recent" | "inactive"> = ["recent", "inactive"];
    const order = (await Promise.all(before.computers.flatMap(computer => groups.map(async group => {
      const [row] = await visibleRows(`${optionWithId(computer.id)}[data-computer-group="${group}"]`);
      if (!row) return null;
      expect(row.text.startsWith(computer.name)).toBe(true);
      return { name: computer.name, group, top: row.rect.top };
    })))).flatMap(row => row ? [row] : []).sort((a, b) => a.top - b.top);
    const firstOldRow = order.findIndex(row => row.group === "inactive");
    const recentFirst = firstOldRow > 0 && order.slice(firstOldRow).every(row => row.group === "inactive");
    const olderHeading = `[data-testid="${inactiveHeading.testId}"]`;
    const selectableScratch = await visibleRows(`${olderHeading} ~ ${optionWithId(world.scratch.id)}[data-computer-group="inactive"]:not(:disabled, [aria-disabled="true"], [data-disabled])`);
    expect(order).toHaveLength((await visibleRows(optionSelector)).length);
    expect(recentFirst).toBe(true);
    expect(order.filter(row => row.name === buildName && row.group === "recent")).toHaveLength(2);
    expect(selectableScratch).toHaveLength(1);
    expect(selectableScratch[0]?.text).toContain(scratchName);
    const details = await Promise.all([world.build.id, world.duplicate.id].map(async id => {
      const rows = await visibleRows(`${optionWithId(id)} [data-testid="composer-computer-differentiator"]`);
      expect(rows).toHaveLength(1);
      return rows[0]?.text ?? "";
    }));
    const distinguishable = details.every(Boolean) && new Set(details).size === 2;
    expect(distinguishable).toBe(true);
    evidence.recordAssertionEvidence("Recent computers come first, and the two Build boxes can be told apart", `${order.map(row => `${row.name} (${row.group})`).join(" → ")}; Build box details: ${details.join(" / ")}; ${scratchName} is selectable.`, opensBelow && recentFirst && distinguishable && selectableScratch.length === 1);
    await user.screenshot();
  });

  await step("the unavailable Lab VM says how to enable it in Settings > Devices", async () => {
    const devicesAction = { testId: "composer-computer-open-devices-settings" };
    const actionLabel = "Open Settings > Devices";
    await user.see({ ...devicesAction, role: "menuitem" }, { text: actionLabel });
    const [menu] = await visibleRows(menuSelector);
    const [row] = await visibleRows(`${menuSelector} ${optionWithId(world.lab.id)}:is(:disabled, [aria-disabled="true"])`);
    const [action] = await visibleRows(`${menuSelector} [role="menuitem"][data-testid="${devicesAction.testId}"]:not(:disabled, [aria-disabled="true"], [data-disabled])`);
    if (!menu || !row || !action) throw new Error("Expected the open menu to show a disabled Lab VM row and an enabled Settings > Devices action.");
    const hintFragments = ["Settings > Devices", "Allow my OpenWork apps to access this entire computer"];
    for (const fragment of hintFragments) expect(row.text).toContain(fragment);
    expect(before.computers.find(computer => computer.id === world.lab.id)?.unavailableCode).toBe("computer_not_allowed");
    const fullyVisible = [row, action].every(({ rect }) => rect.top >= menu.rect.top && rect.bottom <= menu.rect.bottom);
    expect(fullyVisible, "The Lab VM hint and settings action must both fit in the visible menu").toBe(true);
    evidence.recordAssertionEvidence("Lab VM is disabled and gives a next step", `${row.text}; ${action.text} is enabled.`, fullyVisible && hintFragments.every(fragment => row.text.includes(fragment)));
    await user.screenshot();
  });

  await step("after: the header button names the chosen Build box", async () => {
    await clickComputer(world.build.id);
    await seeHeaderSelection(world.build.id, buildName);
    const state = await world.computerState();
    expect(state.selectedId).toBe(world.build.id);
    expect(state.selectedId).not.toBe(world.duplicate.id);
    evidence.recordAssertionEvidence("The header button and server agree which Build box runs the chat", `${localName} → ${buildName}; HTTP ${state.httpStatus} confirms the chosen row, not its duplicate.`, state.selectedId === world.build.id);
    await user.screenshot();
  });

  await step("after: reselecting Studio Mac moves the chat back to this computer", async () => {
    await user.click(headerButton);
    await user.see(inactiveHeading, { text: "Not recently active" });
    await clickComputer(localId);
    await seeHeaderSelection(localId, localName);
    const restored = await world.computerState();
    expect(restored.selectedId).toBe(localId);
    evidence.recordAssertionEvidence("The header button and server agree the chat is back on this computer", `${buildName} → ${localName}; HTTP ${restored.httpStatus} confirms the chat runs on ${localName}.`, restored.selectedId === localId);
    await user.screenshot();
  });
});
