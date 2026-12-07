import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { backgroundTasksComposer } from "../worlds/background-tasks-shimmer.ts";

const test = spec.world(backgroundTasksComposer, {
  timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["mock", "den"] }, needs: { commands: ["bun"] },
});

test("the composer recovers two running commands after reload and removes each at exit", async ({ world, user, probe, step }) => {
  const rows = async () => (await probe.dom("[data-background-task-command]")).elements.length;
  const count = (expected: number) => probe.eventually(rows, { within: 20_000, label: `${expected} running commands`, until: actual => actual === expected });
  await step("before: one command is running", async () => {
    await user.see("composer", { editable: true, timeoutMs: 60_000 });
    await user.type("composer", world.report.prompt);
    await user.click("Run task");
    await user.see({ text: world.report.started }, { timeoutMs: 60_000 });
    expect(await count(1)).toBe(1);
  });
  await step("after: both commands remain visible when the chat reopens", async () => {
    await user.type("composer", world.images.prompt);
    await user.click("Run task");
    expect(await count(2)).toBe(2);
    await user.reload();
    expect(await count(2)).toBe(2);
    await user.screenshot();
  });
  await step("each command wakes the chat with its own result after reload", async () => {
    await user.notSee({ text: world.report.wake });
    await user.notSee({ text: world.images.wake });
    await world.release(world.report);
    expect(await count(1)).toBe(1);
    await user.see({ text: world.report.wake }, { timeoutMs: 30_000 });
    await user.notSee({ text: world.images.wake });
    await world.release(world.images);
    expect(await count(0)).toBe(0);
    await user.see({ text: world.images.wake }, { timeoutMs: 30_000 });
    await user.screenshot();
  });
});
