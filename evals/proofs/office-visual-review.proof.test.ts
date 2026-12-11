import { spec } from "@openwork/testkit";
import { officeReview } from "../worlds/office-visual-review.ts";

for (const enabled of [false, true]) {
  const test = spec.world((seed) => officeReview(seed, enabled), { resources: { surfaces: ["appWeb"], services: ["mock"] } });
  test(enabled ? "a reviewer can page through a linked presentation" : "a reviewer without visual review keeps the scrolling presentation", async ({ world, user, step, evidence, probe }) => {
    await step("a reviewer asks for the roadmap and receives a presentation link", async () => {
      await user.see("composer", { timeoutMs: 30000 });
      await user.type("composer", world.prompt);
      await user.press("Enter");
      await user.see({ text: "Roadmap.pptx" }, { timeoutMs: 30000 });
      evidence.recordAssertionEvidence("The presentation is linked in chat", "Roadmap.pptx", (await probe.text()).includes("Roadmap.pptx"));
      await user.screenshot();
    });
    const next = { role: "button", label: "Next slide" } as const;
    if (!enabled) {
      await step("before: the linked slides appear without paging controls", async () => {
        await user.click({ text: "Roadmap.pptx" });
        await user.see({ text: "Design milestones" }, { timeoutMs: 15000 });
        await user.notSee(next);
        evidence.recordAssertionEvidence("Original preview", "Design milestones visible without Next slide", (await probe.text()).includes("Design milestones"));
        await user.screenshot();
      });
      return;
    }
    await step("after: the link opens the first slide with navigation", async () => {
      await user.click({ text: "Roadmap.pptx" });
      await user.see(next, { timeoutMs: 20000 });
      await user.see({ text: "1 / 2" });
      evidence.recordAssertionEvidence("First slide", "1 / 2 and Next slide visible", (await probe.text()).includes("1 / 2"));
      await user.screenshot();
    });
    await step("Next slide advances to the release schedule", async () => {
      await user.click(next);
      await user.see({ text: "2 / 2" });
      await user.notSee({ text: "1 / 2" });
      evidence.recordAssertionEvidence("Second slide", "2 / 2 replaced 1 / 2", (await probe.text()).includes("2 / 2"));
      await user.screenshot();
    });
  });
}
