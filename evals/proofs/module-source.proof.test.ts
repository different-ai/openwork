import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { moduleSource } from "../worlds/module-source.ts";

const test = spec.world(moduleSource, { timeout: 240_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

test("reviewed sources reuse the application and services with separate Office and Field Sales views", async ({ world, user, agent, probe, evidence, step }) => {
  const button = (label: string) => ({ role: "button" as const, label });
  const click = (label: string) => user.click(button(label));
  const see = (label: string) => user.see(button(label));
  const inspect = world.inspectUI;
  const archive = world.archive;
  const clear = async () => {
    await user.click("composer");
    await user.press("Meta+A");
    await user.press("Backspace");
    expect((await probe.composer()).draftText).toBe("");
  };
  const waitForDraft = async () => probe.eventually(() => probe.composer(), {
    label: "the active composer received a draft", within: 35_000, until: value => /project notes/i.test(value.draftText),
  });
  const choose = async (name: "Office" | "Field Sales") => {
    await click("Switch OpenWork app");
    await user.click({ role: "menuitem", label: name });
    await see(name === "Office" ? "Visit reports" : "Log a visit");
    await probe.eventually(async () => (await inspect()).state.app.id, {
      label: "the new app has registered its inspection surface", within: 10_000,
      until: id => id === (name === "Office" ? "office" : "field"),
    });
  };
  const preview = async (edit: object) => {
    const { revision } = await inspect();
    await agent.run("modules.ui.preview", { revision, edit });
    await see("Apply changes");
  };
  const apply = async (edit: object) => {
    await preview(edit);
    await click("Apply changes");
    await user.notSee(button("Apply changes"));
  };
  const microphone = async () => {
    const control = (await inspect()).tree.children.find(item => item.id === "composer")?.children.find(item => item.id === "composer.button.voice");
    if (!control) throw new Error("The public microphone node is missing.");
    return control;
  };
  await step("inspect the actual app and enable only the reviewed server service", async () => {
    await user.see("composer", { editable: true, timeoutMs: 45_000 });
    await agent.run("route.settings.general");
    await user.click({ text: "Keyboard shortcuts" });
    await click("Set a key for Start or stop dictation");
    await user.press("Meta+D");
    await see("Clear key for Start or stop dictation");
    await click("Back to app");
    await user.see("composer", { editable: true, timeoutMs: 45_000 });
    await see("Start dictation");
    await see("Visit reports");
    expect((await inspect()).state.app.id).toBe("office");
    expect((await world.inspectCLI()).tree).toEqual((await inspect()).tree);
    expect((await microphone()).owner).toBe("openwork");
    await archive("office");
    await user.screenshot();
    await click("Customize app");
    await user.click({ role: "checkbox", label: /Team dictation/ });
    await user.screenshot();
    await click("Apply changes");
    expect((await inspect()).provider).toBe("composer");
  });
  await step("mount Daybook, observe the recording indicator and transcribe only after the explicit gesture", async () => {
    await click("Start dictation");
    await probe.eventually(world.recorder, {
      label: "Daybook has its authorized transcription service", within: 10_000, until: value => value.ready,
    });
    expect((await world.recorder()).path).toContain("/modules/office/1.4.0/daybook/");
    expect((await microphone()).mounted).toBe(false);
    expect((await inspect()).tree.children[1].children.some(page => page.mounted)).toBe(true);
    await world.recorderClick("Record clip");
    await user.see({ text: "Microphone on" });
    expect((await inspect()).state.recording).toBe(true);
    await archive("recording");
    await user.screenshot();
    await world.recordSample();
    await world.recorderClick("Stop");
    await user.notSee({ text: "Microphone on" });
    expect(world.clips).toHaveLength(0);
    await probe.eventually(world.recorder, { within: 4_000, label: "a clip is ready", until: value => value.clip });
    await world.recorderClick("Transcribe clip");
    await probe.eventually(world.recorder, {
      label: "Daybook shows the transcript", within: 30_000, until: value => /project notes/i.test(value.note ?? ""),
    });
    await world.recorderClick("Save note");
    await probe.eventually(world.recorder, {
      label: "The note was saved", within: 8_000, until: value => value.saved?.includes("Saved") === true,
    });
    await user.screenshot();
    await world.recorderClick("Record clip");
    await user.see({ text: "Microphone on" });
    await world.recorderClick("Back to chat");
    await user.see("composer");
    await probe.eventually(inspect, { label: "navigating away releases capture", within: 3_000, until: value => !value.state.recording });
    await user.notSee({ text: "Microphone on" });
    expect(world.clips).toHaveLength(1);
  });
  await step("review the icon alone, cancel, then apply and restore it", async () => {
    await preview({ feature: "controls/waveform", enabled: true });
    expect((await microphone()).props.icon).toBe("mic");
    await archive("preview");
    await user.screenshot();
    await click("Cancel");
    await apply({ feature: "controls/waveform", enabled: true });
    expect((await microphone()).owners.icon).toBe("controls/waveform");
    expect((await probe.dom("[data-native-dictation] .lucide-audio-lines")).elements.length).toBeGreaterThan(0);
    await user.screenshot();
    await user.press("Meta+K");
    await user.type({ role: "combobox" }, "Start or stop dictation");
    await user.press("Enter");
    await see("Stop dictation");
    await world.recordSample();
    await click("Stop dictation");
    expect((await waitForDraft()).userMessageCount).toBe(0);
    await clear();
    await apply({ feature: "controls/waveform", enabled: false });
    expect((await microphone()).props.icon).toBe("mic");
  });
  await step("change only the start behavior, then restore it", async () => {
    await apply({ feature: "controls/brief", enabled: true });
    expect((await microphone()).owners.action).toBe("controls/brief");
    await user.click("composer");
    await user.press("Meta+D");
    await see("Stop dictation");
    await user.screenshot();
    await probe.eventually(() => probe.composer(), {
      label: "the timed action stops itself and inserts a draft", within: 35_000,
      until: value => /project notes/i.test(value.draftText),
    });
    expect(world.clips).toHaveLength(3);
    await apply({ feature: "controls/brief", enabled: false });
    expect((await microphone()).owners.action).toBe("openwork");
  });
  await step("own just the idle child, discard safely and undo one of several changes", async () => {
    const draft = (await probe.composer()).draftText;
    await apply({ feature: "owned/voice", enabled: true });
    await see("Speak a note");
    expect((await microphone()).displaced.render).toBe("Microphone");
    expect((await microphone()).label).toBe("Speak a note");
    await user.screenshot();
    await click("Speak a note");
    await see("Stop dictation");
    expect((await microphone()).label).toBe("Stop dictation");
    await click("Discard dictation");
    await see("Speak a note");
    await apply({ feature: "controls/waveform", enabled: true });
    await apply({ feature: "controls/notebook", enabled: true });
    expect((await inspect()).choices.some(item => item.conflict)).toBe(true);
    await archive("conflict");
    await preview({ target: "composer.button.voice.icon", owner: "controls/notebook" });
    await user.screenshot();
    await click("Apply changes");
    expect((await microphone()).props.icon).toBe("notebook");
    await archive("chosen");
    await apply({ feature: "owned/voice", enabled: false });
    expect((await microphone()).owner).toBe("openwork");
    expect((await microphone()).props.icon).toBe("notebook");
    expect((await inspect()).provider).toBe("composer");
    expect((await probe.composer()).draftText).toBe(draft);
    expect(world.clips).toHaveLength(3);
    await archive("selective-undo");
    await user.screenshot();
  });
  await step("switch app version, save a visit and check authorization independently", async () => {
    const before = await inspect();
    await choose("Field Sales");
    await user.notSee(button("Visit reports"));
    expect((await microphone()).props.icon).toBe("waveform");
    await expect(agent.run("modules.ui.preview", { revision: before.revision, edit: { restore: true } })).rejects.toThrow();
    await click("Log a visit");
    await archive("field");
    await user.type({ role: "textbox", label: "Customer" }, "Garden Room");
    await user.type({ role: "textbox", label: "Visit note" }, "Bring samples tomorrow.");
    await click("Save visit");
    await user.see({ text: "Garden Room" });
    await user.screenshot();
    await user.type({ role: "textbox", label: "Customer" }, "Unsaved customer");
    await apply({ feature: "controls/waveform", enabled: false });
    await user.see({ role: "textbox", label: "Customer" }, { value: "Unsaved customer" });
    expect((await microphone()).props.icon).toBe("mic");
    await choose("Office");
    await click("Visit reports");
    await user.see({ text: "Garden Room" });
    await user.see({ text: "Only reviewers can approve visits." });
    const board = await world.invoke("sales.board@1", {});
    expect(board.member).toBe("seller");
    const { key, revision } = board.rows[0];
    await expect(world.invoke("sales.approve@1", { key, revision })).rejects.toMatchObject({ code: "access_denied" });
    expect((await microphone()).props.icon).toBe("notebook");
    await user.screenshot();
    await choose("Field Sales");
    expect((await microphone()).props.icon).toBe("mic");
    await click("Log a visit");
    await user.see({ role: "textbox", label: "Customer" }, { value: "" });
    await click("Back to chat");
    await user.see("composer");
    await apply({ restore: true });
    await user.notSee(button("Start dictation"));
    await user.notSee(button("Log a visit"));
    expect((await inspect()).provider).toBe("composer");
    expect((await microphone()).props.icon).toBe("mic");
    await archive("restored");
    await clear();
    await click("Dictate message");
    await see("Stop dictation");
    await world.recordSample();
    await click("Stop dictation");
    expect((await waitForDraft()).userMessageCount).toBe(0);
    await user.screenshot();
    const usage = await world.usage();
    await archive("metering", usage);
    expect(usage.spent).toBe(12);
    expect(usage.reserved).toBe(0);
    expect(usage.charges).toHaveLength(4);
    for (const charge of usage.charges) {
      expect(charge).toMatchObject({ member: "seller", actor: "seller", cents: 3, status: "settled", mode: "voice" });
    }
    evidence.recordAssertionEvidence("Four submitted clips, one identity and four metered receipts",
      world.mode + " · WebM bytes " + world.clips.join(", ") + " · " + usage.spent + " example cents", usage.charges.length === 4);
  });
});
