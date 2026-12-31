/** @jsxImportSource react */
import { createContext, useContext, useState, type ReactNode } from "react";
import { BookOpen, Loader2 } from "lucide-react";
import { libraryEntry, PublicPart, type PartProps } from "@openwork/ui/modules";
import { t } from "@/i18n";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";

import type { EnablementResult } from "../../app/extensions";
import {
  extensionTaxonomyLabel,
  type ExtensionTaxonomy,
} from "../domains/settings/extension-taxonomy";
import { resolveExtensionIconUrl } from "./extension-icon-src";

export const LibraryRowSource = createContext<string | null>(null);

export type ExtensionCardProps = {
  name: string;
  description: string;
  iconSlug?: string;
  iconSrc?: string;
  url?: string;
  icon?: ReactNode;
  taxonomy?: ExtensionTaxonomy;
  connected?: boolean;
  enablement?: EnablementResult[];
  connecting?: boolean;
  disabled?: boolean;
  hidden?: boolean;
  disabledReason?: string | null;
  nextActionLabel?: string;
  onNextAction?: () => void;
  onClick?: () => void;
  statusChip?: { label: string; tone: "attention" | "setup" };
  trailing?: ReactNode;
  menu?: ReactNode;
  actionReplacesStatus?: boolean;
  local?: boolean;
};

type ReadinessState = "ready" | "partial" | "none";

function ExtensionIcon(props: {
  name: string;
  iconSrc: string | null;
  icon?: ReactNode;
  connecting: boolean;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return (
    <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-dls-hover">
      {props.connecting ? (
        <Loader2 size={15} className="animate-spin text-dls-secondary" />
      ) : props.icon ? (
        <div className="flex size-5 items-center justify-center">{props.icon}</div>
      ) : props.iconSrc && failedSrc !== props.iconSrc ? (
        <div className="flex size-5 items-center justify-center rounded-md bg-white">
          <img src={props.iconSrc} alt="" width={16} height={16} loading="lazy" style={{ display: "block" }} onError={() => setFailedSrc(props.iconSrc)} />
        </div>
      ) : <span aria-hidden className="text-[13px] font-medium text-muted-foreground">{props.name.trim().charAt(0).toUpperCase()}</span>}
    </div>
  );
}

export function connectorTitle(name: string) {
  const [title, slug, extra] = name.split(" / ");
  if (!title || !slug || extra !== undefined) return name;
  const normalized = title.toLowerCase().replace(/[\s_-]+/g, "-");
  return normalized === slug.toLowerCase() ? title : name;
}

export function ExtensionCard(props: ExtensionCardProps) {
  const {
    name,
    description,
    iconSlug,
    iconSrc,
    url,
    taxonomy = "mcp",
    connected: connectedProp = false,
    enablement,
    connecting = false,
    disabled = false,
    hidden = false,
    disabledReason = null,
    nextActionLabel,
    onNextAction,
    onClick,
  } = props;

  const allMet = enablement ? enablement.every((r) => r.met) : connectedProp;
  const someMet = enablement ? enablement.some((r) => r.met) && !allMet : false;
  const readiness: ReadinessState = allMet ? "ready" : someMet ? "partial" : "none";
  const resolvedIconSrc = resolveExtensionIconUrl({ iconSrc, iconSlug, serviceUrl: url }) ?? null;
  const source = useContext(LibraryRowSource);
  const summary = disabledReason ?? description;
  const actionable = !disabledReason && !connecting && Boolean(nextActionLabel);
  const title = taxonomy === "connection" || taxonomy === "mcp" ? connectorTitle(name) : name;
  const isSkill = taxonomy === "skill" || taxonomy === "command" || taxonomy === "agent";
  const preview = isSkill && !disabledReason ? summary?.trim().split(/(?<=[.!?])\s+|\n/u, 1)[0] : summary;
  const skillIcon = isSkill && !resolvedIconSrc ? <BookOpen size={16} strokeWidth={1.5} className="text-dls-secondary" aria-hidden /> : null;
  const status: PartProps<"library.inventory.entry">["status"] = hidden ? "hidden" : disabledReason ? "blocked"
    : props.statusChip?.tone ?? (readiness === "ready" ? "ready" : "setup");
  const quiet = status === "ready" || (status === "setup" && !props.statusChip);
  const readyLabel = t("connect.row_chip_ready");
  const details = { kind: taxonomy, disabled: disabled || connecting, connecting };
  const slots = {
    details: (
      <PublicPart path="library.inventory.entry.details" value={details}>
        <Tooltip>
          <TooltipTrigger delay={450} render={(
            <button type="button" disabled={details.disabled} onClick={onClick} data-library-row={name} className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <ExtensionIcon name={name} iconSrc={resolvedIconSrc} icon={props.icon ?? skillIcon} connecting={connecting} />
              <span className="flex min-w-0 flex-1 items-center gap-2 data-[skill=true]:flex-col data-[skill=true]:items-stretch data-[skill=true]:gap-0" data-skill={isSkill}>
                <span className="truncate text-[13px] font-medium text-foreground">{title}</span>
                <span data-library-description className={isSkill ? "truncate text-xs leading-5 text-muted-foreground empty:hidden" : disabledReason ? "max-w-[50%] truncate text-xs text-muted-foreground" : "sr-only"}>{isSkill ? preview : summary || extensionTaxonomyLabel(taxonomy)}</span>
              </span>
            </button>
          )} />
          <TooltipContent align="start" className="flex-col items-start gap-1">
            <span className="font-medium">{name}</span>
            {summary && <span className="line-clamp-3">{summary}</span>}
            {source && <span className="opacity-75">{source}</span>}
          </TooltipContent>
        </Tooltip>
      </PublicPart>
    ),
    badge: (
      <PublicPart path="library.inventory.entry.badge" value={{ kind: taxonomy, status }}>
        <span data-library-status className={actionable || props.actionReplacesStatus || quiet ? "sr-only" : "inline-flex h-6 shrink-0 items-center whitespace-nowrap px-1 text-xs text-muted-foreground"}>
          {status === "ready" ? readyLabel : hidden ? "Hidden" : disabledReason ? "Blocked" : props.statusChip?.label ?? t("extensions.row_action_set_up")}
        </span>
      </PublicPart>
    ),
    actions: (
      <PublicPart path="library.inventory.entry.actions" value={{ kind: taxonomy, status, connecting }}>
        <span data-library-action className="flex shrink-0 items-center justify-end gap-1.5">
          {actionable ? (
            <Button variant="ghost" size="xs" className="h-6 max-w-32 rounded-md px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground" aria-label={nextActionLabel}
              onClick={() => (onNextAction ? onNextAction() : onClick?.())}>
              <span className="truncate">{nextActionLabel}</span>
            </Button>
          ) : null}
          {props.trailing}
          {props.local && <span className="rounded-md bg-dls-hover px-1.5 py-0.5 text-[11px] text-muted-foreground">{t("composer.source_local")}</span>}
          {props.menu && <span className="flex w-7 shrink-0 justify-center">{props.menu}</span>}
        </span>
      </PublicPart>
    ),
  };

  return (
    <PublicPart path="library.inventory.entry" required={["badge", "actions"]} value={{ ...details, status, slots }}>
      {libraryEntry}
    </PublicPart>
  );
}
