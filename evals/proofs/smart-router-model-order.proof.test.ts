import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { smartRouterModelOrderWorld } from "../worlds/smart-router-model-order.ts";

const test = spec.world(smartRouterModelOrderWorld, {
  needs: { placement: "local" }, resources: { surfaces: ["web"], services: ["den", "mock"] }, timeout: 420_000,
});

test("an owner moves the model for summaries to first place without losing its tasks", async ({ world, user, step, probe, evidence }) => {
  const second = { testId: "auto-router-position-2" };
  const checkFirst = async (task: string) => {
    await user.see(second, { timeoutMs: 60_000 });
    const rows = await probe.dom('[data-testid="auto-router-model-row"]');
    expect(rows.elements[0]?.text).toContain(task);
  };
  await step("before: the code review model wins a tie on Writing", async () => {
    await checkFirst("Code review");
    await user.screenshot();
  });
  await step("after: the summaries model is first after saving and reopening the router", async () => {
    await user.click(second);
    await user.press("Home");
    await user.press("Enter");
    await checkFirst("Summaries");
    await user.click({ testId: "auto-router-save" });
    await user.see({ testId: "auto-router-open" }, { timeoutMs: 60_000 });
    await user.click({ testId: "auto-router-open" });
    await checkFirst("Summaries");
    await user.reload();
    await checkFirst("Summaries");
    const saved = await probe.api(world.den.admin, "/v1/org/auto-routers");
    expect(saved.body).toMatchObject({ routers: [{ id: world.routerId, models: [...world.rows].reverse(), assignment: { everyone: true } }] });
    evidence.recordAssertionEvidence("Saved router", "Both models kept their tasks and everyone still has access.", saved.response.ok);
    await user.screenshot();
  });
});
