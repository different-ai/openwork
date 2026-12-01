import { expect } from "vitest";
import { spec } from "@openwork/testkit";

const test = spec.world(async (seed) => {
  const den = await seed.den({ org: { name: "Update policy workspace", admin: { name: "Update policy owner" }, members: { member: { name: "Workspace member" } } } });
  const owner = await seed.web({ den, signedInAs: den.admin, startPath: "/dashboard/org-settings", headless: true });
  const member = await seed.web({ den, signedInAs: den.members.member, startPath: "/dashboard/org-settings", headless: true });
  return { den, owner, member };
}, { resources: { surfaces: ["web"], services: ["den"] }, timeout: 300_000 });

const switchSelector = '[role="switch"][aria-label="IT-managed updates"]';

test("an organization admin saves update mode and members receive but cannot edit it", async ({ world, user, probe, evidence }) => {
  const owner = user.on(world.owner);
  const ownerPage = probe.on(world.owner);
  const memberPage = probe.on(world.member);
  const count = async (page: typeof ownerPage, selector: string) => (await page.dom(selector)).elements.length;
  await ownerPage.eventually(() => count(ownerPage, `${switchSelector}[aria-checked="false"]:enabled`), {
    within: 60_000, label: "the owner can enable managed updates", until: value => value === 1,
  });
  await owner.click({ role: "switch", label: "IT-managed updates" });
  await owner.click({ role: "button", label: "Save changes" });
  const response = await probe.eventually(() => probe.api(world.den.members.member, "/v1/me/desktop-config"), {
    within: 30_000, label: "the member receives managed mode from Den",
    until: value => value.response.ok && value.text.includes('"mode":"managed"'),
  });
  expect(response.body).toMatchObject({ desktopUpdatePolicy: { mode: "managed", organizationId: expect.any(String), memberId: expect.any(String) } });
  await owner.reload();
  await ownerPage.eventually(() => count(ownerPage, `${switchSelector}[aria-checked="true"]:enabled`), {
    within: 45_000, label: "the owner still sees managed mode after reload", until: value => value === 1,
  });
  await user.on(world.member).reload();
  const disabled = await memberPage.eventually(() => count(memberPage, `${switchSelector}[aria-checked="true"]:disabled`), {
    within: 45_000, label: "the member sees the mode but cannot change it", until: value => value === 1,
  });
  await owner.screenshot();
  await user.on(world.member).screenshot();
  evidence.recordAssertionEvidence("managed updates persist and members cannot change the switch", `member API status=${response.response.status}; checked disabled switches=${disabled}`, disabled === 1 && response.response.ok);
});
