import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { meetingOwner } from "../worlds/extension-workspaces.ts";

const test = spec.world(meetingOwner, {
  timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});

test("an agent discovers a release guide and reads only the relevant section", async ({ world, step, user, agent, evidence }) => {
  const id = "extension.guide";
  const extensionId = "shared-meetings";
  await step("before: a meeting is available without sending notes or a question", async () => {
    await user.navigate(world.home);
    await user.see({ text: "Meetings" }, { timeoutMs: 45_000 });
    await user.click({ text: "Meetings" });
    await user.see({ role: "button", label: "Open Design review" }, { timeoutMs: 45_000 });
    await user.screenshot();
  });
  await step("after: the agent gets one guide section and leaves the meeting unchanged", async () => {
    expect(await agent.run(id)).toMatchObject({ kind: "list", guides: [{ id: extensionId }] });
    const outline = await agent.run(id, { extensionId });
    expect(outline).toMatchObject({ kind: "outline", sections: [{ id: "ask" }, { id: "share" }, { id: "tasks" }] });
    expect(JSON.stringify(outline)).not.toContain("Copying a member link");
    const selection = await agent.run(id, { extensionId, section: "share" });
    expect(selection).toMatchObject({ kind: "section", section: { title: "Share a note" }, memberActions: [] });
    expect(JSON.stringify(selection)).toContain("Copying a member link cannot grant access.");
    expect(JSON.stringify(selection)).not.toContain("selected question");
    expect(JSON.stringify(selection)).not.toContain(world.initial);
    await user.see({ role: "button", label: "Open Design review" });
    const answer = JSON.stringify(selection);
    evidence.recordAssertionEvidence(
      "The agent receives the sharing section and no meeting content",
      answer,
      answer.includes("Copying a member link cannot grant access.") && !answer.includes(world.initial),
    );
    await user.screenshot();
  });
});
