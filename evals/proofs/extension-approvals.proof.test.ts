import { spec } from "@openwork/testkit";
import { extensionApprovals } from "../worlds/extension-approvals.ts";

const test = spec.world(extensionApprovals, {
  timeout: 420_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});
const ready = { timeoutMs: 45_000 };
const button = (label: string) => ({ role: "button" as const, label });
const request = { text: "Print the sample" };
const cost = { text: "Printer invoice" };

test("a reviewer decides a shared request without seeing private costs or other boards", async ({ world, user, step, probe, evidence }) => {
  const owner = user.on(world.owner.app);
  const reviewer = user.on(world.reviewer.app);
  await step("before: the owner has a board and the reviewer has nothing to open", async () => {
    for (const [person, { home }] of [[owner, world.owner], [reviewer, world.reviewer]] as const) {
      await person.navigate(home);
      await person.see({ text: "Approvals" }, ready);
      await person.click({ text: "Approvals" });
    }
    await owner.see(button("Open Launch requests"), ready);
    await owner.click(button("Open Launch requests"));
    await owner.see(request, ready);
    await owner.see(cost);
    await reviewer.see({ text: "Create a board or ask an owner to share one." }, ready);
    await reviewer.screenshot();
  });
  await step("after: the reviewer sees the shared request only", async () => {
    await owner.type({ label: "Member email" }, world.reviewerEmail);
    await owner.click(button("Share board"));
    await owner.see(button("Revoke Alex"), ready);
    await reviewer.see(button("Open Launch requests"), ready);
    await reviewer.notSee(button("Open Hiring requests"));
    await reviewer.click(button("Open Launch requests"));
    await reviewer.see(request, ready);
    await reviewer.notSee(cost);
    await reviewer.screenshot();
  });
  await step("after: two people decide at once and both see the one saved decision", async () => {
    await Promise.all([owner.click(button("Approve Print the sample")), reviewer.click(button("Decline Print the sample"))]);
    await probe.eventually(world.decision, { label: "a saved decision", within: 20_000, until: value => value !== "pending" });
    const decision = String(await world.decision());
    evidence.recordAssertionEvidence("One decision is saved", decision, decision === "approved" || decision === "declined");
    await owner.see({ text: decision }, ready);
    await reviewer.see({ text: decision }, ready);
    await owner.screenshot();
  });
  await step("removing the reviewer closes the board for them", async () => {
    await owner.click(button("Revoke Alex"));
    await reviewer.see({ text: "You no longer have access to this board." }, ready);
    await reviewer.notSee(request);
    await reviewer.screenshot();
  });
  await step("an update waits while the owner has an unsaved request", async () => {
    await owner.type({ label: "Request title" }, "Book the venue");
    await world.update();
    await owner.see({ text: "Approvals has an update. Copy anything you haven't saved, then choose Update." }, ready);
    await owner.see({ label: "Unsaved request" }, { value: "Book the venue" });
    await owner.screenshot();
    await owner.click(button("Update Approvals"));
    await owner.see(button("Open Launch requests"), ready);
  });
});
