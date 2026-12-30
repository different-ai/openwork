import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { firstLaunchIntroWorld } from "../worlds/first-launch-intro.ts";

const test = spec.world(firstLaunchIntroWorld, {
  timeout: 420_000,
  resources: { surfaces: ["desktop"], services: ["den"],
    nativeReason: "The intro plays only on the first launch of the desktop app, on an empty desktop profile." },
});

const intro = "[data-first-launch-intro]";
const wait = { timeoutMs: 45_000 };

test("a person opening OpenWork for the first time is shown in, once", async ({ user, probe, evidence, step }) => {
  await step("the intro plays while the app gets ready behind it", async () => {
    await user.see({ text: "Welcome to OpenWork" }, wait);
    await user.screenshot();
    const seen = (await probe.dom(intro)).elements.length;
    evidence.recordAssertionEvidence("The intro is on screen", `${seen} intro on an empty profile`, seen === 1);
    expect(seen).toBe(1);
  });
  await step("after: it settles into the chat box, ready to type", async () => {
    await probe.eventually(async () => (await probe.dom(intro)).elements.length, {
      within: 45_000, label: "the intro finishes", until: (count) => count === 0,
    });
    await user.see("composer", wait);
    await user.press("h");
    const typed = (await probe.dom("[data-composer-editor]")).elements[0]?.text ?? "";
    evidence.recordAssertionEvidence("Typing goes straight to the chat box", `The chat box reads "${typed}"`, typed === "h");
    expect(typed).toBe("h");
    await user.screenshot();
  });
  await step("opening the app again goes straight to work", async () => {
    await user.reload();
    await user.see("composer", wait);
    const seen = (await probe.dom(intro)).elements.length;
    evidence.recordAssertionEvidence("The intro does not come back", `${seen} intros after reopening`, seen === 0);
    expect(seen).toBe(0);
    await user.screenshot();
  });
});
