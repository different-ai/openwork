import type { DenOrgSummary } from "@/app/lib/den";
import type { DenAuthStatus } from "@/react-app/kernel/den-auth-context";

export function resolveOrgOnboardingExit(input: {
  hasToken: boolean;
  hasPreparedBootstrap: boolean;
  authStatus: DenAuthStatus;
  fetchedEmptyOrgList: boolean;
}): "signed-out" | "no-organizations" | null {
  if (!input.hasToken) {
    // Credentials can be withheld until Desktop proves the bootstrap origin.
    return !input.hasPreparedBootstrap && input.authStatus === "signed_out" ? "signed-out" : null;
  }
  return input.fetchedEmptyOrgList ? "no-organizations" : null;
}

type OrgOnboardingInitialSelectionState = {
  hasSelectedOrganization: boolean;
  autoContinueResources: boolean;
};

export function initialOrgOnboardingSelectionState(): OrgOnboardingInitialSelectionState {
  return { hasSelectedOrganization: false, autoContinueResources: false };
}

type OrgOnboardingPostListStep =
  | { kind: "auto-select-single-org"; organization: DenOrgSummary }
  | { kind: "choose-org"; defaultOrganization: DenOrgSummary }
  | { kind: "resources"; autoContinue: boolean };

export function resolveOrgOnboardingPostListStep({
  orgs,
  activeOrgId,
  hasSelectedOrganization,
  autoContinueResources,
  autoSelectFailedOrgId,
  allowAutoSelect = true,
  committedOrgId = "",
  orgSelectionPending = true,
}: {
  orgs: DenOrgSummary[];
  activeOrgId: string;
  hasSelectedOrganization: boolean;
  autoContinueResources: boolean;
  autoSelectFailedOrgId: string | null;
  allowAutoSelect?: boolean;
  committedOrgId?: string;
  orgSelectionPending?: boolean;
}): OrgOnboardingPostListStep {
  const singleOrg = orgs.length === 1 ? orgs[0] : null;
  const hasCommittedOrganization = !orgSelectionPending
    && orgs.some((org) => org.id === committedOrgId);

  if (orgs.length > 0 && !hasSelectedOrganization && !hasCommittedOrganization) {
    if (allowAutoSelect && singleOrg && autoSelectFailedOrgId !== singleOrg.id) {
      return { kind: "auto-select-single-org", organization: singleOrg };
    }
    return {
      kind: "choose-org",
      defaultOrganization: orgs.find((org) => org.id === activeOrgId) ?? orgs[0],
    };
  }
  return { kind: "resources", autoContinue: autoContinueResources || orgs.length <= 1 };
}
