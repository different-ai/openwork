import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { composerComputerPickerWorld } from "../worlds/composer-computer-picker.ts";

const test = spec.world(composerComputerPickerWorld, { timeout: 300_000, resources: { surfaces: ["appWeb"], services: ["den"] } });
const pill = { testId: "composer-computer-picker" };
const pillSelector = '[data-testid="composer-computer-picker"]';
const optionTestId = "composer-computer-option";
const optionSelector = `[data-testid="${optionTestId}"]`;
const optionWithId = (id: string) => `${optionSelector}[data-computer-id="${id}"]`;
const localId = "this-computer";
const localName = "Studio Mac";
const buildName = "Build box";
const scratchName = "Scratch VM";

test("a workspace member can choose and verify which computer their chat runs on", async ({ world, user, probe, step, evidence }) => {
  const dialogHeading = { testId: "composer-computer-group-inactive" };
  const visibleRows = async (selector: string) => (await probe.dom(selector)).elements.filter(({ rect }) => rect.width > 0 && rect.height > 0);
  const pillWithSelection = async (id: string, name: string) => {
    await user.see(pill, { text: name, timeoutMs: 20_000 });
    const rows = await visibleRows(`${pillSelector}[data-computer-selected="${id}"]`);
    expect(rows.map(row => row.text)).toEqual([name]);
    return rows.length === 1 ? id : null;
  };
  const clickComputer = async (id: string) => {
    const [target] = await visibleRows(optionWithId(id));
    const rows = await visibleRows(optionSelector);
    const index = target ? rows.findIndex(row => row.rect.top === target.rect.top && row.rect.left === target.rect.left) : -1;
    expect(index).toBeGreaterThanOrEqual(0);
    await user.click({ testId: optionTestId, nth: index });
  };

  let before: Awaited<ReturnType<typeof world.computerState>>;
  let pillBefore: string | null;
  let pillAfter: string | null;
  let serverAfter: string | null;

  await step("before: the chat is set to run on Studio Mac", async () => {
    await user.resizeViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
    await user.click({ testId: `sidebar-session-${world.chat.sessionId}` });
    await user.see("composer");
    before = await world.computerState();
    expect(before.status, `Local server returned HTTP ${before.httpStatus}: ${JSON.stringify({ status: before.status, selectedId: before.selectedId, lockedReason: before.lockedReason })}`).toBe("enabled");
    expect(before.selectedId).toBe(localId);
    expect(before.computers.find(computer => computer.id === localId)?.name).toBe(localName);
    pillBefore = await pillWithSelection(localId, localName);
    evidence.recordAssertionEvidence("The pill names this computer", `${localName} — ${pillBefore}`, pillBefore === localId);
    await user.screenshot();
  });

  await step("when the member opens the picker, recently active computers come first", async () => {
    await user.click(pill);
    await user.see({ testId: "composer-computer-group-recent" }, { text: "Recently active" });
    await user.see(dialogHeading, { text: "Not recently active" });
    const groups = ["recent", "inactive"] as const;
    const order = (await Promise.all(before.computers.flatMap(computer => groups.map(async group => {
      const [row] = await visibleRows(`${optionWithId(computer.id)}[data-computer-group="${group}"]`);
      if (!row) return null;
      expect(row.text).toMatch(/^\s*\S/);
      expect(row.text.startsWith(computer.name)).toBe(true);
      return { name: computer.name, group, top: row.rect.top };
    })))).flatMap(row => row ? [row] : []).sort((a, b) => a.top - b.top);
    const firstOldRow = order.findIndex(row => row.group === "inactive");
    const recentFirst = firstOldRow > 0 && order.slice(firstOldRow).every(row => row.group === "inactive");
    const olderHeading = '[data-testid="composer-computer-group-inactive"]';
    const selectableScratch = await visibleRows(`${olderHeading} ~ ${optionWithId(world.scratch.id)}[data-computer-group="inactive"]:not(:disabled, [aria-disabled="true"], [data-disabled])`);
    expect(order).toHaveLength((await visibleRows(optionSelector)).length);
    expect(recentFirst).toBe(true);
    expect(order.filter(row => row.name === buildName && row.group === "recent")).toHaveLength(2);
    expect(selectableScratch).toHaveLength(1);
    expect(selectableScratch[0]?.text).toContain(scratchName);
    evidence.recordAssertionEvidence("Recent computers are first and Scratch VM is selectable below them", `${order.map(row => `${row.name} (${row.group})`).join(" → ")}; ${scratchName} selectable: ${selectableScratch.length === 1}.`, recentFirst && selectableScratch.length === 1);
    await user.screenshot();
  });

  await step("the two Build box rows show different details", async () => {
    const details = { testId: "composer-computer-differentiator" };
    await user.see(details);
    await user.see({ ...details, nth: 1 });
    const texts = await Promise.all([world.build.id, world.duplicate.id].map(async id => {
      const rows = await visibleRows(`${optionWithId(id)} [data-testid="${details.testId}"]`);
      expect(rows).toHaveLength(1);
      return rows[0]?.text ?? "";
    }));
    expect(texts.every(Boolean)).toBe(true);
    expect(new Set(texts).size).toBe(2);
    evidence.recordAssertionEvidence("The two Build box rows have different differentiator text", texts.join(" / "), texts.every(Boolean) && new Set(texts).size === 2);
  });

  await step("after: the pill names the selected Build box", async () => {
    await clickComputer(world.build.id);
    pillAfter = await pillWithSelection(world.build.id, buildName);
    evidence.recordAssertionEvidence("The computer shown on the pill changed", `${pillBefore} → ${pillAfter}`, pillBefore === localId && pillAfter === world.build.id);
    await user.screenshot();
  });

  await step("the chat server confirms which Build box will run this chat", async () => {
    await user.see(pill, { text: buildName });
    const state = await world.computerState();
    serverAfter = state.selectedId;
    expect(before.selectedId).toBe(localId);
    expect(serverAfter).toBe(world.build.id);
    expect(serverAfter).not.toBe(world.duplicate.id);
    evidence.recordAssertionEvidence("The server changed the target for this chat", `HTTP ${before.httpStatus} → ${state.httpStatus}; selectedId: ${before.selectedId} → ${serverAfter}.`, before.selectedId === localId && serverAfter === world.build.id);
  });

  await step("after: reselecting Studio Mac moves the chat back to this computer", async () => {
    await user.click(pill);
    await user.see(dialogHeading, { text: "Not recently active" });
    await clickComputer(localId);
    const pillRestored = await pillWithSelection(localId, localName);
    const restored = await world.computerState();
    expect(restored.selectedId).toBe(localId);
    evidence.recordAssertionEvidence("The pill and the server agree the chat is back on this computer", `Pill: ${pillAfter} → ${pillRestored}; server: ${serverAfter} → ${restored.selectedId} (HTTP ${restored.httpStatus}).`, pillRestored === localId && restored.selectedId === localId);
    await user.screenshot();
  });
});
