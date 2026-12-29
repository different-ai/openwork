import { useRef, type ReactNode } from "react";
import { featureAnalytics } from "@/app/lib/analytics";
import { McpAppFrame } from "@/components/chat/mcp-app-frame";
import { resolveExtensionIconSrc } from "@/react-app/design-system/extension-icon-src";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { McpAppPanelTab } from "../session/panel/panel-tab-store";
import { BuiltAppShareButton } from "./built-app-share-button";
import { BuiltAppPinButton } from "./built-app-pin-button";
import { builtAppSummary } from "./built-mcp-app-model";
import { ArtifactWindow } from "@/react-app/shell/artifact-window";
import { t } from "@/i18n";

export function BuiltMcpAppPanel({
  tab,
  onClose,
}: {
  tab: McpAppPanelTab;
  onClose: () => void;
}) {
  const summary = builtAppSummary(tab.part);
  const opened = useRef(false);
  const renderPreview = (popOutControl: ReactNode, floating: boolean) => (
    <section
      className="min-h-0 flex-1 overflow-y-auto"
      aria-label={t("apps.preview", { label: tab.label })}
      data-built-app-preview={tab.appId}
    >
      <header className="flex h-10 items-center justify-between border-b px-3">
        <div className="flex min-w-0 items-center gap-2">
          <img src={resolveExtensionIconSrc("/openwork-mark.svg")} alt="" className="size-4 dark:invert" />
          {floating ? null : <span className="truncate text-sm font-medium">{tab.label}</span>}
          <span role="status" className={`shrink-0 text-xs ${tab.updating ? "text-muted-foreground" : "text-emerald-700 dark:text-emerald-400"}`}>{tab.updating ? t("common.updating") : t("connect.row_chip_ready")}</span>
        </div>
        <div className="flex items-center gap-1">
          <BuiltAppPinButton appId={tab.appId} />
          {!tab.origin.readOnly && summary ? (
            <BuiltAppShareButton
              appId={tab.appId}
              pluginId={summary.pluginId}
              title={summary.title}
            />
          ) : (
            <Button variant="ghost" size="sm" disabled>
              {t("extensions.add_plugin_share")}
            </Button>
          )}
          {popOutControl}
          {floating ? null : <Button variant="ghost" size="icon-sm" aria-label={t("agents.desktop_close")} onClick={onClose}>
            <X className="size-4" />
          </Button>}
        </div>
      </header>
      <div className={`p-3 ${tab.updating ? "opacity-60" : ""}`} aria-busy={tab.updating || undefined}>
        <McpAppFrame part={tab.part} origin={tab.origin} onReady={() => {
          if (opened.current) return;
          opened.current = true;
          featureAnalytics.artifactOpened();
        }} />
      </div>
    </section>
  );
  return <ArtifactWindow title={tab.label}
    artifactKey={JSON.stringify([tab.id, tab.origin.workspaceId, tab.origin.sessionId, tab.origin.client.baseUrl, tab.origin.readOnly])}>
    {renderPreview}
  </ArtifactWindow>;
}
