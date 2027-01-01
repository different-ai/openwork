import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { extensionWorkspaces } from "../worlds/extension-workspaces.ts";

const test = spec.world(extensionWorkspaces, {
  timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});
const ready = { timeoutMs: 45_000 };

test("a member can reopen one note from a link while the owner controls access", async ({ world, step, user, probe }) => {
  const second = "Send a printed copy on Friday.";
  const link = await step("before: open a meeting with two notes and copy a link to the second", async () => {
    await world.share();
    await user.resizeViewport({ width: 1240, height: 860, deviceScaleFactor: 1 });
    await user.navigate(world.home);
    await user.see({ text: "Meetings" }, ready);
    await user.click({ text: "Meetings" });
    await user.see({ role: "button", label: "Open Design review" }, ready);
    await user.click({ role: "button", label: "Open Design review" });
    await user.see({ text: world.initial }, ready);
    await user.type({ label: "Meeting notes" }, second);
    await user.click({ role: "button", label: "Add note" });
    await user.see({ text: second }, ready);
    await user.click({ role: "button", label: "Copy note link", nth: 1 });
    await user.see({ role: "link", label: "Open member link" });
    await user.screenshot();
    const [url] = await probe.on(world.app).linkTargets('a[href*="openwork-item="]');
    expect(new URL(url).pathname).toBe("/session");
    expect([...new URL(url).searchParams.keys()]).toEqual(["openwork-module", "openwork-item"]);
    expect(url).not.toContain("Friday");
    return url;
  });

  await step("after: the link reopens the saved note on a narrow screen", async () => {
    await user.resizeViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await user.navigate(link);
    await user.see({ text: "Linked note" }, ready);
    await user.see({ text: second }, ready);
    const selected = await probe.on(world.app).dom('article[aria-current="true"]');
    expect(selected.elements).toHaveLength(1);
    expect(selected.elements[0].text).toContain(second);
    await user.screenshot();
  });

  await step("another organization or an uninstalled page cannot resolve the item", async () => {
    await user.navigate(link.replace(/openwork-item=org_[^/]+/, "openwork-item=org_00000000000000000000000000"));
    await user.see({ text: "This link is unavailable. Check your organization and access." }, ready);
    await user.notSee({ text: second });
    await user.click({ role: "button", label: "Open list" });
    await user.see({ role: "button", label: "Open Design review" }, ready);
    await user.navigate(link.replace("/shared-meetings/", "/missing-extension/"));
    await user.see({ text: "This page is unavailable in the current app and workspace." }, ready);
    await user.notSee({ text: second });
    await user.navigate(link);
    await user.see({ text: "Linked note" }, ready);
  });

  await step("limiting the member to the other note also limits the copied link", async () => {
    await world.restrict();
    await user.see({ text: "This item is unavailable. Check your access or ask for a new link." }, ready);
    await user.notSee({ text: second });
    await user.notSee({ text: "Linked note" });
    await user.see({ text: world.initial }, ready);
    await user.reload();
    await user.see({ text: "This item is unavailable. Check your access or ask for a new link." }, ready);
    await user.notSee({ text: second });
    await user.screenshot();
    await world.revoke();
    await user.see({ text: "Access ended. Ask the meeting owner to share it again." }, ready);
    await user.notSee({ text: world.initial });
  });
});
