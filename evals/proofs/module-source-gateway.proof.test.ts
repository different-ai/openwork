import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { moduleSourceGateway } from "../worlds/module-source-gateway.ts";

const test = spec.world(moduleSourceGateway, { timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] } });

test("the microphone uses a separately installed server provider through the signed-in member's AI Gateway allowance", async ({ world, user, step, probe, evidence }) => {
  const click = (label: string) => user.click({ role: "button", label });
  await step("choose only the Gateway provider and capture a draft in the native composer", async () => {
    await user.navigate(world.home);
    await user.see("composer", { editable: true, timeoutMs: 45_000 });
    await user.see({ label: "Change model" }, { text: /Speech/, timeoutMs: 45_000 });
    await user.click("composer");
    await probe.eventually(() => probe.dom('[data-testid="composer-model-picker"]'), {
      label: "the member can use the composer outside the model picker", within: 10_000, until: dom => !dom.elements.length,
    });
    await user.see({ role: "button", label: "Customize app" }, { timeoutMs: 45_000 });
    await click("Customize app");
    await user.click({ role: "checkbox", label: /Team dictation \(AI Gateway\)/ });
    await user.screenshot();
    await click("Apply changes");
    await click("Dictate message");
    await user.see({ role: "button", label: "Stop dictation" });
    await world.recordSample();
    await click("Stop dictation");
    const draft = await probe.eventually(() => probe.composer(), {
      label: "Gateway transcription in the unsent draft", within: 35_000, until: value => /project notes/i.test(value.draftText),
    });
    expect(draft.userMessageCount).toBe(0);
    expect(world.clips).toHaveLength(1);
    await user.screenshot();
  });
  await step("confirm metering in the member's Gateway records and reject a second submission before inference", async () => {
    const first = await probe.eventually(world.usage, {
      label: "the member's one-cent limit is reached", within: 20_000, until: usage => usage.used === 10_000,
    });
    expect(first.requests).toEqual([{ status: 200, tokens: 1008, cost: 10_000 }]);
    expect(await world.repeat()).toBe(409);
    const final = await probe.eventually(world.usage, {
      label: "the Gateway recorded the refusal", within: 12_000, until: usage => usage.requests.some(row => row.status === 429),
    });
    expect(final.used).toBe(first.used);
    expect(final.requests).toEqual([...first.requests, { status: 429, tokens: 0, cost: 0 }]);
    expect(world.clips).toHaveLength(1);
    evidence.recordAssertionEvidence("A member-scoped Gateway grant settled one clip and rejected the second",
      world.mode + " · bytes " + world.clips.join(", ") + " · test units and prices · " + JSON.stringify(final),
      final.used === 10_000 && final.requests[1]?.status === 429 && final.requests[1].cost === 0 && world.clips.length === 1);
  });
});
