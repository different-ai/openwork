import { useState } from "react";
import { useNavigate } from "react-router";
import { Progress as ProgressPrimitive } from "@base-ui/react/progress";
import { Check, Lock, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { ProgressIndicator, ProgressTrack } from "@/components/ui/progress";
import { useOpenOrganizationPage } from "@/react-app/infra/organization-navigation";
import { readDenSettings } from "@/app/lib/den";
import { cn } from "@/lib/utils";
import { usePlatform } from "../../../kernel/platform";
import { useOrgFeature } from "../use-org-feature";
import { activationCardModel, type ActivationRow, type ActivationRowAction } from "./activation-model";
import { useActivation } from "./use-activation";
import { t } from "@/i18n";

export function ActivationCard({ onOpenExtensions, onOpenArtifacts, onOpenAutomations }: {
  onOpenExtensions: () => void;
  onOpenArtifacts?: () => void;
  onOpenAutomations?: () => void;
}) {
  const { state, hidden, hide } = useActivation();
  const onboardingImprovement = useOrgFeature("onboardingImprovement");
  const model = activationCardModel(state, { hidden, onboardingImprovement });
  const navigate = useNavigate();
  const manage = useOpenOrganizationPage(usePlatform().openLink);
  const [open, setOpen] = useState(false);
  if (model.presentation === "hidden") return null;

  const openDestination = (onOpen: () => void) => {
    setOpen(false);
    onOpen();
  };

  const act = (action: ActivationRowAction) => {
    setOpen(false);
    if (action === "invite") manage(readDenSettings().baseUrl, "members");
    else if (action === "gateway") navigate("/settings/ai?share=1");
    else if (action === "provider") navigate("/settings/ai");
    else onOpenExtensions();
  };

  const label = model.presentation === "next" && model.next ? t("cloud.get_set_up_next", { next: model.next }) : t("cloud.get_set_up_of", { done: model.done, total: model.total });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        data-testid="activation-card"
        aria-label={label}
        className={cn(
          "mb-1 flex w-full min-w-0 flex-col gap-1.5 rounded-lg px-2.5 text-start text-sidebar-foreground transition-colors duration-150 hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-data-[collapsible=icon]:hidden",
          model.presentation === "full" ? "bg-sidebar-accent/60 py-2" : "py-1.5",
        )}
      >
        {model.presentation === "full" ? (
          <>
            <span className="flex items-center gap-2 text-[13px] font-medium leading-4">
              <span className="flex-1 truncate">{t("cloud.get_set_up")}</span>
              <span className="text-xs font-normal tabular-nums text-muted-foreground">{t("cloud.of", { done: model.done, total: model.total })}</span>
            </span>
            <ProgressPrimitive.Root value={model.done} max={model.total} aria-label={t("cloud.setup_progress")}>
              <ProgressTrack className="h-1 bg-sidebar-border">
                <ProgressIndicator className="rounded-full" />
              </ProgressTrack>
            </ProgressPrimitive.Root>
            {!onboardingImprovement && model.next ? <span className="truncate text-xs leading-4 text-muted-foreground">{t("cloud.next", { next: model.next })}</span> : null}
          </>
        ) : (
          <span className="truncate text-xs leading-4 text-muted-foreground">{t("cloud.next", { next: model.next ?? "" })}</span>
        )}
      </PopoverTrigger>
      <PopoverContent side="right" align="end" sideOffset={8} collisionPadding={12} className="w-80 gap-0 rounded-2xl p-1.5" data-testid="activation-popover">
        <div className="flex items-center gap-2 px-2 pb-1.5 pt-1">
          <PopoverTitle className="flex-1 text-sm font-semibold">{t("cloud.get_set_up")}</PopoverTitle>
          <span className="text-xs tabular-nums text-muted-foreground">{t("cloud.of", { done: model.done, total: model.total })}</span>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t("cloud.setup_options")} />}>
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => { setOpen(false); hide(); }}>{t("plugins.hide_setup")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <ol className="flex flex-col">
          {model.rows.map((row) => <ActivationStepRow key={row.id} row={row} onAction={act} />)}
        </ol>
        {onboardingImprovement && (onOpenArtifacts || onOpenAutomations) ? (
          <div aria-label={t("cloud.optional_destinations")} role="group" className="flex flex-wrap items-center gap-x-1 border-t border-border px-2 pt-1">
            <span className="mr-1 text-xs text-muted-foreground">{t("cloud.optional")}</span>
            {onOpenArtifacts ? <Button variant="ghost" size="xs" onClick={() => openDestination(onOpenArtifacts)}>{t("extensions.filter_apps")}</Button> : null}
            {onOpenAutomations ? <Button variant="ghost" size="xs" onClick={() => openDestination(onOpenAutomations)}>{t("common.automations")}</Button> : null}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function ActivationStepRow({ row, onAction }: { row: ActivationRow; onAction: (action: ActivationRowAction) => void }) {
  const { action } = row;
  return (
    <li
      data-testid={`activation-step-${row.id}`}
      data-state={row.state}
      className="flex min-h-11 items-center gap-2.5 border-t border-border px-2 py-1.5 first:border-t-0"
    >
      {row.state === "done" ? (
        <span className="grid size-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground" aria-label={t("mcp.auth.done")}><Check className="size-3" strokeWidth={2.5} /></span>
      ) : row.state === "locked" ? (
        <Lock className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-label={t("common.locked")} />
      ) : (
        <span className="size-4 shrink-0 rounded-full border-[1.5px] border-muted-foreground/60" aria-label={t("cloud.not_done")} />
      )}
      <div className="min-w-0 flex-1">
        <p className={cn("truncate text-[13px] leading-[18px]", row.state === "done" ? "text-muted-foreground" : "font-medium text-foreground")}>{row.title}</p>
        {row.line ? <p className="truncate text-xs leading-4 text-muted-foreground">{row.line}</p> : null}
      </div>
      {action ? (
        <Button variant="outline" size="xs" onClick={() => onAction(action.kind)}>{action.label}</Button>
      ) : null}
    </li>
  );
}
