import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { moduleTeams, type InspectedNode } from "../worlds/module-source.ts";

const test = spec.world(moduleTeams, { timeout: 240_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });
const usage = "settings.providers.row.usage";
const remaining = usage + "/team/quota/after/remaining";
const shortcuts = "sidebar.top/team/tools/shortcuts";
const providers = "sidebar.top/team/tools/providers";
const submit = "composer.submit.label";

function part(tree: InspectedNode, id: string) {
  const nodes = [tree];
  for (const node of nodes) {
    if (node.id === id) return node;
    nodes.push(...node.children);
  }
  throw new Error("Missing public UI node " + id);
}

test("Office and Field Sales compose shared controls, separate ownership and the same seller's visits", async ({ world, user, agent, probe, step }) => {
  const inspect = world.inspectUI;
  const button = (label: string) => ({ role: "button" as const, label });
  const see = (label: string) => user.see(button(label));
  const click = (label: string) => user.click(button(label));
  const chat = () => user.see("composer", { editable: true, timeoutMs: 45_000 });
  const switchApp = async (name: "Office" | "Field Sales") => {
    await click("Switch OpenWork app");
    await user.click({ role: "menuitem", label: name });
    await see(name === "Office" ? "Visit reports" : "Log a visit");
  };
  const preview = async (edit: object, target: string) => {
    const { revision } = await inspect();
    await agent.run("modules.ui.preview", { revision, edit });
    await see("Apply changes");
    await user.see({ role: "heading", label: "1 UI change" });
    const pending = await inspect();
    expect(pending.preview?.map(change => change.target)).toEqual([target]);
    return pending;
  };
  const apply = async () => {
    await click("Apply changes");
    await user.notSee(button("Apply changes"));
    const current = await inspect();
    expect(current.preview).toBeNull();
    return current;
  };
  const sendLabel = async (label: string) => {
    await see(label);
    const send = await probe.dom('button[data-public-ui="composer.button.send"]:enabled[aria-label="' + label + '"]');
    expect(send.elements).toHaveLength(1);
  };

  await user.resizeViewport({ width: 1440, height: 960, deviceScaleFactor: 1 });
  await step("Office combines two ordered shortcuts, a native Library edit and a sales page", async () => {
    await chat();
    await see("Visit reports");
    await see("Start dictation");
    await see("Team library");
    await see("AI providers");
    await see("Keyboard shortcuts");
    const initial = await inspect();
    expect(initial.state.app).toMatchObject({ id: "office", version: "1.5.0" });
    expect(initial.state.workspaceId).toBe(world.workspaceId);
    expect(initial.sources.some(source => source.id === "outreach")).toBe(false);
    expect(part(initial.tree, "session.frame").owner).toBe("openwork");
    expect(part(initial.tree, "sidebar.navigation.library")).toMatchObject({
      owners: { label: "team/tools" }, props: { label: "Team library" }, displaced: { label: "native" },
    });
    const links = part(initial.tree, "sidebar.top").children.filter(item => item.owner === "team/tools");
    expect(links.map(link => [link.id, link.order, link.props.link, link.visible])).toEqual([
      [providers, 10, "/settings/ai", true], [shortcuts, 20, "/settings/shortcuts", true],
    ]);
    await user.screenshot();
  });

  await step("inspect the mounted provider child and remove only its quota addition", async () => {
    await click("AI providers");
    await see("Back to app");
    const rows = await probe.eventually(() => probe.dom('[data-provider-scope="device"]'), {
      label: "Settings shows a device provider", within: 30_000, until: result => result.elements.some(row => row.text.length > 0),
    });
    const settings = await inspect();
    expect(part(settings.tree, usage)).toMatchObject({ mounted: true, owner: "openwork" });
    expect(part(settings.tree, remaining)).toMatchObject({
      mounted: true, owner: "team/quota", props: { position: "after" }, instances: part(settings.tree, usage).instances,
    });
    expect(part(settings.tree, remaining).failures).toBeUndefined();
    expect(part(settings.tree, usage + ".quota").mounted).toBe(false);
    await world.archive("teams-settings", settings);
    await user.screenshot();
    const pending = await preview({ item: remaining, enabled: false }, remaining);
    expect(part(pending.tree, remaining).mounted).toBe(true);
    await user.screenshot();
    const off = await apply();
    expect(part(off.tree, remaining)).toMatchObject({ configured: false, mounted: false });
    expect(part(off.tree, usage)).toMatchObject({ mounted: true, owner: "openwork" });
    expect(part(off.tree, "settings.providers.row.status").mounted).toBe(true);
    const device = await probe.dom('[data-provider-scope="device"]');
    expect(device.elements.map(row => row.text)).toContain(rows.elements[0].text);
    await click("Back to app");
    await chat();
  });

  await step("preview one sidebar item, apply it and restore it independently", async () => {
    const pending = await preview({ item: shortcuts, enabled: false }, shortcuts);
    expect(part(pending.tree, shortcuts).configured).toBe(true);
    expect(pending.decisions.disabled).not.toContain(shortcuts);
    await world.archive("teams-preview", pending);
    await user.screenshot();
    const removed = await apply();
    await user.notSee(button("Keyboard shortcuts"));
    await see("Team library");
    await see("AI providers");
    expect(part(removed.tree, shortcuts)).toMatchObject({ configured: false, mounted: false });
    expect(removed.decisions.disabled).toContain(remaining);
    await click("Customize app");
    await user.click({ role: "checkbox", label: "Keyboard shortcuts (Sidebar) from Team tools / Workspace links" });
    expect((await inspect()).preview?.map(change => change.target)).toEqual([shortcuts]);
    const restored = await apply();
    await see("Keyboard shortcuts");
    expect(restored.decisions.disabled).toEqual(pending.decisions.disabled);
    await world.archive("teams-item-restored", restored);
  });

  await step("recording in Daybook hides the shortcut until Stop without changing its preference", async () => {
    await click("Start dictation");
    await probe.eventually(world.recorder, {
      label: "Daybook is ready in Office", within: 15_000, until: state => state.ready && state.path.includes("/modules/office/1.5.0/daybook/"),
    });
    await world.recorderClick("Record clip");
    await user.see({ text: "Microphone on" });
    await user.notSee(button("Keyboard shortcuts"));
    await see("AI providers");
    const recording = await inspect();
    expect(recording.state.recording).toBe(true);
    expect(part(recording.tree, shortcuts)).toMatchObject({ configured: false, mounted: false });
    expect(recording.decisions.disabled).not.toContain(shortcuts);
    await world.archive("teams-recording", recording);
    await user.screenshot();
    await world.recorderClick("Stop");
    await see("Keyboard shortcuts");
    await user.notSee({ text: "Microphone on" });
    expect((await inspect()).state.recording).toBe(false);
    expect(world.clips).toHaveLength(0);
    await world.recorderClick("Back to chat");
    await chat();
  });

  await step("Field Sales mounts its frame and reads the seller's visits through the scoped service", async () => {
    const office = await inspect();
    await switchApp("Field Sales");
    await chat();
    await see("Check visits");
    await user.notSee(button("Visit reports"));
    const field = await inspect();
    expect(field.state.app).toMatchObject({ id: "field", version: "2.2.0" });
    expect(field.state.workspaceId).toBe(office.state.workspaceId);
    expect(field.decisions.disabled).not.toContain(remaining);
    expect(field.sources.find(source => source.id === "outreach")?.permissions).toEqual(["sales.board@1"]);
    expect(field.state.services?.outreach).toEqual(["sales.board@1"]);
    expect(part(field.tree, "session.frame")).toMatchObject({
      mounted: true, owner: "outreach/visits", owners: { render: "outreach/visits" }, displaced: { render: "native" },
    });
    expect(part(field.tree, "session.frame").failures).toBeUndefined();
    await expect(agent.run("modules.ui.preview", { revision: office.revision, edit: { restore: true } })).rejects.toThrow();
    await click("Check visits");
    await user.see({ role: "status", text: "0 visits" });
    await click("Log a visit");
    await user.see({ text: "Field Sales · seller" });
    await user.type({ role: "textbox", label: "Customer" }, "Garden Room");
    await user.type({ role: "textbox", label: "Visit note" }, "Bring samples tomorrow.");
    await click("Save visit");
    await user.see({ text: "Garden Room" });
    await click("Back to chat");
    await chat();
    await click("Check visits");
    await user.see({ role: "status", text: "1 visit" });
    await world.archive("teams-field");
    await user.screenshot();
  });

  const draft = "Bring samples to the next visit";
  await step("the two Send labels conflict until a person pins Field outreach", async () => {
    await user.type("composer", draft);
    await sendLabel("Run task");
    const conflict = await inspect();
    expect(conflict.choices.find(choice => choice.target === submit)).toEqual({
      target: submit, selected: "openwork", conflict: true,
      candidates: [
        { owner: "outreach/send", value: "Send update", visible: true },
        { owner: "team/send", value: "Send message", visible: true },
      ],
    });
    expect(part(conflict.tree, "composer.submit").owners.label).toBe("openwork");
    await world.archive("teams-conflict", conflict);
    await click("Customize app");
    await user.see({ text: "Multiple sources. Using OpenWork until you choose one." });
    await user.click({ role: "combobox", label: "Composer / Submit label" });
    await user.click({ role: "option", label: /Field outreach \/ Update label/ });
    const pending = await inspect();
    expect(pending.preview).toEqual([{ target: submit, before: "openwork / native", after: "outreach/send / Send update" }]);
    expect(part(pending.tree, "composer.submit").owners.label).toBe("openwork");
    await user.screenshot();
    const pinned = await apply();
    await sendLabel("Send update");
    expect(part(pinned.tree, "composer.submit")).toMatchObject({
      owners: { label: "outreach/send" }, props: { label: "Send update" }, displaced: { label: "native" },
    });
    expect(pinned.decisions.choose[submit]).toBe("outreach/send");
    expect(await probe.composer()).toMatchObject({ draftText: draft, userMessageCount: 0 });
    await world.archive("teams-pinned", pinned);
    await user.screenshot();
  });

  await step("Office sees the same report without inheriting the Field frame, pin or reviewer rights", async () => {
    await switchApp("Office");
    await chat();
    await user.notSee(button("Check visits"));
    await user.notSee({ role: "status", text: "1 visit" });
    expect(await probe.composer()).toMatchObject({ draftText: draft, userMessageCount: 0 });
    await user.type("composer", "Review the visit", { replace: true });
    await sendLabel("Send message");
    const office = await inspect();
    expect(office.decisions.disabled).toContain(remaining);
    expect(office.decisions.choose[submit]).toBeUndefined();
    expect(part(office.tree, "composer.submit").owners.label).toBe("team/send");
    expect(part(office.tree, "session.frame").owner).toBe("openwork");
    await click("Visit reports");
    await user.see({ text: "Office · seller" });
    await user.see({ text: "Garden Room" });
    await user.see({ text: "Bring samples tomorrow." });
    await user.see({ text: "Only reviewers can approve visits." });
    await user.notSee(button("Approve Garden Room"));
    const board = await world.invoke("sales.board@1", {});
    expect(board).toMatchObject({ member: "seller", reviewer: false, rows: [{ value: { customer: "Garden Room", status: "Submitted" } }] });
    const { key, revision } = board.rows[0];
    await expect(world.invoke("sales.approve@1", { key, revision })).rejects.toMatchObject({ code: "access_denied" });
    await user.screenshot();
  });

  await step("returning to Field restores its pin, clears the count and lets Automatic release only the label", async () => {
    await switchApp("Field Sales");
    await chat();
    await see("Check visits");
    await user.notSee({ role: "status", text: "1 visit" });
    expect(await probe.composer()).toMatchObject({ draftText: "Review the visit", userMessageCount: 0 });
    await user.type("composer", draft, { replace: true });
    await sendLabel("Send update");
    await preview({ target: submit, owner: null }, submit);
    const automatic = await apply();
    await sendLabel("Run task");
    expect(automatic.choices.find(choice => choice.target === submit)).toMatchObject({ selected: "openwork", conflict: true });
    expect(automatic.decisions.choose[submit]).toBeUndefined();
    expect((await probe.composer()).draftText).toBe(draft);
    await click("Check visits");
    await user.see({ role: "status", text: "1 visit" });
    await world.archive("teams-automatic");
    await user.screenshot();
  });
});
