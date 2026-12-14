import type { ArtifactViewAction, ArtifactViewChrome } from "@openwork/artifacts";
import { Download, Ellipsis, ExternalLink, Link, Share, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { SidePaneToolbar } from "@/react-app/design-system/side-pane-frame";

const ACTIONS = {
  "open-tab": { icon: ExternalLink, label: "agents.artifact_open_tab" },
  download: { icon: Download, label: "agents.artifact_download" },
  "copy-link": { icon: Link, label: "agents.artifact_copy_link" },
  share: { icon: Share, label: "agents.artifact_share" },
} as const;

function runAction(action: ArtifactViewAction) {
  void action.run().then(() => {
    if (action.id === "copy-link") toast.success(t("agents.artifact_link_copied"));
  });
}

export function AgentArtifactChrome({ chrome, onClose }: { chrome: ArtifactViewChrome; onClose: () => void }) {
  return (
    <TooltipProvider delay={1000}>
      <SidePaneToolbar data-agent-artifact-toolbar="" className="gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 ps-1">
          <h3 className="min-w-0 truncate text-sm font-medium text-foreground">{chrome.title}</h3>
          <span className="shrink-0 text-xs text-muted-foreground" aria-live="polite">
            {chrome.justUpdated ? t("agents.artifact_updated") : ""}
          </span>
        </div>
        {chrome.actions.length ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={(
                <Button variant="ghost" size="icon-sm" aria-label={t("agents.artifact_actions")}>
                  <Ellipsis />
                </Button>
              )}
            />
            <DropdownMenuContent align="end">
              {chrome.actions.map((action) => {
                const { icon: Icon, label } = ACTIONS[action.id];
                return (
                  <DropdownMenuItem key={action.id} data-agent-artifact-action={action.id} onClick={() => runAction(action)}>
                    <Icon /> {t(label)}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={(
              <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={t("agents.artifact_close")}>
                <X />
              </Button>
            )}
          />
          <TooltipContent>{t("agents.artifact_close")}</TooltipContent>
        </Tooltip>
      </SidePaneToolbar>
    </TooltipProvider>
  );
}
