import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { moduleStudio } from "../worlds/module-studio.ts";

const test = spec.world(moduleStudio, { timeout: 240_000, resources: { surfaces: ["appWeb"], services: ["den"] } });
const ready = { timeoutMs: 45_000 };

test("a member can review a draft in Studio after the owner publishes it from the CLI", async ({ world, user, agent, step, probe, evidence }) => {
  const access = { role: "button", label: "Check workspace access" } as const;
  const draft = "Please could you send over the notes by Friday.";
  const editor = '[data-module-library="studio"] [data-composer-editor][contenteditable="true"]';
  await step("before: the member's Library has no Studio composer", async () => {
    await user.resizeViewport({ width: 1240, height: 860, deviceScaleFactor: 1 });
    await probe.eventually(() => agent.actions(), {
      label: "Library is available", within: 45_000, until: items => Array.isArray(items) && items.some(item => item.id === "library.open"),
    });
    await agent.run("library.open");
    await user.see({ text: "Library" }, ready);
    await user.notSee(access);
    const before = (await probe.dom(editor)).elements.length;
    evidence.recordAssertionEvidence("No example is installed by default", `Studio composers: ${before}`, before === 0);
    expect(before).toBe(0);
    await user.screenshot();
  });
  await step("the owner publishes Studio and the member reviews its permissions", async () => {
    expect(await world.publish()).toMatchObject({ moduleId: "studio", changed: true, revision: 1 });
    await user.see({ text: "Check which of the listed models you can use." }, ready);
    await user.see({ text: "Send input to the listed models." });
    await user.see({ text: "Read your draft when you run an action." });
    const hidden = (await probe.dom(editor)).elements.length === 0;
    evidence.recordAssertionEvidence("Publication alone cannot mount Studio", "Revision 1 awaits the member’s decision.", hidden);
    expect(hidden).toBe(true);
    await user.screenshot();
    await user.click({ role: "button", label: "Allow module" });
    await user.see(access, ready);
  });
  await step("the agent checks workspace access without sending a draft to a model", async () => {
    await user.type({ role: "textbox", label: "Studio" }, draft);
    const commands = await agent.actions();
    const accessId = Array.isArray(commands) && commands.find(item => item.id.startsWith("module.studio.check-access.library."))?.id;
    if (!accessId) throw new Error("Studio's inventory action is missing.");
    const result = await agent.run(accessId);
    expect(result).toMatchObject({ text: expect.stringMatching(/^Current member: verified\nAgents listed: \d+\nComputers listed: \d+$/) });
    await user.see({ text: /Current member: verified/ }, ready);
    evidence.recordAssertionEvidence("Checking access uses only the member's inventory", `Model calls: ${world.drafts().length}`, !world.drafts().length);
    expect(world.drafts()).toEqual([]);
    await user.screenshot();
  });
  await step("the member cancels sharing and keeps their text", async () => {
    await user.click({ role: "textbox", label: "Studio" });
    await user.press("Enter");
    await user.see({ role: "button", label: "Share draft" }, ready);
    expect((await probe.dom('[role="alertdialog"]')).elements[0]?.text).toContain(draft);
    await user.screenshot();
    await user.click({ role: "button", label: "Cancel" });
    await user.see({ role: "textbox", label: "Studio" }, { ...ready, editable: true });
    expect((await probe.dom(editor)).elements[0]?.text).toBe(draft);
    evidence.recordAssertionEvidence("Cancel kept the draft private", `Model calls: ${world.drafts().length}`, !world.drafts().length);
    expect(world.drafts()).toEqual([]);
  });
  await step("after: the suggestion appears beside the original editable draft", async () => {
    await user.click({ role: "textbox", label: "Studio" });
    await user.press("Enter");
    await user.click({ role: "button", label: "Share draft" });
    await user.see({ text: "Please send the notes by Friday." }, ready);
    const original = (await probe.dom(editor)).elements[0]?.text;
    const sent = world.drafts();
    evidence.recordAssertionEvidence("Only the confirmed text reached the selected model", `Model calls: ${sent.length}. Draft: ${original}`, original === draft && sent.length === 1 && sent[0] === draft);
    expect(sent).toEqual([draft]);
    expect(original).toBe(draft);
    await user.screenshot();
  });
  await step("a model failure leaves the reviewed draft editable and does not retry", async () => {
    world.takeModelOffline();
    await user.click({ role: "textbox", label: "Studio" });
    await user.press("Enter");
    await user.click({ role: "button", label: "Share draft" });
    await user.see({ text: "Couldn’t run this action. Try again." }, ready);
    await user.see({ role: "textbox", label: "Studio" }, { ...ready, editable: true });
    const retained = (await probe.dom(editor)).elements[0]?.text;
    const calls = world.drafts();
    evidence.recordAssertionEvidence("Only one failed request; draft kept", `Attempts: ${calls.length}. Draft: ${retained}`, calls.length === 2 && retained === draft);
    expect(calls).toEqual([draft, draft]);
    expect(retained).toBe(draft);
    await user.screenshot();
  });
  await step("removing Studio withdraws its composer and commands from the open Library", async () => {
    expect(await world.remove()).toMatchObject({ revision: 2 });
    await probe.eventually(() => probe.dom(editor), { label: "Studio is gone", within: 30_000, until: value => !value.elements.length });
    await user.notSee(access);
    const commands = await agent.actions();
    if (!Array.isArray(commands)) throw new Error("Missing action catalog.");
    const remaining = commands.filter(item => item.id.startsWith("module.studio."));
    evidence.recordAssertionEvidence("Studio actions retired", `Commands left: ${remaining.length}`, !remaining.length);
    expect(remaining).toHaveLength(0);
    await user.screenshot();
  });
});
