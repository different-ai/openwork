import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { COMPLETED_TOOL, FAILED_TOOL, PEER_TOOL, toolActivityHistoryWorld } from "../worlds/tool-activity-history.ts";

const test = spec.world(toolActivityHistoryWorld, { timeout: 600_000, resources: { surfaces: ["web"], services: ["den"] } });
const search = { label: "Search tool activity" };

test("a member can find a failed tool run and copy its reference without exposing its contents", async ({ world, user, probe, step, evidence }) => {
  const rows = async () => (await probe.dom('[data-testid="my-tool-run"]')).elements.map((element) => element.text);

  await step("after: My Usage shows only the member’s own completed and failed runs", async () => {
    await user.click({ testId: "member-home-usage-link" });
    await user.see({ text: FAILED_TOOL }, { timeoutMs: 60_000 });
    const visible = (await rows()).join(" | ");
    const ownOnly = visible.includes(COMPLETED_TOOL) && visible.includes(FAILED_TOOL) && !visible.includes(PEER_TOOL) && !visible.includes("Private error fixture");
    evidence.recordAssertionEvidence("The member sees their own runs and no teammate run or private error", `Tool activity: ${visible}`, ownOnly);
    expect(ownOnly).toBe(true);
    await user.screenshot();
  });

  await step("when the member searches for a failed Gmail run, the completed Slack run drops out", async () => {
    await user.type(search, "gmail failed");
    await user.press("Enter");
    await user.notSee({ text: COMPLETED_TOOL });
    await user.see({ text: FAILED_TOOL });
    const visible = await rows();
    const matched = visible.length === 1 && visible[0].includes(FAILED_TOOL);
    evidence.recordAssertionEvidence("Search narrows the history to the failed run", `Results: ${visible.join(" | ")}`, matched);
    expect(matched).toBe(true);
    await user.screenshot();
  });

  await step("then the copied reference finds the same run", async () => {
    await user.click({ role: "button", label: `Copy run reference for ${FAILED_TOOL}` });
    await user.see({ text: "Reference copied" });
    await user.click({ role: "button", label: "Clear search" });
    await user.click(search);
    await user.press(process.platform === "darwin" ? "Meta+V" : "Control+V");
    await user.see(search, { value: world.failedReference });
    await user.press("Enter");
    await user.notSee({ text: COMPLETED_TOOL });
    await user.see({ text: FAILED_TOOL });
    const visible = await rows();
    const matched = visible.length === 1 && visible[0].includes(FAILED_TOOL);
    evidence.recordAssertionEvidence("Copy puts only the run reference on the clipboard and it is searchable", `Pasted the reference and found ${visible.length} run: ${visible[0] ?? "none"}`, matched);
    expect(matched).toBe(true);
    await user.screenshot();
  });
});
