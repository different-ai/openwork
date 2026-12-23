import type { AutomationSharing, SharedAutomation, UpdateAutomationSharing } from "@openwork/types/automations"
import type { DenLibraryOrgDirectory } from "@/app/lib/den-library"
import { formatAutomationSchedule } from "./automation-format"
import { t } from "@/i18n"

export type AutomationAudienceDraft = {
  orgWide: boolean
  people: Array<{ id: string; name: string }>
  teams: Array<{ id: string; name: string }>
}

export function automationAudienceDraft(sharing: AutomationSharing, directory: DenLibraryOrgDirectory): AutomationAudienceDraft {
  return {
    orgWide: sharing.orgWide,
    people: [...new Set(sharing.memberIds)].filter((id) => id !== directory.currentMemberId).map((id) => ({
      id, name: directory.members.find((member) => member.id === id)?.name ?? t("automations.unavailable_person"),
    })),
    teams: [...new Set(sharing.teamIds)].map((id) => ({
      id, name: directory.teams.find((team) => team.id === id)?.name ?? t("automations.unavailable_team"),
    })),
  }
}

export function automationSharingInput(draft: AutomationAudienceDraft): UpdateAutomationSharing {
  return {
    orgWide: draft.orgWide,
    memberIds: [...new Set(draft.people.map((person) => person.id))].sort(),
    teamIds: [...new Set(draft.teams.map((team) => team.id))].sort(),
  }
}

export function automationShareLabel(sharing: AutomationSharing | undefined) {
  return sharing && (sharing.orgWide || sharing.memberIds.length > 0 || sharing.teamIds.length > 0) ? t("common.shared") : t("extensions.add_plugin_share")
}

export function automationSharingSuccess(sharing: AutomationSharing, directory: DenLibraryOrgDirectory) {
  if (sharing.orgWide) return t("automations.shared_with_everyone_in_the_organization")
  if (!sharing.memberIds.length && !sharing.teamIds.length) return t("automations.no_longer_shared")
  const people = new Set(sharing.memberIds)
  for (const team of directory.teams) {
    if (sharing.teamIds.includes(team.id)) for (const id of team.memberIds) people.add(id)
  }
  if (directory.currentMemberId) people.delete(directory.currentMemberId)
  return people.size === 1 ? t("automations.shared_with_1_person") : t("automations.shared_with_people", { total: people.size })
}

export function filterSharedAutomations(items: SharedAutomation[], query: string) {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return items
  return items.filter((item) => [
    item.name,
    item.sharedBy.name,
    formatAutomationSchedule(item.schedule),
    item.executionTarget === "cloud" ? t("composer.computer_type_cloud") : t("automations.desktop_computer"),
    item.action.kind === "agent" ? item.action.instructions : "",
  ].some((value) => value.toLowerCase().includes(normalized)))
}

export function describeAutomationSharingError(error: unknown, action: "share" | "copy" = "share") {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null
  const status = typeof error === "object" && error !== null && "status" in error ? error.status : null
  if (code === "automation_share_org_wide_forbidden") return t("automations.you_cannot_share_with_everyone_in_the")
  if (code === "automation_share_target_invalid") return t("automations.a_selected_person_or_team_is_no")
  if (code === "automation_not_found") return t("automations.this_automation_is_no_longer_shared_with")
  if (code === "feature_disabled") return t("automations.automation_sharing_is_no_longer_available")
  if (code === "automation_desktop_disabled") return t("automations.desktop_automations_are_disabled_ask_an")
  if (code === "automation_cloud_disabled") return t("automations.cloud_automations_are_disabled_ask_an")
  if (status === 409 && (code === "model_access_lost" || code === "provider_unavailable")) {
    const message = error instanceof Error ? error.message.trim() : t("automations.the_model_is_not_available_to_you")
    return t("automations.ask_an_organization_owner_or_admin_for", { message })
  }
  return action === "copy"
    ? t("automations.this_automation_could_not_be_added_check")
    : t("automations.sharing_could_not_be_updated_check_your")
}
