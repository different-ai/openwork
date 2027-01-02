import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { extensionRealtime } from "../worlds/extension-realtime.ts";

const test = spec.world(extensionRealtime, {
  timeout: 480_000, resources: { surfaces: ["appWeb", "web"], services: ["den", "mock"] },
});
const ready = { timeoutMs: 40_000 };
const wide = { width: 1240, height: 880, deviceScaleFactor: 1 };
const button = (label: string, nth = 0) => ({ role: "button" as const, label, nth });
const notes = { label: "Meeting notes" };
const source = "The team picked the blue cover.";
const revised = "Use the blue cover.";
const summary = "Share this summary.";
const answer = "The team chose the blue cover.";
const task = "Send the cover to print.";

test("two people keep working in one meeting across suspension, competing edits and access changes", async ({ world, user, step, probe, evidence }) => {
  const owner = user.on(world.app);
  const editor = user.on(world.editor);
  const guest = user.on(world.guest);
  await step("before: two independent browsers join the same installed meeting", async () => {
    for (const [person, home] of [[owner, world.home], [editor, world.editorHome]] as const) {
      await person.resizeViewport(wide);
      await person.navigate(home);
      await person.see({ text: "Meetings" }, ready);
      await person.click({ text: "Meetings" });
      await person.see(button("Open Design review"), ready);
      await person.click(button("Open Design review"));
      await person.see({ text: source }, ready);
    }
    await owner.see({ text: "2 here" }, ready);
    await editor.see({ text: "2 here" }, ready);
    expect(world.connected()).toBe(true);
    await owner.screenshot();
  });

  await step("after: an edit wakes both original sockets after 13 seconds without a workspace read", async () => {
    const idle = await world.quiet();
    evidence.recordAssertionEvidence("Idle workspace read count", String(idle.reads), idle.reads === 0);
    expect(idle).toEqual({ reads: 0, events: 0 });
    await owner.type(notes, "Schedule the print run.");
    await owner.click(button("Add note"));
    await editor.see({ text: "Schedule the print run." }, ready);
    expect(world.wakes()).toBeGreaterThanOrEqual(1);
    await editor.screenshot();
  });

  await step("independent edits survive, and a competing edit offers the other draft as a new note", async () => {
    await owner.click(button("Edit note"));
    await owner.type(notes, revised, { replace: true });
    await editor.see({ text: /Maya is (typing|editing)/ }, ready);
    await editor.click(button("Edit note", 1));
    await editor.type(notes, "Choose a print date.", { replace: true });
    await owner.see({ text: /Alex is (typing|editing)/ }, ready);
    await owner.screenshot();
    await owner.click(button("Save edit"));
    await editor.see({ text: revised }, ready);
    await editor.click(button("Save edit"));
    await owner.see({ text: "Choose a print date." }, ready);
    await owner.click(button("Edit note", 1));
    await editor.click(button("Edit note", 1));
    await owner.type(notes, "Thursday handoff.", { replace: true });
    await editor.type(notes, "Friday print run.", { replace: true });
    await owner.click(button("Save edit"));
    await editor.see(button("Keep as new note"), ready);
    await editor.see(notes, { value: "Friday print run." });
    await editor.screenshot();
    await editor.click(button("Keep as new note"));
    await owner.see({ text: "Friday print run." }, ready);
    await editor.see({ text: "Thursday handoff." }, ready);
  });

  await step("a selected question survives a different note and an offline reader catches the extracted task", async () => {
    await owner.click(button("Ask about this note"));
    await owner.click(button("Choose model"));
    await owner.see({ label: "Question" }, ready);
    await owner.type({ label: "Question" }, "Which cover is approved?");
    world.model.hold();
    await owner.click(button("Ask"));
    await editor.see({ text: /asked the assistant/ }, ready);
    await editor.type(notes, summary);
    await editor.click(button("Add note"));
    await owner.see({ text: summary }, ready);
    await editor.screenshot();
    world.model.finish();
    await editor.see({ text: answer }, ready);
    await owner.see({ text: answer }, ready);
    await editor.type(notes, "Keep my unsaved draft.");
    world.model.hold();
    await owner.click(button("Extract actions"));
    await editor.see({ text: /asked the assistant/ }, ready);
    await world.network(true);
    await editor.see({ text: /Checking access again/ }, ready);
    world.model.finish();
    await owner.see({ text: task }, ready);
    await owner.screenshot();
    await world.network(false);
    await editor.see({ text: task }, ready);
    await editor.see(notes, { value: "Keep my unsaved draft." });
    await editor.resizeViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await editor.screenshot();
    await editor.resizeViewport(wide);
    expect(world.model.observations()).toEqual([{ selectedOnly: true, extract: false }, { selectedOnly: true, extract: true }]);
  });

  await step("a member link opens in another tab and a frozen notebook catches up without losing a draft", async () => {
    await owner.click(button("Copy note link"));
    await owner.see({ role: "link", label: "Open member link" }, ready);
    const [link] = await probe.on(world.app).linkTargets('a[href*="openwork-item="]');
    expect(link).not.toContain(revised);
    await owner.type(notes, "Reserve the press.");
    await using tab = await world.openWindow();
    const second = user.on(tab.surface);
    await second.resizeViewport(wide);
    await second.navigate(link);
    await second.see({ text: "Linked note" }, ready);
    await second.see({ text: revised }, ready);
    await probe.eventually(async () => world.connected(3),
      { label: "Two tabs for one member share a roster with another person", within: 15_000, until: value => value });
    await editor.see({ text: "2 here" }, ready);
    await second.see({ text: "2 here" }, ready);
    await tab.freezeOriginal();
    await second.type(notes, "Bring two samples.");
    await second.click(button("Add note"));
    await editor.see({ text: "Bring two samples." }, ready);
    await second.screenshot();
    await tab.resumeOriginal();
    await owner.see({ text: "Bring two samples." }, ready);
    await owner.see(notes, { value: "Reserve the press." });
    await owner.click(button("Add note"));
    await editor.see({ text: "Reserve the press." }, ready);
    await owner.screenshot();
  });

  await step("the member loses the restricted sources, answer and derived task while a guest sees only one note", async () => {
    await world.restrict();
    await editor.see({ text: "limited" }, ready);
    await editor.see({ text: summary }, ready);
    await editor.notSee({ text: revised });
    await editor.notSee({ text: answer });
    await editor.notSee({ text: task });
    await editor.notSee(notes);
    await editor.screenshot();
    await guest.navigate(await world.invite());
    await guest.see({ text: "Guest access" }, ready);
    await probe.eventually(async () => (await probe.on(world.guest).dom("main > div.flex iframe")).elements.length,
      { label: "The guest frame has acknowledged its authorized projection", within: 30_000, until: count => count === 1 });
    await guest.screenshot();
    const idle = await world.quiet();
    expect(idle).toEqual({ reads: 0, events: 0 });
    await world.withdraw();
    await guest.see({ text: "App unavailable" }, ready);
    expect(world.wakes()).toBeGreaterThanOrEqual(1);
    await guest.screenshot();
    await world.revoke();
    await editor.see({ text: /Access ended/ }, ready);
    await editor.notSee({ text: summary });
  });

  await step("an update waits for the owner and keeps the draft in view until they choose it", async () => {
    const draft = "Ask about the paper stock.";
    await owner.type(notes, draft);
    await world.replace();
    await owner.see({ text: "Meetings has an update. Anything unsaved on this page will be lost." }, ready);
    await owner.see({ label: "Unsaved note" }, { value: draft });
    await owner.notSee({ text: revised });
    await owner.screenshot();
    await owner.click(button("Update Meetings"));
    await owner.see({ text: revised }, ready);
    await owner.see({ text: task }, ready);
    await owner.screenshot();
  });
});
