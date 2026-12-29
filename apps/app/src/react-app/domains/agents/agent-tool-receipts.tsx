import type { PersonalAgentDetail } from "@openwork/types/den/personal-agents";
import { ChevronRight } from "lucide-react";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

import { AgentConnectionLogo } from "./agent-connection-logo";
import { toolRequestRerunLine } from "./agent-permission-words";
import { distinctToolReceipts, toolReceiptOutcomeLabel, toolReceiptPlace, toolReceiptsSummary, type ToolReceipt } from "./agent-tool-receipts-model";

const PILL = "inline-flex max-w-full items-center gap-1.5 rounded-full border border-dls-border bg-dls-surface py-1 ps-1 pe-2.5 text-dls-text";
const MAX_LOGOS = 3;

export function AgentToolReceipts({ agent, receipts, answered = false }: {
  agent: Pick<PersonalAgentDetail, "role">;
  receipts: readonly ToolReceipt[];
  answered?: boolean;
}) {
  const rows = distinctToolReceipts(receipts);
  const latest = receipts.at(-1)?.request;
  const [first] = rows;
  if (!first || !latest) return null;
  const denied = first.outcome === "denied";
  const next = agent.role === "collaborator" || answered || !latest.runId ? null : toolRequestRerunLine(latest);
  const nextLine = next && <p>{next}</p>;

  if (rows.length === 1) {
    return (
      <PublicPart path="agents.chat.receipt" value={{ grouped: false, denied }}>
        <div data-agent-ask={latest.id} data-agent-ask-receipt={latest.status} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-dls-secondary">
          <p className={PILL}>
            <AgentConnectionLogo connectionId={first.connectionId} name={first.connection} size="xs" muted={denied} />
            <span className="wrap-anywhere">{first.sentence}</span>
          </p>
          {nextLine}
        </div>
      </PublicPart>
    );
  }

  const apps = [...new Map(rows.map((row) => [row.connectionId ?? row.connection, row])).values()];
  return (
    <PublicPart path="agents.chat.receipt" value={{ grouped: true, denied }}>
      <Collapsible data-agent-ask-receipts={rows.length} data-agent-ask-receipt={denied ? "denied" : "allowed"} className="flex flex-col items-start gap-1.5 text-xs text-dls-secondary">
        <div className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-1">
          <CollapsibleTrigger className={`group ${PILL} cursor-pointer transition-colors duration-150 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50`}>
            <span aria-hidden="true" className="flex shrink-0 -space-x-1">
              {apps.slice(0, MAX_LOGOS).map((row) => (
                <span key={row.connectionId ?? row.connection} className="rounded-[6px] ring-2 ring-dls-surface">
                  <AgentConnectionLogo connectionId={row.connectionId} name={row.connection} size="xs" muted={denied} />
                </span>
              ))}
            </span>
            <span className="truncate">{toolReceiptsSummary(rows)}</span>
            <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-dls-secondary transition-transform duration-150 ease-out group-aria-expanded:rotate-90" />
          </CollapsibleTrigger>
          {nextLine}
        </div>
        <CollapsibleContent className="w-full max-w-sm">
          <ul className="ms-3 flex flex-col border-s border-border/60 ps-3">
            {rows.map((row) => {
              const place = toolReceiptPlace(row);
              return (
                <li key={row.request.id} data-agent-ask={row.request.id} data-agent-ask-receipt={row.request.status} className="flex min-h-7 min-w-0 items-center gap-2">
                  <AgentConnectionLogo connectionId={row.connectionId} name={row.connection} size="xs" muted={row.outcome === "denied"} />
                  <span className="min-w-0 flex-1 truncate" title={place ? `${row.action}, ${place}` : row.action}>
                    <span className="text-dls-text">{row.action}</span>
                    {place && <span className="ms-1.5">{place}</span>}
                  </span>
                  <span className="shrink-0">{toolReceiptOutcomeLabel(row.outcome)}</span>
                </li>
              );
            })}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </PublicPart>
  );
}
