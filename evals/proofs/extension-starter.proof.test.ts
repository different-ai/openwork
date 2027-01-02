import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { extensionStarter } from "../worlds/extension-workspaces.ts";

const test = spec.world(extensionStarter, {
  timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den"] },
});
const ready = { timeoutMs: 45_000 };

test("a new shared notes project keeps previous records and explains access with the host controls", async ({ world, step, user, evidence }) => {
  const warning = { text: "This version can’t display one saved note. Its data is unchanged." };
  await step("before: a generated notebook opens with one readable and one older note", async () => {
    await user.resizeViewport({ width: 1180, height: 800, deviceScaleFactor: 1 });
    await user.navigate(world.home);
    await user.see({ text: "Shared notes" }, ready);
    await user.click({ text: "Shared notes" });
    await user.see({ role: "button", label: "Open Reading list" }, ready);
    await user.click({ role: "button", label: "Open Reading list" });
    await user.see({ text: "Read the preface" }, ready);
    await user.see(warning);
    await user.notSee({ text: world.legacy.previous });
    await user.screenshot();
  });
  await step("after: saving keeps the older record and the viewer has read-only access", async () => {
    const next = "Discuss chapter one";
    await user.type({ label: "New note" }, next);
    await user.click({ role: "button", label: "Save note" });
    await user.see({ text: next }, ready);
    await user.see(warning);
    const records = await world.stored();
    expect(records).toHaveLength(3);
    expect(records).toContainEqual(world.legacy);
    expect(records).toContainEqual({ text: next });
    await user.click({ role: "button", label: "Manage access" });
    await user.see({ role: "button", label: "Check access" }, ready);
    await user.click({ role: "button", label: "Check access" });
    await user.see({ text: "Direct access · viewer." }, ready);
    await user.see({ text: "3 saved items · Can view 3, edit 0 and delete 0." }, ready);
    await user.see({ text: "Cannot ask the shared assistant." });
    await user.screenshot();
  });
  await step("an unsaved note stays on the page through a lost connection", async () => {
    const draft = "Ask about the ending";
    await user.type({ label: "New note" }, draft);
    await world.network(true);
    await user.see({ text: "Unsaved note" }, ready);
    await user.see({ label: "Unsaved note" }, { value: draft });
    await user.notSee({ text: "Read the preface" });
    await user.screenshot();
    await world.network(false);
    await user.see({ text: "Read the preface" }, ready);
    await user.see({ label: "New note" }, { value: draft });
    await user.click({ role: "button", label: "Save note" });
    await user.see({ text: "Saved notes · 3" }, ready);
    const saved = (await world.stored()).filter(record => record.text === draft).length;
    evidence.recordAssertionEvidence("The kept draft is saved once after reconnecting", String(saved), saved === 1);
    expect(saved).toBe(1);
  });
  await step("create a second notebook and return to the list on a narrow screen", async () => {
    await user.resizeViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await user.click({ role: "button", label: "All notebooks" });
    await user.type({ label: "Notebook name" }, "Book recommendations");
    await user.click({ role: "button", label: "New notebook" });
    await user.see({ text: "Book recommendations" }, ready);
    await user.see({ text: "Saved notes · 0" }, ready);
    await user.click({ role: "button", label: "All notebooks" });
    await user.see({ role: "button", label: "Open Reading list" }, ready);
    await user.see({ role: "button", label: "Open Book recommendations" }, ready);
    await user.screenshot();
  });
});
