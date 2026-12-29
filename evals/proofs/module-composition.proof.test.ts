import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { moduleComposition } from "../worlds/module-composition.ts";

const test = spec.world(moduleComposition, { timeout: 200_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

test("the native editor, a one-button composer and the palette share an independent speech provider", async ({ world, user, probe, agent, evidence, step }) => {
  const button = (label: string) => ({ role: "button" as const, label });
  const add = async (id: string) => {
    expect(await world.propose(id)).toMatchObject({ moduleId: id, status: "awaiting_review" });
    await user.click(button("Allow module"));
  };
  const dictate = async (input: "button" | "palette" | "shortcut" = "button") => {
    const count = world.clips.length;
    if (input === "shortcut") await user.press("Meta+D");
    else if (input === "palette") {
      await user.press("Meta+K");
      await user.type({ role: "combobox" }, "Start or stop dictation");
      await user.press("Enter");
    } else await user.click(button("Dictate message"));
    await user.see(button("Stop dictation"), { timeoutMs: 8_000 });
    await world.recordSample();
    expect(world.clips.length).toBe(count);
    await user.click(button("Stop dictation"));
    const state = await probe.eventually(() => probe.composer(), {
      within: 30_000, label: "the selected service transcribed one clip",
      until: value => /project notes/i.test(value.draftText),
    });
    expect(world.clips).toHaveLength(count + 1);
    expect(state.userMessageCount).toBe(0);
    return state.draftText;
  };
  const clear = async () => {
    await user.click("composer");
    await user.press("Meta+A");
    await user.press("Backspace");
    expect((await probe.composer()).draftText).toBe("");
  };
  await step("bind the built-in dictation action before installing any modules", async () => {
    await user.see("composer", { editable: true, timeoutMs: 45_000 });
    await agent.run("route.settings.general");
    await user.click({ text: "Keyboard shortcuts" });
    await user.click(button("Set a key for Start or stop dictation"));
    await user.press("Meta+D");
    await user.see(button("Clear key for Start or stop dictation"));
    await user.click(button("Back to app"));
  });
  await step("install only the service and use the native microphone", async () => {
    await user.see("composer", { editable: true, timeoutMs: 45_000 });
    await add("local-speech");
    await dictate();
    await user.screenshot();
    await clear();
  });
  await step("the editable button changes from Dictate to Send", async () => {
    await add("one-button");
    await user.notSee(button("Run task"));
    expect(await world.inspectCLI()).toMatchObject({
      release: null, registry: expect.arrayContaining([expect.objectContaining({ owner: "registry/one-button" })]),
      tree: { children: expect.arrayContaining([expect.objectContaining({
        id: "composer", children: expect.arrayContaining([expect.objectContaining({
          id: "composer.button.voice", mounted: true, owners: expect.objectContaining({ when: "registry/one-button" }),
        })]),
      })]) },
    });
    await user.screenshot();
    await dictate();
    await user.notSee(button("Dictate message"));
    await user.see(button("Run task"));
    await clear();
  });
  await step("replace the parent, use the palette and remove it with the draft intact", async () => {
    await add("field-notes");
    await user.see(button("Dictate message"));
    expect((await probe.dom("[data-module-composer]")).elements).toHaveLength(1);
    await user.screenshot();
    await dictate();
    await clear();
    await dictate("palette");
    await clear();
    const draft = await dictate("shortcut");
    await user.screenshot();
    await agent.run("modules.discard", { moduleId: "field-notes" });
    expect((await probe.dom("[data-module-composer]")).elements).toHaveLength(0);
    expect((await probe.composer()).draftText).toBe(draft);
    await agent.run("modules.discard", { moduleId: "one-button" });
    await user.see(button("Dictate message"));
    await add("attach-files");
    await user.notSee(button("Add files, skills, connectors, and more"));
    await user.see(button("Attach files"));
    await user.click(button("Attach files"));
    await user.attachFiles('[data-composer-toolbar] input[type="file"]:not([data-composer-folder-input])', [world.file]);
    await user.see(button("Remove openwork.json"));
    await user.screenshot();
    await user.click(button("Remove openwork.json"));
    await user.notSee(button("Remove openwork.json"));
    await expect(agent.run("modules.preview", { manifest: {
      id: "attach-files", name: "Attach files", version: "2", reason: "An unsupported modification.",
      permissions: [], actions: [], modifications: { "composer.button.plus": "hidden" },
    } })).rejects.toThrow();
    await user.see(button("Attach files"));
    expect(await world.inspect()).toMatchObject({ pending: null, preview: { id: "attach-files", version: "1.0.0" } });
    await agent.run("modules.preview", { manifest: {
      id: "attach-files", name: "Attach files", version: "2", reason: "Hide the file picker.",
      permissions: ["composer.replace"], actions: [], modifications: { "composer.button.plus": "hidden" },
    } });
    const diff = (await probe.dom('[role="alertdialog"]')).elements[0]?.text;
    expect(diff).toContain("files");
    expect(diff).toContain("hidden");
    await user.screenshot();
    await user.click(button("Allow module"));
    await user.notSee(button("Attach files"));
    expect(await world.inspect()).toMatchObject({ undoable: ["attach-files"] });
    await agent.run("modules.undo", { moduleId: "attach-files" });
    await user.click(button("Allow module"));
    await user.see(button("Attach files"));
    await agent.run("modules.discard");
    expect(await world.inspect()).toMatchObject({ preview: null, previews: [] });
    await user.see(button("Add files, skills, connectors, and more"));
    expect((await probe.composer()).draftText).toBe(draft);
    evidence.recordAssertionEvidence("Five gestures sent five bounded clips and no chat messages",
      world.mode + " · WebM bytes " + world.clips.join(", ") + " · " + draft, world.clips.length === 5);
    await user.screenshot();
  });
  await step("only a separately allowed correction receives transcript text", async () => {
    expect(world.corrections).toHaveLength(0);
    expect(await world.usage()).toMatchObject({ spent: 0, reserved: 0, charges: [] });
    await clear();
    await world.propose("polished-dictation");
    await user.see({ text: /Send the transcript to the approved correction service/ });
    await user.screenshot();
    await user.click(button("Allow module"));
    expect(await dictate()).toContain("by tomorrow morning");
    expect(world.corrections).toEqual([{ mode: "correct", payload: { text: expect.stringMatching(/project notes/i),
      operation: expect.any(String), ceiling: 4 } }]);
    expect(await world.usage()).toMatchObject({ spent: 4, reserved: 0, charges: [
      { actor: "writer", app: "composer", mode: "correct", cents: 4, status: "settled" },
    ] });
    expect(world.clips).toHaveLength(6);
    await agent.run("modules.discard");
  });
  await step("one Send gesture on the combined control sends the editable message once", async () => {
    await clear();
    await add("one-button");
    await user.see(button("Dictate message"));
    await user.type("composer", "Review these notes");
    await user.notSee(button("Dictate message"));
    await user.click(button("Run task"));
    await user.see({ text: "The notes are ready for review." }, { timeoutMs: 35_000 });
    expect((await probe.composer()).userMessageCount).toBe(1);
    expect(world.clips).toHaveLength(6);
    await agent.run("modules.discard");
    await user.screenshot();
  });
});
