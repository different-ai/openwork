/** @jsxImportSource react */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, type ReactNode } from "react";

import { Toaster } from "@/components/ui/sonner";

import { isWebDeployment } from "@/app/lib/openwork-deployment";
import { hydrateOpenworkServerSettingsFromEnv } from "@/app/lib/openwork-server";
import { isDesktopRuntime } from "@/app/utils";
import { ConnectLinkProvider } from "@/react-app/domains/cloud/connect-link-provider";
import { useOrgFeature } from "@/react-app/domains/cloud/use-org-feature";
import { McpAppDeviceContext } from "@/components/chat/mcp-app-origin";
import { AppDevices } from "@/react-app/design-system/mcp-app-devices";
import { connectMedia, permissionKey } from "@/react-app/kernel/mcp-app-media";
import { DenAuthProvider, useDenAuth } from "@/react-app/domains/cloud/den-auth-provider";
import { useSessionManagementStore } from "@/react-app/domains/session/sidebar/session-management-store";
import { CloudEngineRegistration } from "@/react-app/kernel/cloud-engine-registration";
import { AutoRejectedTurnRecoveryBridge } from "@/react-app/domains/cloud/auto-access-ui";
import { FreeAutoAnalyticsBridge } from "@/react-app/domains/cloud/free-auto-analytics-bridge";
import { AutomationRunnerBridge } from "@/react-app/domains/automations/automation-runner-bridge";
import { GlobalQueueDrainerBridge } from "@/react-app/domains/session/sync/global-queue-drainer-bridge";
import { BrandThemeProvider } from "@/react-app/domains/cloud/brand-theme";
import { DesktopConfigProvider } from "@/react-app/domains/cloud/desktop-config-provider";
import { RestrictionNoticeProvider } from "@/react-app/domains/cloud/restriction-notice-provider";
import { LocalProvider } from "@/react-app/kernel/local-provider";
import { KeepAwakeBridge } from "@/react-app/domains/session/status/keep-awake-bridge";
import { useDesktopFeature, useResolvedDesktopFeature } from "@/react-app/domains/session/status/use-desktop-feature";
import { FileListPresentation, OfficeVisualReviewEnabled } from "@/lib/target-provider";
import { presentFileLists } from "@/react-app/domains/session/artifacts/file-list";
import { ServerProvider } from "@/react-app/kernel/server-provider";
import { ArchitectureMismatchGate } from "./architecture-mismatch-gate";
import { BootStateProvider } from "./boot-state";
import { DesktopRuntimeBoot } from "./desktop-runtime-boot";
import { startDebugLogger, stopDebugLogger } from "./debug-logger";
import { installHostedWebRuntimeSource } from "./hosted-web-runtime-source";
import { CloudRuntimeEndedNotice } from "./cloud-runtime-ended-notice";
import { resolveOpenworkConnection } from "./openwork-connection";
import { ReloadCoordinatorProvider } from "./reload-coordinator";
import { LinkOpenDialog } from "./link-open-dialog";
import { ShellConfigProvider } from "./shell-config";

installHostedWebRuntimeSource();

function clearCloudProjects(scope: string) {
  useSessionManagementStore.getState().replaceWorkspaceGroups(scope, { groups: [], assignments: {} });
}

export function resolveDefaultServerUrl(): string {
  if (isDesktopRuntime()) return "http://127.0.0.1:4096";

  const openworkUrl =
    typeof import.meta.env?.VITE_OPENWORK_URL === "string"
      ? import.meta.env.VITE_OPENWORK_URL.trim()
      : "";
  if (openworkUrl) {
    const baseUrl = openworkUrl === "/api/openwork" && typeof window !== "undefined"
      ? new URL(openworkUrl, window.location.origin).href
      : openworkUrl;
    return `${baseUrl.replace(/\/+$/, "")}/opencode`;
  }

  if (isWebDeployment() && import.meta.env.PROD && typeof window !== "undefined") {
    return `${window.location.origin}/opencode`;
  }

  const envUrl =
    typeof import.meta.env?.VITE_OPENCODE_URL === "string"
      ? import.meta.env.VITE_OPENCODE_URL.trim()
      : "";
  return envUrl || "http://127.0.0.1:4096";
}

type AppProvidersProps = {
  children: ReactNode;
};

function RunnerBridge() {
  const computersEnabled = useOrgFeature("computers", { desktopOnly: true });
  return <AutomationRunnerBridge computersEnabled={computersEnabled} />;
}

function AppPermissionProvider({ children }: AppProvidersProps) {
  const { verifiedIdentity, status } = useDenAuth();
  const policy = useMemo(() => ({
    connect: connectMedia,
    Controls: AppDevices,
    storageKey: (connection: string, managed: boolean) => verifiedIdentity || (status === "signed_out" && !managed)
      ? permissionKey(verifiedIdentity, connection) : undefined,
  }), [status, verifiedIdentity]);
  return <McpAppDeviceContext.Provider value={policy}>{children}</McpAppDeviceContext.Provider>;
}

function OfficeVisualReviewProvider({ children }: AppProvidersProps) {
  const officeVisualReview = useDesktopFeature("officeVisualReview");
  return (
    <OfficeVisualReviewEnabled.Provider value={officeVisualReview}>
      <FileListPresentation.Provider value={officeVisualReview ? presentFileLists : null}>
        {children}
      </FileListPresentation.Provider>
    </OfficeVisualReviewEnabled.Provider>
  );
}

export type AppRuntime = "workspace" | "durable";

function MemberAppProviders({ children }: AppProvidersProps) {
  return (
    <LocalProvider>
      <ShellConfigProvider>{children}</ShellConfigProvider>
      <Toaster />
    </LocalProvider>
  );
}

function WorkspaceBridges({ children }: AppProvidersProps) {
  const phonePasskeys = useResolvedDesktopFeature("browserPhonePasskeys");
  useQuery({
    queryKey: ["desktop", "browser", "phone-passkeys", phonePasskeys],
    queryFn: ({ signal }) => (signal.aborted ? false : window.__OPENWORK_ELECTRON__?.browser?.setPhonePasskeysEnabled?.(phonePasskeys === true) ?? false),
    enabled: isDesktopRuntime() && phonePasskeys !== undefined,
    networkMode: "always",
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  return (
    <>
      <RunnerBridge />
      <GlobalQueueDrainerBridge />
      <AutoRejectedTurnRecoveryBridge />
      <FreeAutoAnalyticsBridge />
      <KeepAwakeBridge />
      <ReloadCoordinatorProvider><AppPermissionProvider><OfficeVisualReviewProvider>{children}</OfficeVisualReviewProvider></AppPermissionProvider></ReloadCoordinatorProvider>
      <LinkOpenDialog />
    </>
  );
}

export function AppProviders({ children, runtime }: AppProvidersProps & { runtime: AppRuntime }) {
  const workspace = runtime === "workspace";
  const app = <MemberAppProviders>{workspace ? <WorkspaceBridges>{children}</WorkspaceBridges> : children}</MemberAppProviders>;
  const configured = <DesktopConfigProvider>{workspace ? (
    <BrandThemeProvider><RestrictionNoticeProvider>{app}</RestrictionNoticeProvider></BrandThemeProvider>
  ) : app}</DesktopConfigProvider>;
  const member = <DenAuthProvider>
    <CloudEngineRegistration onRelease={clearCloudProjects} />
    <CloudRuntimeEndedNotice />
    {workspace ? <>
      <DesktopRuntimeBoot />
      <ConnectLinkProvider>{configured}</ConnectLinkProvider>
    </> : configured}
  </DenAuthProvider>;
  return <BootStateProvider>{workspace ? <WorkspaceAppProviders>{member}</WorkspaceAppProviders> : member}</BootStateProvider>;
}

function WorkspaceAppProviders({ children }: AppProvidersProps) {
  hydrateOpenworkServerSettingsFromEnv();

  useEffect(() => {
    startDebugLogger({
      serverUrl: async () => (await resolveOpenworkConnection()).normalizedBaseUrl,
    });
    return () => {
      stopDebugLogger();
    };
  }, []);

  const defaultUrl = resolveDefaultServerUrl();
  return (
    <ServerProvider defaultUrl={defaultUrl}>
      <ArchitectureMismatchGate>{children}</ArchitectureMismatchGate>
    </ServerProvider>
  );
}
