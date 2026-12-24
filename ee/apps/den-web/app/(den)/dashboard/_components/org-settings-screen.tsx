"use client";

import { discardDomainDraft, domainDraft, saveDomainDraft } from "./organization-drafts";
import { dashboardHost, dashboardLocation } from "../../_lib/dashboard-host";
import { Check, ChevronRight, Copy, Pencil, SlidersHorizontal, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { normalizeAllowedEmailDomainsInput, refreshedDraft, sameStringSet, settingsDraftChanged } from "./page-consistency-state";
import { getErrorMessage, requestJson } from "../../_lib/den-flow";
import {
  getAllowedDesktopVersionsFromMetadata,
  getAiGatewayProvidersRoute,
  computerSettingsRoute,
  parseOrganizationMetadata,
  getOrgAccessFlags,
  orgFeatureEnabled,
  permissionLockReason,
} from "../../_lib/den-org";
import { DashboardPageTemplate } from "../../_components/ui/dashboard-page-template";
import { DenButton } from "../../_components/ui/button";
import { DenSkeleton } from "../../_components/ui/skeleton";
import { DenInput } from "../../_components/ui/input";
import { DenTextarea } from "../../_components/ui/textarea";
import { DenNotice } from "../../_components/ui/notice";
import { ComputerRulesSection } from "../_features/computers/computer-rules-section";
import { SandboxLinkSection } from "../_features/computers/sandbox-link-section";
import { useWorkbotDraft } from "./workbot-draft-guard";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { EnterprisePlanNotice } from "./enterprise-plan-notice";
import { OrgWebOriginsSection } from "./org-web-origins-section";
import { OrgDefaultModelSection } from "./default-model-section";
import { GatewayIpNotifications } from "./gateway-ip-notifications";
import { OrgModelSettings } from "./org-model-settings";
import { DriveSettings } from "./drive-settings";
import { OrgAutomationSettingsSection } from "./org-automation-settings-section";
import { DenSwitch } from "../../_components/ui/switch";
import { ItemSection } from "./item-list";
import { OrgSettingsLinks } from "./org-settings-links";
import { OrgSettingsTopics, useSettingsTopics } from "./org-settings-topics";
import { COMPACT_INPUT_CLASS, DASHBOARD_PAGE_CLASS, SETTINGS_MEASURE_CLASS } from "../../_components/ui/dashboard-styles";
import { DenStickyActionBar } from "../../_components/ui/sticky-action-bar";
import { DenCheckbox } from "../../_components/ui/checkbox";
import {
  allPublishedDesktopVersionsAllowed,
  compareDesktopVersions,
  getDesktopVersionMetadata,
  initialAllowedDesktopVersions,
} from "./desktop-version-options";

const MANAGED_UPDATES_MIN_DESKTOP_VERSION: string | null = null;

function focusLinkedModels(section: HTMLDivElement | null) {
  if (section && dashboardLocation().hash === "#models") section.scrollIntoView({ block: "start" });
}

function toggleAllowedDesktopVersion(
  current: string[],
  version: string,
  checked: boolean,
) {
  if (checked) {
    return current.includes(version) ? current : [...current, version];
  }

  return current.filter((entry) => entry !== version);
}

function DeleteOrganizationDialog({
  open,
  organizationName,
  confirmationName,
  busy,
  error,
  onConfirmationNameChange,
  onClose,
  onConfirm,
}: {
  open: boolean;
  organizationName: string;
  confirmationName: string;
  busy: boolean;
  error: string | null;
  onConfirmationNameChange: (value: string) => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  if (!open) {
    return null;
  }

  const confirmed = confirmationName === organizationName;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || busy) {
      return;
    }

    onConfirm();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 px-4 py-6"
      onClick={busy ? undefined : onClose}
    >
      <form
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-organization-title"
        aria-describedby="delete-organization-description"
        className="w-full max-w-md rounded-[28px] border border-gray-200 bg-white p-6 shadow-[0_24px_80px_-32px_rgba(15,23,42,0.45)]"
        onClick={(event) => event.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-600">
            <Trash2 className="h-5 w-5" aria-hidden />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="delete-organization-title" className="text-[18px] font-semibold tracking-[-0.02em] text-gray-950">
              Delete {organizationName}?
            </h2>
            <p id="delete-organization-description" className="mt-1 text-[13px] leading-6 text-gray-600">
              Type the organization name to permanently delete it.
            </p>
          </div>
        </div>

        <label className="mt-5 grid gap-2">
          <span className="text-[12px] font-medium text-gray-700">
            Organization name
          </span>
          <DenInput
            value={confirmationName}
            onChange={(event) => onConfirmationNameChange(event.target.value)}
            placeholder={organizationName}
            disabled={busy}
            autoFocus
          />
        </label>

        {error ? (
          <p className="mt-4 rounded-xl bg-red-50 px-3 py-2 text-[12.5px] text-red-600" role="alert">
            {error}
          </p>
        ) : null}

        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <DenButton variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </DenButton>
          <DenButton
            type="submit"
            variant="destructive"
            icon={Trash2}
            loading={busy}
            disabled={!confirmed}
          >
            {busy ? "Deleting..." : "Delete organization"}
          </DenButton>
        </div>
      </form>
    </div>
  );
}

const pendingNames = new WeakMap<object, { name: string; saved: string; until: number }>();

export function OrgSettingsScreen() {
  const {
    activeOrg,
    orgContext,
    orgBusy,
    orgError,
    mutationBusy,
    orgSettingsCompletion,
    clearOrgSettingsCompletion,
    updateOrganizationSettings,
    deleteOrganization,
    refreshOrgData,
  } = useOrgDashboard();
  const [managedUpdatesDraft, setManagedUpdatesDraft] = useState(false);
  const [orgNameDraft, setOrgNameDraft] = useState("");
  const visit = dashboardHost()?.invitationVisit;
  const [interrupted, setInterrupted] = useState(() => {
    const entry = visit && pendingNames.get(visit);
    return entry && entry.until > Date.now() && entry.saved === orgContext?.organization.name ? entry : null;
  });
  function discardName() {
    if (visit) pendingNames.delete(visit);
    setInterrupted(null);
  }
  function changeName(name: string) {
    setOrgNameDraft(name);
    const saved = orgContext?.organization.name;
    if (visit && saved !== undefined && name !== saved) {
      pendingNames.set(visit, { name, saved, until: Date.now() + 10 * 60_000 });
      setInterrupted(null);
    } else discardName();
  }
  const [allowedDomainsDraft, setAllowedDomainsDraft] = useState("");
  const [domainRestrictionsEnabled, setDomainRestrictionsEnabled] =
    useState(false);
  const [domainEditModeEnabled, setDomainEditModeEnabled] = useState(false);
  const [desktopVersionOptions, setDesktopVersionOptions] = useState<string[]>(
    [],
  );
  const [desktopVersionRange, setDesktopVersionRange] = useState<{
    minVersion: string;
    maxVersion: string;
  } | null>(null);
  const [allowedDesktopVersionsDraft, setAllowedDesktopVersionsDraft] =
    useState<string[]>([]);
  const [desktopVersionOptionsBusy, setDesktopVersionOptionsBusy] =
    useState(false);
  const [desktopVersionOptionsError, setDesktopVersionOptionsError] = useState<
    string | null
  >(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [copiedOrgId, setCopiedOrgId] = useState(false);
  const [denVersion, setDenVersion] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmationName, setDeleteConfirmationName] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const currentAllowedDomains =
    orgContext?.organization.allowedEmailDomains ?? null;
  const previousSettings = useRef<{ orgId: string; name: string; domains: string; restricted: boolean; managedUpdates: boolean } | null>(null);
  const previousVersions = useRef<{ orgId: string; versions: string[] } | null>(null);
  const access = getOrgAccessFlags(
    orgContext?.currentMember.role ?? "member",
    orgContext?.currentMember.isOwner ?? false,
    orgContext?.currentMember.permissions,
  );
  const canManageSettings = access.canManageSettings;
  const canManageDesktopUpdates = canManageSettings && access.isAdmin;
  const savedManagedUpdates = parseOrganizationMetadata(orgContext?.organization.metadata ?? null)?.desktopUpdateMode === "managed";

  const canManageDesktopVersions = access.canManageSettings;
  const canDeleteOrganization = access.canDeleteOrganization;
  const showNavigation = orgFeatureEnabled(orgContext, "orgSettingsNavigation");
  const computers = orgFeatureEnabled(orgContext, "computers");
  const dedicatedSettings = computerSettingsRoute(orgContext, access);
  const showComputers = computers && !dedicatedSettings;
  const showSandboxes = orgFeatureEnabled(orgContext, "sandboxLink") && !dedicatedSettings;
  const focused = orgFeatureEnabled(orgContext, "onboardingImprovement");
  const showModelOptions = focused && access.canViewDesktopPolicies;
  const showModels = access.canViewModelsSettings || showModelOptions;
  const topics = useSettingsTopics(showModels, canDeleteOrganization || access.canViewWebOrigins);
  const topic = focused ? topics.active : null;
  const organizationVisible = !topic || topic === "organization";
  const computersVisible = !topic || topic === "computers";
  const advancedVisible = !topic || topic === "advanced";
  const sections = [
    { id: "identity", label: "Organization" },
    { id: "domains", label: "Email domains" },
    { id: "automations", label: "Automations" },
    { id: "desktop", label: "Desktop app" },
    ...(showModelOptions ? [{ id: "models", label: "Models" }] : []),
    { id: "personal-drives", label: "Personal drives", visible: orgFeatureEnabled(orgContext, "personalDrives") },
    { id: "computers", label: "Computers", visible: showComputers },
    { id: "sandboxes", label: "Sandboxes", visible: showSandboxes },
    { id: "models", label: "Models", visible: !showModelOptions && access.canViewModelsSettings },
    { id: "web-origins", label: "Web origins", visible: access.canViewWebOrigins },
    { id: "owner", label: "Owner controls", visible: canDeleteOrganization },
  ].filter((section) => section.visible !== false);
  const draftAllowedDomains = useMemo(
    () => normalizeAllowedEmailDomainsInput(allowedDomainsDraft),
    [allowedDomainsDraft],
  );
  const hasDraftDomains = (draftAllowedDomains?.length ?? 0) > 0;
  const supportedDesktopVersionOptions = useMemo(
    () =>
      desktopVersionRange
        ? desktopVersionOptions.filter(
            (version) =>
              compareDesktopVersions(version, desktopVersionRange.maxVersion) <= 0,
          )
        : [],
    [desktopVersionOptions, desktopVersionRange],
  );
  const selectedDesktopVersions = useMemo(
    () => new Set(allowedDesktopVersionsDraft),
    [allowedDesktopVersionsDraft],
  );
  const allDesktopVersionsAllowed = allPublishedDesktopVersionsAllowed({
    draftVersions: allowedDesktopVersionsDraft,
    publishedVersions: supportedDesktopVersionOptions,
  });
  const pageSuccess = orgSettingsCompletion?.message ?? null;
  const savedDomains = orgContext?.organization.allowedEmailDomains ?? [];
  const savedDesktopVersions = useMemo(() => orgContext && supportedDesktopVersionOptions.length > 0
    ? initialAllowedDesktopVersions(getAllowedDesktopVersionsFromMetadata(orgContext.organization.metadata), supportedDesktopVersionOptions).filter((version) => supportedDesktopVersionOptions.includes(version))
    : [], [orgContext, supportedDesktopVersionOptions]);
  const dirty = Boolean(orgContext) && ((canManageDesktopUpdates && managedUpdatesDraft !== savedManagedUpdates) || settingsDraftChanged({
    name: orgContext?.organization.name ?? "", domains: savedDomains, domainRestrictionsEnabled: savedDomains.length > 0,
    desktopVersions: savedDesktopVersions,
  }, {
    name: orgNameDraft, domains: draftAllowedDomains ?? [], domainRestrictionsEnabled,
    desktopVersions: allowedDesktopVersionsDraft,
  }, {
    compareVersions: supportedDesktopVersionOptions.length > 0,
  }));
  function discardChanges() {
    if (!orgContext || !canManageSettings || !dirty || mutationBusy === "update-organization-settings") return;
    clearOrgSettingsCompletion();
    setManagedUpdatesDraft(savedManagedUpdates);
    discardName();
    discardDomainDraft(visit);
    setOrgNameDraft(orgContext.organization.name);
    setAllowedDomainsDraft(savedDomains.join("\n"));
    setDomainRestrictionsEnabled(savedDomains.length > 0);
    setAllowedDesktopVersionsDraft(savedDesktopVersions);
    setDomainEditModeEnabled(false);
    setPageError(null);
  }

  useEffect(() => {
    let cancelled = false;

    void requestJson("/health", { method: "GET" }, 5000)
      .then(({ response, payload }) => {
        const version = Object.getOwnPropertyDescriptor(payload ?? {}, "version")?.value;
        if (!cancelled && response.ok && typeof version === "string" && version.trim()) {
          setDenVersion(version.trim());
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!orgContext) {
      return;
    }

    const next = {
      orgId: orgContext.organization.id,
      name: orgContext.organization.name,
      domains: (orgContext.organization.allowedEmailDomains ?? []).join("\n"),
      managedUpdates: savedManagedUpdates,
      restricted: (orgContext.organization.allowedEmailDomains?.length ?? 0) > 0,
    };
    const previous = previousSettings.current;
    const sameOrganization = previous?.orgId === next.orgId;
    setManagedUpdatesDraft((current) => refreshedDraft(current, previous?.managedUpdates, next.managedUpdates, sameOrganization));
    setOrgNameDraft((current) => refreshedDraft(current, previous?.name, next.name, sameOrganization));
    setAllowedDomainsDraft((current) => refreshedDraft(current, previous?.domains, next.domains, sameOrganization,
      (left, right) => sameStringSet(normalizeAllowedEmailDomainsInput(left) ?? [], normalizeAllowedEmailDomainsInput(right) ?? [])));
    setDomainRestrictionsEnabled((current) => refreshedDraft(current, previous?.restricted, next.restricted, sameOrganization));
    if (!sameOrganization) {
      const draft = canManageSettings && domainDraft(visit, next.domains);
      if (draft) {
        setAllowedDomainsDraft(draft.text);
        setDomainRestrictionsEnabled(draft.enabled);
      }
      setDomainEditModeEnabled(Boolean(draft && draft.enabled));
      setPageError(null);
    }
    previousSettings.current = next;
  }, [orgContext, savedManagedUpdates, visit, canManageSettings]);

  useEffect(() => {
    let cancelled = false;

    async function loadDesktopVersionOptions() {
      setDesktopVersionOptionsBusy(true);
      setDesktopVersionOptionsError(null);

      try {
        const { response, payload } = await requestJson(
          "/v1/app-version",
          { method: "GET" },
          12000,
        );

        if (!response.ok) {
          throw new Error(
            getErrorMessage(
              payload,
              `Failed to load desktop version metadata (${response.status}).`,
            ),
          );
        }

        const metadata = getDesktopVersionMetadata(payload);
        if (!metadata) {
          throw new Error("Desktop version metadata was incomplete.");
        }

        if (cancelled) {
          return;
        }

        setDesktopVersionOptions(metadata.publishedDesktopVersions);
        setDesktopVersionRange({
          minVersion: metadata.minAppVersion,
          maxVersion: metadata.latestAppVersion,
        });
      } catch (error) {
        if (!cancelled) {
          setDesktopVersionOptions([]);
          setDesktopVersionRange(null);
          setDesktopVersionOptionsError(
            error instanceof Error
              ? error.message
              : "Could not load desktop versions.",
          );
        }
      } finally {
        if (!cancelled) {
          setDesktopVersionOptionsBusy(false);
        }
      }
    }

    void loadDesktopVersionOptions();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!orgContext || supportedDesktopVersionOptions.length === 0) {
      return;
    }

    const orgId = orgContext.organization.id;
    const previous = previousVersions.current;
    setAllowedDesktopVersionsDraft((current) => refreshedDraft(current, previous?.versions, savedDesktopVersions,
      previous?.orgId === orgId, sameStringSet));
    previousVersions.current = { orgId, versions: savedDesktopVersions };
  }, [orgContext, supportedDesktopVersionOptions, savedDesktopVersions]);

  useEffect(() => {
    if (!copiedOrgId) {
      return;
    }

    const timeout = window.setTimeout(() => setCopiedOrgId(false), 1600);
    return () => window.clearTimeout(timeout);
  }, [copiedOrgId]);

  const createdAtLabel = useMemo(() => {
    if (!orgContext?.organization.createdAt) {
      return "Not available";
    }

    return new Date(orgContext.organization.createdAt).toLocaleDateString();
  }, [orgContext?.organization.createdAt]);

  useWorkbotDraft(Boolean(dirty && canManageSettings), handleSaveSettings, discardChanges);

  if (orgBusy && !orgContext) {
    return (
      <div className={DASHBOARD_PAGE_CLASS}>
        <DenSkeleton className="mb-6 h-6 w-32" />
        <div className="grid gap-4"><DenSkeleton className="h-10 w-full" /><DenSkeleton className="h-10 w-full" /><DenSkeleton className="h-10 w-full" /></div>
      </div>
    );
  }

  if (!activeOrg || !orgContext) {
    return (
      <div className={DASHBOARD_PAGE_CLASS}>
        <div role="alert" className="text-[13px] text-[var(--ow-danger)]">
          {orgError ?? "Workspace settings are not available right now."}
        </div>
      </div>
    );
  }

  const organizationId = orgContext.organization.id;
  const organizationName = orgContext.organization.name;

  async function handleCopyOrgId() {
    await navigator.clipboard.writeText(organizationId);
    setCopiedOrgId(true);
  }

  function handleDomainRestrictionToggle(nextValue: boolean) {
    if (!canManageSettings) {
      return;
    }

    if (!nextValue && hasDraftDomains) {
      return;
    }

    setPageError(null);
    clearOrgSettingsCompletion();
    saveDomainDraft(visit, savedDomains.join("\n"), { text: allowedDomainsDraft, enabled: nextValue });
    setDomainRestrictionsEnabled(nextValue);
    setDomainEditModeEnabled(nextValue && !currentAllowedDomains?.length);
  }

  async function handleSaveSettings(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setPageError(null);
    clearOrgSettingsCompletion();

    if (!canManageSettings) {
      setPageError("You don't have permission to change settings.");
      return false;
    }

    if (mutationBusy === "update-organization-settings" || !dirty) return false;
    if (domainRestrictionsEnabled && !hasDraftDomains) {
      setPageError("Enter at least one email domain, or turn off domain restrictions.");
      return false;
    }
    try {
      await updateOrganizationSettings({
        name: orgNameDraft,
        ...(canManageDesktopUpdates && managedUpdatesDraft !== savedManagedUpdates
          ? { desktopUpdateMode: managedUpdatesDraft ? "managed" : "in_app" } : {}),
        allowedEmailDomains: domainRestrictionsEnabled
          ? draftAllowedDomains
          : null,
        ...(supportedDesktopVersionOptions.length > 0
          ? {
              allowedDesktopVersions: allDesktopVersionsAllowed
                ? null
                : supportedDesktopVersionOptions.filter((version) =>
                    selectedDesktopVersions.has(version),
                  ),
            }
          : {}),
      });
      discardName();
      discardDomainDraft(visit);
      setDomainEditModeEnabled(false);
      return true;
    } catch (error) {
      setPageError(
        error instanceof Error
          ? error.message
          : "Could not update workspace settings.",
      );
      return false;
    }
  }

  function openDeleteDialog() {
    setPageError(null);
    clearOrgSettingsCompletion();
    setDeleteConfirmationName("");
    setDeleteError(null);
    setDeleteDialogOpen(true);
  }

  function closeDeleteDialog() {
    setDeleteDialogOpen(false);
    setDeleteConfirmationName("");
    setDeleteError(null);
  }

  async function handleDeleteOrganization() {
    if (deleteConfirmationName !== organizationName) {
      return;
    }

    setPageError(null);
    clearOrgSettingsCompletion();
    setDeleteError(null);

    try {
      await deleteOrganization();
      closeDeleteDialog();
      await refreshOrgData();
    } catch (error) {
      setDeleteError(
        error instanceof Error
          ? error.message
          : "Could not delete organization.",
      );
    }
  }

  const modelSection = showModels ? (
    <div id="models" ref={showModelOptions ? focusLinkedModels : undefined} tabIndex={-1} className="mt-6 scroll-mt-20">
      <ItemSection variant="rule" title={focused ? "Chat models" : "Models"} meta={focused && access.canViewGatewayProviders ? (
        <Link href={getAiGatewayProvidersRoute()} className="inline-flex items-center gap-1 font-medium hover:underline">Manage shared providers <ChevronRight size={13} aria-hidden="true" /></Link>
      ) : null}>
        {access.canViewModelsSettings ? <OrgDefaultModelSection embedded focused={focused} canManage={access.canManageModelsSettings} /> : null}
        {showModelOptions ? <OrgModelSettings key={organizationId} orgId={organizationId} canManage={access.canManageDesktopPolicies} entitled={orgContext.entitlements.desktopPolicies} /> : null}
      </ItemSection>
    </div>
  ) : null;

  return (
    <DashboardPageTemplate
      icon={SlidersHorizontal}
      title={focused ? "Organization settings" : "Org settings"}
      description={null}
      measure
    >
      <div className={SETTINGS_MEASURE_CLASS}>
      {orgContext && !orgContext.entitlements.orgControls ? (
        <EnterprisePlanNotice feature="Desktop version control" />
      ) : null}
      {interrupted && canManageSettings && organizationVisible ? (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          You have an unsaved organization name.
          <DenButton type="button" size="sm" variant="secondary" onClick={() => changeName(interrupted.name)}>Restore</DenButton>
          <DenButton type="button" size="sm" variant="ghost" onClick={discardName}>Discard</DenButton>
        </div>
      ) : null}
      {pageError ? (
        <DenNotice
          message={pageError}
          className="mb-6"
          tone="error"
        />
      ) : null}
      {pageSuccess ? (
        <div role="status" className="mb-6 text-[13px] text-[var(--dls-text-secondary)]">
          {pageSuccess}
        </div>
      ) : null}

      {focused ? <OrgSettingsTopics {...topics} /> : showNavigation ? <OrgSettingsLinks sections={sections} computerSettings={dedicatedSettings} /> : null}
      {topic === "computers" && showComputers ? <ComputerRulesSection key={`computers:${organizationId}`} orgId={organizationId} canEdit={canManageSettings} focused /> : null}
      {topic === "computers" && dedicatedSettings ? <DenButton href={dedicatedSettings} variant="secondary" size="sm">Manage remote access and sandboxes</DenButton> : null}
      <form id="identity" tabIndex={-1} className={`${topic && topic !== "organization" && topic !== "computers" && topic !== "automations" ? "hidden" : "grid"} min-w-0 scroll-mt-6 grid-cols-1 gap-6 text-[13px]`} onSubmit={handleSaveSettings}>
        {organizationVisible ? <>
        <ItemSection variant="rule" title={focused ? "Organization details" : "Organization identity"}>
          <label className="flex min-h-12 flex-wrap items-center justify-between gap-3 border-b border-[var(--den-list-line)] py-2">
            <span className="font-medium text-[var(--dls-text-primary)]">Name</span>
            <DenInput
              type="text"
              value={orgNameDraft}
              onChange={(event) => changeName(event.target.value)}
              minLength={2}
              maxLength={120}
              disabled={!canManageSettings}
              required
              className={`${COMPACT_INPUT_CLASS} w-full sm:w-80`}
            />
          </label>
          <div className="flex min-h-12 flex-wrap items-center justify-between gap-3 border-b border-[var(--den-list-line)] py-2">
            <span className="font-medium text-[var(--dls-text-primary)]">ID</span>
            <div className="flex w-full items-center gap-2 sm:w-80">
              <DenInput value={organizationId} readOnly aria-label="Organization ID" className={`${COMPACT_INPUT_CLASS} font-mono text-[12px]!`} />
              <DenButton variant="secondary" size="sm" type="button" icon={copiedOrgId ? Check : Copy} onClick={() => void handleCopyOrgId()}>
                {copiedOrgId ? "Copied" : "Copy"}
              </DenButton>
            </div>
          </div>
        </ItemSection>

        <section id="domains" tabIndex={-1} className="scroll-mt-6" aria-label="Allowed email domains">
          <ItemSection variant="rule" title="Allowed email domains">
          <div className="flex min-h-12 flex-wrap items-center justify-between gap-3 border-b border-[var(--den-list-line)] py-2">
            <span className="font-medium text-[var(--dls-text-primary)]">Only people with these email domains can join</span>
            <div className="flex items-center gap-3">
              <span className="text-[13px] text-[var(--dls-text-secondary)]">
                {domainRestrictionsEnabled ? "On" : "Off"}
              </span>
              <DenSwitch
                aria-label="Restrict allowed email domains"
                checked={domainRestrictionsEnabled}
                disabled={
                  !canManageSettings || (domainRestrictionsEnabled && hasDraftDomains)
                }
                onChange={handleDomainRestrictionToggle}
              />
            </div>
          </div>

          {domainRestrictionsEnabled && domainEditModeEnabled ? (
            <label className="grid gap-2 border-b border-[var(--den-list-line)] py-3 sm:pl-0">
              <span className="text-[13px] font-medium text-[var(--dls-text-primary)]">Domain allowlist</span>
              <span className="text-[12px] text-[var(--dls-text-secondary)]">One domain per line, or separated by commas.</span>
              <DenTextarea
                value={allowedDomainsDraft}
                onChange={(event) => {
                  saveDomainDraft(visit, savedDomains.join("\n"), { text: event.target.value, enabled: domainRestrictionsEnabled });
                  setAllowedDomainsDraft(event.target.value);
                }}
                rows={6}
                disabled={!canManageSettings}
                placeholder={"company.com\npartner.org"}
              />
            </label>
          ) : null}

          {domainRestrictionsEnabled && !domainEditModeEnabled ? (
            <div className="border-b border-[var(--den-list-line)] py-2">
              <div className="flex min-h-8 items-center justify-between gap-3">
                {currentAllowedDomains && currentAllowedDomains.length > 0 ? (
                  <div className="flex flex-wrap w-full gap-2">
                    {currentAllowedDomains.map((domain) => (
                      <span
                        key={domain}
                        className="text-[13px] text-[var(--dls-text-secondary)]"
                      >
                        {domain}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-[13px] text-[var(--dls-text-secondary)]">
                    No email domains are configured yet.
                  </p>
                )}
                {canManageSettings ? (
                  <DenButton
                    type="button"
                    size="sm"
                    variant="secondary"
                    icon={Pencil}
                    onClick={() => {
                      setPageError(null);
                      clearOrgSettingsCompletion();
                      setDomainEditModeEnabled(true);
                    }}
                  >
                    Edit
                  </DenButton>
                ) : null}
              </div>
            </div>
          ) : null}
          </ItemSection>
        </section>

        </> : null}
        {!topic || topic === "automations" ? <section id="automations" tabIndex={-1} className="scroll-mt-44" aria-label="Automations">
          <OrgAutomationSettingsSection canManage={canManageSettings} focused={focused} />
        </section> : null}

        {computersVisible ? <section id="desktop" tabIndex={-1} className={focused ? "mt-6 scroll-mt-44" : "scroll-mt-6"} aria-label="Desktop app">
          <ItemSection variant="rule" title={focused ? "Desktop updates" : "Desktop app"}>
          <div className="flex min-h-12 items-center justify-between gap-3 border-b border-[var(--den-list-line)] py-2">
            <div>
              <div className="font-medium text-[var(--dls-text-primary)]">IT-managed updates</div>
              {focused ? <p id="managed-updates-compatibility" className="mt-1 text-xs text-[var(--dls-text-secondary)]">{access.isAdmin ? "IT distributes updates instead of OpenWork. Older versions still update automatically." : "Only admins can change how updates are distributed."}</p> : <>
              <p className="text-[13px] text-[var(--dls-text-secondary)]">{access.isAdmin ? "When this is on, IT must distribute new versions." : "Only organization admins can change this."}</p>
              <p id="managed-updates-compatibility" className="text-[13px] text-[var(--dls-text-secondary)]">
                {MANAGED_UPDATES_MIN_DESKTOP_VERSION
                  ? `Requires OpenWork Desktop ${MANAGED_UPDATES_MIN_DESKTOP_VERSION} or later.`
                  : "Requires OpenWork Desktop with IT-managed updates support."}{" "}
                Older desktop versions keep updating themselves.
              </p></>}
            </div>
            <DenSwitch aria-label="IT-managed updates" aria-describedby="managed-updates-compatibility" checked={managedUpdatesDraft}
              disabled={!canManageDesktopUpdates} onChange={setManagedUpdatesDraft} />
          </div>
          {desktopVersionOptionsError ? <p role="alert" className="border-b border-[var(--den-list-line)] py-3 text-[13px] text-[var(--ow-danger)]">{desktopVersionOptionsError}</p> : null}
          <details className="group border-b border-[var(--den-list-line)]" data-testid="desktop-version-disclosure">
            <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dls-text-secondary)] [&::-webkit-details-marker]:hidden">
              <span className="font-medium text-[var(--dls-text-primary)]">Allowed versions</span>
              <span className="flex items-center gap-2 text-[13px] text-[var(--dls-text-secondary)]">
                {desktopVersionOptionsBusy ? <DenSkeleton className="h-3 w-24" />
                  : supportedDesktopVersionOptions.length === 0 ? "Not available"
                  : allDesktopVersionsAllowed ? `All ${supportedDesktopVersionOptions.length} versions`
                  : `${allowedDesktopVersionsDraft.length} of ${supportedDesktopVersionOptions.length} versions`}
                <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className="transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />
              </span>
            </summary>
            {!desktopVersionOptionsBusy && !desktopVersionOptionsError && desktopVersionOptions.length > 0 ? (
              <div data-testid="desktop-version-list" className="grid max-h-[320px] overflow-y-auto border-t border-[var(--den-list-line)] pb-1">
                {desktopVersionRange ? <p className="py-2 text-[12px] text-[var(--dls-text-secondary)]">This server supports v{desktopVersionRange.minVersion} to v{desktopVersionRange.maxVersion}.</p> : null}
                {desktopVersionOptions.map((version) => {
                  const checked = selectedDesktopVersions.has(version);
                  const requiresServerUpgrade = desktopVersionRange !== null && compareDesktopVersions(version, desktopVersionRange.maxVersion) > 0;
                  return (
                    <label key={version} data-desktop-version={version} data-supported={!requiresServerUpgrade}
                      className={`flex min-h-9 items-center gap-3 py-1 text-[13px] ${requiresServerUpgrade ? "cursor-not-allowed text-[var(--dls-text-secondary)]" : "text-[var(--dls-text-primary)]"}`}>
                      <DenCheckbox
                        checked={checked}
                        disabled={!canManageDesktopVersions || requiresServerUpgrade}
                        aria-label={`Allow desktop version v${version}`}
                        onCheckedChange={(next) => setAllowedDesktopVersionsDraft((current) => toggleAllowedDesktopVersion(current, version, next))}
                      />
                      <span className="tabular-nums">v{version}</span>
                      {requiresServerUpgrade ? <span className="text-[12px] text-[var(--dls-text-secondary)]">Upgrade the server to allow this version</span> : null}
                    </label>
                  );
                })}
              </div>
            ) : null}
          </details>
          </ItemSection>
        </section> : null}

        {!canManageSettings && organizationVisible ? <p className="text-[12px] text-[var(--dls-text-secondary)]">{`Read only. ${permissionLockReason("organization.update")}`}</p> : null}
      </form>

      {organizationVisible && orgFeatureEnabled(orgContext, "personalDrives") ? (
        <DriveSettings key={organizationId} orgId={organizationId} canEdit={canManageSettings} />
      ) : null}

      {organizationVisible && canManageSettings && orgFeatureEnabled(orgContext, "gatewayIpNotifications") ? (
        <div className="mt-6"><GatewayIpNotifications key={`ip-notices:${organizationId}`} orgId={organizationId} /></div>
      ) : null}
      {topic === "models" ? modelSection : null}
      {!focused && showComputers ? <ComputerRulesSection key={`computers:${organizationId}`} orgId={organizationId} canEdit={canManageSettings} /> : null}
      {computersVisible && showSandboxes ? (
        <div id="sandboxes" tabIndex={-1} className="scroll-mt-6">
          <SandboxLinkSection key={organizationId} orgId={organizationId} canView={access.canViewComputers} canManage={canManageSettings} />
        </div>
      ) : null}

      {!focused ? modelSection : null}

      {advancedVisible && access.canViewWebOrigins ? (
        <div id="web-origins" tabIndex={-1} className="mt-6 scroll-mt-44">
          <OrgWebOriginsSection orgId={organizationId} canManage={access.canManageWebOrigins} focused={focused} />
        </div>
      ) : null}

      {advancedVisible && canDeleteOrganization ? (
        <section id="owner" tabIndex={-1} aria-label="Owner controls" className="mt-6 scroll-mt-44">
          {focused ? <details className="group border-b border-[var(--den-list-line)] text-[13px]">
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 font-medium [&::-webkit-details-marker]:hidden"><ChevronRight size={16} className="text-gray-400 group-open:rotate-90" aria-hidden="true" />Owner controls</summary>
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
              <p className="max-w-md text-xs text-[var(--dls-text-secondary)]">Permanently delete this organization, its teams and connections. This cannot be undone.</p>
              <DenButton type="button" size="sm" variant="destructive" icon={Trash2} onClick={openDeleteDialog}>Delete organization</DenButton>
            </div>
          </details> : <ItemSection variant="rule" title="Owner controls">
            <div className="flex min-h-12 flex-wrap items-center justify-between gap-3 border-b border-[var(--den-list-line)] py-2">
              <span className="text-[13px] font-medium text-[var(--dls-text-primary)]" title="Permanently delete this organization, including members, teams, workers, plugins, and connections. This cannot be undone.">Delete organization</span>
              <DenButton type="button" size="sm" variant="destructive" icon={Trash2} onClick={openDeleteDialog}>Delete organization</DenButton>
            </div>
          </ItemSection>}
        </section>
      ) : null}

      {dirty && canManageSettings ? (
        <DenStickyActionBar summary="Unsaved changes" testId="org-settings-save-bar">
          <DenButton type="button" size="sm" variant="ghost" disabled={mutationBusy === "update-organization-settings"} onClick={discardChanges}>Discard</DenButton>
          <DenButton type="submit" form="identity" size="sm" loading={mutationBusy === "update-organization-settings"}>Save changes</DenButton>
        </DenStickyActionBar>
      ) : null}
      {advancedVisible && denVersion ? <p className="mt-8 text-[12px] tabular-nums text-[var(--dls-text-secondary)]" data-den-runtime-version={denVersion} title={`Den API version ${denVersion}`}>Den {denVersion}</p> : null}
      </div>

      <DeleteOrganizationDialog
        open={deleteDialogOpen}
        organizationName={organizationName}
        confirmationName={deleteConfirmationName}
        busy={mutationBusy === "delete-organization"}
        error={deleteError}
        onConfirmationNameChange={setDeleteConfirmationName}
        onClose={closeDeleteDialog}
        onConfirm={() => void handleDeleteOrganization()}
      />
    </DashboardPageTemplate>
  );
}
