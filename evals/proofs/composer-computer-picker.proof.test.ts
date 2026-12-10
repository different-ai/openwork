import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { composerComputerPickerWorld } from "../worlds/composer-computer-picker.ts";

const test = spec.world(composerComputerPickerWorld, { timeout: 300_000, resources: { surfaces: ["appWeb"], services: ["den"] } });
const headerButton = { testId: "composer-computer-picker" };
const buttonSelector = `[data-testid="${headerButton.testId}"]`;
const headerButtonSelector = `[data-session-header] [data-session-header-computer-slot="primary"] ${buttonSelector}`;
const menuSelector = "[data-composer-computer-menu]";
const menuHeading = "Run this chat on";
const optionTestId = "composer-computer-option";
const optionSelector = `${menuSelector} [data-testid="${optionTestId}"]`;
const optionWithId = (id: string) => `${optionSelector}[data-computer-id="${id}"]`;
const disabled = ':disabled, [aria-disabled="true"], [data-disabled]';
const showMore = { testId: "composer-computer-show-more", role: "menuitem" } as const;
const showUnsupported = { testId: "composer-computer-show-unsupported", role: "menuitem" } as const;
const labAction = { testId: "composer-computer-action", role: "menuitem" } as const;
const allowDialog = { testId: "composer-computer-allow-dialog", role: "dialog" } as const;
const localId = "this-computer";
const localName = "Studio Mac";
const buildName = "Build box";
const labName = "Lab VM";

test("a workspace member can choose which computer runs their chat from the header", async ({ world, user, probe, step, evidence }) => {
  const visibleRows = async (selector: string) => (await probe.dom(selector)).elements.filter(({ rect }) => rect.width > 0 && rect.height > 0);
  const seeHeaderSelection = async (id: string, name: string) => {
    await user.see({ ...headerButton, role: "button", label: new RegExp(`Where this chat runs: ${name}`) }, { timeoutMs: 20_000 });
    const buttons = await visibleRows(`${headerButtonSelector}[data-computer-selected="${id}"][aria-label^="Where this chat runs: ${name}"]`);
    expect(buttons.map(button => button.text)).toEqual([""]);
  };
  const seeSelection = async (id: string, name: string) => {
    await seeHeaderSelection(id, name);
    const state = await world.computerState();
    expect(state.selectedId).toBe(id);
    return state;
  };
  const seeMenuHeading = async () => {
    await user.see({ text: menuHeading });
    const [menu] = await visibleRows(menuSelector);
    const [heading] = await visibleRows(`${menuSelector} > :first-child`);
    if (!menu || !heading) throw new Error("Expected the open computer menu and its heading.");
    expect(heading.text).toContain(menuHeading);
    expect(heading.rect.top).toBeGreaterThanOrEqual(menu.rect.top);
    expect(heading.rect.bottom).toBeLessThanOrEqual(menu.rect.bottom);
    return { menu, heading };
  };
  const clickComputer = async (id: string) => {
    const [target] = await visibleRows(optionWithId(id));
    const rows = await visibleRows(optionSelector);
    const index = target ? rows.findIndex(row => row.rect.top === target.rect.top && row.rect.left === target.rect.left) : -1;
    expect(index).toBeGreaterThanOrEqual(0);
    await user.click({ testId: optionTestId, nth: index });
  };

  await step("The header button names the computer running this chat", async () => {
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
  });

  await step("The menu opens below the header button with pickable computers first", async () => {
    await user.click(headerButton);
    await user.see(labAction, { text: /Allow access/ });
    const { menu, heading } = await seeMenuHeading();
    const [button] = await visibleRows(headerButtonSelector);
    const opensBelow = Boolean(button && menu.rect.top >= button.rect.bottom);
    expect(opensBelow).toBe(true);
    expect(await visibleRows(`${optionWithId(localId)}[aria-checked="true"]`)).toHaveLength(1);
    const [needsSetup] = await visibleRows(`${menuSelector} [data-testid="composer-computer-group-needs-setup"]`);
    expect(needsSetup?.text).toContain("Needs setup");
    const available = await visibleRows(`${optionSelector}[data-computer-group="available"][role="menuitemradio"]:not(${disabled})`);
    expect(available.length).toBeGreaterThanOrEqual(3);
    const pickableFirst = available.every(({ rect }) => heading.rect.bottom <= rect.top && needsSetup && rect.bottom <= needsSetup.rect.top);
    expect(pickableFirst).toBe(true);
    const rows = await visibleRows(`${optionSelector}, ${menuSelector} [data-testid="${labAction.testId}"]`);
    const rowText = rows.map(row => row.text).join("\n");
    expect(rowText).not.toContain("Settings > Devices");
    expect(rowText).not.toContain("Not allowed yet.");
    const details = await Promise.all([world.build.id, world.duplicate.id].map(async id => {
      const rowSelector = `${optionWithId(id)}[data-computer-group="available"]`;
      const [name] = await visibleRows(`${rowSelector} [title="${buildName}"]`);
      const [label] = await visibleRows(`${rowSelector} [data-testid="composer-computer-differentiator"]`);
      if (!name || !label) throw new Error("Expected each Build box to show a name and a right-hand label.");
      expect(name.text).toContain(buildName);
      expect(label.rect.left).toBeGreaterThan(name.rect.right);
      return label.text;
    }));
    const distinguishable = details.every(Boolean) && new Set(details).size === 2;
    expect(distinguishable).toBe(true);
    evidence.recordAssertionEvidence("Pickable computers come first and the two Build boxes can be told apart", `${available.length} pickable rows before Needs setup; Build box labels: ${details.join(" / ")}.`, opensBelow && pickableFirst && distinguishable);
    await user.screenshot();
  });

  await step("Show more reveals a computer that was not recently active", async () => {
    await user.see(showMore, { text: /Show \d+ more/ });
    const disclosure = `${menuSelector} [data-testid="${showMore.testId}"]`;
    expect(await visibleRows(`${disclosure}[aria-expanded="false"]`)).toHaveLength(1);
    expect(await visibleRows(optionWithId(world.scratch.id))).toHaveLength(0);
    await user.click(showMore);
    await user.see({ testId: "composer-computer-group-inactive" }, { text: /Not recently active/ });
    const [scratch] = await visibleRows(`${optionWithId(world.scratch.id)}[data-computer-group="inactive"]:not(${disabled})`);
    expect(scratch?.text).toContain(world.scratch.label);
    expect(await visibleRows(`${disclosure}[aria-expanded="true"]`)).toHaveLength(1);
    await seeMenuHeading();
    evidence.recordAssertionEvidence("An older computer is hidden until Show more is opened", `${world.scratch.label} appears and can still run the chat.`, Boolean(scratch));
    await user.screenshot();
  });

  await step("A computer that cannot run chats stays behind its own disclosure", async () => {
    await user.click(showMore);
    await user.see(showUnsupported, { text: /\b1 not supported yet\b/ });
    const disclosure = `${menuSelector} [data-testid="${showUnsupported.testId}"]`;
    expect(await visibleRows(`${disclosure}[aria-expanded="false"]`)).toHaveLength(1);
    expect(await visibleRows(optionWithId(world.unsupported.id))).toHaveLength(0);
    await user.click(showUnsupported);
    const [unsupported] = await visibleRows(`${optionWithId(world.unsupported.id)}[data-computer-group="unsupported"]:is(${disabled})`);
    expect(unsupported?.text).toContain(world.unsupported.label);
    expect(unsupported?.text).toContain("Not supported");
    expect(await visibleRows(`${disclosure}[aria-expanded="true"]`)).toHaveLength(1);
    await seeMenuHeading();
    evidence.recordAssertionEvidence("A computer that cannot run chats never becomes a choice", `${world.unsupported.label} only appears under 1 not supported yet and is disabled.`, Boolean(unsupported));
    await user.screenshot();
  });

  await step("The header names the chosen Build box", async () => {
    await clickComputer(world.build.id);
    const state = await seeSelection(world.build.id, buildName);
    expect(state.selectedId).not.toBe(world.duplicate.id);
    evidence.recordAssertionEvidence("The header button and server agree which Build box runs the chat", `${localName} → ${buildName}; HTTP ${state.httpStatus} confirms the chosen row, not its duplicate.`, state.selectedId === world.build.id);
    await user.screenshot();
  });

  await step("Lab VM asks for consent and offers a working folder", async () => {
    const before = await world.computerState();
    const lab = before.computers.find(computer => computer.id === world.lab.id);
    expect(lab).toMatchObject({ selectable: false, unavailableCode: "computer_not_allowed", canAllowAccess: true });
    await user.click(headerButton);
    await user.see(labAction, { text: /Allow access/ });
    const [action] = await visibleRows(`${menuSelector} [data-testid="${labAction.testId}"][data-computer-id="${world.lab.id}"][data-computer-group="needs_setup"][data-computer-action="allow_access"]:not(${disabled})`);
    expect(action?.text).toContain(labName);
    await user.hover(labAction);
    await user.see({ testId: "composer-computer-detail" }, { text: /let your OpenWork apps use this computer/ });
    await user.click(labAction);
    const dialogSelector = `[data-testid="${allowDialog.testId}"]`;
    await user.see({ ...allowDialog, label: /Allow access to Lab VM/ });
    const [dialog] = await visibleRows(dialogSelector);
    expect(dialog?.text).toContain("run commands and read, change or delete files");
    expect(dialog?.text).toContain(`anywhere on ${labName}`);
    await user.see({ testId: "composer-computer-allow-folder", role: "textbox", label: "Working folder" }, { editable: true, value: "/workspace" });
    evidence.recordAssertionEvidence("Lab VM explains what access permits before the member grants it", `${labName} discloses whole-computer access and offers /workspace as the working folder.`, Boolean(dialog?.text.includes(`anywhere on ${labName}`)));
    await user.screenshot();
  });

  await step("Granting access moves the chat to Lab VM", async () => {
    await user.click({ role: "button", label: "Allow access" });
    const state = await seeSelection(world.lab.id, labName);
    expect(state.computers.find(computer => computer.id === world.lab.id)).toMatchObject({ selectable: true, unavailableCode: null });
    await user.click(headerButton);
    await seeMenuHeading();
    const checked = await visibleRows(`${optionSelector}[aria-checked="true"]`);
    const [checkedLab] = await visibleRows(`${optionWithId(world.lab.id)}[data-computer-group="available"][aria-checked="true"]`);
    expect(checked).toHaveLength(1);
    expect(checkedLab?.text).toContain(labName);
    evidence.recordAssertionEvidence("Lab VM is checked and the server confirms where the chat runs", `HTTP ${state.httpStatus} confirms ${labName}; it is the only checked computer.`, Boolean(checkedLab) && checked.length === 1 && state.selectedId === world.lab.id);
    await user.screenshot();
  });

  await step("Switching to Studio Mac moves the chat back to this computer", async () => {
    await clickComputer(localId);
    const restored = await seeSelection(localId, localName);
    evidence.recordAssertionEvidence("The header button and server agree the chat is back on this computer", `${labName} → ${localName}; HTTP ${restored.httpStatus} confirms the chat runs on ${localName}.`, restored.selectedId === localId);
    await user.screenshot();
  });
});
