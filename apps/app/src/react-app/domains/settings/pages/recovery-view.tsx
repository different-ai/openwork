/** @jsxImportSource react */
import { useMutation } from "@tanstack/react-query";
import { Info } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { revealDesktopItemInDir } from "@/app/lib/desktop";
import { isDesktopRuntime, isMacPlatform, isWindowsPlatform } from "@/app/utils";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { SettingsInset, SettingsNotice } from "../settings-section";
import {
  LayoutSectionItem,
  LayoutSectionItemDescription,
  LayoutSectionItemHeader,
  LayoutSectionItemHeaderActions,
  LayoutSectionItemTitle,
  LayoutStack,
} from "../settings-layout";

export type RecoveryViewProps = {
  anyActiveRuns: boolean;
  workspaceConfigPath: string;
  resetConfigBusy: boolean;
  onResetAppConfigDefaults: () => void | Promise<void>;
  configActionStatus: string | null;
  cacheRepairBusy: boolean;
  cacheRepairResult: string | null;
  onRepairOpencodeCache: () => void | Promise<void>;
  dockerCleanupBusy: boolean;
  dockerCleanupResult: string | null;
  onCleanupOpenworkDockerContainers: () => void | Promise<void>;
};

export function RecoveryView(props: RecoveryViewProps) {
  const revealConfigMutation = useMutation({
    mutationFn: (path: string) => revealDesktopItemInDir(path),
  });

  const desktop = isDesktopRuntime();
  const revealDisabled = !desktop || revealConfigMutation.isPending || !props.workspaceConfigPath;

  return (
    <LayoutStack>
      {!desktop && (
        <PublicPart path="settings.recovery.desktopRequired" value={{}}>
          <Alert>
            <Info />
            <AlertTitle>{t("settings.recovery_requires_desktop_title")}</AlertTitle>
            <AlertDescription>{t("settings.recovery_requires_desktop")}</AlertDescription>
          </Alert>
        </PublicPart>
      )}
      <LayoutSectionItem>
        <LayoutSectionItemHeader>
          <PublicPart path="settings.recovery.config.heading" value={{ label: t("settings.workspace_config_title") }}>
            {({ label }) => <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>}
          </PublicPart>
          <LayoutSectionItemDescription>{t("settings.workspace_config_desc")}</LayoutSectionItemDescription>
          <LayoutSectionItemHeaderActions>
            <PublicPart path="settings.recovery.config.reveal" value={{ disabled: revealDisabled }}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => revealConfigMutation.mutate(props.workspaceConfigPath)}
                disabled={revealDisabled}
              >
                {isWindowsPlatform()
                  ? t("workspace_list.reveal_explorer")
                  : isMacPlatform()
                    ? t("workspace_list.reveal_finder")
                    : t("workspace_list.reveal_file_manager")}
              </Button>
            </PublicPart>
            <PublicPart path="settings.recovery.config.reset" value={{ disabled: true }}>
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex" />}>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => void props.onResetAppConfigDefaults()}
                    disabled
                  >
                    {props.resetConfigBusy ? t("settings.resetting") : t("settings.reset_config_defaults")}
                  </Button>
                </TooltipTrigger>
                {props.anyActiveRuns && (
                  <TooltipContent>{t("settings.stop_runs_before_reset_config")}</TooltipContent>
                )}
              </Tooltip>
            </PublicPart>
          </LayoutSectionItemHeaderActions>
        </LayoutSectionItemHeader>

        <PublicPart path="settings.recovery.config.location" value={{ format: "monospace" }}>
          {({ format }) => (
            <SettingsInset className={cn("break-all text-[11px] text-muted-foreground", format === "monospace" && "font-mono")}>
              {props.workspaceConfigPath || t("settings.no_active_workspace")}
            </SettingsInset>
          )}
        </PublicPart>

        <PublicPart path="settings.recovery.config.unavailable" value={{}}>
          <Alert>
            <Info />
            <AlertDescription>{t("settings.recovery_reset_config_unavailable")}</AlertDescription>
          </Alert>
        </PublicPart>
        {revealConfigMutation.isError || props.configActionStatus ? (
          <SettingsNotice tone={revealConfigMutation.isError ? "error" : "neutral"}>
            {revealConfigMutation.isError
              ? revealConfigMutation.error?.message || t("mcp.reveal_config_failed")
              : props.configActionStatus}
          </SettingsNotice>
        ) : null}
      </LayoutSectionItem>

      <Separator />

      <LayoutSectionItem>
        <LayoutSectionItemHeader>
          <PublicPart path="settings.recovery.cache.heading" value={{ label: t("settings.opencode_cache") }}>
            {({ label }) => <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>}
          </PublicPart>
          <LayoutSectionItemDescription>{t("settings.opencode_cache_description")}</LayoutSectionItemDescription>
          <LayoutSectionItemHeaderActions>
            <PublicPart path="settings.recovery.cache.repair" value={{ disabled: true }}>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void props.onRepairOpencodeCache()}
                disabled
              >
                {props.cacheRepairBusy ? t("settings.repairing_cache") : t("settings.repair_cache")}
              </Button>
            </PublicPart>
          </LayoutSectionItemHeaderActions>
        </LayoutSectionItemHeader>

        <PublicPart path="settings.recovery.cache.unavailable" value={{}}>
          <Alert>
            <Info />
            <AlertDescription>{t("settings.recovery_cache_repair_unavailable")}</AlertDescription>
          </Alert>
        </PublicPart>
        {props.cacheRepairResult ? <SettingsNotice>{props.cacheRepairResult}</SettingsNotice> : null}
      </LayoutSectionItem>

      <Separator />

      <LayoutSectionItem>
        <LayoutSectionItemHeader>
          <PublicPart path="settings.recovery.containers.heading" value={{ label: t("settings.docker_containers_title") }}>
            {({ label }) => <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>}
          </PublicPart>
          <LayoutSectionItemDescription>{t("settings.docker_containers_desc")}</LayoutSectionItemDescription>
          <LayoutSectionItemHeaderActions>
            <PublicPart path="settings.recovery.containers.cleanup" value={{ disabled: true }}>
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex" />}>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => void props.onCleanupOpenworkDockerContainers()}
                    disabled
                  >
                    {props.dockerCleanupBusy
                      ? t("settings.removing_containers")
                      : t("settings.delete_containers")}
                  </Button>
                </TooltipTrigger>
                {desktop && props.anyActiveRuns && (
                  <TooltipContent>{t("settings.stop_runs_before_cleanup")}</TooltipContent>
                )}
              </Tooltip>
            </PublicPart>
          </LayoutSectionItemHeaderActions>
        </LayoutSectionItemHeader>

        <PublicPart path="settings.recovery.containers.unavailable" value={{}}>
          <Alert>
            <Info />
            <AlertDescription>{t("settings.recovery_docker_cleanup_unavailable")}</AlertDescription>
          </Alert>
        </PublicPart>
        {props.dockerCleanupResult ? <SettingsNotice>{props.dockerCleanupResult}</SettingsNotice> : null}
      </LayoutSectionItem>
    </LayoutStack>
  );
}
