import { z } from "zod";
import { requestJson } from "../../_lib/den-flow";
import { parseOrgContextPayload } from "../../_lib/den-org";
import { ORG_SCOPE_HEADER } from "../../_lib/org-scope";
import { loadGatewayAccessProviders } from "./gateway-subject-access-data";
import { rolloutAccess } from "./team-rollout-access";

const id = z.string().trim().min(1);
const directory = z.object({
  members: z.array(z.object({ id, joinedAt: z.string().nullable(), userId: id.nullable() })),
  teams: z.array(z.object({ id, name: z.string().trim().min(1), memberIds: z.array(id) })),
});

function uniqueIds(entries: { id: string }[]) {
  return entries.every((entry) => entry.id.trim()) && new Set(entries.map((entry) => entry.id)).size === entries.length;
}

const unavailable = () => new Error("Could not verify the rollout. Try again.");

export function parseRolloutContext(payload: unknown, orgId: string, teamId: string, memberId: string) {
  const raw = directory.safeParse(payload);
  const context = parseOrgContextPayload(payload);
  if (!raw.success || !context || context.organization.id !== orgId || context.currentMember.id !== memberId
    || rolloutAccess(context) !== "allowed") throw unavailable();
  const { members, teams } = context;
  const team = teams.find((entry) => entry.id === teamId);
  if (!team || members.length !== raw.data.members.length || teams.length !== raw.data.teams.length
    || !uniqueIds(teams) || !uniqueIds(members)) throw unavailable();
  return { team, members, teams };
}

export async function loadTeamRollout(orgId: string, teamId: string, memberId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { response, payload } = await requestJson("/v1/org", {
    method: "GET", headers: { [ORG_SCOPE_HEADER]: orgId }, cache: "no-store", signal,
  }, 12000);
  if (!response.ok) throw unavailable();
  const roster = parseRolloutContext(payload, orgId, teamId, memberId);
  signal.throwIfAborted();
  const providers = await loadGatewayAccessProviders(orgId, signal);
  signal.throwIfAborted();
  if (!uniqueIds(providers)) throw unavailable();
  for (const provider of providers) {
    if (provider.status === "disabled") continue;
    const groups = new Set(provider.modelGroups.map((group) => group.id));
    const sets = new Set(provider.credentialSets.map((set) => set.id));
    if (!uniqueIds(provider.modelGroups) || !uniqueIds(provider.credentialSets)
      || provider.accessGrants.some((grant) => !groups.has(grant.modelGroupId) || !sets.has(grant.credentialSetId))) {
      throw unavailable();
    }
  }
  return { ...roster, providers };
}
