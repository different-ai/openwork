import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { isRecord, records } from "../worlds/library.ts";

const test = spec.world(async (seed) => {
  const den = await seed.den({ org: { name: "Update policy workspace", admin: { name: "Update policy owner" }, members: { member: { name: "Workspace member" } } } });
  const context = await seed.api(den.admin, "/v1/org");
  if (!context.response.ok || !isRecord(context.body)) throw new Error("Could not read workspace members");
  const memberRow = records(context.body.members).find(row => isRecord(row.user) && row.user.email === den.members.member.email);
  if (typeof memberRow?.id !== "string") throw new Error("Could not find the delegated settings editor");
  const team = await seed.api(den.admin, "/v1/teams", {
    method: "POST", body: JSON.stringify({ name: "Settings editors", memberIds: [memberRow.id] }),
  });
  if (!team.response.ok || !isRecord(team.body) || !isRecord(team.body.team) || typeof team.body.team.id !== "string") throw new Error(`Could not create the editors team: HTTP ${team.response.status}`);
  const grant = await seed.api(den.admin, "/v1/permissions/sets", {
    method: "POST", body: JSON.stringify({ name: "Edit organization settings", teamIds: [team.body.team.id], permissions: [{ key: "organization.update", status: "allow" }] }),
  });
  if (!grant.response.ok) throw new Error(`Could not delegate organization settings access: HTTP ${grant.response.status}`);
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
  await owner.see({ text: /Older desktop versions keep updating themselves\./ });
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
