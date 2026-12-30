import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { moduleWindows } from "../worlds/module-windows.ts";

const test = spec.world(moduleWindows, { timeout: 240_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

test("two OpenWork windows address one review, coordinate recording and retire stale selections", async ({ world, user, probe, step }) => {
  const first = user.on(world.app);
  const button = (label: string) => ({ role: "button" as const, label });
  const waitFor = (count: number) => probe.eventually(world.windows, {
    label: "only the open app windows are registered", within: 30_000, until: rows => rows.length === count,
  });
  const shortcut = "sidebar.top/team/tools/shortcuts";
  const edit = { item: shortcut, enabled: false };
  await first.see(button("Visit reports"));
  await first.see(button("Keyboard shortcuts"));
  const [office] = await waitFor(1);
  const tab = await world.open();
  const second = user.on(tab);
  await second.see(button("Visit reports"));
  await second.see(button("Keyboard shortcuts"));
  const other = (await waitFor(2)).find(row => row.surfaceId !== office.surfaceId);
  if (!other) throw new Error("The second window was not registered.");
  expect(other.workspaceId).toBe(office.workspaceId);
  expect(other.epoch).not.toBe(office.epoch);

  await step("target one review through the CLI and leave the other window untouched", async () => {
    await expect(world.inspect()).rejects.toThrow("ui_surface_ambiguous");
    const a = await world.inspect(office);
    const b = await world.inspect(other);
    expect(a.revision).not.toBe(b.revision);
    expect(b.tree.children.map(node => node.id)).toEqual(["sidebar"]);
    expect(b.tree.children[0].children.map(node => node.id)).toEqual(["sidebar.top"]);
    expect(b.items.some(item => item.id === shortcut)).toBe(true);
    expect(b.choices).toEqual([]);
    expect(JSON.stringify(b).length).toBeLessThan(40_000);
    await expect(world.previewOn(other, a.revision, edit)).rejects.toThrow("preview_unconfirmed");
    await expect(world.inspect({ ...other, epoch: office.epoch })).rejects.toThrow("ui_surface_unavailable");
    expect(await world.previewOn(other, b.revision, edit)).toMatchObject({ status: "awaiting_review" });
    await second.see(button("Apply changes"));
    expect((await world.inspect(office)).preview).toBeNull();
    expect((await world.inspect(other)).preview?.map(change => change.target)).toEqual([shortcut]);
    await first.notSee(button("Apply changes"));
    await first.see(button("Keyboard shortcuts"));
    await second.screenshot();
    await second.click(button("Apply changes"));
    await second.notSee(button("Apply changes"));
    await second.notSee(button("Keyboard shortcuts"));
    await world.activate(world.app);
    await first.notSee(button("Keyboard shortcuts"));
    expect((await world.inspect(office)).decisions.disabled).toContain(shortcut);
    await expect(world.previewOn(office, a.revision, edit)).rejects.toThrow("preview_unconfirmed");
  });

  await step("a shared capture lock prevents switching app in a second window", async () => {
    await first.click(button("Start dictation"));
    await probe.eventually(world.recorder, { label: "Daybook is ready", within: 15_000, until: state => state.ready });
    await world.recorderClick("Record clip");
    await first.see({ text: "Microphone on" });
    expect((await world.inspect(office)).state.recording).toBe(true);
    await world.activate(tab);
    await second.click(button("Switch OpenWork app"));
    await second.click({ role: "menuitem", label: "Field Sales" });
    await second.see({ text: /stop recording or finish changing the app in the other window/i });
    await second.see(button("Visit reports"));
    expect((await world.inspect(other)).state.app.id).toBe("office");
    await second.screenshot();
    await world.activate(world.app);
    expect((await world.inspect(office)).state.recording).toBe(true);
    await world.recorderClick("Stop");
    await first.notSee({ text: "Microphone on" });
    await world.recorderClick("Back to chat");
    await first.see("composer", { editable: true });
    expect(world.clips).toHaveLength(0);
  });

  await step("both app visits change after Stop and neither old epoch can be reused", async () => {
    await world.activate(tab);
    await second.click(button("Switch OpenWork app"));
    await second.click({ role: "menuitem", label: "Field Sales" });
    await second.see(button("Log a visit"));
    await world.activate(world.app);
    await first.see(button("Log a visit"));
    const current = await probe.eventually(world.windows, {
      label: "both new app visits replace prior addresses", within: 30_000,
      until: rows => rows.length === 2 && rows.every(row => ![office.epoch, other.epoch].includes(row.epoch)),
    });
    for (const target of current) expect((await world.inspect(target)).state.app.id).toBe("field");
    for (const prior of [office, other]) await expect(world.inspect(prior)).rejects.toThrow("ui_surface_unavailable");
    await world.close(tab);
    await waitFor(1);
    expect((await world.inspect()).state.app.id).toBe("field");
  });

  await step("a recovery window bypasses the approved UI without erasing the working app", async () => {
    const recovery = await world.open(true);
    const native = user.on(recovery);
    await native.see("composer", { editable: true });
    await native.notSee(button("Log a visit"));
    await native.notSee(button("Switch OpenWork app"));
    const windows = await waitFor(2);
    const ids: string[] = [];
    for (const target of windows) ids.push((await world.inspect(target)).state.app.id);
    expect(ids.sort()).toEqual(["field", "openwork"]);
    await native.screenshot();
    await world.close(recovery);
    await world.activate(world.app);
    await first.see(button("Log a visit"));
    await waitFor(1);
    expect((await world.inspect()).state.app.id).toBe("field");
  });
});
