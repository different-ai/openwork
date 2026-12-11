import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { officeReview } from "../worlds/office-visual-review.ts";

for (const enabled of [false, true]) {
  const test = spec.world((seed) => officeReview(seed, enabled), { resources: { surfaces: ["appWeb"], services: ["mock"] } });
  test(enabled ? "a reviewer can page through slides and read a linked report beside chat" : "a reviewer without visual review keeps the scrolling presentation", async ({ world, user, step, evidence, probe }) => {
    const roadmap = { role: "link", label: "Roadmap.pptx" } as const;
    await step("a reviewer asks for the roadmap and receives a presentation link", async () => {
      await user.see("composer", { timeoutMs: 30000 });
      await user.type("composer", world.prompt);
      await user.press("Enter");
      await user.see(roadmap, { timeoutMs: 30000 });
      evidence.recordAssertionEvidence("The presentation is linked in chat", "Roadmap.pptx", (await probe.text()).includes("Roadmap.pptx"));
      await user.screenshot();
    });
    const next = { role: "button", label: "Next slide" } as const;
    if (!enabled) {
      await step("before: the linked slides appear without paging controls", async () => {
        await user.click(roadmap);
        await user.see({ text: "Design milestones" }, { timeoutMs: 15000 });
        await user.notSee(next);
        evidence.recordAssertionEvidence("Original preview", "Design milestones visible without Next slide", (await probe.text()).includes("Design milestones"));
        await user.screenshot();
      });
      return;
    }
    await step("after: the link opens the first slide with navigation", async () => {
      await user.click(roadmap);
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
    await step("the reviewer checks the layout of both slides", async () => {
      const checks = { role: "button", label: "Layout checks" } as const;
      await user.click(checks);
      await user.see({ text: "2 slides checked" });
      evidence.recordAssertionEvidence("Layout checks covered both slides", "2 slides checked", await probe.has("2 slides checked"));
      await user.screenshot();
      await user.click(checks);
    });
    const { report } = world;
    const openReport = { role: "button", label: `Open ${report.title}` } as const;
    const reportHeading = "[data-openwork-markdown-preview] h1";
    await step("a reviewer receives the report by title without a file path", async () => {
      await user.type("composer", report.prompt);
      await user.press("Enter");
      await user.see(openReport, { timeoutMs: 30000 });
      const pathHidden = !(await probe.has(report.path));
      evidence.recordAssertionEvidence("The report is accessible from chat", `Open ${report.title} is available without showing the file path`, pathHidden);
      expect(pathHidden).toBe(true);
      await user.screenshot();
    });
    await step("after: the report heading and body are readable in the panel", async () => {
      if (!(await probe.dom(reportHeading)).elements.some(({ text }) => text === report.title)) {
        await user.click(openReport);
      }
      await user.see({ text: report.detail }, { timeoutMs: 15000 });
      const hasHeading = (await probe.dom(reportHeading)).elements.some(({ text }) => text === report.title);
      const hasBody = (await probe.dom("[data-openwork-markdown-preview] p")).elements.some(({ text }) => text === report.detail);
      const pathHidden = !(await probe.has(report.path));
      evidence.recordAssertionEvidence("The report renders beside chat without showing the file path", `${report.title}: ${report.detail}`, hasHeading && hasBody && pathHidden);
      expect(hasHeading).toBe(true);
      expect(hasBody).toBe(true);
      expect(pathHidden).toBe(true);
      await user.screenshot();
    });
  });
}
