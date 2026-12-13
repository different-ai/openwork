import type { DenOrgMember, DenOrgTeam } from "../../_lib/den-org";
import { accessReason, directoryAccess } from "./gateway-directory-data";
import type { GatewayAccessProvider } from "./gateway-subject-access-data";

type Assignment = { providerId: string; reason: string };
export type RolloutRow = {
  memberId: string;
  name: string;
  status: "assigned" | "unassigned" | "invited" | "unknown";
  reason: string;
  assignments?: Assignment[];
};

function displayName(name: string | undefined, fallback: string, ...ids: (string | null | undefined)[]) {
  const label = name?.trim();
  return label && !label.includes("@") && !ids.includes(label) ? label : fallback;
}

export function providerLabel(provider: GatewayAccessProvider) {
  return displayName(provider.name, "AI provider", provider.id);
}

const noAssignment = "Ask a provider admin to share a model group in AI Providers.";

export function forProvider(rows: RolloutRow[], providerId: string): RolloutRow[] {
  if (!providerId) return rows;
  return rows.map((row) => {
    if (row.status !== "assigned") return row;
    const assignment = row.assignments?.find((entry) => entry.providerId === providerId);
    return assignment ? { ...row, reason: assignment.reason }
      : { ...row, status: "unassigned", reason: noAssignment };
  });
}

export function checkTeamRollout(
  team: DenOrgTeam,
  members: DenOrgMember[],
  teams: DenOrgTeam[],
  providers: GatewayAccessProvider[],
): RolloutRow[] {
  const membersById = new Map(members.map((member) => [member.id, member]));
  const teamIds = new Map<string, string[]>();
  const selected = new Set(team.memberIds);
  for (const entry of teams) {
    for (const id of entry.memberIds) {
      if (!selected.has(id)) continue;
      const ids = teamIds.get(id) ?? [];
      ids.push(entry.id);
      teamIds.set(id, ids);
    }
  }
  const labels = teams.map((entry) => ({ ...entry, name: displayName(entry.name, "a team", entry.id) }));
  const candidates = providers.map((provider) => ({
    ...provider,
    modelGroups: provider.modelGroups.filter((group) => group.modelIds.some((id) => id.trim())),
  }));

  return [...selected].map((memberId): RolloutRow => {
    const member = membersById.get(memberId);
    const row = { memberId, name: displayName(member?.user.name, "Team member", memberId, member?.userId, member?.user.id) };
    const memberships = teamIds.get(memberId) ?? [];
    if (member && !member.joinedAt && !member.userId && member.inviteId) {
      return { ...row, status: "invited", reason: "Not joined. Check the invitation in Members." };
    }
    if (!member?.joinedAt || !Number.isFinite(Date.parse(member.joinedAt)) || !member.userId || !memberships.includes(team.id)) {
      return { ...row, status: "unknown", reason: "Confirm this person’s team membership in Members." };
    }
    const assignments = directoryAccess(candidates, { type: "member", memberId, teamIds: memberships })
      .map(({ provider, sources }) => ({ providerId: provider.id, reason: `${providerLabel(provider)} · ${accessReason(sources, labels)}` }));
    if (!assignments.length) return { ...row, status: "unassigned", reason: noAssignment };
    const extra = assignments.length > 1 ? ` (+${assignments.length - 1} more)` : "";
    return { ...row, status: "assigned", assignments, reason: assignments[0].reason + extra };
  });
}
