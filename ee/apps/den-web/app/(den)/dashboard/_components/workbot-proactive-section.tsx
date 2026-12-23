"use client";

import { ChevronRight } from "lucide-react";
import { useId, type ReactNode } from "react";
import type { WorkbotProactiveSettingsInput, WorkbotProactiveView } from "@openwork/types/den/workbot-proactive";
import { DenButton } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";
import { DenSkeleton } from "../../_components/ui/skeleton";
import type { AgentPolicyScope } from "./workbot-agent-scope";
import type { WorkbotAgentsPart } from "./workbot-settings-tabs-model";
import { useSaveWorkbotProactive, useWorkbotProactive } from "./workbot-proactive-data";
import { otherPolicy, WorkbotProactiveSources } from "./workbot-proactive-sources";
import { WorkbotAgentSettingsGroups } from "./workbot-agent-settings-groups";
import { getLibraryConnectorRoute } from "../../_lib/den-org";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";

const EVERYONE: AgentPolicyScope = { kind: "everyone" };

function PanelSkeleton() {
  return (
    <div className="divide-y divide-gray-100 overflow-hidden rounded-2xl border border-gray-100 bg-white" data-testid="workbot-proactive-skeleton">
      {["w-36", "w-32", "w-28", "w-28", "w-32", "w-28", "w-40", "w-32", "w-24", "w-28"].map((width, index) => (
        <div key={index} className="flex min-h-[66px] items-center justify-between gap-3 px-6 py-3">
          <DenSkeleton className={`h-4 ${width}`} />
          <DenSkeleton className="h-[42px] w-36" />
        </div>
      ))}
    </div>
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

function ConnectorDisclosure({ view, children }: { view: WorkbotProactiveView; children: ReactNode }) {
  const connections = view.sourceConnections;
  if (!connections) return children;
  const enabled = connections.other.filter((connection) => otherPolicy(view, connection) === "everyone").length;

  return (
    <details className="group border-y border-gray-100">
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-sm px-1 py-2 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-500 [&::-webkit-details-marker]:hidden">
        <span className="mr-auto font-medium text-gray-900">Connectors agents can read</span>
        <span className="text-gray-500">{connections.other.length === 0 ? "No connectors" : `${enabled} on by default`}</span>
        <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-gray-500 motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out group-open:rotate-90" />
      </summary>
      <div className="pb-3">{children}</div>
    </details>
  );
}

export function WorkbotProactiveSection({ orgId, canManage, connectorsHref, scope = EVERYONE, headerAside, belowHeader, busy = false, onEdit, show = "all", compact = false }: {
  show?: WorkbotAgentsPart;
  compact?: boolean;
  orgId: string;
  canManage: boolean;
  connectorsHref: string;
  scope?: AgentPolicyScope;
  headerAside?: ReactNode;
  belowHeader?: ReactNode;
  busy?: boolean;
  onEdit?: () => void;
}) {
  const query = useWorkbotProactive(orgId, Boolean(orgId), scope);
  const { orgSlug } = useOrgDashboard();
  const save = useSaveWorkbotProactive(orgId, scope);
  const headingId = useId();
  const saving = save.isPending || busy;
  const change = (next: WorkbotProactiveSettingsInput) => {
    onEdit?.();
    save.mutate(next);
  };
  async function saveInstructions(text: string) {
    onEdit?.();
    await save.mutateAsync({ brief: { text } });
  }
  const inTab = show !== "all";
  const showHeading = compact || !inTab || Boolean(headerAside);
  const headingLabel = compact && show !== "sources" ? "Proactive mode" : inTab ? (show === "sources" ? "Connectors" : "Proactive Mode") : "Members' agents";
  const heading = <h2 id={headingId} className="px-1 text-[13px] font-medium text-gray-500">{headingLabel}</h2>;
  const view = query.data;
  const sources = view && show !== "policy" ? (
    <WorkbotProactiveSources view={view} canManage={canManage} saving={saving} onChange={change} heading={!compact && show !== "sources"}
      tools={{ orgId, scope, connectorHref: (connectionId) => getLibraryConnectorRoute(orgSlug, connectionId) }} />
  ) : null;

  return (
    <section aria-labelledby={showHeading ? headingId : undefined} aria-label={showHeading ? undefined : headingLabel} className="grid gap-2" data-section="workbot-proactive">
      {!showHeading ? null : headerAside ? (
        <div className="flex min-h-6 flex-wrap items-center justify-between gap-3 pr-1">
          {heading}
          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">{headerAside}</div>
        </div>
      ) : heading}
      {belowHeader}
      {query.isError ? (
        <DenNotice
          tone="error"
          message={errorMessage(query.error, "Couldn't load agent settings.")}
          action={(
            <DenButton variant="secondary" size="sm" loading={query.isFetching} onClick={() => void query.refetch()}>
              Try again
            </DenButton>
          )}
        />
      ) : null}
      {view && (compact || !query.isError) ? (
        <div className="grid gap-6">
          {show === "sources" ? null : (
            <WorkbotAgentSettingsGroups
              view={view}
              canManage={canManage}
              saving={saving}
              connectorsHref={connectorsHref}
              onChange={change}
              switchLabel={compact ? "Members' agents" : undefined}
              onSaveInstructions={compact ? saveInstructions : undefined}
              scope={scope}
            />
          )}
          {compact && sources ? <ConnectorDisclosure view={view}>{sources}</ConnectorDisclosure> : sources}
        </div>
      ) : query.isError ? null : <PanelSkeleton />}
      {save.isError ? (
        <p role="alert" className="px-1 text-[13px] text-red-700">{errorMessage(save.error, "Couldn't save. Try again.")}</p>
      ) : null}
    </section>
  );
}
