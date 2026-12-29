import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { quietUiData } from "../worlds/quiet-ui-data.ts";

const test = spec.world(quietUiData, { timeout: 180_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

test("a signed-out developer can hide and restore completed reads while typing", async ({ world, user, probe, evidence, step }) => {
  const draft = "Check the missing file";
  const revision = (number: number) => probe.eventually(world.inspectGroup, {
    label: "The workspace sees revision " + number, within: 12_000, until: view => view.uiData?.revision === number,
  });
  const row = (name: string) => '[data-text-step-row] [title$="/' + name + '.md"]';
  await step("before: a completed read and a missing file appear together", async () => {
    await user.see("composer", { editable: true, timeoutMs: 45_000 });
    await user.type("composer", "Review these notes");
    await user.press("Enter");
    await user.see({ text: "The notes are ready for review." }, { timeoutMs: 45_000 });
    await user.click({ role: "button", label: /Show steps/ });
    await user.click({ role: "button", label: /2 files/ });
    await user.type("composer", draft);
    expect(await world.focus()).toBe(true);
    expect((await probe.dom(row("brief"))).elements).toHaveLength(1);
    expect((await probe.dom(row("missing"))).elements).toHaveLength(1);
    await user.screenshot();
  });
  const before = await world.selection();
  await step("after: Quiet hides the completed read and keeps the failure and unsent draft", async () => {
    await world.change(2, "hideSuccessfulReads");
    const view = await revision(2);
    expect(view.choices).toContainEqual(expect.objectContaining({ target: "tools.group.results", selected: "data:quiet/reads" }));
    expect((await probe.dom(row("brief"))).elements).toHaveLength(0);
    expect((await probe.dom(row("missing"))).elements).toHaveLength(1);
    expect(await world.focus()).toBe(true);
    expect((await probe.composer()).draftText).toBe(draft);
    await user.screenshot();
  });
  await step("restoring all reads leaves the same editor ready for the next letter", async () => {
    await world.change(3, "all");
    await revision(3);
    expect((await probe.dom(row("brief"))).elements).toHaveLength(1);
    expect(await world.selection()).toEqual(before);
    expect(await world.focus()).toBe(true);
    await user.press("s");
    const { draftText: text } = await probe.eventually(() => probe.composer(), {
      label: "Typing continues in the same draft", within: 5_000, until: state => state.draftText === draft + "s",
    });
    evidence.recordAssertionEvidence("The draft stays editable without reloading", text, text === draft + "s");
    expect(text).toBe(draft + "s");
    await user.screenshot();
  });
});
