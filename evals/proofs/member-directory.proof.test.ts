import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { memberDirectory } from "../worlds/member-directory.ts";

const test = spec.world(memberDirectory, {
  timeout: 600_000,
  resources: { surfaces: ["web"], services: ["den"] },
});

test("find and edit a member from another directory page", async ({ world, user, probe, step, evidence }) => {
  const owner = user.on(world.app);
  const page = probe.on(world.app);
  const rows = async () => (await page.dom('[data-testid="member-role"]')).elements;
  const wait = { timeoutMs: 90_000 };
  await step("before: the first page shows fifty people", async () => {
    await owner.see({ text: "Page 1 of 2" }, wait);
    expect((await rows()).length).toBe(50);
    await owner.screenshot();
  });
  await step("after: search the entire directory and undo a role change", async () => {
    await owner.click({ role: "button", label: "Next" });
    await owner.see({ text: "Page 2 of 2" }, wait);
    expect((await rows()).length).toBe(2);
    const name = (await page.dom("main")).elements[0]?.text.match(/Directory Member [0-9]{2}/)?.[0];
    if (!name) throw new Error("Expected a member with an editable role on page two");
    await owner.click({ role: "button", label: "Previous" });
    await owner.see({ text: "Page 1 of 2" }, wait);
    const filter = { role: "textbox", label: "Filter members" } as const;
    await owner.type(filter, name);
    const role = { role: "button", label: "Role for " + name } as const;
    await owner.see(role, wait);
    expect((await rows()).length).toBe(1);
    await owner.screenshot();
    await owner.click(role);
    await owner.click({ role: "option", label: /^Admin/ });
    await owner.see({ testId: "den-toast" }, wait);
    const selectedRole = async () => (await page.dom(`button[aria-label="Role for ${name}"]`)).elements[0]?.text.trim();
    await owner.type(filter, name, { replace: true });
    await owner.see(role, { text: "Admin", timeoutMs: 15_000 });
    await owner.click({ role: "button", label: "Undo" });
    const refreshed = await probe.eventually(async () => {
      if ((await rows()).length === 50) return "directory";
      return selectedRole();
    }, { within: 15_000, label: "The directory refreshes after Undo", until: value => value === "directory" || value === "Member" });
    if (refreshed === "directory") await owner.type(filter, name);
    const restored = await probe.eventually(selectedRole,
      { within: 15_000, label: "Undo restores the member role", until: text => text === "Member" });
    evidence.recordAssertionEvidence("The filtered member has the original role", String(restored), restored === "Member");
    expect(restored).toBe("Member");
  });
});
