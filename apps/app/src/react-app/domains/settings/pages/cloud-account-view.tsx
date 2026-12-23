/** @jsxImportSource react */
import * as React from "react";
import { desktopPolicyDefinitions } from "@openwork/types/den/desktop-policies";
import { ArrowUpRight } from "lucide-react";
import { useNavigate } from "react-router";

import { SecretField, type SecretFieldHandle } from "@/components/secret-field";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useOrgRestrictions } from "../../cloud/desktop-config-provider";
import {
  SettingsList,
  SettingsListItem,
  SettingsListItemContent,
  SettingsListItemTitle,
} from "../settings-list";
import { t } from "@/i18n";
import { SignInFallbackNotice } from "@/react-app/domains/cloud/signin-fallback-notice";
import { useControlPlaneDisplay } from "../cloud/control-plane-display";
import { CloudAccountSection, CloudAccountServerRow } from "../cloud/cloud-account-section";
import { useCloudSession } from "../cloud/cloud-session-provider";
import { CloudDevMode } from "../cloud/dev-mode";
import type { useDenSession } from "../cloud/use-den-session";
import {
  SettingsInset,
  SettingsNotice,
  SettingsSection,
  SettingsSectionHeader,
  SettingsSectionHeaderContent,
  SettingsSectionHeaderDescription,
  SettingsSectionHeaderTitle,
  SettingsStack,
  SettingsStatusBadge,
} from "../settings-section";

type CloudAccountSession = Pick<
  ReturnType<typeof useDenSession>,
  | "authBusy"
  | "authError"
  | "baseUrlBusy"
  | "baseUrlDraft"
  | "baseUrlError"
  | "needsOrgSelection"
  | "orgs"
  | "orgsBusy"
  | "orgsError"
  | "sessionBusy"
  | "signinFallbackUrl"
  | "summaryLabel"
  | "summaryTone"
  | "onActiveOrgChange"
  | "onApplyBaseUrl"
  | "onBaseUrlDraftChange"
  | "onClearAuthError"
  | "onOpenBrowserAuth"
  | "onOpenControlPlane"
  | "onRefreshOrgs"
  | "onResetBaseUrl"
  | "onSignOut"
  | "onSubmitManualAuth"
>;

export type CloudAccountViewProps = {
  developerMode: boolean;
  session: CloudAccountSession;
};

type DenSignedOutPanelProps = Pick<
  CloudAccountSession,
  | "authBusy"
  | "authError"
  | "onClearAuthError"
  | "onOpenBrowserAuth"
  | "onSubmitManualAuth"
  | "sessionBusy"
  | "signinFallbackUrl"
>;

export function DenSignedOutPanel({
  teamReturnPath,
  authBusy,
  authError,
  onClearAuthError,
  onOpenBrowserAuth,
  onSubmitManualAuth,
  sessionBusy,
  signinFallbackUrl,
}: DenSignedOutPanelProps & { teamReturnPath?: string }) {
  const display = useControlPlaneDisplay(useOrgRestrictions().brandAppName);
  const [manualAuthOpen, setManualAuthOpen] = React.useState(false);
  const [manualAuthInput, setManualAuthInput] = React.useState("");
  const teamCode = React.useRef<SecretFieldHandle>(null);
  const [hasTeamCode, setHasTeamCode] = React.useState(false);
  const controlsDisabled = [authBusy, sessionBusy].some(Boolean);

  React.useEffect(() => {
    if (signinFallbackUrl) setManualAuthOpen(true);
  }, [signinFallbackUrl]);

  const submitManualAuth = async () => {
    const code = teamReturnPath ? teamCode.current?.take() ?? "" : manualAuthInput;
    const ok = await onSubmitManualAuth(code, teamReturnPath);
    if (!ok) return;
    setManualAuthInput("");
    setManualAuthOpen(false);
  };

  return (
    <SettingsSection>
      {teamReturnPath ? <p className="text-pretty text-muted-foreground">{t("settings.sign_in_to_add_a_provider_for")}</p> : <SettingsSectionHeader>
        <SettingsSectionHeaderContent>
          <SettingsSectionHeaderTitle>{display.isHosted ? t("den.signin_title") : t("den.service_signin", { service: display.serviceName })}</SettingsSectionHeaderTitle>
          {display.isHosted ? (
            <SettingsSectionHeaderDescription className="max-w-[54ch]">
              {t("den.cloud_sleep_hint")}
            </SettingsSectionHeaderDescription>
          ) : null}
        </SettingsSectionHeaderContent>
      </SettingsSectionHeader>}

      <div className={teamReturnPath ? "flex flex-col gap-2" : "flex flex-col gap-6"}>
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={!!teamReturnPath && controlsDisabled} onClick={() => onOpenBrowserAuth("sign-in", teamReturnPath)}>
            {t("den.signin_button")}
            <ArrowUpRight size={13} />
          </Button>
          <Button variant="outline" disabled={!!teamReturnPath && controlsDisabled} onClick={() => onOpenBrowserAuth("sign-up", teamReturnPath)}>
            {t("den.create_account")}
            <ArrowUpRight size={13} />
          </Button>
        </div>

        {signinFallbackUrl ? <SignInFallbackNotice url={signinFallbackUrl} /> : null}

        <Collapsible
          open={manualAuthOpen}
          onOpenChange={(open) => {
            setManualAuthOpen(open);
            if (!open) teamCode.current?.clear();
            onClearAuthError();
          }}
          disabled={controlsDisabled}
          className="flex flex-col gap-3"
        >
          <CollapsibleTrigger
            render={<Button variant="ghost" size="sm" className="w-fit self-start" disabled={controlsDisabled} />}
          >
            {manualAuthOpen ? t("den.hide_signin_code") : t("den.paste_signin_code")}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SettingsInset className="flex flex-col gap-y-3">
              {teamReturnPath ? <SecretField
                id="team-signin-link"
                handleRef={teamCode}
                label={t("den.signin_link_label")}
                placeholder={t("den.signin_link_placeholder")}
                disabled={controlsDisabled}
                onValueChange={setHasTeamCode}
              /> : <Field data-disabled={controlsDisabled}>
                <FieldLabel htmlFor="den-signin-link">{t("den.signin_link_label")}</FieldLabel>
                <Input
                  id="den-signin-link"
                  value={manualAuthInput}
                  onChange={(event) => setManualAuthInput(event.currentTarget.value)}
                  placeholder={t("den.signin_link_placeholder")}
                  disabled={controlsDisabled}
                />
                <FieldDescription className="text-xs">{t(display.isHosted ? "den.signin_link_hint" : "den.organization_signin_link_hint")}</FieldDescription>
              </Field>}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={() => void submitManualAuth()}
                  disabled={controlsDisabled || (teamReturnPath ? !hasTeamCode : !manualAuthInput.trim())}
                >
                  {authBusy ? t("den.finishing") : t("den.finish_signin")}
                </Button>
              </div>
            </SettingsInset>
          </CollapsibleContent>
        </Collapsible>
      </div>

      {authError ? <SettingsNotice tone="error">{authError}</SettingsNotice> : null}

      {!teamReturnPath ? <SettingsInset className="text-sm text-gray-10">
        {t("den.auto_reconnect_hint")}
      </SettingsInset> : null}
    </SettingsSection>
  );
}

const permissionLabels = {
  get allowCustomProviders() { return t("settings.add_ai_providers"); },
  get allowLocalModels() { return t("settings.use_local_models"); },
  get allowZenModel() { return t("settings.use_the_free_starter_model"); },
  get allowMultipleWorkspaces() { return t("settings.create_more_workspaces"); },
  get allowControlSettings() { return t("settings.change_app_settings"); },
  get allowManageExtensions() { return t("settings.add_tools_skills_mcp_servers"); },
  get allowBuiltInExtensions() { return t("settings.use_built_in_extensions"); },
  get allowAlphaUpdates() { return t("settings.try_experimental_updates"); },
  get showWelcomePage() { return t("settings.show_welcome_page"); },
};

function AppPermissionsView() {
  const config = useOrgRestrictions();
  return (
    <SettingsStack>
      <Separator />
      <SettingsSection>
        <SettingsSectionHeader>
          <SettingsSectionHeaderContent>
            <SettingsSectionHeaderTitle>{t("settings.your_app_permissions")}</SettingsSectionHeaderTitle>
            <SettingsSectionHeaderDescription>
              {t("settings.these_are_your_current_permissions_for_this")}
            </SettingsSectionHeaderDescription>
          </SettingsSectionHeaderContent>
        </SettingsSectionHeader>
        <SettingsList>
          {desktopPolicyDefinitions.filter((entry) => entry.restrictedValue !== null).map((entry) => {
            const allowed = config[entry.id] !== false;
            return (
              <div key={entry.id} data-testid={`app-permission-${entry.id}`}>
                <SettingsListItem>
                  <SettingsListItemContent>
                    <SettingsListItemTitle>{permissionLabels[entry.id]}</SettingsListItemTitle>
                  </SettingsListItemContent>
                  <SettingsStatusBadge label={allowed ? t("connect.diagnostics_permission_allowed") : t("context_panel.permission_action_deny")} tone={allowed ? "ready" : "neutral"} />
                </SettingsListItem>
              </div>
            );
          })}
        </SettingsList>
        {config.execution && (config.execution.commands === "deny" || config.execution.blockedCommands.length > 0 || config.execution.browserOrigins !== undefined || config.execution.blockBrowserUploads) ? (
          <SettingsList>
            <SettingsListItem>
              <SettingsListItemContent>
                <SettingsListItemTitle>{t("settings.os_commands")}</SettingsListItemTitle>
              </SettingsListItemContent>
              <SettingsStatusBadge label={config.execution.commands === "deny" ? t("context_panel.permission_action_deny") : config.execution.blockedCommands.length ? t("settings.some_commands_restricted") : t("connect.diagnostics_permission_allowed")} tone="neutral" />
            </SettingsListItem>
            {config.execution.browserOrigins !== undefined ? <SettingsListItem>
              <SettingsListItemContent>
                <SettingsListItemTitle>{t("settings.approved_websites")}</SettingsListItemTitle>
                <SettingsSectionHeaderDescription>{config.execution.browserOrigins.length ? config.execution.browserOrigins.join(", ") : t("settings.browsing_is_blocked")}</SettingsSectionHeaderDescription>
              </SettingsListItemContent>
            </SettingsListItem> : null}
            {config.execution.blockBrowserUploads ? <SettingsListItem>
              <SettingsListItemContent><SettingsListItemTitle>{t("settings.browser_uploads_and_form_submissions")}</SettingsListItemTitle></SettingsListItemContent>
              <SettingsStatusBadge label={t("context_panel.permission_action_deny")} tone="neutral" />
            </SettingsListItem> : null}
          </SettingsList>
        ) : null}
        <SettingsSectionHeaderDescription>
          {t("den.account_permissions_hint")}
        </SettingsSectionHeaderDescription>
      </SettingsSection>
    </SettingsStack>
  );
}

export function CloudAccountView({ developerMode, session }: CloudAccountViewProps) {
  const { activeOrganization, isSignedIn, statusMessage } = useCloudSession();
  const display = useControlPlaneDisplay(useOrgRestrictions().brandAppName);
  const navigate = useNavigate();

  React.useEffect(() => {
    if (!isSignedIn || !session.needsOrgSelection) return;
    navigate("/onboarding", { replace: true });
  }, [isSignedIn, navigate, session.needsOrgSelection]);

  const accountContent = (
    <SettingsStack>
      <Separator />

      <SettingsSection>
        <SettingsSectionHeader>
          <SettingsSectionHeaderContent>
            <SettingsSectionHeaderTitle>
              {display.isHosted ? t("den.cloud_section_title") : display.serviceName}
              <SettingsStatusBadge tone={session.summaryTone} label={session.summaryLabel} />
            </SettingsSectionHeaderTitle>
            <SettingsSectionHeaderDescription>
              {display.isHosted
                ? t(isSignedIn ? "den.cloud_signed_in_desc" : "den.cloud_section_desc")
                : isSignedIn
                  ? t("den.server_signed_in_desc", { host: display.host })
                  : t("den.server_signin_desc", { host: display.host })}
            </SettingsSectionHeaderDescription>
            {!isSignedIn && display.isHosted ? (
              <SettingsSectionHeaderDescription className="text-xs">
                {t("den.cloud_sleep_hint")}
              </SettingsSectionHeaderDescription>
            ) : null}
          </SettingsSectionHeaderContent>
        </SettingsSectionHeader>

        {developerMode ? (
          <CloudDevMode
            authBusy={session.authBusy}
            baseUrlBusy={session.baseUrlBusy}
            baseUrlDraft={session.baseUrlDraft}
            onApplyBaseUrl={session.onApplyBaseUrl}
            onBaseUrlDraftChange={session.onBaseUrlDraftChange}
            onOpenControlPlane={session.onOpenControlPlane}
            onResetBaseUrl={session.onResetBaseUrl}
            sessionBusy={session.sessionBusy}
          />
        ) : null}

        {session.baseUrlError ? <SettingsNotice tone="error">{session.baseUrlError}</SettingsNotice> : null}

        {isSignedIn && session.authError ? (
          <SettingsNotice tone="error">{session.authError}</SettingsNotice>
        ) : null}

        {statusMessage && !session.authError && !session.orgsError ? (
          <SettingsNotice>{statusMessage}</SettingsNotice>
        ) : null}

        {isSignedIn ? (
          <CloudAccountSection
            activeOrgId={activeOrganization?.id ?? ""}
            authBusy={session.authBusy}
            needsOrgSelection={session.needsOrgSelection}
            orgs={session.orgs}
            orgsBusy={session.orgsBusy}
            orgsError={session.orgsError}
            sessionBusy={session.sessionBusy}
            onActiveOrgChange={session.onActiveOrgChange}
            onOpenDashboard={session.onOpenControlPlane}
            onRefreshOrgs={session.onRefreshOrgs}
            onSignOut={session.onSignOut}
          />
        ) : <CloudAccountServerRow />}
      </SettingsSection>

      <Separator />

      {!isSignedIn ? (
        <DenSignedOutPanel
          authBusy={session.authBusy}
          authError={session.authError}
          onClearAuthError={session.onClearAuthError}
          onOpenBrowserAuth={session.onOpenBrowserAuth}
          onSubmitManualAuth={session.onSubmitManualAuth}
          sessionBusy={session.sessionBusy}
          signinFallbackUrl={session.signinFallbackUrl}
        />
      ) : null}
    </SettingsStack>
  );

  if (!isSignedIn) return accountContent;

  return (
    <Tabs defaultValue="account" className="w-full max-w-3xl gap-y-6">
      <TabsList variant="line" aria-label={t("settings.account_pages")}>
        <TabsTrigger value="account">{t("den.account_title")}</TabsTrigger>
        <TabsTrigger value="permissions">{t("settings.app_permissions")}</TabsTrigger>
      </TabsList>
      <TabsContent value="account">{accountContent}</TabsContent>
      <TabsContent value="permissions"><AppPermissionsView /></TabsContent>
    </Tabs>
  );
}
