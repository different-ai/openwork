import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { sharedPluginChat } from "../worlds/shared-plugin-chat.ts";

const test = spec.world(sharedPluginChat, { timeout: 240_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] } });

test("a member starts chat with a shared lead and uses a freshly published skill", async ({ world, user, probe, step, evidence }) => {
  await step("the plugin lists the lead and its reviewer by name", async () => {
    await user.click({ text: "Library" });
    await user.click({ text: "Writing team" });
    await user.see({ text: "Coordinator" });
    await user.see({ text: "Reviewer" });
    await user.screenshot();
    const page = await probe.text();
    evidence.recordAssertionEvidence("Both agents are visible", "Coordinator and Reviewer", page.includes("Coordinator") && page.includes("Reviewer"));
  });
  await step("the lead has instructions and a Chat button", async () => {
    await user.click({ text: "Coordinator" });
    await user.see({ role: "button", label: "Chat" });
    await user.screenshot();
    await user.click({ role: "button", label: "Chat" });
    await user.see("composer", { editable: true });
    await user.see({ text: "Coordinator" });
    evidence.recordAssertionEvidence("The new chat has the lead selected", "Coordinator", (await probe.text()).includes("Coordinator"));
    await user.screenshot();
  });
  await step("the plugin menu lets the teammate pick the lead, not its worker", async () => {
    await user.click({ text: "Coordinator" });
    await user.click({ text: "Default agent" });
    await user.click({ role: "button", label: "Add files, skills, connectors, and more" });
    await user.click({ text: "Plugins" });
    await user.click({ text: "Writing team" });
    await user.see({ text: "Coordinator" });
    await user.notSee({ text: "Reviewer" });
    await user.screenshot();
    await user.click({ text: "Coordinator" });
    await user.see({ text: "Coordinator" });
    const page = await probe.text();
    evidence.recordAssertionEvidence("Only the lead can start a chat", "Coordinator selected", page.includes("Coordinator") && !page.includes("Reviewer"));
  });
  await step("a new Library skill reaches the model without waiting for a local install", async () => {
    await user.click({ text: "Library" });
    await user.click({ text: "Notes toolkit" });
    await user.click({ role: "button", label: "Chat" });
    await user.see("composer", { editable: true });
    const chips = await probe.eventually(async () => (await probe.dom('[data-composer-editor] [data-composer-badge="connect-skill"]')).elements.length, { within: 10000, label: "One shared skill", until: n => n === 1 });
    expect(chips).toBe(1);
    await user.type("composer", world.prompt);
    await user.press("Enter");
    await user.see({ text: world.reply }, { timeoutMs: 45000 });
    await user.see({ text: "The reviewer finished checking the references." }, { timeoutMs: 15000 }).catch(() => {
      throw new Error(`No response to the reviewer's last turn: ${world.lastTurn()}`);
    });
    await user.notSee({ text: /expected one workload marker|not available in OpenCode v2/ });
    const calls = world.observed();
    evidence.recordAssertionEvidence("The lead and reviewer each received their own instructions", JSON.stringify(calls), calls.lead && calls.worker);
    await user.screenshot();
    expect(calls).toEqual({ lead: true, worker: true });
  });
});
