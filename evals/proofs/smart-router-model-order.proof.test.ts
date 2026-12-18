import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { smartRouterModelOrderWorld } from "../worlds/smart-router-model-order.ts";

const test = spec.world(smartRouterModelOrderWorld, {
  needs: { placement: "local" }, resources: { surfaces: ["web"], services: ["den", "mock"] }, timeout: 420_000,
});

test("an owner moves the model for summaries to first place without losing its tasks", async ({ world, user, step, probe, evidence }) => {
  const grip = (index: number) => ({ testId: `auto-router-grip-${index}` });
  const mode = { testId: "auto-router-reorder" };
  const checkOrder = async (tasks: string[]) => {
    const rows = await probe.eventually(() => probe.dom('[data-testid="auto-router-model-row"]'), {
      within: 3_000, label: "the model rows reflect the move", until: (result) => tasks.every((task, index) => result.elements[index]?.text.includes(task)),
    });
    expect(rows.elements).toHaveLength(tasks.length);
    for (const [index, task] of tasks.entries()) expect(rows.elements[index].text).toContain(task);
  };
  const original = ["Code review", "Research", "Summaries"];
  const reordered = ["Summaries", "Code review", "Research"];
  await step("before: the summaries model is last and each model has its own tasks", async () => {
    await user.see(grip(3), { timeoutMs: 60_000 });
    await checkOrder(original);
    await user.screenshot();
  });
  await step("the task picker and keyboard moves preserve each row and Escape cancels", async () => {
    await user.click({ label: /Add task for Claude Sonnet/ });
    await probe.eventually(async () => (await probe.dom('[data-base-ui-portal]')).elements.some((popup) => popup.text.includes("Research")), {
      within: 5_000, label: "the task picker offers Research", until: Boolean,
    });
    await user.type({ label: /Tasks for Claude Sonnet/ }, "Editing");
    await user.press("Enter");
    await user.press("Escape");
    await user.click({ label: "Remove Editing" });
    await user.click(mode);
    await user.click(mode);
    await user.press("Tab");
    expect((await probe.dom('[data-testid="auto-router-grip-1"]:focus')).elements).toHaveLength(1);
    await user.click(grip(3));
    await user.press("Space");
    await user.press("ArrowUp");
    await checkOrder(["Code review", "Summaries", "Research"]);
    await user.press("Escape");
    await checkOrder(original);
    await user.press("Space");
    await user.press("ArrowUp");
    await user.press("Space");
    await checkOrder(["Code review", "Summaries", "Research"]);
    expect((await probe.dom('[data-testid="auto-router-grip-2"]:focus')).elements).toHaveLength(1);
  });
  await step("Reorder reveals move buttons on a narrow screen", async () => {
    await user.resizeViewport({ width: 580, height: 960, deviceScaleFactor: 1 });
    await user.click(mode);
    await user.click({ testId: "auto-router-down-2" });
    await checkOrder(original);
    await user.screenshot();
    await user.click(mode);
    await user.resizeViewport({ width: 1280, height: 960, deviceScaleFactor: 1 });
  });
  await step("drag the last model above the first", async () => {
    await user.see(grip(3));
    const handles = (await probe.dom('[data-testid^="auto-router-grip-"]')).elements;
    const last = handles[2].rect;
    await world.dragHandle(last.left + last.width / 2, last.top + last.height / 2, handles[0].rect.top + 2);
    await checkOrder(reordered);
    expect((await probe.dom('[data-testid="auto-router-grip-1"]:focus')).elements).toHaveLength(1);
  });
  await step("after: the summaries model is first after saving and reloading", async () => {
    await user.click({ testId: "auto-router-save" });
    await user.see({ testId: "auto-router-open" }, { timeoutMs: 60_000 });
    await user.click({ testId: "auto-router-open" });
    await user.see(grip(3), { timeoutMs: 60_000 });
    await user.reload();
    await user.see(grip(3), { timeoutMs: 60_000 });
    await checkOrder(reordered);
    const saved = await probe.api(world.den.admin, "/v1/org/auto-routers");
    const models = [world.rows[2], world.rows[0], world.rows[1]];
    expect(saved.body).toMatchObject({ routers: [{ id: world.routerId, models, assignment: { everyone: true } }] });
    evidence.recordAssertionEvidence("Saved router", "Models kept their tasks and everyone still has access.", saved.response.ok);
    await user.screenshot();
  });
});
