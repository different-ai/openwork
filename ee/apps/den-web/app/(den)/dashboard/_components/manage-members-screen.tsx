"use client";

import { PublicPart } from "@openwork/ui/modules";
import { memberPage } from "./member-page";
import { billingInvitation, clearBillingInvitation, saveBillingInvitation } from "../_lib/billing-recovery";
import { dashboardLocation, isAppDashboard, replaceDashboardLocation } from "../../_lib/dashboard-host";
import { Dialog } from "@base-ui/react/dialog";
import { useRouter, useSearchParams } from "next/navigation";
import { type ElementType, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Circle,
  Globe,
  Lock,
  Plus,
  ShieldCheck,
  User,
  Users,
} from "lucide-react";
import {
  canRefreshInvitationRole,
  assignableOrgRole,
  getOrgAccessFlags,
  getBillingRoute,
  getMembersRolesRoute,
  getMembersRoute,
  getMembersTeamsRoute,
  getEveryoneRoute,
  getNewRoleRoute,
  getTeamRoute,
  type DenOrgMember,
  permissionLockReason,
} from "../../_lib/den-org";
import { type OrgLimitError, type OrgPaymentRequiredError, formatMoneyMinor, getOrgLimitError, getOrgPaymentRequiredError } from "../../_lib/den-flow";
import { buildDenFeedbackUrl } from "../../_lib/feedback";
import { OrgLimitDialog } from "../../_components/org-limit-dialog";
import { desktopPolicyScreenRemoved } from "../_lib/desktop-policy-screen-rollout";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { DashboardPageTemplate } from "../../_components/ui/dashboard-page-template";
import { DenButton } from "../../_components/ui/button";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { DenSelect } from "../../_components/ui/select";
import { DenSkeleton } from "../../_components/ui/skeleton";
import { DenSwitch } from "../../_components/ui/switch";
import { membersSectionRedirect } from "../_lib/members-section";
import { installPageUrl } from "../../_lib/install-download";
import { ListRow, RowLane, RowLaneLabel, RowList, RowListHeader, RowListSkeleton } from "../_features/computers/computer-rows";
import { PersonLead } from "../_features/computers/computer-parts";
import { MemberEffectivePermissions, canViewMemberPermissions } from "./member-effective-permissions";
import { RolesTab, canCreateRole } from "./roles-tab";
import { PeopleField } from "./access-rows";
import { ItemMenu } from "./item-list";
import { MemberListToolbar } from "./member-list-toolbar";
import { formatAddedDate } from "./item-dates";
import { TeamsListHeader, TeamsListLane, TeamsListLocked, TeamsListOpenLink, TeamsListRow, teamsListColumns } from "./teams-list-row";
import { teamOverrideSummary, useAgentPermissions } from "./agent-permissions-data";
import { useOrganizationRoles, useRoleGrantLocks, useSetMemberRole } from "./permissions-data";
import { BUILT_IN_ROLES } from "../../_lib/role-catalog";
import { SUPER_ADMIN_ROLE_LOCK_REASON, memberRoleEntry, memberRoleOptions, memberRoleStateAfter, teamRoleLabel, teamRoleLabels, teamRoleOptions } from "./team-roles";
import { RolePicker } from "./role-picker";
import { useGiveRole } from "./use-give-role";
import { useDenToast } from "./den-toast";
import { InviteModelAccessPreview } from "./invite-model-access-preview";
import { InvitationSaved } from "./invitation-saved";
import { INVITE_EMAIL_NOTICES, INVITE_SUBMIT_LABELS, InvitationEmailNotSentError, inviteEmailAvailability } from "../../_lib/invitation-email";

export type MembersSection = "members" | "teams" | "roles";

const SECTION_TITLES: Record<MembersSection, string> = { members: "Members", teams: "Teams", roles: "Roles" };

async function copyTextWhenReady(text: Promise<string>) {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({ "text/plain": text.then((value) => new Blob([value], { type: "text/plain" })) }),
    ]);
  } catch {
    await navigator.clipboard.writeText(await text);
  }
}

function ActionButton({
  children,
  tone = "default",
  size = "sm",
  icon,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  tone?: "default" | "danger";
  size?: "md" | "sm";
  icon?: ElementType<{ size?: number; className?: string }>;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <DenButton
      variant={tone === "danger" ? "destructive" : "secondary"}
      size={size}
      icon={icon}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </DenButton>
  );
}

export function ManageMembersScreen({ section }: { section: MembersSection }) {
  const {
    activeOrg,
    orgSlug,
    orgContext,
    orgBusy,
    orgError,
    mutationBusy,
    inviteMember,
    invitationSavedWithoutEmail,
    dismissInvitationSavedWithoutEmail,
    startSeatCheckout,
    cancelInvitation,
    getInvitationLink,
    createPasswordResetLink,
    updateMemberRole,
    removeMember,
    setMemberOpenWorkWeb,
    transferOwnership,
    createTeam,
    updateTeam,
    deleteTeam,
  } = useOrgDashboard();
  const [memberFilter, setMemberFilter] = useState("");
  const [teamFilter, setTeamFilter] = useState("");

  const webPerMember = (orgContext?.capabilities.openworkWeb ?? false);
  const webMemberCount = (orgContext?.members ?? []).filter((member) => member.openworkWeb).length;
  const memberRoleLane = "flex w-36 @2xl:w-44";
  const memberJoinedLane = "hidden w-28 @2xl:block";
  const memberWebLane = "flex w-8 @3xl:w-28";
  const [pageIndex, setPageIndex] = useState(0);
  const { rows: visibleMembers, page, pages } = memberPage(orgContext?.members ?? [], memberFilter, pageIndex);
  const visibleTeams = (orgContext?.teams ?? []).filter((team) => team.name.toLocaleLowerCase().includes(teamFilter.trim().toLocaleLowerCase()));
  const [pageError, setPageError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const draft = section === "members" ? billingInvitation() : null;
  const sendingInvite = useRef(false);
  const [showInviteForm, setShowInviteForm] = useState(Boolean(draft));
  const [savedInvitationLink, setSavedInvitationLink] = useState<{ copied: boolean; error: string | null }>({ copied: false, error: null });
  const [inviteEmail, setInviteEmail] = useState(draft?.email ?? "");
  const [inviteRole, setInviteRole] = useState(draft?.role ?? "member");
  const [teamRoleDraft, setTeamRoleDraft] = useState("member");
  const [editingMemberTeamsId, setEditingMemberTeamsId] = useState<string | null>(null);
  const [permissionsMemberId, setPermissionsMemberId] = useState<string | null>(null);
  const [memberTeamsDraft, setMemberTeamsDraft] = useState<Set<string>>(new Set());
  const [showTeamForm, setShowTeamForm] = useState(false);
  const [editingTeamId, setEditingTeamId] = useState<string | null>(null);
  const [teamNameDraft, setTeamNameDraft] = useState("");
  const [teamMemberDraft, setTeamMemberDraft] = useState<string[]>([]);
  const [limitDialogError, setLimitDialogError] = useState<OrgLimitError | null>(null);
  const [seatBillingDialogError, setSeatBillingDialogError] = useState<OrgPaymentRequiredError | null>(null);
  const [installLinkCopied, setInstallLinkCopied] = useState(false);
  const [installLinkShareUrl, setInstallLinkShareUrl] = useState<string | null>(null);
  const [installLinkShareCopied, setInstallLinkShareCopied] = useState(false);

  const access = useMemo(
    () =>
      getOrgAccessFlags(
        orgContext?.currentMember.role ?? "member",
        orgContext?.currentMember.isOwner ?? false,
        orgContext?.currentMember.permissions,
      ),
    [orgContext?.currentMember.isOwner, orgContext?.currentMember.role, orgContext?.currentMember.permissions],
  );
  const canStartSeatCheckout = access.canStartSeatCheckout;

  const searchParams = useSearchParams();
  const router = useRouter();
  const legacyTab = searchParams.get("tab");
  const editTeamRequested = searchParams.get("editTeam");
  const movedTo = membersSectionRedirect({ section, tab: legacyTab, editTeam: editTeamRequested, search: searchParams.toString() }, {
    teams: getMembersTeamsRoute(orgSlug),
    roles: getMembersRolesRoute(orgSlug),
  });
  useEffect(() => {
    if (movedTo) router.replace(movedTo);
  }, [movedTo, router]);
  const shownTab: MembersSection = section;

  const toast = useDenToast();
  const organizationRoles = useOrganizationRoles(orgContext?.organization.id ?? null, access.canViewPermissions);
  const { roles } = organizationRoles;
  const { givePerson, giveTeam } = useGiveRole(orgContext?.organization.id ?? null);
  const setMemberRole = useSetMemberRole(orgContext?.organization.id ?? "");
  const canChooseInviteRole = access.canManageRoles;
  const grantLocks = useRoleGrantLocks(orgContext?.organization.id ?? null, organizationRoles.sets, orgContext?.currentMember.permissions ?? [], orgContext?.currentMember.isOwner ?? false);
  const roleLocks = {
    roles,
    lockReasons: grantLocks,
    adminLockReason: grantLocks.get(organizationRoles.sets.find((set) => set.kind === "admin_default")?.id ?? ""),
    superAdminLockReason: access.isOwner || access.isSuperAdmin ? null : SUPER_ADMIN_ROLE_LOCK_REASON,
  };
  const inviteRoles = memberRoleOptions(roleLocks);
  const { memberRoleState, teamRoleState } = organizationRoles;
  const newTeamRoles = teamRoleOptions({
    roles,
    state: { admin: false, setId: null },
    abilities: { canManageAdminTeams: access.canManageAdminTeams, canManagePermissions: access.canManagePermissions, hasOwnerAuthority: access.isOwner || access.isSuperAdmin },
    lockReasons: grantLocks,
  });
  const inviteTeamPicker = access.canManageTeams && (orgContext?.teams.length ?? 0) > 0;
  const [inviteTeamId, setInviteTeamId] = useState(draft?.teamId ?? "");
  const agentPermissionsColumn = Boolean(orgContext && access.canViewAgentPermissions);
  const agentPolicies = useAgentPermissions(orgContext?.organization.id ?? "", agentPermissionsColumn && Boolean(orgContext?.organization.id));
  const teamListColumns = teamsListColumns({ agentPermissions: agentPermissionsColumn });

  const teamMemberNames = useMemo(() => {
    const membersById = new Map(
      (orgContext?.members ?? []).map((member) => [
        member.id,
        member.user.name,
      ]),
    );
    return new Map(
      (orgContext?.teams ?? []).map((team) => [
        team.id,
        team.memberIds
          .map((memberId) => membersById.get(memberId))
          .filter((value): value is string => Boolean(value)),
      ]),
    );
  }, [orgContext?.members, orgContext?.teams]);

  const feedbackHref = useMemo(
    () =>
      buildDenFeedbackUrl({
        pathname: activeOrg ? getMembersRoute(activeOrg.slug) : "/organization",
        orgSlug: activeOrg?.slug ?? null,
        topic: "workspace-limits",
      }),
    [activeOrg],
  );

  function reviewBilling() {
    saveBillingInvitation({ email: inviteEmail, role: inviteRole, teamId: inviteTeamId });
    router.push(`${getBillingRoute(orgSlug)}?plan=team&addPeople=1`);
  }

  function resetInviteForm() {
    clearBillingInvitation();
    setFormError(null);
    dismissInvitationSavedWithoutEmail();
    setSavedInvitationLink({ copied: false, error: null });
    setInviteEmail("");
    setInviteRole("member");
    setInviteTeamId("");
    setShowInviteForm(false);
  }

  function resetTeamEditor() {
    setFormError(null);
    setEditingTeamId(null);
    setTeamNameDraft("");
    setTeamMemberDraft([]);
    setTeamRoleDraft("member");
    setShowTeamForm(false);
  }

  function selectInstallLinkShareInput() {
    const input = document.getElementById("install-link-share-url");
    if (input instanceof HTMLInputElement) {
      input.focus();
      input.select();
    }
  }

  async function handleInstallLinkShareCopy() {
    if (!installLinkShareUrl) {
      return;
    }

    try {
      await navigator.clipboard.writeText(installLinkShareUrl);
      setInstallLinkShareCopied(true);
      window.setTimeout(() => setInstallLinkShareCopied(false), 1800);
    } catch {
      selectInstallLinkShareInput();
    }
  }

  async function handleCopyInstallLink() {
    const url = isAppDashboard() ? new URL("/install", dashboardLocation()).href : installPageUrl();
    setPageError(null);
    setInstallLinkShareUrl(null);
    setInstallLinkShareCopied(false);
    try {
      await navigator.clipboard.writeText(url);
      setInstallLinkCopied(true);
      window.setTimeout(() => setInstallLinkCopied(false), 1800);
    } catch {
      setInstallLinkShareUrl(url);
    }
  }

  async function handleTransferOwnership(member: DenOrgMember) {
    const targetName = member.user.name || member.user.email;
    const confirmed = window.confirm(
      `Transfer workspace ownership to ${targetName}? ${targetName} becomes the sole owner, and your account becomes an admin.`,
    );
    if (!confirmed) {
      return;
    }

    setPageError(null);
    try {
      await transferOwnership(member.id);
    } catch (error) {
      setPageError(error instanceof Error ? error.message : "Could not transfer ownership.");
    }
  }

  useEffect(() => {
    if (orgContext && !access.canManageRoles) {
      setInviteRole("member");
    }
  }, [access.canManageRoles, orgContext]);

  useEffect(() => {
    if (!orgContext || !editTeamRequested || section !== "teams") return;
    const team = orgContext.teams.find((entry) => entry.id === editTeamRequested);
    if (team) {
      if (!team.managedByScim && access.canManageTeams && (!team.grantsOrganizationAdmin || access.canManageAdminTeams)) {
        setShowTeamForm(false);
        setEditingTeamId(team.id);
        setTeamNameDraft(team.name);
        setTeamMemberDraft(team.memberIds);
      }
    }
    const url = new URL(dashboardLocation().href);
    url.searchParams.delete("editTeam");
    replaceDashboardLocation(url);
  }, [orgContext, editTeamRequested, section, access.canManageTeams, access.canManageAdminTeams]);

  if (orgBusy && !orgContext) {
    return (
      <div className="mx-auto max-w-[1200px] px-6 py-8 md:px-8">
        <PublicPart path="dashboard.members.loading" value={{ collection: section }}>
          <DenSkeleton className="mb-6 h-6 w-28" />
          <RowListSkeleton rows={5} />
        </PublicPart>
      </div>
    );
  }

  if (!orgContext || !activeOrg) {
    return (
      <div className="mx-auto max-w-[1200px] px-6 py-8 md:px-8">
        <PublicPart path="dashboard.members.unavailable" value={{ collection: section }}>
          <div className="rounded-[28px] border border-red-200 bg-red-50 px-6 py-4 text-[15px] text-red-700">
            {orgError ?? "Organization details are unavailable."}
          </div>
        </PublicPart>
      </div>
    );
  }

  const quote = seatBillingDialogError?.quote;
  const canReviewBilling = isAppDashboard() && access.canViewBilling && canStartSeatCheckout;
  const eligibleTeams = orgContext.teams.filter((team) => !team.managedByScim && (!team.grantsOrganizationAdmin || access.canManageAdminTeams));
  const emailDelivery = inviteEmailAvailability(orgContext.deploymentCapabilities);
  const savedInvitation = invitationSavedWithoutEmail?.organizationId === orgContext.organization.id ? invitationSavedWithoutEmail : null;
  const inviteForm = (
    <MembersFormDialog open={(showInviteForm || Boolean(savedInvitation)) && access.canInviteMembers} title={savedInvitation ? "Invitation saved" : "Add member"} onClose={resetInviteForm} testId="invite-dialog">
      {savedInvitation ? (
        <InvitationSaved
          email={savedInvitation.email}
          message={savedInvitation.message}
          copied={savedInvitationLink.copied}
          copyError={savedInvitationLink.error}
          onDone={resetInviteForm}
          onCopyLink={async () => {
            try {
              await copyTextWhenReady(getInvitationLink(savedInvitation.invitationId));
              setSavedInvitationLink({ copied: true, error: null });
            } catch (error) {
              setSavedInvitationLink({ copied: false, error: error instanceof Error ? error.message : "Could not copy the invite link." });
            }
          }}
        />
      ) : (
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (sendingInvite.current) return;
            sendingInvite.current = true;
            setFormError(null);
            try {
              if (inviteTeamId && (!inviteTeamPicker || !eligibleTeams.some((team) => team.id === inviteTeamId))) {
                setInviteTeamId("");
                throw new Error("That team is no longer available. Review the invitation and try again.");
              }
              if (canChooseInviteRole && !inviteRoles.some((item) => item.value === inviteRole && !item.disabled)) {
                throw new Error("That role is no longer available. Choose a role again.");
              }
              const chosen = roles.find((role) => role.value === (canChooseInviteRole ? inviteRole : "member"));
              const state = chosen ? memberRoleStateAfter(chosen) : { role: "member", setId: null };
              const invited = await inviteMember({ email: inviteEmail, role: state.role, teamId: inviteTeamPicker ? inviteTeamId || null : undefined })
                .then((memberId) => ({ memberId, emailNotSent: null }), (error: unknown) => {
                  if (error instanceof InvitationEmailNotSentError) return { memberId: error.memberId, emailNotSent: error };
                  throw error;
                });
              clearBillingInvitation();
              if (chosen && state.setId) {
                const assigned = invited.memberId && await setMemberRole
                  .mutateAsync({ memberId: invited.memberId, permissionSetId: state.setId })
                  .then(() => true, () => false);
                if (!assigned) {
                  setPageError(`The invitation for ${inviteEmail} was saved. Check their role in Members and assign ${chosen.label} there.`);
                  if (!invited.emailNotSent) resetInviteForm();
                  return;
                }
              }
              if (invited.emailNotSent) return;
              resetInviteForm();
            } catch (error) {
              const paymentRequiredError = getOrgPaymentRequiredError(error);
              if (paymentRequiredError) {
                setShowInviteForm(false);
                setSeatBillingDialogError(paymentRequiredError);
                return;
              }

              const limitError = getOrgLimitError(error);
              if (limitError) {
                setShowInviteForm(false);
                setLimitDialogError(limitError);
                return;
              }

              setFormError(error instanceof Error ? error.message : "Could not invite member.");
            } finally {
              sendingInvite.current = false;
            }
          }}
        >
          <label className="grid gap-3">
            <span className="text-[14px] font-medium text-gray-700">Email</span>
            <DenInput
              type="email"
              data-testid="invite-email"
              value={inviteEmail}
              onChange={(event) => setInviteEmail(event.target.value)}
              placeholder="teammate@example.com"
              required
            />
          </label>
          {canChooseInviteRole ? (
            <label className="grid gap-3">
              <span className="text-[14px] font-medium text-gray-700">Role</span>
              <RolePicker value={inviteRole} onChange={setInviteRole} options={inviteRoles} label="Role" testId="invite-role" />
            </label>
          ) : (
            <div className="grid gap-3">
              <span className="text-[14px] font-medium text-gray-700">Role</span>
              <DenInput value={BUILT_IN_ROLES.member.label} readOnly disabled aria-describedby="invite-role-locked" />
            </div>
          )}
          {inviteTeamPicker ? (
            <label className="grid gap-3">
              <span className="text-[14px] font-medium text-gray-700">Team</span>
              <DenSelect aria-label="Team" value={inviteTeamId} onChange={(event) => setInviteTeamId(event.target.value)} menuWidth="trigger">
                <option value="">No team</option>
                {eligibleTeams.map((team) => (
                  <option key={team.id} value={team.id} title={team.name}>
                    {team.name}
                    <span className="ml-1.5 font-normal text-gray-500">{team.grantsOrganizationAdmin || access.canViewPermissions ? teamRoleLabel(teamRoleState(team), roles) ?? BUILT_IN_ROLES.member.label : ""}</span>
                  </option>
                ))}
              </DenSelect>
            </label>
          ) : null}
          {canChooseInviteRole ? null : (
            <p id="invite-role-locked" className="flex items-center gap-1.5 text-[13px] text-gray-500">
              <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {`Inviting someone with another role is locked. ${permissionLockReason("members.update")}`}
            </p>
          )}
          {showInviteForm ? (
            <InviteModelAccessPreview
              key={orgContext.organization.id}
              orgId={orgContext.organization.id}
              team={inviteTeamPicker ? orgContext.teams.find((team) => team.id === inviteTeamId) ?? null : null}
              canViewProviders={access.canViewGatewayProviders}
              gatewayAvailable={orgContext.deploymentCapabilities.version === 1 && orgContext.deploymentCapabilities.aiGateway === true}
            />
          ) : null}
          {emailDelivery === "available" ? null : <DenNotice tone="info" message={INVITE_EMAIL_NOTICES[emailDelivery]} />}
          {formError ? <DenNotice tone="error" message={formError} /> : null}
          <div className="flex justify-end gap-2 pt-1">
            <ActionButton size="md" onClick={resetInviteForm}>Cancel</ActionButton>
            <DenButton type="submit" data-testid="invite-send" loading={mutationBusy === "invite-member" || setMemberRole.isPending}>
              {INVITE_SUBMIT_LABELS[emailDelivery]}
            </DenButton>
          </div>
        </form>
      )}
    </MembersFormDialog>
  );

  async function changeMemberRole(member: DenOrgMember, value: string) {
    const current = memberRoleState(member);
    const previous = memberRoleEntry(current, roles);
    const next = roles.find((role) => role.value === value);
    if (!next || next.value === previous.value) return;
    const name = member.user.name || member.user.email;
    setPageError(null);
    try {
      await givePerson(member.id, current, next);
      toast({
        title: `${name} is now ${next.label}`,
        action: {
          label: "Undo",
          onClick: () => {
            void givePerson(member.id, memberRoleStateAfter(next), previous).catch((error) => {
              setPageError(error instanceof Error ? error.message : "Could not undo the role change.");
            });
          },
        },
      });
    } catch (error) {
      setPageError(error instanceof Error ? error.message : "Could not update member role.");
    }
  }

  const teamForm = (
    <MembersFormDialog open={(showTeamForm || Boolean(editingTeamId)) && access.canManageTeams} title={editingTeamId ? "Edit team" : "Create team"} onClose={resetTeamEditor} testId="team-dialog">
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            setFormError(null);
            try {
              if (editingTeamId) {
                await updateTeam(editingTeamId, {
                  name: teamNameDraft,
                  memberIds: teamMemberDraft,
                });
              } else {
                const teamId = await createTeam({
                  name: teamNameDraft,
                  memberIds: teamMemberDraft,
                });
                const chosen = roles.find((role) => role.value === teamRoleDraft);
                if (chosen && chosen.value !== "member") {
                  if (!teamId) throw new Error(`${teamNameDraft} was created as Member. Give it ${chosen.label} from the team's Role tab.`);
                  await giveTeam(teamId, { admin: false, setId: null }, chosen);
                }
              }
              resetTeamEditor();
            } catch (error) {
              setFormError(error instanceof Error ? error.message : "Could not save team.");
            }
          }}
        >
          <label className="grid gap-3">
            <span className="text-[14px] font-medium text-gray-700">
              Team name
            </span>
            <DenInput
              type="text"
              data-testid="team-form-name"
              value={teamNameDraft}
              onChange={(event) => setTeamNameDraft(event.target.value)}
              placeholder="Core Engineering"
              required
            />
          </label>

          {editingTeamId ? null : (
            <label className="grid gap-3">
              <span className="text-[14px] font-medium text-gray-700">Role</span>
              <RolePicker value={teamRoleDraft} onChange={setTeamRoleDraft} options={newTeamRoles} label="Role for the team" testId="team-form-role" />
            </label>
          )}

          <div>
            <p className="mb-3 text-[14px] font-medium text-gray-700">
              Team members
            </p>
            {orgContext.members.length === 0 ? (
              <div className="rounded-[24px] border border-dashed border-gray-200 bg-gray-50 px-5 py-6 text-[14px] text-gray-500">
                Invite a member before assigning people to this team.
              </div>
            ) : (
              <PeopleField
                people={orgContext.members.map((member) => ({ id: member.id, name: member.user.name || member.user.email, email: member.user.email }))}
                chosenIds={teamMemberDraft}
                onChange={setTeamMemberDraft}
                rowTestId="team-form-person"
              />
            )}
          </div>

          {formError ? <DenNotice tone="error" message={formError} /> : null}
          <div className="flex justify-end gap-2 pt-1">
            <ActionButton size="md" onClick={resetTeamEditor}>Cancel</ActionButton>
            <DenButton
              type="submit"
              data-testid="team-form-save"
              loading={mutationBusy === "create-team" || mutationBusy === "update-team"}
            >
              {editingTeamId ? "Save team" : "Create team"}
            </DenButton>
          </div>
        </form>
    </MembersFormDialog>
  );

  const everyoneRow = (agentPermissionsColumn || desktopPolicyScreenRemoved(orgContext)) && ("everyone".includes(teamFilter.trim().toLocaleLowerCase())) ? (
    <TeamsListRow
      testId="team-row-everyone"
      columns={teamListColumns}
      icon={Globe}
      name="Everyone"
      href={getEveryoneRoute(orgSlug)}
      subtitle="Every member, including people in no team"
      lanes={(
        <>
          <TeamsListLane testId="team-row-role">Member</TeamsListLane>
          {agentPermissionsColumn ? <TeamsListLane testId="team-row-agent-permissions">Base for every team</TeamsListLane> : null}
          <TeamsListLane testId="team-row-members" tone="muted">{peopleCount(orgContext.members.length)}</TeamsListLane>
        </>
      )}
      action={<TeamsListOpenLink href={getEveryoneRoute(orgSlug)} name="Everyone" />}
    />
  ) : null;

  const headerAction = shownTab === "members"
    ? <div className="flex items-center gap-1">
        {access.canInviteMembers && orgContext.capabilities.installLinks ? <ItemMenu label="Member list actions" entries={[{ label: installLinkCopied ? "Copied" : "Copy install link", onSelect: handleCopyInstallLink }]} /> : null}
        <DenButton size="sm" variant="secondary" icon={access.canInviteMembers ? Plus : Lock} disabled={!access.canInviteMembers} title={!access.canInviteMembers ? permissionLockReason("invitations.manage") : undefined} onClick={() => setShowInviteForm(true)}>Add member</DenButton>
      </div>
    : shownTab === "teams"
      ? <PublicPart path="dashboard.members.teams.create" value={{ label: "Create team", disabled: !access.canManageTeams }}>
          {({ label }) => (
            <DenButton size="sm" variant="secondary" icon={access.canManageTeams ? Plus : Lock} disabled={!access.canManageTeams}
              title={!access.canManageTeams ? permissionLockReason("teams.manage") : undefined}
              onClick={() => { resetTeamEditor(); setShowTeamForm((current) => !current); }}>{label}</DenButton>
          )}
        </PublicPart>
      : canCreateRole({ canManageTeams: access.canManageTeams, canManagePermissions: access.canManagePermissions })
        ? <DenButton size="sm" variant="secondary" icon={Plus} href={getNewRoleRoute(orgSlug)} data-testid="roles-create">Create role</DenButton>
        : <DenButton size="sm" variant="secondary" icon={Lock} disabled title={permissionLockReason("permissions.manage")}>Create role</DenButton>;

  return (
    <DashboardPageTemplate
      icon={Users}
      title={(
        <PublicPart path="dashboard.members.heading" value={{ title: SECTION_TITLES[section], collection: section }}>
          {({ title }) => title}
        </PublicPart>
      )}
      description={null}
      action={<PublicPart path="dashboard.members.actions" value={{ collection: section }}>{headerAction}</PublicPart>}
    >
      <OrgLimitDialog
        open={Boolean(limitDialogError)}
        eyebrow={limitDialogError?.limitType === "members" ? null : "Workspace limit"}
        title={limitDialogError?.limitType === "workers" ? "Worker limit reached" : "Your plan is full"}
        message={limitDialogError?.message ?? "This workspace reached its current plan limit."}
        detail={
          limitDialogError
            ? `${limitDialogError.currentCount} of ${limitDialogError.limit} ${limitDialogError.limitType === "members" ? "users" : "workers"} are already in use.`
            : null
        }
        actionLabel={limitDialogError?.limitType === "members" ? "Review plans" : "Contact support"}
        onAction={limitDialogError?.limitType === "members" && canReviewBilling ? reviewBilling : undefined}
        feedbackHref={limitDialogError?.limitType === "members" ? undefined : feedbackHref}
        onClose={() => {
          setLimitDialogError(null);
          if (isAppDashboard()) setShowInviteForm(true);
        }}
      />
      <OrgLimitDialog
        open={Boolean(seatBillingDialogError)}
        eyebrow="Free plan limit"
        title="Upgrade to the Team plan"
        message={`The Free plan is limited to ${seatBillingDialogError?.freeSeatCount ?? 5} users, counting pending invitations. Upgrade to the Team plan to invite more people.${quote?.available ? ` Team is ${formatMoneyMinor(quote.unitAmount, quote.currency)} per user per ${quote.interval}.` : ""}`}
        detail={canStartSeatCheckout ? null : permissionLockReason("billing.manage")}
        closeLabel="Not now"
        actionLabel={canReviewBilling ? "Review plans" : "Upgrade to Team"}
        actionLoading={mutationBusy === "seat-checkout"}
        actionDisabled={!canStartSeatCheckout}
        onClose={() => {
          setSeatBillingDialogError(null);
          if (isAppDashboard()) setShowInviteForm(true);
        }}
        onAction={() => {
          if (canReviewBilling) return reviewBilling();
          if (!canStartSeatCheckout) {
            return;
          }
          void startSeatCheckout().catch((error) => {
            setPageError(error instanceof Error ? error.message : "Could not start seat billing checkout.");
          });
        }}
      />

      {pageError ? (
        <DenNotice message={pageError} className="mb-6" />
      ) : null}

      {shownTab === "roles" ? (
        <RolesTab headerOwnsAction />
      ) : null}

      {inviteForm}
      {teamForm}

      {shownTab === "members" ? (
        <div>
          <MemberListToolbar
            collection="members" value={memberFilter} onChange={value => { setMemberFilter(value); setPageIndex(0); }}
          />

          {installLinkShareUrl ? (
            <div className="mb-6 border-y border-[var(--dls-border)] py-3">
              <p className="text-[13px] text-gray-500">
                Copy blocked by the browser — copy the link manually:
              </p>
              <div className="mt-3 flex flex-col gap-3 lg:flex-row lg:items-center">
                <DenInput
                  id="install-link-share-url"
                  data-testid="install-link-share-url"
                  value={installLinkShareUrl}
                  readOnly
                  aria-label="Install link"
                  className="font-mono text-[12px]"
                  onFocus={(event) => event.currentTarget.select()}
                  onClick={(event) => event.currentTarget.select()}
                />
                <div className="flex shrink-0 gap-2">
                  <DenButton
                    data-testid="install-link-share-copy"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleInstallLinkShareCopy()}
                  >
                    {installLinkShareCopied ? "Copied" : "Copy"}
                  </DenButton>
                  <DenButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setInstallLinkShareUrl(null);
                      setInstallLinkShareCopied(false);
                    }}
                  >
                    Done
                  </DenButton>
                </div>
              </div>
            </div>
          ) : null}

          {webPerMember ? (
            <p data-testid="members-openwork-web-summary" className="text-[13px] text-gray-500">
              {`${webMemberCount} of ${orgContext.members.length} ${orgContext.members.length === 1 ? "person has" : "people have"} OpenWork Web. Web is billed only for them; turning it on or off changes your next invoice.`}
            </p>
          ) : null}

          {pages > 1 ? (
            <nav aria-label="Member pages" className="flex items-center justify-end gap-3 py-3">
              <PublicPart path="dashboard.members.pagination.previous" value={{
                label: "Previous", disabled: page === 0, invoke: () => { if (page > 0) setPageIndex(page - 1); },
              }}>
                {({ label, invoke }) => <DenButton variant="secondary" size="sm" disabled={page === 0} onClick={invoke}>{label}</DenButton>}
              </PublicPart>
              <span aria-live="polite" className="text-[13px]">Page {page + 1} of {pages}</span>
              <PublicPart path="dashboard.members.pagination.next" value={{
                label: "Next", disabled: page + 1 >= pages, invoke: () => { if (page + 1 < pages) setPageIndex(page + 1); },
              }}>
                {({ label, invoke }) => <DenButton variant="secondary" size="sm" disabled={page + 1 >= pages} onClick={invoke}>{label}</DenButton>}
              </PublicPart>
            </nav>
          ) : null}
          <RowList label="Members" header={(
            <div data-testid="members-column-header">
              <RowListHeader lead="Member" menu>
                <RowLaneLabel lane={memberRoleLane}>Role</RowLaneLabel>
                <RowLaneLabel lane={memberJoinedLane}>
                  <PublicPart path="dashboard.members.joinedHeading" value={{ label: "Joined" }}>
                    {({ label }) => label}
                  </PublicPart>
                </RowLaneLabel>
                {webPerMember ? <RowLaneLabel lane={memberWebLane}>Web</RowLaneLabel> : null}
              </RowListHeader>
            </div>
          )}>

            {visibleMembers.length === 0 ? (
              <p className="border-b border-[var(--den-list-line)] py-4 text-[13px] text-[var(--dls-text-secondary)]" role="status">
                <PublicPart path="dashboard.members.empty" value={{ filtered: !!memberFilter.trim(), label: memberFilter.trim() ? "No members match your filter." : "No members yet." }}>
                  {({ label }) => label}
                </PublicPart>
              </p>
            ) : null}
            {visibleMembers.map((member) => {
              const roleState = memberRoleState(member);
              const ownRole = memberRoleEntry(roleState, roles);
              const viaTeams = teamRoleLabels({
                memberId: member.id,
                ownRole: member.isOwner ? "owner" : roleState.role === "member" ? "member" : "admin",
                teams: orgContext.teams,
                setIdByTeam: organizationRoles.setIdByTeam,
                roles,
              });
              const roleLabel = [ownRole.label, ...viaTeams].join(", ");
              const isInvited = !member.joinedAt;
              const inviteId = member.inviteId;
              const memberAccess = getOrgAccessFlags(member.effectiveRole, member.isOwner);
              const canManageMemberGrants = access.canManageAdminTeams || member.adminTeams.length === 0;
              const canResendInvitation = isInvited && canManageMemberGrants && canRefreshInvitationRole(member.role, access);
              const canTransferOwnershipToMember = access.canTransferOwnership && !isInvited && memberAccess.isAdmin;
              const canViewPermissions = !isInvited && canViewMemberPermissions(orgContext, member.id);
              const canResetPassword = orgContext.canManageDeploymentServices && access.isAdmin && emailDelivery === "not_set_up"
                && !orgContext.authMethods.sso && !isInvited && !member.isOwner && member.id !== orgContext.currentMember.id;
              const canOpenActions = member.isOwner
                ? false
                : isInvited
                  ? canResendInvitation || (access.canCancelInvitations && canManageMemberGrants)
                  : canResetPassword || access.canManageTeams || access.canRemoveMembers || canTransferOwnershipToMember || canViewPermissions;
              const canChangeRole = access.canManageRoles && !member.isOwner && !isInvited && member.id !== orgContext.currentMember.id;

              const memberActions = [
                ...(canResetPassword ? [{
                  label: "Copy password reset link",
                  disabled: mutationBusy === "member-password-reset",
                  confirm: {
                    title: `Copy a reset link for ${member.user.email}?`,
                    description: "Anyone with the link can change this password for 15 minutes. Verify the person's identity and share the link privately.",
                    action: "Copy reset link",
                  },
                  onSelect: async () => {
                    setPageError(null);
                    try {
                      await copyTextWhenReady(createPasswordResetLink(member.id));
                      toast({ title: "Reset link copied. It expires in 15 minutes." });
                    } catch (error) {
                      setPageError(error instanceof Error ? error.message : "Could not copy the reset link. Try again.");
                    }
                  },
                }] : []),
                ...(canResendInvitation && inviteId ? [{ label: "Copy invite link", onSelect: async () => { setPageError(null); try { await copyTextWhenReady(getInvitationLink(inviteId)); } catch (error) { setPageError(error instanceof Error ? error.message : "Could not copy the invite link."); } } }] : []),
                ...(canResendInvitation ? [{ label: "Resend invite", disabled: mutationBusy === "invite-member", onSelect: async () => { try { await inviteMember({ email: member.user.email, role: assignableOrgRole(member.role) }); } catch (error) { setPageError(error instanceof Error ? error.message : "Could not resend invitation."); } } }] : []),
                ...(isInvited && access.canCancelInvitations && canManageMemberGrants && inviteId ? [{ label: "Cancel invite", destructive: true, onSelect: async () => { try { await cancelInvitation(inviteId); } catch (error) { setPageError(error instanceof Error ? error.message : "Could not cancel invitation."); } } }] : []),
                ...(canViewPermissions ? [{ label: permissionsMemberId === member.id ? "Hide permissions" : "View permissions", onSelect: () => setPermissionsMemberId((current) => current === member.id ? null : member.id) }] : []),
                ...(canTransferOwnershipToMember ? [{ label: "Transfer ownership", disabled: mutationBusy === "transfer-ownership", onSelect: () => handleTransferOwnership(member) }] : []),
                ...(!isInvited && access.canManageTeams ? [{ label: "Manage teams", onSelect: () => { setEditingMemberTeamsId(member.id); setMemberTeamsDraft(new Set(orgContext.teams.filter((team) => team.memberIds.includes(member.id)).map((team) => team.id))); } }] : []),
                ...(!isInvited && access.canRemoveMembers && canManageMemberGrants ? [{ label: "Remove member", destructive: true, confirm: { title: `Remove ${member.user.name || member.user.email}?`, description: "They lose access to this organization. You can invite them again.", action: "Remove member" }, onSelect: async () => { await removeMember(member.id); } }] : []),
              ];
              return (
                <div key={member.id}>
                <ListRow
                  rowTestId="member-row"
                  lead={<PersonLead name={member.user.name || member.user.email} />}
                  name={isInvited ? member.user.email : member.user.name || member.user.email}
                  secondLine={member.user.name && member.user.name !== member.user.email && !isInvited ? member.user.email : undefined}
                  lanes={(
                    <>
                      <RowLane lane={memberRoleLane} title={roleLabel}>
                        <span className={`min-w-0 text-[13px] ${canChangeRole ? "w-full" : "truncate"}`} data-testid="member-role">
                          {canChangeRole ? (
                            <span className="flex min-w-0 flex-col gap-1">
                              <RolePicker
                                value={ownRole.value}
                                onChange={(value) => void changeMemberRole(member, value)}
                                options={memberRoleOptions({ ...roleLocks, current: ownRole })}
                                label={`Role for ${member.user.name || member.user.email}`}
                                testId={`member-role-${member.id}`}
                                quiet
                                disabled={mutationBusy === "update-member-role" || setMemberRole.isPending}
                              />
                              {viaTeams.length > 0 ? <span className="text-[12px] leading-snug" data-testid="member-team-roles">{`Also ${viaTeams.join(", ")}`}</span> : null}
                            </span>
                          ) : roleLabel}
                        </span>
                      </RowLane>
                      <RowLane lane={memberJoinedLane} className="text-[var(--dls-text-secondary)]">
                        <span data-testid="member-joined">{member.joinedAt ? formatAddedDate(member.joinedAt) : "Pending"}</span>
                      </RowLane>
                      {webPerMember ? (
                        <RowLane lane={memberWebLane}>
                          <span data-testid="member-openwork-web" title={access.canStartSeatCheckout ? undefined : permissionLockReason("billing.manage")} className="flex items-center">
                            <DenSwitch
                              size="sm"
                              checked={member.openworkWeb}
                              disabled={!access.canStartSeatCheckout || mutationBusy === "member-openwork-web"}
                              aria-label={`OpenWork Web for ${member.user.name || member.user.email}`}
                              testId="member-openwork-web-switch"
                              onChange={(enabled) => {
                                setPageError(null);
                                void setMemberOpenWorkWeb(member.id, enabled).catch((error) => {
                                  setPageError(error instanceof Error ? error.message : "Could not update OpenWork Web.");
                                });
                              }}
                            />
                          </span>
                        </RowLane>
                      ) : null}
                    </>
                  )}
                  action={(
                  <div data-testid="member-actions" className="flex items-center justify-end">
                    {(
                      member.isOwner ? <span data-testid="member-owner-locked"><TeamsListLocked reason="The owner cannot be edited here. Only the owner can transfer ownership to an admin." /></span> : canOpenActions ? <ItemMenu label={`Open actions for ${member.user.name || member.user.email}`} entries={memberActions} /> : <TeamsListLocked reason="You cannot change this member. Ask an organization admin for access." />
                    )}
                  </div>
                  )}
                  below={isInvited ? <span role="cell" className="basis-full pl-11 text-[12px] text-[var(--dls-text-secondary)] @2xl:hidden">Pending invitation</span> : undefined}
                />
                {permissionsMemberId === member.id && canViewPermissions ? (
                  <div className="border-b border-gray-100 px-6 py-4" data-testid="member-permissions-panel">
                    <div className="mb-3 flex items-center justify-between gap-3">
                      <h3 className="text-[13px] font-medium text-gray-900">Effective permissions</h3>
                      <button
                        type="button"
                        onClick={() => setPermissionsMemberId(null)}
                        className="rounded text-[12px] text-gray-500 transition hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-400"
                      >
                        Hide
                      </button>
                    </div>
                    <MemberEffectivePermissions memberId={member.id} memberName={member.user.name} />
                  </div>
                ) : null}
                {editingMemberTeamsId === member.id ? (
                  <div className="col-span-full border-b border-gray-100 bg-gray-50/50 px-6 py-4">
                    <div className="flex flex-wrap items-start gap-4">
                      <div className="flex-1">
                        <p className="mb-2 text-[12px] font-medium uppercase tracking-wide text-gray-400">
                          Teams for {member.user.name}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {(orgContext?.teams ?? []).map((team) => {
                            const selected = memberTeamsDraft.has(team.id);
                            return (
                              <button
                                key={team.id}
                                type="button"
                                disabled={team.managedByScim || (team.grantsOrganizationAdmin && !access.canManageAdminTeams)}
                                onClick={() => {
                                  setMemberTeamsDraft((current) => {
                                    const next = new Set(current);
                                    if (next.has(team.id)) {
                                      next.delete(team.id);
                                    } else {
                                      next.add(team.id);
                                    }
                                    return next;
                                  });
                                }}
                                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-medium transition ${selected ? "border-blue-300 bg-blue-50 text-blue-700" : "border-gray-200 bg-white text-gray-500 hover:border-gray-300"}`}
                              >
                                {selected ? (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                ) : (
                                  <Circle className="h-3.5 w-3.5" />
                                )}
                                {team.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 pt-5">
                        <button
                          type="button"
                          onClick={() => setEditingMemberTeamsId(null)}
                          className="inline-flex h-8 items-center rounded-full border border-gray-200 bg-white px-3.5 text-[13px] font-medium text-gray-600 transition hover:bg-gray-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={mutationBusy === "update-team"}
                          onClick={async () => {
                            setPageError(null);
                            try {
                              for (const team of orgContext?.teams ?? []) {
                                const wasInTeam = team.memberIds.includes(member.id);
                                const shouldBeInTeam = memberTeamsDraft.has(team.id);
                                if (wasInTeam === shouldBeInTeam) continue;
                                const nextMemberIds = shouldBeInTeam
                                  ? [...team.memberIds, member.id]
                                  : team.memberIds.filter((id) => id !== member.id);
                                await updateTeam(team.id, { memberIds: nextMemberIds });
                              }
                              setEditingMemberTeamsId(null);
                            } catch (error) {
                              setPageError(error instanceof Error ? error.message : "Could not update teams.");
                            }
                          }}
                          className="inline-flex h-8 items-center rounded-full bg-gray-900 px-3.5 text-[13px] font-semibold text-white transition hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          Save teams
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
                </div>
              );
            })}
          </RowList>
        </div>
      ) : null}

      {shownTab === "teams" ? (
        <div>
          <MemberListToolbar collection="teams" value={teamFilter} onChange={setTeamFilter} />

          <div className="@container min-w-0" role="table" aria-label="Teams" data-testid="teams-list">
            <TeamsListHeader columns={teamListColumns} agentPermissions={agentPermissionsColumn} />

            {everyoneRow}

            {visibleTeams.length === 0 ? (
              <div className="border-b border-[var(--den-list-line)] py-4 text-[13px] text-[var(--dls-text-secondary)]" role="status">
                <PublicPart path="dashboard.members.teams.empty" value={{ filtered: !!teamFilter.trim(), label: teamFilter.trim() ? "No teams match your filter." : "No teams yet." }}>
                  {({ label }) => label}
                </PublicPart>
              </div>
            ) : (
              visibleTeams.map((team) => {
                const names = teamMemberNames.get(team.id) ?? [];
                const role = team.grantsOrganizationAdmin || access.canViewPermissions
                    ? teamRoleLabel(teamRoleState(team), roles) ?? BUILT_IN_ROLES.member.label
                    : "—";
                const canEdit = !team.managedByScim && access.canManageTeams && (!team.grantsOrganizationAdmin || access.canManageAdminTeams);
                return (
                  <TeamsListRow
                    key={team.id}
                    testId="team-row"
                    columns={teamListColumns}
                    icon={Users}
                    name={team.name}
                    href={access.canViewTeams ? getTeamRoute(orgSlug, team.id) : undefined}
                    badge={team.managedByScim ? (
                      <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600">Managed by SCIM</span>
                    ) : null}
                    subtitle={names.length > 0 ? names.join(", ") : team.memberIds.length > 0 ? peopleCount(team.memberIds.length) : "No members yet"}
                    lanes={(
                      <>
                        <TeamsListLane testId="team-row-role" title={role}>{role}</TeamsListLane>
                        {agentPermissionsColumn ? <TeamAgentPermissionsCell summary={agentPolicies.isSuccess ? teamOverrideSummary(agentPolicies.data.teams.find((policy) => policy.scopeId === team.id)) : undefined} failed={agentPolicies.isError} /> : null}
                        <TeamsListLane testId="team-row-members" tone="muted">{peopleCount(team.memberIds.length)}</TeamsListLane>
                      </>
                    )}
                    action={canEdit ? (
                      <ItemMenu
                        label={`Actions for ${team.name}`}
                        entries={[
                          {
                            label: "Edit",
                            onSelect: () => {
                              setShowTeamForm(false);
                              setEditingTeamId(team.id);
                              setTeamNameDraft(team.name);
                              setTeamMemberDraft(team.memberIds);
                            },
                          },
                          {
                            label: "Delete",
                            destructive: true,
                            disabled: mutationBusy === "delete-team",
                            confirm: {
                              title: `Delete ${team.name}?`,
                              description: `${team.memberIds.length > 0 ? `${peopleCount(team.memberIds.length)} ${team.memberIds.length === 1 ? "loses" : "lose"}` : "Nobody loses"} this team's ${teamLosses({ agentPermissions: agentPermissionsColumn })}. This cannot be undone.`,
                              action: "Delete team",
                            },
                            onSelect: async () => {
                              setPageError(null);
                              await deleteTeam(team.id);
                              if (editingTeamId === team.id) resetTeamEditor();
                            },
                          },
                        ]}
                      />
                    ) : (
                      <TeamsListLocked
                        reason={team.managedByScim
                          ? "Managed by your identity provider"
                          : access.canManageTeams ? permissionLockReason("teams.manage_admin") : permissionLockReason("teams.manage")}
                      />
                    )}
                  />
                );
              })
            )}
          </div>
        </div>
      ) : null}

    </DashboardPageTemplate>
  );
}

function MembersFormDialog({ open, title, onClose, testId, children }: { open: boolean; title: string; onClose: () => void; testId: string; children: ReactNode }) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-gray-950/20" />
        <Dialog.Popup
          data-testid={testId}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-2rem)] w-[calc(100%-2rem)] max-w-[480px] -translate-x-1/2 -translate-y-1/2 flex-col gap-5 overflow-y-auto rounded-2xl border border-gray-100 bg-white p-5 outline-none"
        >
          <Dialog.Title className="text-[15px] font-semibold text-gray-950">{title}</Dialog.Title>
          {open ? children : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function TeamAgentPermissionsCell({ summary, failed }: { summary: string | null | undefined; failed: boolean }) {
  if (failed) return <TeamsListLane testId="team-row-agent-permissions" title="Couldn't load agent permissions" tone="muted">—</TeamsListLane>;
  if (summary === undefined) return <span role="status" aria-label="Loading agent permissions" data-testid="team-row-agent-permissions" className="hidden lg:block"><DenSkeleton className="h-3 w-24" /></span>;
  return summary === null
    ? <TeamsListLane testId="team-row-agent-permissions" tone="muted">Follows Everyone</TeamsListLane>
    : <TeamsListLane testId="team-row-agent-permissions" title={summary}>{summary}</TeamsListLane>;
}

function peopleCount(count: number): string {
  return `${count} ${count === 1 ? "member" : "members"}`;
}

function teamLosses({ agentPermissions }: { agentPermissions: boolean }): string {
  const parts = ["role", "access", agentPermissions ? "agent permissions" : null].filter((part): part is string => part !== null);
  return parts.length === 1 ? parts[0] ?? "" : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
