import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { moduleBoard, type Tree } from "../worlds/module-source.ts";

const test = spec.world(moduleBoard, { timeout: 180_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

function library(snapshot: Tree) {
  return snapshot.tree.children.find(node => node.id === "library")?.children.find(node => node.id === "library.view");
}

test("a reviewed board replaces Library, moves one card and loses write access independently of the app", async ({ world, agent, user, step, probe }) => {
  const button = (label: string) => ({ role: "button" as const, label });
  const title = "Sketch the workshop outline";
  const move = { role: "combobox" as const, label: "Move " + title };
  const heading = { role: "heading" as const, label: "Project board" };
  const card = 'select[aria-label="Move ' + title + '"]';
  const inProgress = 'section[aria-label="In progress"] ' + card;
  const ready = { timeoutMs: 45_000 };
  await user.resizeViewport({ width: 1430, height: 940, deviceScaleFactor: 1 });
  await step("open the native Library with the published board renderer", async () => {
    await user.see("composer", { editable: true, ...ready });
    await agent.run("library.open");
    await user.see(heading, ready);
    await user.see(move);
    const initial = await world.inspectUI();
    expect(library(initial)).toMatchObject({ owner: "board/kanban", mounted: true, visibility: "visible", displaced: { render: "native" } });
    expect(initial.state.services?.board).toContain("board.move@1");
    expect(JSON.stringify(initial)).not.toContain(title);
    expect((await probe.dom('section[aria-label="Ready"] ' + card + ":enabled")).elements).toHaveLength(1);
    await world.archive("board-initial", initial);
    await user.screenshot();
  });
  await step("move a card and read the committed state after restoring the native catalog", async () => {
    await user.click(move);
    await user.press("Escape");
    await user.press("i");
    await user.see({ text: "Moved to In progress." });
    expect((await probe.dom(inProgress)).elements).toHaveLength(1);
    await user.click(button("Show Library"));
    await user.see(button("Show board"));
    await user.notSee(move);
    await user.screenshot();
    await user.click(button("Show board"));
    await user.see(move);
    expect((await probe.dom(inProgress)).elements).toHaveLength(1);
  });
  await step("keep the board in the same app while the operator withdraws write access", async () => {
    world.restrictBoard();
    await user.click(button("Refresh board"));
    await user.see({ text: /View only\. Ask your administrator/ });
    expect((await probe.dom(inProgress + ":disabled")).elements).toHaveLength(1);
    expect((await probe.dom(".ow-board select:enabled")).elements).toHaveLength(0);
    await user.resizeViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await user.see(heading);
    const narrow = await probe.dom(".ow-board");
    expect(narrow.documentWidth).toBeLessThanOrEqual(narrow.viewportWidth + 1);
    await user.screenshot();
    await user.resizeViewport({ width: 1430, height: 940, deviceScaleFactor: 1 });
    const current = await world.inspectUI();
    expect(current.state.services?.board).toEqual(["board.list@1"]);
    await world.archive("board-restricted", current);
    expect(library(current)?.owner).toBe("board/kanban");
    await agent.run("modules.ui.preview", { revision: current.revision, edit: { feature: "board/kanban", enabled: false } });
    await user.see(button("Apply changes"));
    await user.click(button("Apply changes"));
    await user.see(button("Connectors"));
    await user.notSee(button("Apply changes"));
    await user.notSee(heading);
    await user.notSee(button("Show board"));
    const restored = await world.inspectUI();
    expect(restored.state.services?.board).toEqual(["board.list@1"]);
    expect(library(restored)).toMatchObject({ owner: "openwork", mounted: true });
    await world.archive("board-restored", restored);
    await user.screenshot();
  });
});
