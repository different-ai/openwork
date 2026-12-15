import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { cloudChatsWorld } from "../worlds/cloud-chats.ts";

const test = spec.world(cloudChatsWorld, { timeout: 160_000, resources: { surfaces: ["appWeb"], services: ["den"] }, needs: { commands: ["bun"] } });
const title = "Plan the team offsite";
const open = { role: "button" as const, label: "Cloud chats" };
const answer = "The venue is booked. We still need a lunch headcount and a departure time.";
test("a signed-in member finds a Web chat and continues it without making a local copy", async ({ user, probe, step, evidence }) => {
  await step("before: the local workspace has no offsite conversation", async () => {
    await user.reload();
    await user.see(open, { timeoutMs: 45_000 });
    await user.notSee({ text: title });
    const rows = await probe.dom("[data-cloud-chats] [aria-current=page]");
    evidence.recordAssertionEvidence("No Cloud chat is selected", `${rows.elements.length} active rows`, rows.elements.length === 0);
    await user.screenshot();
  });
  await step("when the member searches for offsite, the unrelated chat drops out of the list", async () => {
    await user.click(open);
    await user.see({ text: "Review launch notes" });
    await user.type({ placeholder: "Search chats" }, "offsite");
    await user.see({ role: "button", label: title });
    await user.notSee({ text: "Review launch notes" });
    const results = await probe.dom("[data-cloud-chats] [aria-label=Conversations] [data-sidebar=menu-item]");
    evidence.recordAssertionEvidence("The search narrowed two private chats to one", `${results.elements.length} matching chat`, results.elements.length === 1);
    expect(results.elements).toHaveLength(1);
    await user.screenshot();
  });
  await step("after: opening the Web chat brings back the original answer", async () => {
    await user.click({ role: "button", label: title });
    await user.see({ text: answer });
    const url = decodeURIComponent(await probe.url());
    expect(url).toContain("remote:cloud:ses_planning");
    evidence.recordAssertionEvidence("The selected chat has the Web session ID", "Cloud chat ses_planning", url.includes("remote:cloud:ses_planning"));
    await user.screenshot();
  });
  await step("the regular composer sends a follow-up in the Cloud chat", async () => {
    await user.see("composer");
    const editors = await probe.dom("[data-remote-session-surface] [data-composer-editor][contenteditable=true]");
    expect(editors.elements).toHaveLength(1);
    evidence.recordAssertionEvidence("One regular composer is ready in this chat", `${editors.elements.length} rich editor`, editors.elements.length === 1);
    await user.type("composer", "Leave the time open for now.");
    await user.press("Enter");
    await user.see({ text: "I’ll leave the departure time open until the team confirms." }, { timeoutMs: 20_000 });
    await user.see({ text: answer });
    const selected = await probe.dom("[data-cloud-chats] [aria-current=page]");
    expect(selected.elements).toHaveLength(1);
    evidence.recordAssertionEvidence("One Cloud chat is still selected", `${selected.elements.length} selected`, selected.elements.length === 1);
    await user.screenshot();
  });
  await step("after a reload the chat shows a message added from Web", async () => {
    await user.reload();
    await user.see({ text: "Web update: the headcount is 18." }, { timeoutMs: 30_000 });
    await user.see({ text: answer });
    const same = decodeURIComponent(await probe.url()).includes("remote:cloud:ses_planning");
    evidence.recordAssertionEvidence("The original Cloud session reopened", "One original answer and the later Web update", same);
    expect(same).toBe(true);
    await user.screenshot();
  });
});
