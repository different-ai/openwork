"use client";

import { PublicPart } from "@openwork/ui/modules";
import { discardDomainDraft, domainDraft, saveDomainDraft } from "./organization-drafts";
import { dashboardHost, dashboardLocation } from "../../_lib/dashboard-host";
import { Check, ChevronRight, Copy, Pencil, SlidersHorizontal, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  const saveFormId = useId();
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
  const switching = mutationBusy === "switch-organization" || Boolean(activeOrg && orgContext && activeOrg.id !== orgContext.organization.id);
  const editorScope = JSON.stringify([orgContext?.organization.id, orgContext?.currentMember.id, orgContext?.currentMember.userId]);
  const previousSettings = useRef<{ scope: string; name: string; domains: string; restricted: boolean; managedUpdates: boolean } | null>(null);
  const previousVersions = useRef<{ scope: string; versions: string[] } | null>(null);
  const access = getOrgAccessFlags(
    orgContext?.currentMember.role ?? "member",
    orgContext?.currentMember.isOwner ?? false,
    orgContext?.currentMember.permissions,
  );
  const canManageSettings = Boolean(activeOrg && !switching && access.canManageSettings);
  const canManageDesktopUpdates = canManageSettings && access.isAdmin;
  const savedManagedUpdates = parseOrganizationMetadata(orgContext?.organization.metadata ?? null)?.desktopUpdateMode === "managed";

  const canManageDesktopVersions = canManageSettings;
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

  useLayoutEffect(() => {
    if (!orgContext || switching) return;

    const next = {
      scope: editorScope,
      name: orgContext.organization.name,
      domains: (orgContext.organization.allowedEmailDomains ?? []).join("\n"),
      managedUpdates: savedManagedUpdates,
      restricted: (orgContext.organization.allowedEmailDomains?.length ?? 0) > 0,
    };
    const previous = previousSettings.current;
    const sameEditor = previous?.scope === next.scope;
    setManagedUpdatesDraft((current) => refreshedDraft(current, previous?.managedUpdates, next.managedUpdates, sameEditor));
    setOrgNameDraft((current) => refreshedDraft(current, previous?.name, next.name, sameEditor));
    setAllowedDomainsDraft((current) => refreshedDraft(current, previous?.domains, next.domains, sameEditor,
      (left, right) => sameStringSet(normalizeAllowedEmailDomainsInput(left) ?? [], normalizeAllowedEmailDomainsInput(right) ?? [])));
    setDomainRestrictionsEnabled((current) => refreshedDraft(current, previous?.restricted, next.restricted, sameEditor));
    if (!sameEditor) {
      const draft = canManageSettings && domainDraft(visit, next.domains);
      if (draft) {
        setAllowedDomainsDraft(draft.text);
        setDomainRestrictionsEnabled(draft.enabled);
      }
      if (previous) setInterrupted(null);
      setDomainEditModeEnabled(Boolean(draft && draft.enabled));
      setCopiedOrgId(false);
      setPageError(null);
    }
    if (!sameEditor || !canDeleteOrganization) {
      setDeleteDialogOpen(false);
      setDeleteConfirmationName("");
      setDeleteError(null);
    }
    previousSettings.current = next;
  }, [orgContext, editorScope, switching, savedManagedUpdates, visit, canManageSettings, canDeleteOrganization]);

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

  useLayoutEffect(() => {
    if (!orgContext || switching || supportedDesktopVersionOptions.length === 0) {
      return;
    }

    const previous = previousVersions.current;
    setAllowedDesktopVersionsDraft((current) => refreshedDraft(current, previous?.versions, savedDesktopVersions,
      previous?.scope === editorScope, sameStringSet));
    previousVersions.current = { scope: editorScope, versions: savedDesktopVersions };
  }, [orgContext, editorScope, switching, supportedDesktopVersionOptions, savedDesktopVersions]);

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

  if ((orgBusy && !orgContext) || switching) {
    return (
      <div className={DASHBOARD_PAGE_CLASS}>
        <PublicPart path="dashboard.organization.loading" value={{ page: "settings" }}>
          <DenSkeleton className="mb-6 h-6 w-32" />
          <div className="grid gap-4"><DenSkeleton className="h-10 w-full" /><DenSkeleton className="h-10 w-full" /><DenSkeleton className="h-10 w-full" /></div>
        </PublicPart>
      </div>
    );
  }

  if (!activeOrg || !orgContext) {
    return (
      <div className={DASHBOARD_PAGE_CLASS}>
        <PublicPart path="dashboard.organization.unavailable" value={{ page: "settings" }}>
          <div role="alert" className="text-[13px] text-[var(--ow-danger)]">
            {orgError ?? "Workspace settings are not available right now."}
          </div>
        </PublicPart>
      </div>
    );
  }

  const organizationId = orgContext.organization.id;
  const organizationName = orgContext.organization.name;
  const saving = mutationBusy === "update-organization-settings";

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
    if (!canDeleteOrganization || deleteConfirmationName !== organizationName || mutationBusy === "delete-organization") {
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
      <PublicPart path="dashboard.organization.models" value={{ title: focused ? "Chat models" : "Models" }}>
        {({ title }) => <ItemSection variant="rule" title={title} meta={focused && access.canViewGatewayProviders ? (
          <PublicPart path="dashboard.organization.models.providers" value={{ label: "Manage shared providers", Icon: ChevronRight }}>
            {({ label, Icon }) => <Link href={getAiGatewayProvidersRoute()} className="inline-flex items-center gap-1 font-medium hover:underline">
              {label} <Icon size={13} aria-hidden="true" />
            </Link>}
          </PublicPart>
        ) : null}>
          {access.canViewModelsSettings ? (
            <PublicPart path="dashboard.organization.models.defaultModel" value={{}}>
              <OrgDefaultModelSection embedded focused={focused} canManage={access.canManageModelsSettings} />
            </PublicPart>
          ) : null}
          {showModelOptions ? (
            <PublicPart path="dashboard.organization.models.options" value={{}}>
              <OrgModelSettings key={organizationId} orgId={organizationId} canManage={access.canManageDesktopPolicies} entitled={orgContext.entitlements.desktopPolicies} />
            </PublicPart>
          ) : null}
        </ItemSection>}
      </PublicPart>
    </div>
  ) : null;

  return (
    <DashboardPageTemplate
      icon={SlidersHorizontal}
      title={
        <PublicPart path="dashboard.organization.heading" value={{ title: focused ? "Organization settings" : "Org settings" }}>
          {({ title }) => title}
        </PublicPart>
      }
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

      {focused || showNavigation ? (
        <PublicPart path="dashboard.organization.navigation" value={{ selected: topic }}>
          {focused ? <OrgSettingsTopics {...topics} /> : <OrgSettingsLinks sections={sections} computerSettings={dedicatedSettings} />}
        </PublicPart>
      ) : null}
      {topic === "computers" && showComputers ? (
        <PublicPart path="dashboard.organization.computers.rules" value={{}}>
          <ComputerRulesSection key={`computers:${organizationId}`} orgId={organizationId} canEdit={canManageSettings} focused />
        </PublicPart>
      ) : null}
      {topic === "computers" && dedicatedSettings ? (
        <PublicPart path="dashboard.organization.computers.open" value={{ label: "Manage remote access and sandboxes" }}>
          {({ label }) => <DenButton href={dedicatedSettings} variant="secondary" size="sm">{label}</DenButton>}
        </PublicPart>
      ) : null}
      <div id="identity" tabIndex={-1} className={`${topic && topic !== "organization" && topic !== "computers" && topic !== "automations" ? "hidden" : "grid"} min-w-0 scroll-mt-6 grid-cols-1 gap-6 text-[13px]`}>
        {organizationVisible ? <>
          <PublicPart path="dashboard.organization.identity" value={{ title: focused ? "Organization details" : "Organization identity" }}>
            {({ title }) => <ItemSection variant="rule" title={title}>
              <PublicPart path="dashboard.organization.identity.name" value={{ label: "Name", disabled: !canManageSettings }}>
                {({ label }) => <label className="flex min-h-12 flex-wrap items-center justify-between gap-3 border-b border-[var(--den-list-line)] py-2">
                  <span className="font-medium text-[var(--dls-text-primary)]">{label}</span>
                  <DenInput
                    type="text"
                    form={saveFormId}
                    value={orgNameDraft}
                    onChange={(event) => changeName(event.target.value)}
                    minLength={2}
                    maxLength={120}
                    disabled={!canManageSettings}
                    required
                    className={`${COMPACT_INPUT_CLASS} w-full sm:w-80`}
                  />
                </label>}
              </PublicPart>
              <PublicPart path="dashboard.organization.identity.identifier" value={{}}>
                <div className="flex min-h-12 flex-wrap items-center justify-between gap-3 border-b border-[var(--den-list-line)] py-2">
                  <span className="font-medium text-[var(--dls-text-primary)]">ID</span>
                  <div className="flex w-full items-center gap-2 sm:w-80">
                    <DenInput value={organizationId} readOnly aria-label="Organization ID" className={`${COMPACT_INPUT_CLASS} font-mono text-[12px]!`} />
                    <PublicPart path="dashboard.organization.identity.identifier.copy" value={{ label: "Copy", Icon: Copy }}>
                      {({ label, Icon }) => <DenButton variant="secondary" size="sm" type="button" icon={copiedOrgId ? Check : Icon} onClick={() => void handleCopyOrgId()}>
                        {copiedOrgId ? "Copied" : label}
                      </DenButton>}
                    </PublicPart>
                  </div>
                </div>
              </PublicPart>
            </ItemSection>}
          </PublicPart>

          <PublicPart path="dashboard.organization.domains" value={{ title: "Allowed email domains" }}>
            {({ title }) => <section id="domains" tabIndex={-1} className="scroll-mt-6" aria-label={title}>
              <ItemSection variant="rule" title={title}>
                <PublicPart path="dashboard.organization.domains.restriction" value={{}}>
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
                </PublicPart>

                {domainRestrictionsEnabled && domainEditModeEnabled ? (
                  <PublicPart path="dashboard.organization.domains.editor" value={{ label: "Domain allowlist", placeholder: "company.com\npartner.org", disabled: !canManageSettings }}>
                    {({ label, placeholder }) => <label className="grid gap-2 border-b border-[var(--den-list-line)] py-3 sm:pl-0">
                      <span className="text-[13px] font-medium text-[var(--dls-text-primary)]">{label}</span>
                      <span className="text-[12px] text-[var(--dls-text-secondary)]">One domain per line, or separated by commas.</span>
                      <DenTextarea
                        form={saveFormId}
                        value={allowedDomainsDraft}
                        onChange={(event) => {
                          saveDomainDraft(visit, savedDomains.join("\n"), { text: event.target.value, enabled: domainRestrictionsEnabled });
                          setAllowedDomainsDraft(event.target.value);
                        }}
                        rows={6}
                        disabled={!canManageSettings}
                        placeholder={placeholder}
                      />
                    </label>}
                  </PublicPart>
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
                        <PublicPart path="dashboard.organization.domains.empty" value={{ label: "No email domains are configured yet." }}>
                          {({ label }) => <p className="text-[13px] text-[var(--dls-text-secondary)]">{label}</p>}
                        </PublicPart>
                      )}
                      {canManageSettings ? (
                        <PublicPart path="dashboard.organization.domains.edit" value={{ label: "Edit", Icon: Pencil }}>
                          {({ label, Icon }) => <DenButton
                            type="button"
                            size="sm"
                            variant="secondary"
                            icon={Icon}
                            onClick={() => {
                              setPageError(null);
                              clearOrgSettingsCompletion();
                              setDomainEditModeEnabled(true);
                            }}
                          >{label}</DenButton>}
                        </PublicPart>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </ItemSection>
            </section>}
          </PublicPart>
        </> : null}
        {!topic || topic === "automations" ? <section id="automations" tabIndex={-1} className="scroll-mt-44" aria-label="Automations">
          <PublicPart path="dashboard.organization.automations" value={{}}>
            <OrgAutomationSettingsSection canManage={canManageSettings} focused={focused} />
          </PublicPart>
        </section> : null}

        {computersVisible ? <section id="desktop" tabIndex={-1} className={focused ? "mt-6 scroll-mt-44" : "scroll-mt-6"} aria-label="Desktop app">
          <PublicPart path="dashboard.organization.desktop" value={{ title: focused ? "Desktop updates" : "Desktop app" }}>
            {({ title }) => <ItemSection variant="rule" title={title}>
              <PublicPart path="dashboard.organization.desktop.updates" value={{ disabled: !canManageDesktopUpdates }}>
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
              </PublicPart>
              {desktopVersionOptionsError ? <p role="alert" className="border-b border-[var(--den-list-line)] py-3 text-[13px] text-[var(--ow-danger)]">{desktopVersionOptionsError}</p> : null}
              <PublicPart path="dashboard.organization.desktop.versions" value={{ label: "Allowed versions" }}>
                {({ label }) => <details className="group border-b border-[var(--den-list-line)]" data-testid="desktop-version-disclosure">
                  <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dls-text-secondary)] [&::-webkit-details-marker]:hidden">
                    <span className="font-medium text-[var(--dls-text-primary)]">{label}</span>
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
                          <PublicPart key={version} path="dashboard.organization.desktop.versions.option" value={{ disabled: !canManageDesktopVersions || requiresServerUpgrade }}>
                            <label data-desktop-version={version} data-supported={!requiresServerUpgrade}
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
                          </PublicPart>
                        );
                      })}
                    </div>
                  ) : null}
                </details>}
              </PublicPart>
            </ItemSection>}
          </PublicPart>
        </section> : null}

        {!canManageSettings && organizationVisible ? <p className="text-[12px] text-[var(--dls-text-secondary)]">{`Read only. ${permissionLockReason("organization.update")}`}</p> : null}
      </div>

      {organizationVisible && orgFeatureEnabled(orgContext, "personalDrives") ? (
        <DriveSettings key={`${organizationId}:${orgContext.currentMember.id}:${canManageSettings}`}
          orgId={organizationId} canEdit={canManageSettings} />
      ) : null}

      {organizationVisible && canManageSettings && orgContext?.deploymentCapabilities.deployment === "cloud" ? (
        <PublicPart path="dashboard.organization.ipNotifications" value={{}}>
          <div className="mt-6"><GatewayIpNotifications key={`ip-notices:${organizationId}`} orgId={organizationId} /></div>
        </PublicPart>
      ) : null}
      {topic === "models" ? modelSection : null}
      {!focused && showComputers ? (
        <PublicPart path="dashboard.organization.computers.rules" value={{}}>
          <ComputerRulesSection key={`computers:${organizationId}`} orgId={organizationId} canEdit={canManageSettings} />
        </PublicPart>
      ) : null}
      {computersVisible && showSandboxes ? (
        <div id="sandboxes" tabIndex={-1} className="scroll-mt-6">
          <PublicPart path="dashboard.organization.computers.sandboxes" value={{}}>
            <SandboxLinkSection key={organizationId} orgId={organizationId} canView={access.canViewComputers} canManage={canManageSettings} />
          </PublicPart>
        </div>
      ) : null}

      {!focused ? modelSection : null}

      {advancedVisible && access.canViewWebOrigins ? (
        <div id="web-origins" tabIndex={-1} className="mt-6 scroll-mt-44">
          <PublicPart path="dashboard.organization.webOrigins" value={{}}>
            <OrgWebOriginsSection orgId={organizationId} canManage={access.canManageWebOrigins} focused={focused} />
          </PublicPart>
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
          <PublicPart path="dashboard.organization.changes.discard" value={{ disabled: saving }}>
            <DenButton type="button" size="sm" variant="ghost" disabled={saving} onClick={discardChanges}>Discard</DenButton>
          </PublicPart>
          <PublicPart path="dashboard.organization.changes.save" value={{ disabled: saving }}>
            <form id={saveFormId} onSubmit={handleSaveSettings}>
              <DenButton type="submit" size="sm" loading={saving}>Save changes</DenButton>
            </form>
          </PublicPart>
        </DenStickyActionBar>
      ) : null}
      {advancedVisible && denVersion ? <p className="mt-8 text-[12px] tabular-nums text-[var(--dls-text-secondary)]" data-den-runtime-version={denVersion} title={`Den API version ${denVersion}`}>Den {denVersion}</p> : null}
      </div>

      <DeleteOrganizationDialog
        open={canDeleteOrganization && deleteDialogOpen}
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
