import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { chatPromptFocus } from "../worlds/chat-prompt-focus.ts";

const test = spec.world(chatPromptFocus, { timeout: 300_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

test("a person can type in a new chat after archiving or returning from another screen", async ({ world, user, agent, probe, step }) => {
  const row = { testId: `sidebar-session-${world.chat.sessionId}` };
  await user.resizeViewport({ width: 1280, height: 850, deviceScaleFactor: 1 });
  await step("before: the existing chat is open", async () => {
    await user.see(row, { timeoutMs: 45_000 });
    await user.click(row);
    await probe.eventually(() => probe.hash(), {
      within: 10_000, label: "the selected chat opens", until: hash => hash.includes(world.chat.sessionId),
    });
    await probe.eventually(() => probe.dom('[data-workbench-pane="primary"] [data-composer-editor]'), {
      within: 10_000, label: "the existing chat shows its prompt", until: result => result.elements.length === 1,
    });
    await user.screenshot();
  });
  await step("after: archiving the chat leaves the new prompt ready for the first keystroke", async () => {
    await user.rightClick(row);
    await user.click({ role: "menuitem", label: "Archive session" });
    await probe.eventually(() => probe.dom("[data-chat-empty-hero] [data-composer-editor]:focus"), {
      within: 10_000, label: "the new chat has keyboard focus", until: result => result.elements.length === 1,
    });
    await user.press("M");
    expect((await probe.composer()).draftText).toBe("M");
    await user.screenshot();
  });
  await step("after: returning from the Library puts the cursor back in the saved draft", async () => {
    await user.click({ role: "button", label: "Library" });
    await probe.eventually(() => probe.hash(), {
      within: 10_000, label: "the Library opens", until: hash => hash.includes("extensions"),
    });
    await agent.run("route.back");
    await probe.eventually(() => probe.dom("[data-chat-empty-hero] [data-composer-editor]:focus"), {
      within: 10_000, label: "the draft regains keyboard focus", until: result => result.elements.length === 1,
    });
    await user.press("N");
    expect((await probe.composer()).draftText).toBe("MN");
    await user.screenshot();
  });
  await step("after: New session from the Settings palette opens a focused draft", async () => {
    await agent.run("route.settings.authorized_folders");
    await user.see({ role: "button", label: "Back to app" });
    await user.press("Meta+K");
    await user.type({ role: "combobox" }, "New session");
    await user.press("Enter");
    await probe.eventually(() => probe.dom("[data-chat-empty-hero] [data-composer-editor]:focus"), {
      within: 10_000, label: "the Settings palette releases focus to the draft", until: result => result.elements.length === 1,
    });
    await user.screenshot();
  });
});
