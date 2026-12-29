/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Building2,
  BookOpen,
  ChevronDown,
  ChevronUp,
  KeyRound,
  LogOut,
  MessageCircleMore,
  Monitor,
  MoreHorizontal,
  Settings,
  Sparkles,
  Stethoscope,
  UserRound,
} from "lucide-react";
import { useOrganizationNavigation } from "@/react-app/infra/organization-navigation";
import { useNavigate } from "react-router";
import { COMPACT_MENU_CONTENT_CLASS } from "./compact-menu-style";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OpenWorkMark } from "@/components/chat/capability-call-line";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { usePlatform } from "../../../kernel/platform";
import { isDenSessionRestoring, useDenAuth } from "../../cloud/den-auth-provider";
import { useDesktopRestriction, useOrgRestrictions } from "../../cloud/desktop-config-provider";
import { GatewayUsageMenuItem } from "../../cloud/gateway-usage-panel";
import { useControlAction, type OpenworkControlAction } from "../../../shell/control/control-provider";
import { useShellConfig } from "../../../shell/shell-config";
import type { OpenworkServerStatus } from "../../../../app/lib/openwork-server";
import {
  clearDenSession,
  createDenClient,
  readDenSettings,
} from "../../../../app/lib/den";
import { useControlPlaneDisplay } from "@/react-app/infra/control-plane-display";
import { markDesktopSignInInitiated } from "../../../../app/lib/den-sign-in-intent";
import { useCloudSignIn, useRecordSignInReturnForPaste } from "../../cloud/sign-in-return";
import { useManualSignInCode } from "../../cloud/use-manual-sign-in-code";
import {
  openWorkConnectAttentionTitle,
  resolveOpenWorkConnectStatus,
  type OpenWorkConnectStatus,
} from "../../connections/openwork-connect-status";
import type { SessionCloudMcpMaintenanceState } from "../../connections/use-session-mcp-maintenance";
import {
  getOpenWorkModelsActionUrl,
  hasOpenWorkModelsProvider,
  hideOpenWorkModelsPromo,
  isOpenWorkModelsPromoHidden,
  openWorkModelsPromoChangedEvent,
  useOpenWorkModelsPromoEligibility,
} from "../../cloud/openwork-models-promo";

const DOCS_URL = "https://openworklabs.com/docs";
const BOOT_STARTED_AT = Date.now();
const INITIALIZING_MS = 15_000;

type StatusDotVariant = "connected" | "loading" | "partial" | "disconnected";

function StatusDot({ variant }: { variant: StatusDotVariant }) {
  return (
    <PublicPart path="sidebar.account.indicator" value={{ variant }}>
      <span className="relative flex size-2 shrink-0 items-center justify-center">
        {variant === "loading" ? (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-amber-9/35" />
        ) : null}
        <span
          className={cn(
            "relative inline-flex size-2 rounded-full",
            variant === "connected" && "bg-green-9",
            variant === "loading" && "bg-amber-9",
            variant === "partial" && "bg-amber-9",
            variant === "disconnected" && "bg-red-9",
          )}
        />
      </span>
    </PublicPart>
  );
}

type RuntimeStatus = {
  variant: StatusDotVariant;
  label: string;
  detail: string | null;
};

type RuntimeStatusInput = {
  clientConnected: boolean;
  openworkServerStatus: OpenworkServerStatus;
  initializing: boolean;
  reloadBusy?: boolean;
  reloadError?: string | null;
};

export function resolveRuntimeStatus(input: RuntimeStatusInput): RuntimeStatus {
  if (input.reloadBusy) {
    return {
      variant: "loading",
      label: t("status.reloading_config"),
      detail: t("config.reload_now_desc"),
    };
  }
  if (input.reloadError) {
    return { variant: "disconnected", label: t("system.reload_failed"), detail: input.reloadError };
  }
  if (input.openworkServerStatus === "disconnected" && input.initializing) {
    return {
      variant: "loading",
      label: t("session.preparing_workspace"),
      detail: t("session.loading_detail"),
    };
  }
  if (input.clientConnected) {
    return { variant: "connected", label: t("status.ready_for_tasks"), detail: null };
  }
  if (input.openworkServerStatus === "limited") {
    return { variant: "partial", label: t("status.limited_mode"), detail: t("status.limited_hint") };
  }
  return {
    variant: "disconnected",
    label: t("status.disconnected_label"),
    detail: t("status.disconnected_hint"),
  };
}

function connectDotVariant(status: OpenWorkConnectStatus): StatusDotVariant {
  if (status.state === "ready") return "connected";
  if (status.state === "checking") return "loading";
  return "disconnected";
}

export function resolveCollapsedStatus(
  runtime: RuntimeStatus | null,
  connect: OpenWorkConnectStatus | null,
): RuntimeStatus | null {
  if (runtime && runtime.variant !== "connected") return runtime;
  if (connect && connect.state === "needs_attention") {
    return {
      variant: "disconnected",
      label: `OpenWork Connect: ${connect.label}`,
      detail: connect.description,
    };
  }
  if (runtime) return runtime;
  if (connect) {
    return {
      variant: connectDotVariant(connect),
      label: `OpenWork Connect: ${connect.label}`,
      detail: connect.description,
    };
  }
  return null;
}

function accountInitials(name: string | null, email: string) {
  const source = name?.trim() || email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function useOpenWorkModelsPromoVisible(hasOpenWorkModels: boolean) {
  const { config } = useShellConfig();
  const eligible = useOpenWorkModelsPromoEligibility();
  const [hidden, setHidden] = useState(isOpenWorkModelsPromoHidden);

  useEffect(() => {
    const sync = () => setHidden(isOpenWorkModelsPromoHidden());
    window.addEventListener(openWorkModelsPromoChangedEvent, sync);
    return () => window.removeEventListener(openWorkModelsPromoChangedEvent, sync);
  }, []);

  return eligible && config.cloudSignin && !hasOpenWorkModels && !hidden;
}

export type AccountStatusMenuProps = {
  clientConnected: boolean;
  openworkServerStatus: OpenworkServerStatus;
  developerMode: boolean;
  showConnectionStatus: boolean;
  showWorkspaceStatus?: boolean;
  providerConnectedIds: string[];
  mcpConnectedCount: number;
  reloadBusy?: boolean;
  reloadError?: string | null;
  openWorkConnectState?: SessionCloudMcpMaintenanceState;
  showSettingsButton?: boolean;
  onOpenAccountSettings?: () => void;
  onOpenComputers?: () => void;
  onSignOut?: () => void;
  onOpenDiagnostics?: () => void;
  onSendFeedback?: () => void;
  directSignIn?: boolean;
};

export function AccountStatusMenu(props: AccountStatusMenuProps) {
  const organization = useOrganizationNavigation();
  const denAuth = useDenAuth();
  const display = useControlPlaneDisplay({ brandAppName: useOrgRestrictions().brandAppName });
  const platform = usePlatform();
  const navigate = useNavigate();
  const { config: shellConfig } = useShellConfig();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cloudSignIn = useCloudSignIn();
  const recordSignInReturn = useRecordSignInReturnForPaste();
  const manualCode = useManualSignInCode({ onBeforeExchange: recordSignInReturn });
  const pasteCode = manualCode.code;
  const pasteBusy = manualCode.busy;
  const pasteError = manualCode.error;
  const [manualAuthOpen, setManualAuthOpen] = useState(false);
  const [initializing, setInitializing] = useState(
    () => Date.now() - BOOT_STARTED_AT < INITIALIZING_MS,
  );

  const hasOpenWorkModels = useMemo(
    () => hasOpenWorkModelsProvider(props.providerConnectedIds),
    [props.providerConnectedIds],
  );
  const promoVisible = useOpenWorkModelsPromoVisible(hasOpenWorkModels);

  useEffect(() => {
    if (!initializing) return;
    const remaining = Math.max(0, INITIALIZING_MS - (Date.now() - BOOT_STARTED_AT));
    const timeout = window.setTimeout(() => setInitializing(false), remaining);
    return () => window.clearTimeout(timeout);
  }, [initializing]);

  const openSettings = props.onOpenAccountSettings;
  const openDocs = useCallback(() => platform.openLink(DOCS_URL), [platform]);
  const controlSettingsBlocked = useDesktopRestriction("allowControlSettings");

  const docsControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "status.docs.open",
    label: "Open OpenWork docs",
    description: "Open the documentation from the account menu.",
    sideEffect: "external",
    targetRef: triggerRef,
    execute: openDocs,
  }), [openDocs]);
  useControlAction(docsControlAction);

  const feedbackControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "status.feedback.open",
    label: "Send feedback",
    description: "Open the OpenWork feedback surface from the account menu.",
    sideEffect: "external",
    disabled: !props.onSendFeedback,
    targetRef: triggerRef,
    execute: () => props.onSendFeedback?.(),
  }), [props.onSendFeedback]);
  useControlAction(feedbackControlAction);

  const settingsControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "status.settings.open",
    label: "Open settings from the account menu",
    description: "Use the account menu in the sidebar footer.",
    sideEffect: "navigation",
    disabled: props.showSettingsButton === false || !openSettings,
    targetRef: triggerRef,
    execute: () => openSettings?.(),
  }), [openSettings, props.showSettingsButton]);
  useControlAction(settingsControlAction);

  const user = denAuth.user;
  const signedIn = denAuth.isSignedIn && user !== null;
  const restoringSession = isDenSessionRestoring({
    status: denAuth.status,
    hasUser: user !== null,
  });
  const serverLabel = display.serviceName;
  const accountLabel = signedIn
    ? user.name?.trim() || user.email
    : restoringSession ? serverLabel : "Sign in";
  const accountDetail = signedIn
    ? serverLabel
    : restoringSession ? "Restoring your session" : t("den.service_sync", { service: display.serviceName });

  const runtimeStatus = props.showConnectionStatus
    ? resolveRuntimeStatus({
      clientConnected: props.clientConnected,
      openworkServerStatus: props.openworkServerStatus,
      initializing,
      reloadBusy: props.reloadBusy,
      reloadError: props.reloadError,
    })
    : null;
  const connectStatus = props.showWorkspaceStatus === false ? null : resolveOpenWorkConnectStatus(
    denAuth.isSignedIn
      || (denAuth.status === "checking" && Boolean(readDenSettings().authToken?.trim())),
    props.openWorkConnectState,
  );
  const connectNeedsAttention = connectStatus?.state === "needs_attention";
  const collapsedStatus = resolveCollapsedStatus(runtimeStatus, connectStatus);
  const showStatus = shellConfig.statusBar && (runtimeStatus !== null || connectStatus !== null);

  const openSignIn = () => {
    cloudSignIn();
  };

  const submitPastedCode = async () => {
    await manualCode.submit();
  };

  const logOut = () => {
    const settings = readDenSettings();
    if (settings.authToken) {
      void createDenClient({
        baseUrl: settings.baseUrl,
        token: settings.authToken,
      })
        .signOut()
        .catch(() => undefined);
    }
    clearDenSession();
    void denAuth.refresh();
  };

  const manualFields = !signedIn && !restoringSession && manualAuthOpen ? (
    <>
      <PublicPart path="sidebar.account.manual.code" value={{}} active={false}>
        {!props.directSignIn ? (
          <label htmlFor="account-paste-signin-code" className="text-[11px] text-muted-foreground">
            {t("den.signin_link_label")}
          </label>
        ) : null}
        <Input
          id={props.directSignIn ? undefined : "account-paste-signin-code"}
          aria-label={props.directSignIn ? t("den.signin_link_label") : undefined}
          value={pasteCode}
          onChange={(event) => manualCode.setCode(event.currentTarget.value)}
          placeholder={t("den.signin_link_placeholder")}
          className={props.directSignIn ? "h-8 text-sm" : "h-11 text-base lg:h-9 lg:text-sm"}
          disabled={pasteBusy}
        />
      </PublicPart>
      <PublicPart path="sidebar.account.manual.submit" value={{}} active={false}>
        <Button
          type="button"
          size="sm"
          className={props.directSignIn ? undefined : "h-11 max-lg:h-11"}
          disabled={pasteBusy || !pasteCode.trim()}
          onClick={() => void submitPastedCode()}
        >
          {pasteBusy ? t("den.finishing") : t("den.finish_signin")}
        </Button>
      </PublicPart>
      {pasteError ? <p className="text-[11px] text-destructive">{pasteError}</p>
        : props.directSignIn ? null : <p className="text-[11px] leading-snug text-muted-foreground">{t("den.signin_link_hint")}</p>}
    </>
  ) : null;

  return (
    <div className="flex w-full items-center gap-1">
    <DropdownMenu>
      {props.directSignIn && !signedIn && !restoringSession ? (
        <PublicPart path="sidebar.account.signIn" value={{}} active={false}>
          <button
            ref={triggerRef}
            type="button"
            data-testid="account-status-menu"
            data-runtime-state={runtimeStatus?.variant}
            data-connect-state={connectStatus?.state}
            className="group flex min-w-0 flex-1 items-center gap-2 rounded-lg ps-1.5 pe-2 py-1.5 text-left transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-lg:min-h-11"
            onClick={openSignIn}
          >
            <span className="flex size-6 shrink-0 items-center justify-center text-sidebar-foreground">
              <OpenWorkMark className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] font-medium text-sidebar-foreground">Sign in</span>
              <span className="block truncate text-[10.5px] leading-tight text-muted-foreground">{serverLabel}</span>
            </span>
            <ArrowRight size={13} className="shrink-0 text-muted-foreground opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />
          </button>
        </PublicPart>
      ) : (
        <PublicPart path="sidebar.account.trigger" value={{}} anchor={triggerRef}>
          <DropdownMenuTrigger
            render={
              <button
                ref={triggerRef}
                type="button"
                data-testid="account-status-menu"
                data-runtime-state={runtimeStatus?.variant}
                data-connect-state={connectStatus?.state}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-lg ps-1.5 pe-2 py-1.5 text-left transition-colors hover:bg-sidebar-accent max-lg:min-h-11"
                aria-label={signedIn ? `${accountLabel} — account and status` : "Account and status"}
                title={connectNeedsAttention
                  ? openWorkConnectAttentionTitle(connectStatus.description)
                  : connectStatus
                    ? `${runtimeStatus ? `${runtimeStatus.label} · ` : ""}OpenWork Connect: ${connectStatus.label}`
                    : runtimeStatus?.label}
              >
                  {signedIn ? (
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[10px] font-semibold text-primary">
                      {accountInitials(user.name, user.email)}
                    </span>
                  ) : (
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground">
                      <UserRound size={13} />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] font-medium text-sidebar-foreground">
                      {accountLabel}
                    </span>
                    <span className="block truncate text-[10.5px] leading-tight text-muted-foreground">
                      {accountDetail}
                    </span>
                  </span>
                  {connectNeedsAttention ? (
                    <span className="flex size-4 shrink-0 items-center justify-center">
                      <StatusDot variant="disconnected" />
                    </span>
                  ) : null}
              </button>
            }
          />
        </PublicPart>
      )}
      <PublicPart path="sidebar.account.menu" value={{ label: "Account menu", Icon: MoreHorizontal }}>
        {({ label, Icon }) => <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label}><Icon size={14} /></Button>} />}
      </PublicPart>
      <DropdownMenuContent side="top" align="start" className={props.directSignIn ? cn("w-60", COMPACT_MENU_CONTENT_CLASS) : "w-72"}>
        {signedIn ? (
          <div className="px-2 py-1.5 text-[11px] text-muted-foreground">{user.email}</div>
        ) : null}
        {signedIn ? (
          <>
            <GatewayUsageMenuItem key={`${denAuth.verifiedIdentity?.organizationId}:${user.id}`} />
            <DropdownMenuSeparator />
          </>
        ) : null}

        {showStatus ? (
          <div className={props.directSignIn ? "flex flex-col gap-2 px-2 py-1.5" : "mx-1 mb-1 flex flex-col gap-2 rounded-lg bg-muted/50 p-2"}>
            {props.developerMode ? (
              <>
                {runtimeStatus ? (
                  <div className="flex items-start gap-2">
                    <span className="mt-1">
                      <StatusDot variant={runtimeStatus.variant} />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[11.5px] font-medium text-foreground">{runtimeStatus.label}</div>
                      {runtimeStatus.detail ? (
                        <div className="text-[10.5px] leading-tight text-muted-foreground">
                          {runtimeStatus.detail}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}
                {connectStatus ? (
                  <div data-testid="openwork-connect-status" className="flex items-start gap-2">
                    <span className="mt-1">
                      <StatusDot variant={connectDotVariant(connectStatus)} />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[11.5px] font-medium text-foreground">
                        {`OpenWork Connect: ${connectStatus.label}`}
                      </div>
                      <div className="text-[10.5px] leading-tight text-muted-foreground">
                        {connectStatus.description}
                      </div>
                    </div>
                  </div>
                ) : null}
              </>
            ) : collapsedStatus ? (
              <div data-testid="collapsed-status" className="flex items-start gap-2">
                <span className="mt-1">
                  <StatusDot variant={collapsedStatus.variant} />
                </span>
                <div className="min-w-0">
                  <div className="text-[11.5px] font-medium text-foreground">{collapsedStatus.label}</div>
                  {collapsedStatus.detail ? (
                    <div className="text-[10.5px] leading-tight text-muted-foreground">
                      {collapsedStatus.detail}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
            {props.showConnectionStatus && props.developerMode ? (
              <div className="text-[10.5px] leading-tight text-muted-foreground">
                {t("account.providers_connected", { count: props.providerConnectedIds.length })}
                {" · "}
                {t("account.mcp_connected", { count: props.mcpConnectedCount })}
                {` · ${t("status.developer_mode")}`}
              </div>
            ) : null}
          </div>
        ) : null}

        {connectNeedsAttention && !controlSettingsBlocked ? (
          <PublicPart path="sidebar.account.diagnostics" value={{ label: "Run diagnostics", Icon: Stethoscope }}>
            {({ label, Icon }) => (
              <DropdownMenuItem
                onClick={() => props.onOpenDiagnostics
                  ? props.onOpenDiagnostics()
                  : navigate(props.developerMode ? "/settings/debug" : "/settings/advanced/agent-access")}
              >
                <Icon className="size-3.5" />
                {label}
              </DropdownMenuItem>
            )}
          </PublicPart>
        ) : null}
        {promoVisible ? (
          <PublicPart path="sidebar.account.models" value={{ label: "OpenWork Models", Icon: Sparkles }}>
            {({ label, Icon }) => (
              <DropdownMenuItem
                onClick={() => {
                  hideOpenWorkModelsPromo();
                  if (!denAuth.isSignedIn) {
                    navigate("/settings/cloud-account");
                    markDesktopSignInInitiated();
                  }
                  platform.openLink(getOpenWorkModelsActionUrl(denAuth.isSignedIn));
                }}
              >
                <Icon className={props.directSignIn ? "size-3.5" : "size-3.5 text-blue-11"} />
                {props.directSignIn ? label : (
                  <span className="flex min-w-0 flex-col">
                    <span>{label}</span>
                    <span className="text-[10.5px] text-muted-foreground">hosted frontier models</span>
                  </span>
                )}
              </DropdownMenuItem>
            )}
          </PublicPart>
        ) : null}
        {(connectNeedsAttention && !controlSettingsBlocked) || promoVisible ? <DropdownMenuSeparator /> : null}

        {props.onOpenComputers ? (
          <PublicPart path="sidebar.account.computers" value={{ label: "My Computers", Icon: Monitor }}>
            {({ label, Icon }) => <DropdownMenuItem onClick={props.onOpenComputers}><Icon className="size-3.5" />{label}</DropdownMenuItem>}
          </PublicPart>
        ) : null}
        {props.showSettingsButton !== false ? (
          <PublicPart path="sidebar.account.settings" active={!controlSettingsBlocked} value={{ label: controlSettingsBlocked ? t("settings.tab_cloud_account") : t("status.settings"), Icon: Settings }}>
            {({ label, Icon }) => <DropdownMenuItem onClick={openSettings}><Icon className="size-3.5" />{label}</DropdownMenuItem>}
          </PublicPart>
        ) : null}
        {organization && !controlSettingsBlocked ? (
          <PublicPart path="sidebar.account.organization" value={{ label: t("status.organization_setting"), Icon: Building2 }}>
            {({ label, Icon }) => (
              <DropdownMenuItem onClick={() => organization.open()} onPointerEnter={organization.warm} onPointerLeave={organization.cancel} onFocus={organization.warm} onBlur={organization.cancel}>
                <Icon className="size-3.5" />
                {label}
              </DropdownMenuItem>
            )}
          </PublicPart>
        ) : null}
        {shellConfig.docsButton ? (
          <PublicPart path="sidebar.account.docs" value={{ label: t("status.docs"), Icon: BookOpen }}>
            {({ label, Icon }) => <DropdownMenuItem onClick={openDocs}><Icon className="size-3.5" />{label}</DropdownMenuItem>}
          </PublicPart>
        ) : null}
        {shellConfig.feedbackButton && props.onSendFeedback ? (
          <PublicPart path="sidebar.account.feedback" value={{ label: t("status.feedback"), Icon: MessageCircleMore }}>
            {({ label, Icon }) => <DropdownMenuItem onClick={props.onSendFeedback}><Icon className="size-3.5" />{label}</DropdownMenuItem>}
          </PublicPart>
        ) : null}
        {signedIn ? (
          <PublicPart path="sidebar.account.signOut" value={{}} active={false}>
            <DropdownMenuItem onClick={props.onSignOut ?? logOut}>
              <LogOut className="size-3.5" />
              Log out
            </DropdownMenuItem>
          </PublicPart>
        ) : restoringSession ? null : props.directSignIn ? (
          <>
            <DropdownMenuSeparator />
            <PublicPart path="sidebar.account.manual.toggle" value={{ expanded: manualAuthOpen }}>
              <DropdownMenuItem closeOnClick={false} aria-expanded={manualAuthOpen} aria-controls="account-manual-auth-panel" onClick={() => setManualAuthOpen((open) => !open)}>
                <KeyRound className="size-3.5" />
                {manualAuthOpen ? t("den.hide_signin_code") : t("den.paste_signin_code")}
              </DropdownMenuItem>
            </PublicPart>
            {manualFields ? (
              <PublicPart path="sidebar.account.manual.panel" value={{}} active={false}>
                <div
                  id="account-manual-auth-panel"
                  className="flex flex-col gap-2 px-2 pb-2 pt-1"
                  onPointerDown={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  {manualFields}
                </div>
              </PublicPart>
            ) : null}
          </>
        ) : (
          <PublicPart path="sidebar.account.manual.panel" value={{}} active={false}>
            <div
              className="flex flex-col gap-2 px-2 py-2"
              onPointerDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <PublicPart path="sidebar.account.signIn" value={{}} active={false}>
                <Button
                  type="button"
                  className="h-11 w-full justify-between px-3 text-sm"
                  onClick={openSignIn}
                  data-testid="account-cloud-signin-button"
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <UserRound className="size-3.5" />
                    <span className="truncate">{t("den.service_signin", { service: display.serviceName })}</span>
                  </span>
                  <ArrowUpRight className="size-3.5" />
                </Button>
              </PublicPart>
              <PublicPart path="sidebar.account.manual.toggle" value={{ expanded: manualAuthOpen }}>
                <button
                  type="button"
                  className="flex h-8 w-full items-center justify-between rounded-xl px-2 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                  onClick={() => setManualAuthOpen((open) => !open)}
                  aria-expanded={manualAuthOpen}
                  aria-controls="account-manual-auth-panel"
                >
                  <span>{manualAuthOpen ? t("den.hide_signin_code") : t("den.paste_signin_code")}</span>
                  {manualAuthOpen ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                </button>
              </PublicPart>
              {manualFields ? <div id="account-manual-auth-panel" className="flex flex-col gap-2">{manualFields}</div> : null}
            </div>
          </PublicPart>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
    </div>
  );
}
