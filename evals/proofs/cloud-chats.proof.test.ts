import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { cloudChatsWorld } from "../worlds/cloud-chats.ts";

const test = spec.world(cloudChatsWorld, { timeout: 420_000, resources: { surfaces: ["appWeb"], services: ["den"] }, needs: { commands: ["bun"] } });

test("the Desktop sidebar shows local workspaces without a separate Cloud chats directory", async ({ user, probe, step, evidence }) => {
  await step("a signed-in member with Cloud chats enabled opens the local workspace", async () => {
    await user.reload();
    await user.see("composer", { timeoutMs: 45_000 });
    expect((await probe.dom("[data-cloud-feature-delivered]")).elements).toHaveLength(1);
    const workspaces = await probe.dom("[data-sidebar-workspace-id]");
    expect(workspaces.elements.length).toBeGreaterThan(0);
    await user.notSee({ role: "button", label: "Cloud chats" });
    await user.notSee({ text: "Plan the team offsite" });
    const directory = await probe.dom("[data-cloud-chats]");
    evidence.recordAssertionEvidence("Only the local sidebar is mounted", `${workspaces.elements.length} workspaces, ${directory.elements.length} Cloud directories`, directory.elements.length === 0);
    expect(directory.elements).toHaveLength(0);
    expect((await probe.dom("[data-cloud-directory-requested]")).elements).toHaveLength(0);
    await user.screenshot();
  });
});
