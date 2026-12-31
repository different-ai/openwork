import type {
  DenLibraryAccessEdge,
  DenLibraryAccessGrant,
  DenLibraryOrgDirectory,
  DenLibraryPluginItem,
} from "../../../app/lib/den-library";
import type { DenConnectionAccess, DenExternalMcpConnection } from "../../../app/lib/den";
import { t } from "../../../i18n";
import type { ExtensionTaxonomy } from "./extension-taxonomy";

export type LibrarySection = "mac" | "mine" | "openwork";

export type LibraryAudience = {
  orgWide: boolean;
  teams: Array<{ id: string; name: string; peopleCount: number; grantId: string | null }>;
  people: Array<{ id: string; name: string; grantId: string | null }>;
};

export const emptyLibraryAudience: LibraryAudience = { orgWide: false, teams: [], people: [] };

export function libraryAudienceFromGrants(
  grants: DenLibraryAccessGrant[],
  directory: DenLibraryOrgDirectory | null,
): LibraryAudience {
  const teamsById = new Map((directory?.teams ?? []).map((team) => [team.id, team]));
  const membersById = new Map((directory?.members ?? []).map((member) => [member.id, member]));
  const audience: LibraryAudience = { orgWide: false, teams: [], people: [] };
  for (const grant of grants) {
    if (grant.orgWide) {
      audience.orgWide = true;
    } else if (grant.teamId) {
      const team = teamsById.get(grant.teamId);
      audience.teams.push({
        id: grant.teamId,
        name: team?.name ?? t("extensions.share_unknown_team"),
        peopleCount: team?.memberIds.length ?? 0,
        grantId: grant.id,
      });
    } else if (grant.orgMembershipId && grant.orgMembershipId !== directory?.currentMemberId) {
      audience.people.push({
        id: grant.orgMembershipId,
        name: membersById.get(grant.orgMembershipId)?.name ?? t("extensions.share_unknown_person"),
        grantId: grant.id,
      });
    }
  }
  return audience;
}

export function connectionAudience(access: DenConnectionAccess, directory: DenLibraryOrgDirectory | null): LibraryAudience {
  const grant = { id: "", orgMembershipId: null, teamId: null, orgWide: false, role: "viewer" as const };
  return libraryAudienceFromGrants([
    ...(access.orgWide ? [{ ...grant, orgWide: true }] : []),
    ...access.teamIds.map((teamId) => ({ ...grant, teamId })),
    ...access.memberIds.map((orgMembershipId) => ({ ...grant, orgMembershipId })),
  ], directory);
}

export function audienceAccess(audience: LibraryAudience, ownerId: string): DenConnectionAccess {
  return {
    orgWide: audience.orgWide,
    memberIds: [...new Set([ownerId, ...audience.people.map((person) => person.id)])],
    teamIds: audience.teams.map((team) => team.id),
  };
}

export function canShareConnection(connection: Pick<DenExternalMcpConnection, "createdByYou" | "access" | "authType" | "credentialMode" | "nativeProviderKey">) {
  return connection.createdByYou === true && Boolean(connection.access) && !connection.nativeProviderKey
    && (connection.authType === "none" || connection.credentialMode === "per_member");
}

export function isLibraryAudienceShared(audience: LibraryAudience) {
  return audience.orgWide || audience.teams.length > 0 || audience.people.length > 0;
}

export function libraryAudienceName(audience: LibraryAudience): string {
  if (audience.orgWide) return t("extensions.share_audience_everyone");
  const names = [...audience.teams.map((team) => team.name), ...audience.people.map((person) => person.name)];
  if (names.length === 0) return t("extensions.share_audience_just_me");
  if (names.length === 1) return names[0] ?? "";
  if (names.length === 2) return t("extensions.share_audience_two", { first: names[0] ?? "", second: names[1] ?? "" });
  return t("extensions.share_audience_many", { first: names[0] ?? "", count: String(names.length - 1) });
}

export function libraryAudiencePeopleCount(audience: LibraryAudience, directory: DenLibraryOrgDirectory | null): number {
  if (audience.orgWide) return Math.max(0, (directory?.members.length ?? 1) - 1);
  const ids = new Set<string>();
  const teamsById = new Map((directory?.teams ?? []).map((team) => [team.id, team]));
  for (const team of audience.teams) {
    for (const memberId of teamsById.get(team.id)?.memberIds ?? []) ids.add(memberId);
  }
  for (const person of audience.people) ids.add(person.id);
  if (directory?.currentMemberId) ids.delete(directory.currentMemberId);
  return ids.size;
}

export function libraryCloudItemTaxonomy(kinds: string[], componentCount: number): ExtensionTaxonomy {
  const unique = [...new Set(kinds.map((kind) => kind.toLowerCase()))];
  if (unique.length === 1 && componentCount === 1) {
    if (unique[0] === "skill") return "skill";
    if (unique[0] === "mcp") return "connection";
  }
  return "plugin";
}

export function isOwnedLibraryPlugin(item: Pick<DenLibraryPluginItem, "role" | "edges">) {
  return item.role === "owner" || item.edges.some((edge) => edge.kind === "mine");
}

export function libraryConnectionAudience(edges: DenLibraryAccessEdge[], organizationName: string): string {
  if (edges.some((edge) => edge.kind === "org_wide")) return t("extensions.detail_who_everyone", { org: organizationName });
  const team = edges.find((edge) => edge.kind === "team");
  if (team?.kind === "team") return t("extensions.detail_who_team", { team: team.teamName });
  const catalog = edges.find((edge) => edge.kind === "catalog");
  if (catalog?.kind === "catalog" && catalog.marketplaceName) return t("extensions.detail_who_team", { team: catalog.marketplaceName });
  return t("extensions.detail_who_you");
}
