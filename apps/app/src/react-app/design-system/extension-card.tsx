/** @jsxImportSource react */
import { useState, type ReactNode } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import { libraryEntry, PublicPart, type PartProps } from "@openwork/ui/modules";
import { Button } from "@/components/ui/button";

import type { EnablementResult } from "../../app/extensions";
import {
  extensionTaxonomyLabel,
  type ExtensionTaxonomy,
} from "../domains/settings/extension-taxonomy";
import { resolveExtensionIconUrl } from "./extension-icon-src";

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
  quietWhenReady?: boolean;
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
    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-dls-hover">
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
  const summary = disabledReason ?? description;
  const status: PartProps<"library.inventory.entry">["status"] = hidden ? "hidden" : disabledReason ? "blocked"
    : props.statusChip?.tone ?? (readiness === "ready" ? "ready" : "setup");
  const details = { kind: taxonomy, disabled: disabled || connecting, connecting };
  const slots = {
    details: (
      <PublicPart path="library.inventory.entry.details" value={details}>
        <button type="button" disabled={details.disabled} onClick={onClick} data-library-row={name} title={summary || undefined} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ExtensionIcon name={name} iconSrc={resolvedIconSrc} icon={props.icon} connecting={connecting} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-[13px] font-medium text-foreground">{name}</span>
            <span data-library-description className="truncate text-xs text-muted-foreground">{summary || extensionTaxonomyLabel(taxonomy)}</span>
          </span>
        </button>
      </PublicPart>
    ),
    badge: (
      <PublicPart path="library.inventory.entry.badge" value={{ kind: taxonomy, status }}>
        <span data-library-status className={props.quietWhenReady && status === "ready" ? "sr-only" : "w-14 shrink-0 whitespace-nowrap text-right text-xs text-muted-foreground"}>{hidden ? "Hidden" : disabledReason ? "Blocked" : props.statusChip?.label ?? (readiness === "ready" ? "Ready" : "Set up")}</span>
      </PublicPart>
    ),
    actions: (
      <PublicPart path="library.inventory.entry.actions" value={{ kind: taxonomy, status, connecting }}>
        <span data-library-action className="flex min-w-[72px] shrink-0 items-center justify-end gap-1">
          {!disabledReason && !connecting && nextActionLabel ? <Button variant="outline" size="icon-sm" aria-label={nextActionLabel} onClick={() => (onNextAction ? onNextAction() : onClick?.())}><ArrowRight data-icon="inline-start" /></Button> : null}
          {props.trailing}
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
