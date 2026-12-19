/** @jsxImportSource react */
import { useOrganizationNavigation } from "@/react-app/infra/organization-navigation";
import { useNavigate } from "react-router";
import { ArrowUpRight, Building2, Check, LogOut, Loader2 } from "lucide-react";
import { markOrgSelectionPending } from "@/app/lib/den-sign-in-intent";

import {
  formatDenOrgRoleLabel,
  type DenOrgSummary,
} from "../../../../app/lib/den";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SettingsStatusBadge, SettingsNotice } from "../settings-section";
import { t } from "@/i18n";
import { useCloudSession } from "./cloud-session-provider";
import { useOrgListWindow } from "../../cloud/use-org-list-window";

import { useControlPlaneDisplay } from "./control-plane-display";

const ROLE_LABEL_KEYS = new Map([
  ["Owner", "den.role_owner"], ["Admin", "den.role_admin"],
  ["Member", "den.role_member"], ["Super admin", "den.role_super_admin"],
]);

function organizationRoleLabel(role: string) {
  return formatDenOrgRoleLabel(role).split(", ").map((label) => {
    const key = ROLE_LABEL_KEYS.get(label);
    return key ? t(key) : label;
  }).join(", ");
}

export function CloudAccountServerRow() {
  const display = useControlPlaneDisplay();
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-dls-border px-4 py-2 text-sm">
      <span className="text-dls-secondary">{t("den.server_label")}</span>
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate font-medium" data-testid="cloud-account-server-host" title={display.origin}>{display.host}</span>
        {!display.isHosted ? <SettingsStatusBadge label={display.deploymentLabel === "Enterprise" ? t("den.deployment_enterprise") : t("den.deployment_self_hosted")} tone="neutral" /> : null}
      </div>
    </div>
  );
}

export interface CloudAccountSectionProps {
  activeOrgId: string;
  authBusy: boolean;
  needsOrgSelection?: boolean;
  orgs: DenOrgSummary[];
  orgsBusy: boolean;
  orgsError: string | null;
  sessionBusy: boolean;
  onActiveOrgChange: (orgId: string) => void | Promise<void>;
  onOpenDashboard: () => void;
  onRefreshOrgs: () => void | Promise<void>;
  onSignOut: () => void | Promise<void>;
}

export function CloudAccountSection({
  activeOrgId,
  authBusy,
  needsOrgSelection,
  orgs,
  orgsBusy,
  orgsError,
  sessionBusy,
  onActiveOrgChange,
  onOpenDashboard,
  onRefreshOrgs,
  onSignOut,
}: CloudAccountSectionProps) {
  const organization = useOrganizationNavigation();
  const { user } = useCloudSession();
  const display = useControlPlaneDisplay();
  const navigate = useNavigate();
  const activeOrg = orgs.find((org) => org.id === activeOrgId) ?? null;
  const controlsDisabled = authBusy || sessionBusy;
  const showEmptyOrganizations = !activeOrgId && !orgsBusy && orgs.length === 0;
  const switchOrganization = activeOrg && orgs.length > 1
    ? () => {
        markOrgSelectionPending(activeOrg);
        navigate("/onboarding");
      }
    : undefined;

  return (
    <section className="flex flex-col gap-y-6">
      <CloudAccountServerRow />
      {organization ? (
        <Button variant="outline" className="self-start" onClick={() => organization.open()}>
          <Building2 className="size-4" />{t("status.organization_settings")}
        </Button>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-dls-hover text-sm font-semibold text-dls-text">
            {(user?.name ?? user?.email ?? "?").charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-dls-text">
              {user?.name || user?.email}
            </div>
            {user?.name && user.email ? (
              <div className="truncate text-xs text-dls-secondary">{user.email}</div>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            title={display.origin}
            onClick={onOpenDashboard}
            disabled={controlsDisabled}
          >
            {display.isHosted ? t("den.open_dashboard") : t("den.open_organization_dashboard")}
            <ArrowUpRight className="size-3.5" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void onSignOut()}
            disabled={controlsDisabled}
          >
            <LogOut className="size-3.5" />
            {authBusy ? t("den.signing_out") : t("den.sign_out")}
          </Button>
        </div>
      </div>

      {needsOrgSelection || showEmptyOrganizations ? (
        <OrgPicker
          orgs={orgs}
          orgsBusy={orgsBusy}
          disabled={controlsDisabled}
          onSelect={onActiveOrgChange}
          onRefresh={onRefreshOrgs}
        />
      ) : activeOrg ? (
        <ConnectedOrg
          org={activeOrg}
          onSwitchOrganization={switchOrganization}
          disabled={controlsDisabled || orgsBusy}
        />
      ) : orgsBusy ? (
        <div className="flex items-center gap-2 text-sm text-dls-secondary">
          <Loader2 size={14} className="animate-spin" />
          {t("den.account_loading_orgs")}
        </div>
      ) : !activeOrgId ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-dls-border bg-dls-surface px-4 py-3">
          <span className="text-sm text-dls-secondary">{t("den.account_no_connected_org")}</span>
          <Button variant="outline" size="sm" onClick={() => navigate("/onboarding")} disabled={controlsDisabled}>
            {t("den.account_choose_org")}
          </Button>
        </div>
      ) : null}

      {orgsError ? <SettingsNotice tone="error">{orgsError}</SettingsNotice> : null}
    </section>
  );
}

function ConnectedOrg({ org, onSwitchOrganization, disabled }: {
  org: DenOrgSummary;
  onSwitchOrganization?: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-dls-border bg-dls-surface px-4 py-3">
      <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-green-3 text-green-11">
        <Building2 size={16} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-dls-text">{org.name}</div>
        <div className="text-xs text-dls-secondary">
          {t("den.account_connected_role", { role: organizationRoleLabel(org.role) })}
        </div>
      </div>
      {onSwitchOrganization ? (
        <Button variant="outline" size="sm" onClick={onSwitchOrganization} disabled={disabled}>
          {t("den.account_switch_org")}
        </Button>
      ) : (
        <Check size={16} className="shrink-0 text-green-11" />
      )}
    </div>
  );
}

function OrgPicker({
  orgs,
  orgsBusy,
  disabled,
  onSelect,
  onRefresh,
}: {
  orgs: DenOrgSummary[];
  orgsBusy: boolean;
  disabled: boolean;
  onSelect: (orgId: string) => void | Promise<void>;
  onRefresh: () => void | Promise<void>;
}) {
  const { filtered, query, showMore, updateQuery, visible } = useOrgListWindow(orgs);
  const hasMore = visible.length < filtered.length;

  if (orgsBusy) {
    return (
      <div className="flex flex-col items-center gap-3 py-6 text-sm text-dls-secondary">
        <Loader2 size={20} className="animate-spin" />
        {t("den.account_loading_your_orgs")}
      </div>
    );
  }

  if (orgs.length === 0) {
    return (
      <div className="rounded-xl border border-dls-border bg-dls-surface px-4 py-6 text-center text-sm text-dls-secondary">
        {t("den.account_no_orgs_found")}{" "}
        <button
          type="button"
          className="font-medium text-dls-text underline underline-offset-2"
          onClick={() => void onRefresh()}
          disabled={disabled}
        >
          {t("den.refresh")}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="text-sm font-medium text-dls-text">
        {t("den.account_select_org")}
      </div>
      <div className="text-xs text-dls-secondary">
        {t("den.account_select_org_hint")}
      </div>
      {orgs.length > 10 ? (
        <Input
          aria-label={t("den.account_search_orgs")}
          placeholder={t("den.account_search_orgs_placeholder")}
          value={query}
          className="h-auto rounded-xl border-dls-border bg-dls-surface px-4 py-2.5 text-sm text-dls-text shadow-none placeholder:text-dls-secondary focus-visible:border-dls-text/30 focus-visible:ring-0 dark:bg-dls-surface"
          onChange={(event) => updateQuery(event.target.value)}
        />
      ) : null}
      <div className="flex flex-col gap-2">
        {visible.map((org) => (
          <button
            key={org.id}
            type="button"
            disabled={disabled}
            className="flex items-center gap-3 rounded-xl border border-dls-border bg-dls-surface px-4 py-3 text-left transition-colors hover:border-dls-text/20 hover:bg-dls-hover disabled:cursor-not-allowed disabled:opacity-60"
            onClick={() => void onSelect(org.id)}
          >
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-dls-hover text-dls-secondary">
              <Building2 size={16} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-dls-text">{org.name}</div>
              <div className="text-xs text-dls-secondary">
                {organizationRoleLabel(org.role)}
              </div>
            </div>
          </button>
        ))}
      </div>
      {filtered.length === 0 && query.trim() ? (
        <div className="text-sm text-dls-secondary">
          {t("den.account_no_org_matches")}
        </div>
      ) : null}
      {hasMore ? (
        <div className="flex flex-col items-start gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="rounded-xl border-dls-border text-dls-text hover:bg-dls-hover"
            onClick={showMore}
          >
            {t("den.account_more_orgs")}
          </Button>
          <div className="text-xs text-dls-secondary">
            {t("den.account_org_count", { shown: visible.length, total: filtered.length })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
