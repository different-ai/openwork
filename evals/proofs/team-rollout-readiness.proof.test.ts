import type { Seed } from "@openwork/env";
import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { gatewayEnvironment, startAcmeGateway, startAcmeUpstream } from "../../worlds/lib/acme-gateway.ts";
import { isRecord, records } from "../worlds/library.ts";
import { enableOrganizationCapabilities } from "../worlds/organization-capabilities.ts";

const TEAM = "Pilot Operations";
const ADMIN = "Avery Pilot Admin";
const MEMBER = "Riley Pilot Member";
const PROVIDER = "Pilot Fixture Models";
const WITHIN = 20_000;
const CHECK = { role: "button", label: "Check rollout" } as const;
const RESULTS = { text: "Checks team membership and active AI Gateway provider assignments only. Does not verify sign-in or workflows." } as const;
const LOCKED_NOTICE = "Check rollout requires access to view teams and AI providers. Ask an organization admin for access.";
const ROLLOUT_PANEL = '[data-testid="team-rollout-panel"]';
const MEMBER_ROWS = 'ul[aria-label="Member results"] > li';
const hasLayout = ({ rect }: { rect: { width: number; height: number } }) => rect.width > 0 && rect.height > 0;

async function rolloutWorld(seed: Seed) {
  const stack = new AsyncDisposableStack();
  try {
    const upstream = await startAcmeUpstream(stack);
    const gateway = await gatewayEnvironment(upstream.baseUrl);
    const env = { ...gateway.env, DEN_DEPLOYMENT: "cloud" };
    const den = stack.use(await seed.den({
      web: true,
      env,
      org: {
        name: "Rollout Proof Workspace",
        admin: { name: "Fixture Owner" },
        members: { avery: { name: ADMIN }, riley: { name: MEMBER } },
      },
    }));
    if (!den.database) throw new Error("The rollout proof needs a disposable local Den database.");
    await startAcmeGateway(stack, den.database.url, { baseUrl: gateway.baseUrl, env });
    const organizationId = await enableOrganizationCapabilities(seed, den.admin, { teamRolloutReadiness: true });
    const headers = { "x-openwork-org-id": organizationId };
    const roster = await seed.api(den.admin, "/v1/org", { headers });
    if (!roster.response.ok || !isRecord(roster.body)) throw new Error("Could not read the fixture roster.");
    const members = records(roster.body.members);
    const joinedMemberId = (name: string) => {
      const member = members.find((row) => isRecord(row.user) && row.user.name === name);
      if (typeof member?.id !== "string" || !member.joinedAt || !member.userId) {
        throw new Error(`Expected ${name} to be a joined fixture member.`);
      }
      return member.id;
    };
    const post = async (path: string, body: unknown) => {
      const result = await seed.api(den.admin, path, { method: "POST", headers, body: JSON.stringify(body) });
      if (result.response.status !== 201 || !isRecord(result.body)) {
        const code = isRecord(result.body) && typeof result.body.error === "string" ? ` (${result.body.error})` : "";
        throw new Error(`Fixture setup failed at ${path}: HTTP ${result.response.status}${code}.`);
      }
      return result.body;
    };
    const createTeam = async (name: string, memberIds: string[], grantsOrganizationAdmin = false) => {
      const { team } = await post("/v1/teams", { name, memberIds, grantsOrganizationAdmin });
      if (!isRecord(team) || typeof team.id !== "string") throw new Error(`Missing fixture team: ${name}.`);
      return team.id;
    };
    const averyId = joinedMemberId(ADMIN);
    const rileyId = joinedMemberId(MEMBER);
    const teamId = await createTeam(TEAM, [averyId, rileyId]);
    await createTeam("Pilot Admins", [averyId], true);
    const viewerTeamId = await createTeam("Pilot Model Viewers", [rileyId]);
    await post("/v1/permissions/sets", {
      teamId: viewerTeamId,
      permissions: ["teams.view", "inference.view"].map((key) => ({ key, status: "allow" })),
    });
    const ownerId = joinedMemberId("Fixture Owner");
    const giveProvider = (name: string, recipient: string) => post("/v1/inference-providers/custom", {
      name,
      baseUrl: `${upstream.baseUrl}/v1`,
      apiKey: upstream.key,
      models: [{
        id: "pilot-fixture-chat", name: "Pilot Fixture Chat", attachment: false, reasoning: false,
        tool_call: false, structured_output: false, temperature: true,
        modalities: { input: ["text"], output: ["text"] }, limit: { context: 4096, output: 1024 },
      }],
      memberIds: [recipient],
    });
    await giveProvider(PROVIDER, averyId);
    await giveProvider("Review Sandbox", ownerId);

    const { avery, riley } = den.members;
    if (!avery || !riley) throw new Error("Missing synthetic viewer sessions.");
    const startPath = `/dashboard/members/teams/${encodeURIComponent(teamId)}?tab=models`;
    const options = { den, startPath, headless: true, viewport: { width: 1440, height: 1050 } };
    const disabled = await seed.api(den.admin, `/v1/admin/organizations/${organizationId}/members/${ownerId}/capabilities`, {
      method: "PUT", body: JSON.stringify({ capabilities: { teamRolloutReadiness: false } }),
    });
    if (!disabled.response.ok) throw new Error(`Could not prepare flag-off control: ${disabled.response.status}`);
    const web = await seed.web({ ...options, signedInAs: avery });
    const restricted = await seed.web({ ...options, signedInAs: riley });
    const control = await seed.web({ ...options, signedInAs: den.admin });
    return { web, restricted, control, async [Symbol.asyncDispose]() { await stack.disposeAsync(); } };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}

const test = spec.world((seed, { place }) => {
  if (place.kind !== "local") throw new Error("The rollout proof runs only against a local Den.");
  return rolloutWorld(seed);
}, { timeout: 600_000, resources: { surfaces: ["web"], services: ["den"] } });

test("an admin through a team can see which pilot members still need a model assignment", async ({ world, user, probe, step, evidence }) => {
  await step("before: an owner outside the rollout sees the team's providers without the check", async () => {
    const owner = user.on(world.control);
    await owner.see({ text: PROVIDER }, { timeoutMs: WITHIN });
    await owner.notSee(CHECK, { timeoutMs: 2_000 });
    const panels = (await probe.on(world.control).dom(ROLLOUT_PANEL)).elements;
    evidence.recordAssertionEvidence("No rollout panel with the flag off", `${panels.length} panels`, panels.length === 0);
    await owner.screenshot();
    expect(panels).toHaveLength(0);
  });

  await step("the pilot team's Models tab shows the provider and offers a rollout check", async () => {
    await user.see({ role: "heading", label: TEAM }, { timeoutMs: WITHIN });
    await user.see({ role: "tab", label: "Models" });
    await user.see({ text: PROVIDER }, { timeoutMs: WITHIN });
    await user.see(CHECK, { timeoutMs: WITHIN });
    await user.notSee(RESULTS, { timeoutMs: 2_000 });
    const providerShown = (await probe.dom('[data-testid="team-models-provider-withheld"]')).elements
      .some((row) => hasLayout(row) && row.text.includes(PROVIDER));
    const checkShown = (await probe.dom(`${ROLLOUT_PANEL} button[aria-expanded="false"]`)).elements
      .some((button) => hasLayout(button) && button.text === CHECK.label);
    const resultsShown = (await probe.dom(MEMBER_ROWS)).elements.some(hasLayout);
    const ok = providerShown && checkShown && !resultsShown;
    evidence.recordAssertionEvidence("The named team's Models tab offers a check on demand", `${PROVIDER} visible: ${providerShown}; Check rollout visible: ${checkShown}; member results visible: ${resultsShown}.`, ok);
    await user.screenshot();
    expect(ok).toBe(true);
  });

  await step("after: the check distinguishes the joined member with an assignment from the one without", async () => {
    await user.click(CHECK);
    await user.see(RESULTS, { timeoutMs: WITHIN });
    const rows = (await probe.dom(MEMBER_ROWS)).elements.filter(hasLayout).map(({ text }) => text.replace(/\s+/g, " ").trim());
    const assigned = rows.find((row) => row.includes(ADMIN));
    const unassigned = rows.find((row) => row.includes(MEMBER));
    const ok = rows.length === 2 && Boolean(assigned?.includes(PROVIDER) && assigned.includes("Assigned")
      && assigned.includes("Given to them directly") && unassigned?.includes("No assignment")
      && unassigned.includes("Ask a provider admin to share a model group in AI Providers."));
    evidence.recordAssertionEvidence("Only the directly assigned person has an active model assignment", rows.join(" | ") || "No member results appeared.", ok);
    await user.screenshot();
    expect(ok).toBe(true);
  });

  await step("selecting a provider assigned outside the team gives neither member credit", async () => {
    await user.click({ role: "button", label: "Check assignments for provider" });
    await user.click({ role: "option", label: "Review Sandbox" });
    await user.notSee({ text: /Given to them directly/ });
    const rows = (await probe.dom(MEMBER_ROWS)).elements.filter(hasLayout);
    const missing = rows.filter((row) => row.text.includes("No assignment")).length;
    evidence.recordAssertionEvidence("Only the selected provider counts", `${missing} of ${rows.length} members have no assignment`, missing === 2 && rows.length === 2);
    await user.screenshot();
    expect(missing).toBe(2);
  });

  await step("rechecking returns to all providers and restores the direct grant", async () => {
    await user.click({ role: "button", label: "Recheck" });
    await user.see({ text: /Given to them directly/ }, { timeoutMs: WITHIN });
    const rows = (await probe.dom(MEMBER_ROWS)).elements.filter(hasLayout);
    const matching = rows.filter((row) => row.text.includes(ADMIN) && row.text.includes(PROVIDER));
    evidence.recordAssertionEvidence("The direct assignment appears once after recheck", `${matching.length} matching rows`, matching.length === 1);
    await user.screenshot();
    expect(matching).toHaveLength(1);
  });

  await step("a viewer without AI provider access can open Models but cannot check rollout", async () => {
    const viewer = user.on(world.restricted);
    await viewer.see({ role: "heading", label: TEAM }, { timeoutMs: WITHIN });
    await viewer.see({ role: "tab", label: "Models" });
    await viewer.see({ text: LOCKED_NOTICE }, { timeoutMs: WITHIN });
    await viewer.notSee(CHECK, { timeoutMs: 2_000 });
    await viewer.notSee(RESULTS, { timeoutMs: 2_000 });
    const viewerProbe = probe.on(world.restricted);
    const noticeShown = (await viewerProbe.dom('[data-testid="team-models"] [data-notice-tone="neutral"]')).elements
      .some((notice) => hasLayout(notice) && notice.text === LOCKED_NOTICE);
    const checkShown = (await viewerProbe.dom(`${ROLLOUT_PANEL} button`)).elements.some(hasLayout);
    const resultsShown = (await viewerProbe.dom(MEMBER_ROWS)).elements.some(hasLayout);
    const ok = noticeShown && !checkShown && !resultsShown;
    evidence.recordAssertionEvidence("Model settings access does not expose rollout results", `Access notice visible: ${noticeShown}; Check rollout visible: ${checkShown}; member results visible: ${resultsShown}.`, ok);
    await viewer.screenshot();
    expect(ok).toBe(true);
  });
});
