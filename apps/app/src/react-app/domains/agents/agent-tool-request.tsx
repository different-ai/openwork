import type { PersonalAgentDetail, PersonalAgentRequest } from "@openwork/types/den/personal-agents";
import { ShieldCheck, ShieldX } from "lucide-react";

import { t } from "@/i18n";
import { ToolApprovalCard } from "@/react-app/design-system/tool-approval-card";

import { requestConnectionName, requestToolTitle, shouldRerunAfterToolDecision, toolRequestReceipt, toolRequestRerunLine, toolRequestWaitingLine } from "./agent-permission-words";
import type { AgentsRuntime } from "./agents-runtime";
import { AgentConnectionLogo } from "./agent-connection-logo";
import { useAgentToolsQuery, useDecideAgentToolRequest } from "./use-agent-permissions";

export function isVisibleAgentRequest(agent: PersonalAgentDetail, request: PersonalAgentRequest): boolean {
  if (request.kind !== "tool" || request.status !== "pending" || !request.connectionId || !request.toolName) return true;
  return agent.revision.toolPolicy.tools[request.connectionId]?.[request.toolName] !== "block";
}

export function canDecideAgentToolRequest(request: PersonalAgentRequest): boolean {
  return request.kind === "tool" && (request.status === "pending" || request.status === "awaiting_owner")
    && request.canDecide.some((choice) => choice !== "approve");
}

export function AgentToolDecision({ runtime, agent, request, onAllowed, onChooseTools }: {
  runtime: AgentsRuntime;
  agent: PersonalAgentDetail;
  request: PersonalAgentRequest;
  onAllowed?: () => void;
  onChooseTools?: () => void;
}) {
  const decision = useDecideAgentToolRequest(runtime, agent.agent.id, request.id, (updated, choice) => {
    if (updated.runId && (choice === "turn_on" ? updated.status === "always_allowed" && updated.requestedByCaller : shouldRerunAfterToolDecision(updated, choice))) onAllowed?.();
  });
  const name = agent.agent.name;
  const connectorAccess = request.connectorAccess === true;
  const tool = requestToolTitle(request);
  const connection = requestConnectionName(request);
  const catalog = useAgentToolsQuery(runtime, agent.agent.id);
  const known = request.toolName ? catalog.data?.connections.find((entry) => entry.connectionId === request.connectionId)?.tools.find((entry) => entry.name === request.toolName) : undefined;
  const computer = request.connectionId === "computer";
  const skills = request.connectionId === "skills";

  return (
    <ToolApprovalCard data-agent-ask={request.id}
      variant="composer"
      icon={<AgentConnectionLogo connectionId={request.connectionId} name={connection} size="md" />}
      eyebrow={t("agents.ask_eyebrow", { agent: name })}
      title={request.toolName ? tool : computer ? connection : t("agents.ask_whole_connection", { connection })}
      tag={skills && request.toolName ? t("agents.permissions_skill_tag") : known ? t(known.write ? "agents.permissions_changes" : "agents.permissions_reads") : undefined}
      line={connectorAccess && computer ? t("agents.computer_ask_line")
        : connectorAccess && skills && request.toolName ? t("agents.permissions_skill_ask_line")
        : connectorAccess ? t(request.toolName ? "agents.connector_ask_tool_line" : "agents.connector_ask_line", { connection })
        : t("agents.permission_ask_in_connection", { connection })}
      details={onChooseTools && (request.toolName || !connectorAccess || agent.role !== "owner") ? { label: t("agents.ask_view_permissions"), run: onChooseTools } : undefined}
      decisions={request.canDecide.filter((choice) => choice !== "approve" && choice !== "turn_on")}
      turnOn={connectorAccess && request.canDecide.includes("turn_on") ? {
        label: t(agent.role === "manager" ? "agents.connector_ask_request_on" : "agents.connector_ask_turn_on", { connection }),
        run: () => decision.mutate("turn_on"),
      } : undefined}
      chooseTools={connectorAccess && !request.toolName && agent.role === "owner" && onChooseTools
        ? { label: t("agents.connector_ask_choose_tools"), run: onChooseTools } : undefined}
      busy={decision.isPending} onDecide={(choice) => decision.mutate(choice)}>
      {decision.isError && <p role="alert" className="mt-2 text-xs text-dls-secondary">{t("agents.connector_ask_decision_failed")}</p>}
      {!connectorAccess && agent.role === "owner" && !request.canDecide.includes("always_allow") && (
        <p className="mt-2 text-xs text-dls-secondary">{t("agents.permission_ask_admin")}</p>
      )}
    </ToolApprovalCard>
  );
}

export function AgentToolReceipt({ agent, request, answered = false }: { agent: PersonalAgentDetail; request: PersonalAgentRequest; answered?: boolean }) {
  const connection = requestConnectionName(request);
  if (request.status === "awaiting_owner") {
    return <p data-agent-ask={request.id} role="status" className="text-xs leading-relaxed text-dls-secondary">{t("agents.connector_ask_waiting", { connection })}</p>;
  }
  if (request.status === "pending") {
    const waiting = toolRequestWaitingLine(request, agent.owner);
    return waiting ? <p data-agent-ask={request.id} className="text-xs leading-relaxed text-dls-secondary">{waiting}</p> : null;
  }
  const name = agent.agent.name;
  const connectorAccess = request.connectorAccess === true;
  const deniedByYou = agent.role === "owner" && request.decidedBy?.memberId === agent.agent.ownerMemberId;
  const receipt = connectorAccess && request.status === "always_allowed" && (!request.toolName || (request.connectionId !== null && agent.revision.toolPolicy.connections[request.connectionId] === "allow"))
    ? t("agents.connector_ask_enabled", { connection, agent: name })
    : toolRequestReceipt(request.toolName || !connectorAccess ? request : { ...request, toolTitle: connection }, name, deniedByYou);
  if (!receipt) return null;
  const Shield = request.status === "denied" ? ShieldX : ShieldCheck;
  const next = agent.role === "collaborator" || answered ? null : request.runId ? toolRequestRerunLine(request)
    : request.requestedByCaller && (request.status === "allowed_once" || request.status === "always_allowed")
      ? t("agents.chat_permission_next") : null;
  return (
    <div data-agent-ask={request.id} data-agent-ask-receipt={request.status} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-dls-secondary">
      <p className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-dls-border bg-dls-surface px-2.5 py-1 text-dls-text">
        <Shield aria-hidden="true" className="size-3.5 shrink-0 text-dls-secondary" />
        <span className="wrap-anywhere">{receipt}</span>
      </p>
      {next && <p>{next}</p>}
    </div>
  );
}
