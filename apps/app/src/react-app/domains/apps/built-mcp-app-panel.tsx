import { useRef, type ReactNode } from "react";
import { featureAnalytics } from "@/app/lib/analytics";
import { McpAppFrame } from "@/components/chat/mcp-app-frame";
import { resolveExtensionIconSrc } from "@/react-app/design-system/extension-icon-src";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import type { McpAppPanelTab } from "../session/panel/panel-tab-store";
import { BuiltAppShareButton } from "./built-app-share-button";
import { BuiltAppPinButton } from "./built-app-pin-button";
import { builtAppSummary } from "./built-mcp-app-model";
import { ArtifactWindow, WindowActions } from "@/react-app/shell/artifact-window";

export function BuiltMcpAppPanel({
  tab,
  onClose,
}: {
  tab: McpAppPanelTab;
  onClose: () => void;
}) {
  const summary = builtAppSummary(tab.part);
  const opened = useRef(false);
  const renderPreview = (popOutControl: ReactNode, floating: boolean) => {
    const actions = <>
      <BuiltAppPinButton appId={tab.appId} />
      {!tab.origin.readOnly && summary ? (
        <BuiltAppShareButton
          appId={tab.appId}
          pluginId={summary.pluginId}
          title={summary.title}
        />
      ) : (
        <PublicPart path="catalog.preview.share" value={{ label: "Share", disabled: true }}>
          {({ label }) => <Button variant="ghost" size="sm" disabled>{label}</Button>}
        </PublicPart>
      )}
    </>;
    return <section
      className="min-h-0 flex-1 overflow-y-auto"
      aria-label={`${tab.label} preview`}
      data-built-app-preview={tab.appId}
    >
      {floating ? <WindowActions>{actions}</WindowActions> : <PublicPart path="catalog.preview.toolbar" value={{ floating, readOnly: Boolean(tab.origin.readOnly), updating: Boolean(tab.updating) }}>
        <header className="flex h-10 items-center justify-between border-b px-3">
          <div className="flex min-w-0 items-center gap-2">
            <img src={resolveExtensionIconSrc("/openwork-mark.svg")} alt="" className="size-4 dark:invert" />
            <span className="truncate text-sm font-medium">{tab.label}</span>
            <PublicPart path="catalog.preview.status" value={{ label: tab.updating ? "Updating" : "Ready", updating: Boolean(tab.updating) }}>
              {({ label }) => <span role="status" className={`shrink-0 text-xs ${tab.updating ? "text-muted-foreground" : "text-emerald-700 dark:text-emerald-400"}`}>{label}</span>}
            </PublicPart>
          </div>
          <div className="flex items-center gap-1">
            {actions}
            {popOutControl}
            <PublicPart path="catalog.preview.close" value={{ Icon: X, label: "Close panel" }}>
              {({ Icon, label }) => <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClose}>
                <Icon className="size-4" />
              </Button>}
            </PublicPart>
          </div>
        </header>
      </PublicPart>}
      <div className={`p-3 ${tab.updating ? "opacity-60" : ""}`} aria-busy={tab.updating || undefined}>
        <McpAppFrame part={tab.part} origin={tab.origin} onReady={() => {
          if (opened.current) return;
          opened.current = true;
          featureAnalytics.artifactOpened();
        }} />
      </div>
    </section>;
  };
  return <ArtifactWindow title={tab.label}
    artifactKey={JSON.stringify([tab.id, tab.origin.workspaceId, tab.origin.sessionId, tab.origin.client.baseUrl, tab.origin.readOnly])}>
    {renderPreview}
  </ArtifactWindow>;
}
