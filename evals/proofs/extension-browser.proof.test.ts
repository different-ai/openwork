import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { extensionBrowser } from "../worlds/extension-browser.ts";

const test = spec.world(extensionBrowser, {
  timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});
const ready = { timeoutMs: 45_000 };

test("a pilot reviewer can drive a live browser until the admin withdraws the provider", async ({ world, user, step, evidence }) => {
  await step("before taking control, the reviewer sees a live tab and the excluded teammate has neither extension", async () => {
    await user.resizeViewport({ width: 1260, height: 884, deviceScaleFactor: 1 });
    await user.navigate(world.home);
    await user.see({ text: "Review browser" }, ready);
    await user.click({ text: "Review browser" });
    await user.see({ text: "View only" }, ready);
    const others = await world.otherApps();
    expect(others).toHaveLength(0);
    expect(world.visits()).toBe(0);
    evidence.recordAssertionEvidence("The excluded teammate sees neither release", "Their catalog returned zero installations.", others.length === 0);
    await user.screenshot();
  });
  await step("after taking control, the reviewer opens the headland trail in the other browser", async () => {
    await user.click({ role: "button", label: "Take control" });
    await user.see({ text: "You have control" }, ready);
    await user.type({ label: "Address" }, "/headland", { replace: true });
    await user.press("Enter");
    await user.see({ label: "Address" }, { value: "https://coast.example/headland", ...ready });
    await user.see({ label: "Headland trail · Coast" }, ready);
    await expect.poll(world.trailFrames, { timeout: 10_000 }).toBeGreaterThan(2);
    expect(world.visits()).toBe(1);
    evidence.recordAssertionEvidence("The browser received one navigation", `${world.frames()} frames and ${world.visits()} navigation.`, world.visits() === 1);
    await user.screenshot();
  });
  await step("the admin removes access to the provider and the open tab clears without a refresh", async () => {
    await world.revoke();
    await user.see({ text: "Disconnected" }, ready);
    await user.notSee({ role: "button", label: "Release control" });
    await user.notSee({ label: "Headland trail · Coast" });
    await user.screenshot();
  });
});
