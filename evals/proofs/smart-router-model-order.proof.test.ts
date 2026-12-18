import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { smartRouterModelOrderWorld } from "../worlds/smart-router-model-order.ts";

const test = spec.world(smartRouterModelOrderWorld, {
  needs: { placement: "local" }, resources: { surfaces: ["web"], services: ["den", "mock"] }, timeout: 420_000,
});

test("an owner moves the model for summaries to first place without losing its tasks", async ({ world, user, step, probe, evidence }) => {
  const priority = (index: number) => ({ testId: `auto-router-priority-${index}` });
  const checkOrder = async (values: string[], tasks: string[]) => {
    for (const [index, value] of values.entries()) {
      await user.see(priority(index + 1), { value, timeoutMs: 60_000 });
    }
    const rows = await probe.dom('[data-testid="auto-router-model-row"]');
    for (const [index, task] of tasks.entries()) expect(rows.elements[index]?.text).toContain(task);
  };
  const original = ["Code review", "Research", "Summaries"];
  const reordered = ["Summaries", "Code review", "Research"];
  await step("before: an existing router starts with priorities spaced by ten", async () => {
    await checkOrder(["10", "20", "30"], original);
    await user.screenshot();
  });
  await step("move the last model first and restore gaps without losing the new order", async () => {
    await user.type(priority(3), "10", { replace: true });
    const save = await probe.dom('[data-testid="auto-router-save"]:disabled');
    expect(save.elements).toHaveLength(1);
    await user.type(priority(3), "5", { replace: true });
    await user.press("Enter");
    await checkOrder(["5", "10", "20"], reordered);
    await user.click({ testId: "auto-router-renumber" });
    await checkOrder(["10", "20", "30"], reordered);
  });
  await step("after: custom priorities and each model’s tasks survive saving and reloading", async () => {
    const priorities = ["1000", "1001", "2000"];
    for (const [index, value] of priorities.entries()) {
      await user.type(priority(index + 1), value, { replace: true });
    }
    await user.click({ testId: "auto-router-save" });
    await user.see({ testId: "auto-router-open" }, { timeoutMs: 60_000 });
    await user.click({ testId: "auto-router-open" });
    await checkOrder(priorities, reordered);
    await user.reload();
    await checkOrder(priorities, reordered);
    const saved = await probe.api(world.den.admin, "/v1/org/auto-routers");
    const models = [world.rows[2], world.rows[0], world.rows[1]].map((row, index) => ({ ...row, priority: Number(priorities[index]) }));
    expect(saved.body).toMatchObject({ routers: [{ id: world.routerId, models, assignment: { everyone: true } }] });
    evidence.recordAssertionEvidence("Saved router", "Models kept their exact priorities and tasks, and everyone still has access.", saved.response.ok);
    await user.screenshot();
  });
});
