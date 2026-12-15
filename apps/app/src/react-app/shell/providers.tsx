/** @jsxImportSource react */
import { useEffect, type ReactNode } from "react";
import { useLocation } from "react-router";

import { Toaster } from "@/components/ui/sonner";

import { isWebDeployment } from "@/app/lib/openwork-deployment";
import { hydrateOpenworkServerSettingsFromEnv } from "@/app/lib/openwork-server";
import { isDesktopRuntime } from "@/app/utils";
import { ConnectLinkProvider } from "@/react-app/domains/cloud/connect-link-provider";
import { useOrgFeature } from "@/react-app/domains/cloud/use-org-feature";
import { DenAuthProvider } from "@/react-app/domains/cloud/den-auth-provider";
import { AutoRejectedTurnRecoveryBridge } from "@/react-app/domains/cloud/auto-access-ui";
import { FreeAutoAnalyticsBridge } from "@/react-app/domains/cloud/free-auto-analytics-bridge";
import { AutomationRunnerBridge } from "@/react-app/domains/automations/automation-runner-bridge";
import { GlobalQueueDrainerBridge } from "@/react-app/domains/session/sync/global-queue-drainer-bridge";
import { BrandThemeProvider } from "@/react-app/domains/cloud/brand-theme";
import { DesktopConfigProvider } from "@/react-app/domains/cloud/desktop-config-provider";
import { RestrictionNoticeProvider } from "@/react-app/domains/cloud/restriction-notice-provider";
import { LocalProvider } from "@/react-app/kernel/local-provider";
import { KeepAwakeBridge } from "@/react-app/domains/session/status/keep-awake-bridge";
import { useDesktopFeature } from "@/react-app/domains/session/status/use-desktop-feature";
import { FileListPresentation, OfficeVisualReviewEnabled } from "@/lib/target-provider";
import { presentFileLists } from "@/react-app/domains/session/artifacts/file-list";
import { ClientlessFileActionsEnabled } from "@/react-app/design-system/clientless-file-action-provider";
import { ServerProvider } from "@/react-app/kernel/server-provider";
import { ArchitectureMismatchGate } from "./architecture-mismatch-gate";
import { BootStateProvider } from "./boot-state";
import { DesktopRuntimeBoot } from "./desktop-runtime-boot";
import { startDebugLogger, stopDebugLogger } from "./debug-logger";
import { resolveOpenworkConnection } from "./openwork-connection";
import { ReloadCoordinatorProvider } from "./reload-coordinator";
import { LinkOpenDialog } from "./link-open-dialog";
import { cloudChatWebLocation } from "./cloud-chat-web";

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

function FileActionFeatureProvider({ children }: AppProvidersProps) {
  const enabled = useDesktopFeature("unifiedFileActions");
  const officeVisualReview = useDesktopFeature("officeVisualReview");
  return (
    <OfficeVisualReviewEnabled.Provider value={officeVisualReview}>
      <FileListPresentation.Provider value={officeVisualReview ? presentFileLists : null}>
        <ClientlessFileActionsEnabled.Provider value={enabled}>{children}</ClientlessFileActionsEnabled.Provider>
      </FileListPresentation.Provider>
    </OfficeVisualReviewEnabled.Provider>
  );
}

export function EnterpriseAwareAppProviders({ children }: AppProvidersProps) {
  return (
    <>
      <DesktopRuntimeBoot />
      <ConnectLinkProvider>
        <DesktopConfigProvider>
          <BrandThemeProvider>
            <RestrictionNoticeProvider>
              <LocalProvider>
                <RunnerBridge />
                <GlobalQueueDrainerBridge />
                <AutoRejectedTurnRecoveryBridge />
                <FreeAutoAnalyticsBridge />
                <KeepAwakeBridge />
                <ReloadCoordinatorProvider><FileActionFeatureProvider>{children}</FileActionFeatureProvider></ReloadCoordinatorProvider>
                <LinkOpenDialog />
                <Toaster />
              </LocalProvider>
            </RestrictionNoticeProvider>
          </BrandThemeProvider>
        </DesktopConfigProvider>
      </ConnectLinkProvider>
    </>
  );
}

export function AppProviders({ children }: AppProvidersProps) {
  const location = useLocation();
  if (cloudChatWebLocation(location)) {
    return (
      <BootStateProvider>
        <DenAuthProvider>
          <DesktopConfigProvider>
            <LocalProvider>
              {children}
              <Toaster />
            </LocalProvider>
          </DesktopConfigProvider>
        </DenAuthProvider>
      </BootStateProvider>
    );
  }
  return <WorkspaceAppProviders>{children}</WorkspaceAppProviders>;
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
    <BootStateProvider>
      <ServerProvider defaultUrl={defaultUrl}>
        <ArchitectureMismatchGate>
          <DenAuthProvider>
            <EnterpriseAwareAppProviders>{children}</EnterpriseAwareAppProviders>
          </DenAuthProvider>
        </ArchitectureMismatchGate>
      </ServerProvider>
    </BootStateProvider>
  );
}
