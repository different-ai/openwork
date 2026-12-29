import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { moduleFunctions } from "../worlds/module-source.ts";

const test = spec.world(moduleFunctions, { timeout: 240_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

test("a typed handoff reaches the approved services from both sales apps", async ({ world, user, step }) => {
  const button = (label: string) => ({ role: "button" as const, label });
  const click = (label: string) => user.click(button(label));
  const note = { role: "textbox" as const, label: "What should the next shift know?" };
  const draft = "The lamps arrive Tuesday. Call ahead before delivery.";
  const switchTo = async (label: string, link: string) => {
    await click("Switch OpenWork app");
    await user.click({ role: "menuitem", label });
    await user.see(button(link));
    await click("Shift handoff");
  };

  await user.resizeViewport({ width: 1320, height: 920, deviceScaleFactor: 1 });
  await step("save a handoff with the generated storage and blob calls", async () => {
    await user.see("composer", { editable: true, timeoutMs: 45_000 });
    await user.see(button("Visit reports"));
    await click("Shift handoff");
    await user.see({ text: "Office / seller" });
    await user.see({ text: "New note" });
    await user.type(note, draft);
    await user.see({ text: "Unsaved changes" });
    await click("Switch OpenWork app");
    await user.click({ role: "menuitem", label: "Field Sales" });
    await user.see({ text: "Finish the current action or save your edits before switching apps." });
    await user.see(note, { value: draft });
    expect((await world.inspectUI()).state.app.id).toBe("office");
    await click("Save handoff");
    await user.see({ text: "Saved version 1" });
    await user.see(note, { value: draft });
    const tree = await world.inspectUI();
    expect(tree.state.app.id).toBe("office");
    expect(tree.state.services?.handoff).toHaveLength(5);
    expect(tree.state.services?.handoff).not.toContain("gateway.chat@1");
    expect(JSON.stringify(tree)).not.toContain(draft);
    await world.archive("functions-office", tree);
    await user.screenshot();
  });
  await step("the local model fixture goes through the metered gateway exactly once", async () => {
    await click("Summarize");
    await user.see({ text: "The lamps arrive Tuesday · 1 test cent" });
    const usage = await world.usage();
    expect(usage).toMatchObject({ spent: 1, reserved: 0, charges: [{ member: "seller", mode: "chat", status: "settled" }] });
    await world.archive("functions-meter", usage);
    await user.screenshot();
  });
  await step("Field Sales reads the saved note and Office reopens without stale UI state", async () => {
    await switchTo("Field Sales", "Log a visit");
    await user.see({ text: "Field Sales / seller" });
    await user.see(note, { value: draft });
    await user.notSee({ text: "The lamps arrive Tuesday · 1 test cent" });
    await user.type(note, "Unload at the south door.", { replace: true });
    await click("Save handoff");
    await user.see({ text: "Saved version 2" });
    await world.archive("functions-field");
    await user.screenshot();
    await switchTo("Office", "Visit reports");
    await user.see(note, { value: "Unload at the south door." });
    await user.see({ text: "Saved version 2" });
    expect((await world.usage()).spent).toBe(1);
  });
  await step("revoking the member blocks the next generated read", async () => {
    world.revoke();
    await click("Reload saved");
    await user.see({ role: "alert", text: /Could not finish/ });
    await user.screenshot();
  });
});
