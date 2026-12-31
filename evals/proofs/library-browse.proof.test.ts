import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { libraryDetailBreadcrumbs } from "../worlds/library-detail-breadcrumbs.ts";

const test = spec.world(libraryDetailBreadcrumbs, {
  resources: { surfaces: ["appWeb"], services: ["den"] },
});
const wait = { timeoutMs: 60_000 };
const button = (label: string) => ({ role: "button", label } as const);

test("an owner browses connectors and reviews a local skill before sharing", async ({ world, user, probe, step, evidence }) => {
  await user.resizeViewport({ width: 1180, height: 820, deviceScaleFactor: 1 });
  await step("before: Library opens on Connectors with no mixed list", async () => {
    await user.navigate(`${world.app.webUrl}/workspace/${encodeURIComponent(world.workspace.workspaceId)}/extensions`);
    await user.see(button("Add connector"), wait);
    const tabs = (await probe.dom("[data-library-toolbar] [aria-pressed=true]")).elements.map(item => item.text);
    evidence.recordAssertionEvidence("Connectors is selected", tabs.join(", "), tabs[0] === "Connectors");
    expect(tabs[0]).toBe("Connectors");
    await user.notSee(button("All"));
    await user.screenshot();
  });
  await step("the owner can search for a connector without leaving Library", async () => {
    await user.click(button("Add connector"));
    await user.see({ role: "dialog", label: "Add a connector" }, wait);
    await user.type({ placeholder: "Search connectors" }, "no-such-service");
    await user.see({ text: "No connectors match your search." }, wait);
    await user.screenshot();
    await user.click(button("Close"));
  });
  await step("a local skill has a sharing menu but no cloud deletion action", async () => {
    await user.click(button("Skills"));
    const more = button("More for review-notes");
    await user.see(more, wait);
    await user.click(more);
    await user.see({ role: "menuitem", label: "Share…" }, wait);
    await user.notSee({ role: "menuitem", label: "Delete…" });
    await user.screenshot();
  });
  await step("after: the owner reviews what will be copied and cancels without sharing", async () => {
    await user.click({ role: "menuitem", label: "Share…" });
    await user.see({ text: "Review instructions" }, wait);
    await user.click({ text: "Review instructions" });
    await user.see({ text: /List the decisions and unresolved questions/ });
    await user.screenshot();
    await user.click(button("Cancel"));
    await user.see(button("More for review-notes"), wait);
    const rows = (await probe.dom('[data-library-row="review-notes"]')).elements.length;
    evidence.recordAssertionEvidence("The original skill is still listed once", `${rows} matching skills`, rows === 1);
    expect(rows).toBe(1);
  });
});
