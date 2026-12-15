import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { composerComputerPickerWorld } from "../worlds/composer-computer-picker.ts";

const test = spec.world(composerComputerPickerWorld, { timeout: 600_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] } });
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
const addComputer = { testId: "composer-computer-add", role: "menuitem" } as const;
const setupDialog = { testId: "composer-computer-setup-dialog", role: "dialog" } as const;
const setupSelector = `[data-testid="${setupDialog.testId}"]`;
const setupRow = `${setupSelector} [data-testid="composer-computer-setup-row"]`;
const allowLab = { role: "button", label: /Allow access.*Lab VM/ } as const;
const localId = "this-computer";
const localName = "Studio Mac";
const buildName = "Build box";
const labName = "Lab VM";

test("a workspace member can choose which computer runs their chat from the header", async ({ world, user, probe, step, evidence }) => {
  const visibleRows = async (selector: string) => (await probe.dom(selector)).elements.filter(({ rect }) => rect.width > 0 && rect.height > 0);
  const seeHeaderSelection = async (id: string, name: string) => {
    await user.see({ ...headerButton, role: "button", label: new RegExp(`Where this chat runs: ${name}`) }, { timeoutMs: 20_000 });
    const selectedButton = `${headerButtonSelector}[data-computer-selected="${id}"][aria-label^="Where this chat runs: ${name}"]`;
    expect(await visibleRows(selectedButton)).toHaveLength(1);
    const visibleNames = (await visibleRows(`${selectedButton} > span`))
      // The DOM probe includes text from 1px screen-reader-only spans.
      .filter(({ rect }) => rect.width > 1 && rect.height > 1)
      .map(({ text }) => text)
      .filter(Boolean);
    expect(visibleNames).toEqual([name]);
    return visibleNames[0];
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
    const visibleName = await seeHeaderSelection(localId, localName);
    const composerButtons = (await probe.dom(`[data-composer-root] ${buttonSelector}`)).elements.length;
    evidence.recordAssertionEvidence("The header shows the current computer by name and has an accessible label", `Visible in the header: ${visibleName}; ${composerButtons} picker buttons in the message box.`, visibleName === localName && composerButtons === 0);
    expect(composerButtons).toBe(0);
    await user.screenshot();
  });

  await step("The menu opens below the header button and lists computers ready to use", async () => {
    await user.click(headerButton);
    await user.see(addComputer, { text: /Add a computer/ });
    const { menu, heading } = await seeMenuHeading();
    const [button] = await visibleRows(headerButtonSelector);
    const opensBelow = Boolean(button && menu.rect.top >= button.rect.bottom);
    expect(opensBelow).toBe(true);
    const [local] = await visibleRows(`${optionWithId(localId)}[aria-checked="true"]`);
    expect(local?.text).toContain(localName);
    const available = await visibleRows(`${optionSelector}[data-computer-group="available"][role="menuitemradio"]:not(${disabled})`);
    expect(available.length).toBeGreaterThanOrEqual(3);
    expect(await visibleRows(optionSelector)).toHaveLength(available.length);
    const [disclosure] = await visibleRows(`${menuSelector} [data-testid="${showMore.testId}"]`);
    const separators = await visibleRows(`${menuSelector} [role="separator"]`);
    const [separator] = separators;
    const [add] = await visibleRows(`${menuSelector} [data-testid="${addComputer.testId}"]:not(${disabled})`);
    expect(separators).toHaveLength(1);
    if (!disclosure || !separator || !add) throw new Error("Expected Show more, a separator and the Add a computer footer.");
    const pickableFirst = available.every(({ rect }) => heading.rect.bottom <= rect.top && rect.bottom <= disclosure.rect.top);
    expect(pickableFirst).toBe(true);
    expect(disclosure.rect.bottom).toBeLessThanOrEqual(separator.rect.top);
    expect(separator.rect.bottom).toBeLessThanOrEqual(add.rect.top);
    expect(add.rect.bottom).toBeLessThanOrEqual(menu.rect.bottom);
    const menuItems = await visibleRows(`${menuSelector} :is([role="menuitem"], [role="menuitemradio"])`);
    expect(menuItems.at(-1)?.text).toContain("Add a computer");
    for (const hidden of [world.lab.label, world.unsupported.label, "Needs setup", "not supported yet"]) {
      expect(menu.text).not.toContain(hidden);
    }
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
    evidence.recordAssertionEvidence("Ready computers come first and setup has its own footer", `${available.length} pickable rows; Build box labels: ${details.join(" / ")}. No Lab VM or Archive VM; Add a computer is below the separator.`, opensBelow && pickableFirst && distinguishable);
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
    const { menu } = await seeMenuHeading();
    expect(menu.text).not.toContain(world.lab.label);
    expect(menu.text).not.toContain(world.unsupported.label);
    const [separator] = await visibleRows(`${menuSelector} [role="separator"]`);
    expect(scratch && separator && scratch.rect.bottom <= separator.rect.top).toBe(true);
    evidence.recordAssertionEvidence("An older computer is hidden until Show more is opened", `${world.scratch.label} appears above the Add a computer footer and can still run the chat.`, Boolean(scratch));
    await user.screenshot();
  });

  await step("The header names the chosen Build box", async () => {
    await clickComputer(world.build.id);
    const state = await seeSelection(world.build.id, buildName);
    expect(state.selectedId).not.toBe(world.duplicate.id);
    evidence.recordAssertionEvidence("The header button and server agree which Build box runs the chat", `${localName} → ${buildName}; HTTP ${state.httpStatus} confirms the chosen row, not its duplicate.`, state.selectedId === world.build.id);
    await user.screenshot();
  });

  await step("Add a computer shows Lab VM and what it needs", async () => {
    const before = await world.computerState();
    expect(before.computers.find(computer => computer.id === world.lab.id)).toMatchObject({ selectable: false, unavailableCode: "computer_not_allowed", canAllowAccess: true });
    expect(before.computers.find(computer => computer.id === world.unsupported.id)).toMatchObject({ selectable: false, unavailableCode: "not_available_yet" });
    await user.click(headerButton);
    await user.click(addComputer);
    await user.see({ ...setupDialog, label: /Add a computer/ });
    await probe.eventually(async () => (await visibleRows(menuSelector)).length === 0, { within: 5_000, label: "computer menu closes" });
    await user.see({ text: "Not allowed" });
    await user.see(allowLab, { text: /Allow access/ });
    const labRow = `${setupRow}[data-computer-id="${world.lab.id}"]`;
    const [row] = await visibleRows(labRow);
    const [action] = await visibleRows(`${labRow} button:not(${disabled})`);
    const [dialog] = await visibleRows(setupSelector);
    expect(row?.text).toContain(labName);
    expect(row?.text).toContain("Not allowed");
    expect(action?.text).toContain("Allow access");
    expect(dialog?.text).toContain("Add another computer");
    expect(dialog?.text).not.toContain(world.unsupported.label);
    evidence.recordAssertionEvidence("Setup offers access for Lab VM but excludes Archive VM", `${labName} is marked Not allowed and offers an enabled Allow access button.`, Boolean(row && action && dialog && !dialog.text.includes(world.unsupported.label)));
    await user.screenshot();
  });

  await step("Lab VM asks for consent and offers a working folder in the same dialog", async () => {
    await user.click(allowLab);
    await user.see({ ...setupDialog, label: /Allow access to Lab VM/ });
    const [dialog] = await visibleRows(setupSelector);
    expect(dialog?.text).toContain("read, change or delete files");
    expect(dialog?.text).toContain(`anywhere on ${labName}`);
    expect(await visibleRows(setupRow)).toHaveLength(0);
    await user.see({ testId: "composer-computer-allow-folder", role: "textbox", label: "Working folder" }, { editable: true, value: "/workspace" });
    evidence.recordAssertionEvidence("Lab VM explains what access permits before the member grants it", `${labName} discloses whole-computer access and offers /workspace as the working folder.`, Boolean(dialog?.text.includes(`anywhere on ${labName}`)));
    await user.screenshot();
  });

  await step("Granting access moves the chat to Lab VM without a reload", async () => {
    await user.click(allowLab);
    await probe.eventually(async () => (await visibleRows(setupSelector)).length === 0, { within: 20_000, label: "setup dialog closes after access is granted" });
    const state = await seeSelection(world.lab.id, labName);
    expect(state.computers.find(computer => computer.id === world.lab.id)).toMatchObject({ selectable: true, unavailableCode: null });
    await user.click(headerButton);
    const { menu } = await seeMenuHeading();
    expect(menu.text).not.toContain(world.unsupported.label);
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
