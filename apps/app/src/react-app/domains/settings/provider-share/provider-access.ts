import type { DenLibraryOrgDirectory } from "@/app/lib/den-library";
import { isLibraryAudienceShared, type LibraryAudience } from "../library-sharing";

export type ModelSelection = "all" | string[];

export function providerAccess(audience: LibraryAudience, models: ModelSelection, directory?: DenLibraryOrgDirectory) {
  if (!isLibraryAudienceShared(audience) || !models.length) return null;
  const teamIds = audience.orgWide ? [] : audience.teams.map((team) => team.id);
  const memberIds = audience.orgWide ? [] : audience.people.map((person) => person.id);
  if (
    !audience.orgWide &&
    (!directory ||
      teamIds.some((id) => !directory.teams.some((team) => team.id === id)) ||
      memberIds.some((id) => !directory.members.some((person) => person.id === id)))
  )
    return null;
  const current = directory?.currentMemberId;
  const includesMe =
    audience.orgWide ||
    Boolean(
      current &&
      (memberIds.includes(current) ||
        directory?.teams.some((team) => teamIds.includes(team.id) && team.memberIds.includes(current))),
    );
  return { includesMe, grants: { allMembers: audience.orgWide, teamIds, memberIds, modelIds: models } };
}
